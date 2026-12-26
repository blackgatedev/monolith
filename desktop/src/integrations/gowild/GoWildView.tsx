import { useEffect, useRef, useState, type FormEvent } from 'react';
import { addDays, format, parseISO } from 'date-fns';
import { ArrowLeftRight, ArrowUpRight, Compass, FileUp, HelpCircle, Map as MapIcon, Plane, Search, ShieldCheck } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { useSession } from '@/store';
import { bridge, isTauri, isWeb } from '@/lib/bridge';
import { Switch } from '@/ui/Switch';
import { toast } from '@/ui/Toast';
import { AirportField } from './AirportField';
import { airportRegion, airportsByCode, frontierMarkets, isInternational, matchAirport, REGIONS, type Region } from './airports';
import { bookingRules } from './bookingRules';
import { DateField } from './DateField';
import { bookingUrl, localDate, parseFares, type Fare, type FareBoard, type FlightQuery } from './fares';
import { RouteMap, type MapRoute } from './RouteMap';
import { SkyBackdrop } from './SkyBackdrop';
import { boardText, FlapRow } from './SplitFlap';
import { cachedBoards, cacheKey, serverCheck, shareBoard } from './cache';
import { Takeoff } from './Takeoff';
import './gowild.css';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const longDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', weekday: 'short', timeZone: 'UTC' });
const routeName = (q: FlightQuery) => q.origin + ' → ' + q.destination;
const boardKey = (q: FlightQuery) => [q.origin, q.destination, q.date].join(':');
/** Map/selection key: one route per destination, whatever the date. */
const routeKey = (q: FlightQuery) => q.origin + ':' + q.destination;
const shortDay = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
/** Dates inside the GoWild window right now: the day before domestic flights, ten days for international (capped to keep scans short). */
function windowDates(international: boolean) {
  return Array.from({ length: international ? 4 : 2 }, (_, i) => localDate(i));
}
const dayLabel = (date: string) => longDate.format(new Date(date + 'T12:00:00Z'));
const farePrice = (fare: Fare) => fare.price == null ? '—' : money.format(fare.price);
/** Abortable wait. Frontier throttles bursts per IP, so scans are deliberately unhurried. */
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  const timer = window.setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { window.clearTimeout(timer); resolve(); }, { once: true });
});
/** Seconds between requests; widens after Frontier has throttled us once. */
const gap = (throttled: number) => (throttled ? 4500 : 2200) + Math.random() * 1500;
/** Cooldowns after successive throttles (Frontier's lockout lasts a few minutes). */
const COOLDOWNS = [90, 180, 300];
const clock = (s: number) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');

type ScanEntry = { code: string; date: string; status: string; kind: 'current' | 'found' | 'none' | 'error' };

async function readFrontier(query: FlightQuery, signal: AbortSignal) {
  if (isTauri) return invoke<string>('gowild_booking_page', { ...query });
  const response = await fetch('/__monolith/gowild?' + new URLSearchParams({ ...query }), { signal });
  if (response.status === 404 || response.headers.get('Content-Type')?.includes('text/html')) {
    throw new Error('Live search is available in Monolith Desktop or the local Monolith preview. You can also import a saved Frontier results page here.');
  }
  if (!response.ok) throw new Error(await response.text() || 'Could not reach Frontier. Try again.');
  return response.text();
}

function PassNotice({ query }: { query: FlightQuery }) {
  const rules = bookingRules(query);
  return <details className="gw-rules">
    <summary><ShieldCheck size={15} /><span>
      {rules.opens ? rules.early
        ? 'Pass window opens ' + dayLabel(rules.opens)
        : 'Inside the ' + rules.days + '-day ' + (rules.international ? 'international' : 'domestic') + ' pass window'
        : 'How GoWild booking works'}
    </span>{rules.peak && <strong>Peak day · charges may apply</strong>}</summary>
    <p>The standard window opens one day before domestic departures and ten days before international departures. Select flights offer paid early booking. Availability depends on the flight and requires a valid pass.</p>
    <p>Fares here come from Frontier’s public search. Confirm on Frontier while signed in to your pass before you travel. The 2027 Annual Pass has no blackout dates. Frontier may charge more on published peak days. Eligible airfare is $0.01 per segment plus taxes and applicable charges. Bags and seat selection may cost extra.</p>
  </details>;
}

/** The loading screen: a departures board that flips as each destination is checked. */
function ScanBoard({ origin, log, done, total, stopping }: { origin: string; log: ScanEntry[]; done: number; total: number; stopping: boolean }) {
  const rows = log.slice(-5);
  return <section className="gw-scanboard" role="status" aria-live="polite" aria-label={`Checked ${done} of ${total} destinations`}>
    <header><span>Now checking · from <b>{origin}</b></span><span>{stopping ? 'Stopping' : <><b>{done}</b> / {total}</>}</span></header>
    <div className="gw-scan-rows">
      {Array.from({ length: Math.min(5, Math.max(rows.length, 1)) }, (_, i) => {
        const entry = rows[i];
        return <div key={i} className="gw-scan-row" data-current={entry?.kind === 'current' || undefined} data-found={entry?.kind === 'found' || undefined}
          data-none={entry && (entry.kind === 'none' || entry.kind === 'error') || undefined}>
          <FlapRow text={entry?.code ?? ''} cells={3} stagger={30} />
          <FlapRow text={entry ? boardText(airportsByCode.get(entry.code)?.city ?? '', 14) : ''} cells={14} stagger={22} />
          <FlapRow text={entry ? shortDay.format(new Date(entry.date + 'T12:00:00Z')).toUpperCase().replace(',', '').slice(0, 10) : ''} cells={10} stagger={24} />
          <FlapRow text={entry?.status ?? ''} cells={10} stagger={26} />
        </div>;
      })}
    </div>
    <div className="gw-scan-progress"><i style={{ width: (total ? done / total * 100 : 0) + '%' }} /></div>
  </section>;
}

export default function GoWildView() {
  const session = useSession();
  const storage = 'gowild.boards.v1:' + JSON.stringify([session?.mode, session?.serverUrl, session?.user.id]);
  const [boards, setBoards] = useState<FareBoard[]>([]);
  const [results, setResults] = useState<FareBoard[] | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [selected, setSelected] = useState('');
  const [selectedFare, setSelectedFare] = useState('');
  const [draft, setDraft] = useState<FlightQuery>(() => ({ origin: '', destination: '', date: localDate(1) }));
  const [busy, setBusy] = useState<{ origin: string; destination: string; done: number; total: number } | null>(null);
  const [log, setLog] = useState<ScanEntry[]>([]);
  const [stopping, setStopping] = useState(false);
  const [reveal, setReveal] = useState(0);
  const [takeoff, setTakeoff] = useState(0);
  const [error, setError] = useState('');
  const [nonstop, setNonstop] = useState(false);
  const [standard, setStandard] = useState(false);
  const [budget, setBudget] = useState('');
  const [sort, setSort] = useState<'price' | 'schedule'>('price');
  const [anyTime, setAnyTime] = useState(false);
  const [regions, setRegions] = useState<Region[]>([...REGIONS]);
  const originInput = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const resultsRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let current = true;
    void bridge.kv.get<FareBoard[]>(storage).then((saved) => {
      if (!current) return;
      const recent = saved ?? [];
      setBoards(recent);
      const first = recent[0];
      if (first) {
        setResults([first]);
        setSelected(routeKey(first.query));
        setDraft({ ...first.query, date: first.query.date < localDate() ? localDate(1) : first.query.date });
      }
    }).catch(() => { if (current) setStorageError(true); }).finally(() => {
      if (current) setLoaded(true);
    });
    return () => {
      current = false;
      const controller = request.current;
      request.current = null;
      controller?.abort();
    };
  }, [storage]);

  function visibleFares(board: FareBoard) {
    const fares = board.fares.filter((fare) =>
      (standard || fare.kind !== 'standard') &&
      (!nonstop || /^non[ -]?stop$/i.test(fare.stops.trim()) || (fare.path?.length ?? 2) <= 2) &&
      (budget === '' || (fare.price != null && fare.price <= Number(budget))));
    if (sort === 'price') fares.sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
    else fares.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
    return fares;
  }

  const origin = matchAirport(draft.origin)?.code ?? '';
  const destination = matchAirport(draft.destination)?.code ?? '';
  const markets = frontierMarkets[origin] ?? [];
  const activeOrigin = busy?.origin ?? results?.[0]?.query.origin ?? origin;
  // Any-time searches return one board per date: merge them into one route per destination.
  const merged = new Map<string, FareBoard>();
  for (const item of results ?? []) {
    const key = routeKey(item.query), seen = merged.get(key);
    merged.set(key, seen ? { ...seen, fares: [...seen.fares, ...item.fares] } : item);
  }
  const mapped: MapRoute[] = [...merged.values()].flatMap((board) => {
    const fares = visibleFares(board);
    const first = fares[0];
    if (!first) return [];
    const lowest = fares.reduce((best, fare) => (fare.price ?? Infinity) < (best.price ?? Infinity) ? fare : best, first);
    return [{ key: routeKey(board.query), board, fares, label: farePrice(lowest), standard: fares.every((fare) => fare.kind === 'standard') }];
  });
  mapped.sort((a, b) => Number(a.standard) - Number(b.standard) || (a.fares[0]?.price ?? 1e9) - (b.fares[0]?.price ?? 1e9));
  const active = mapped.find((route) => route.key === selected) ?? mapped[0];
  const board = active?.board ?? results?.find((item) => routeKey(item.query) === selected) ?? results?.[0];
  const multiDay = new Set((active?.fares ?? []).map((f) => f.date)).size > 1;
  const visible = active?.fares ?? [];
  const flight = visible.find((fare) => fare.id === selectedFare) ?? visible[0];
  const totalFares = results?.reduce((total, item) => total + item.fares.length, 0) ?? 0;
  const goWildCount = mapped.reduce((n, route) => n + route.fares.filter((f) => f.kind !== 'standard').length, 0);
  const onlyStandard = totalFares > 0 && results?.every((item) => item.fares.every((fare) => fare.kind === 'standard'));
  const cheapest = mapped.filter((r) => !r.standard).map((r) => r.fares[0]?.price ?? Infinity).reduce((a, b) => Math.min(a, b), Infinity);

  function chooseBoard(key: string) {
    setSelected(key);
    setSelectedFare('');
  }

  async function getFares(mode: 'search' | 'import') {
    if (!loaded || request.current) return;
    if (!origin || (draft.destination.trim() && !destination) || destination === origin) {
      setError('Choose a departure airport and a different destination. Leave the destination blank to explore.');
      return;
    }
    if (!anyTime && (!draft.date || draft.date < localDate() || !Number.isFinite(+parseISO(draft.date)))) {
      setError('Choose today or a future departure date.');
      return;
    }
    if (mode === 'import' && !destination) {
      setError('Choose the destination shown in the saved booking page.');
      return;
    }
    const destinations = destination ? [destination] : markets.filter((code) => code !== origin && regions.includes(airportRegion(code) ?? 'United States'));
    const jobs = destinations.flatMap((code) => (anyTime && mode === 'search' ? windowDates(!!isInternational(origin, code)) : [draft.date]).map((date) => ({ code, date })));
    if (!destinations.length) {
      setError(destination ? 'Choose a destination to search from this airport.' : 'Turn on at least one region to explore.');
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setError('');
    setLog([]);
    if (jobs.length > 1) setResults([]);
    const group: FareBoard[] = [];
    let failed = 0;
    let consecutiveFailures = 0;
    let failure = '';
    let halted = false;
    const note = (code: string, date: string, status: string, kind: ScanEntry['kind']) =>
      setLog((entries) => [...entries.filter((e) => e.code !== code || e.date !== date), { code, date, status, kind }]);
    try {
      let imported: string | undefined;
      if (mode === 'import') {
        const [file] = await bridge.win.pickFile({ accept: ['.html', '.htm'] });
        if (!file || signal.aborted) return;
        if (file.bytes.length > 4 * 1024 * 1024) throw new Error('Choose a booking page smaller than 4 MB.');
        imported = new TextDecoder().decode(file.bytes);
      }
      // Anything a Monolith user checked in the last hour comes straight from the shared cache;
      // only the rest goes to Frontier.
      let pending = jobs;
      if (mode === 'search') {
        const cached = await cachedBoards(jobs.map(({ code, date }) => ({ origin, destination: code, date })), signal);
        if (signal.aborted) return;
        pending = jobs.filter(({ code, date }) => {
          const hit = cached.get(cacheKey({ origin, destination: code, date }));
          if (!hit) return true;
          const pass = hit.fares.filter((f) => f.kind !== 'standard');
          note(code, date, pass.length ? pass.length + ' GOWILD' : hit.fares.length ? 'STD ONLY' : 'NO FLIGHTS', pass.length ? 'found' : 'none');
          group.push({ ...hit, source: 'Monolith cache' });
          return false;
        });
        if (jobs.length > 1 && group.some((g) => g.fares.length)) setResults([...group]);
      }
      // Two workers share the queue: this computer's connection and the Monolith server's.
      // Frontier throttles per IP, so they don't slow each other down.
      const queue = [...pending];
      let done = jobs.length - pending.length;
      let serverAlive = mode === 'search';
      let localHolding = false;
      type Job = (typeof jobs)[number];
      const finish = (job: Job, fares: Fare[], capturedAt: number, source: FareBoard['source']) => {
        const pass = fares.filter((f) => f.kind !== 'standard');
        note(job.code, job.date, pass.length ? pass.length + ' GOWILD' : fares.length ? 'STD ONLY' : 'NO FLIGHTS', pass.length ? 'found' : 'none');
        group.push({ query: { origin, destination: job.code, date: job.date }, fares, capturedAt, source });
        if (jobs.length > 1 && fares.length) setResults([...group]);
        done += 1;
      };
      const start = (job: Job, status: string) => {
        setBusy({ origin, destination: job.code, done, total: jobs.length });
        note(job.code, job.date, status, 'current');
      };

      const local = async () => {
        let throttled = 0;
        while (!signal.aborted && !halted) {
          const job = queue.shift();
          if (!job) return;
          start(job, 'CHECKING');
          const query = { origin, destination: job.code, date: job.date };
          try {
            const html = imported ?? await readFrontier(query, signal);
            if (signal.aborted) return;
            const fares = parseFares(html, query);
            finish(job, fares, Date.now(), mode === 'search' ? 'Frontier' : 'Imported page');
            if (mode === 'search') shareBoard(query, fares);
            consecutiveFailures = 0;
          } catch (reason) {
            if (signal.aborted) return;
            failure = reason instanceof Error ? reason.message : String(reason);
            if (/limiting requests/i.test(failure) && mode === 'search') {
              queue.unshift(job);
              if (throttled >= COOLDOWNS.length) {
                // Out of patience on this connection; the server can finish the scan if it's helping.
                if (serverAlive) return;
                halted = true;
                return;
              }
              const wait = COOLDOWNS[throttled++]!;
              if (serverAlive) {
                // Hand the route to the server and sit out the lockout quietly.
                note(job.code, job.date, 'QUEUED', 'none');
                localHolding = true;
                await sleep(wait * 1000, signal);
                localHolding = false;
              } else {
                for (let left = wait; left > 0 && !signal.aborted; left--) {
                  note(job.code, job.date, 'HOLD ' + clock(left), 'current');
                  await sleep(1000, signal);
                }
              }
              continue;
            }
            note(job.code, job.date, 'NO DATA', 'error');
            failed += 1;
            consecutiveFailures += 1;
            done += 1;
            if ((jobs.length === 1 && !serverAlive) || consecutiveFailures >= 3 || /local Monolith preview/i.test(failure)) {
              if (serverAlive && !/local Monolith preview/i.test(failure)) return;
              halted = true;
              return;
            }
          }
          if (queue.length && !signal.aborted) await sleep(gap(throttled), signal);
        }
      };

      const server = async () => {
        let errors = 0;
        // Let this computer take the first route, so a single search stays on your own connection.
        await sleep(400, signal);
        while (serverAlive && !signal.aborted && !halted) {
          const job = queue.shift();
          if (!job) {
            if (!localHolding) break;
            await sleep(1000, signal);
            continue;
          }
          start(job, 'VIA SERVER');
          const result = await serverCheck({ origin, destination: job.code, date: job.date }, signal);
          if (signal.aborted) break;
          if (result.kind === 'ok') { finish(job, result.fares, result.capturedAt, 'Monolith server'); errors = 0; continue; }
          queue.unshift(job);
          if (result.kind === 'wait') {
            note(job.code, job.date, 'QUEUED', 'none');
            await sleep(result.seconds * 1000, signal);
          } else if (result.kind === 'off' || ++errors >= 3) break;
        }
        serverAlive = false;
      };

      await Promise.all([isWeb && mode === 'search' ? Promise.resolve() : local(), mode === 'search' ? server() : Promise.resolve()]);
      // Whatever neither worker could take (e.g. both throttled) is reported as unchecked below.
      if (request.current !== controller) return;
      if (!group.length && signal.aborted) return;
      if (!group.length) throw new Error(failure || (isWeb ? 'Live prices need a signed-in Monolith server with GoWild search enabled.' : 'Frontier returned no readable results.'));
      const first = group.filter((item) => item.fares.some((fare) => fare.kind !== 'standard'))
        .sort((a, b) => Math.min(...a.fares.map((f) => f.price ?? 1e9)) - Math.min(...b.fares.map((f) => f.price ?? 1e9)))[0]
        ?? group.find((item) => item.fares.length) ?? group[0]!;
      setResults(group);
      chooseBoard(routeKey(first.query));
      if (!signal.aborted && group.some((item) => item.fares.length)) {
        setReveal((value) => value + 1);
        if (mode === 'search') setTakeoff((value) => value + 1);
        window.setTimeout(() => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 700);
      }
      if (signal.aborted || halted || failed || queue.length) {
        const coverage = 'Checked ' + group.length + ' of ' + jobs.length + (anyTime ? ' route-days.' : ' destinations.');
        setError(signal.aborted ? 'Search stopped. ' + coverage : coverage + ' ' + failure);
      }
      const recent = [first, ...boards.filter((item) => boardKey(item.query) !== boardKey(first.query))].slice(0, 20);
      setBoards(recent);
      if (!storageError) void bridge.kv.set(storage, recent).catch(() => toast.error('Monolith could not save this fare board.'));
    } catch (reason) {
      if (request.current === controller) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(null);
        setStopping(false);
      }
    }
  }

  function search(event: FormEvent) {
    event.preventDefault();
    void getFares('search');
  }

  const rules = bookingRules({ origin, destination, date: draft.date });
  const scanTargets = destination ? [destination] : markets.filter((code) => code !== origin && regions.includes(airportRegion(code) ?? 'United States'));
  const scanCount = scanTargets.reduce((n, code) => n + (anyTime ? windowDates(!!isInternational(origin, code)).length : 1), 0);
  const scanNote = (anyTime ? `Checks ${scanCount} route-days across every date in the pass window` : destination ? '' : `Checks ${scanCount} destinations from ${origin}`)
    + (scanCount > 1 ? ` · about ${Math.max(1, Math.round(scanCount * 4.5 / 60))} min. Results land on the map as they arrive.` : '');
  const exploring = !draft.destination.trim();

  return <div className="gw-surface">
    <div className="gw-sky" aria-hidden="true">
      <SkyBackdrop focus={activeOrigin || undefined} searching={busy !== null} />
      <div className="gw-sky-shade" />
      <div className="gw-sky-grain" />
    </div>
    <div className="scroll gw-scroll">
      <div className="gw">
        <header className="gw-hero">
          <div>
            <span className="gw-kicker"><i /> Frontier · GoWild Pass</span>
            <h1>GoWild</h1>
            <p>Find pass fares and see everywhere you can fly tomorrow.</p>
          </div>
          <div className="gw-hero-stats" aria-label="Trip summary">
            <span>Routes<b>{origin ? markets.length : '—'}</b></span>
            <span>Window<b>{rules.days ? rules.days + (rules.days === 1 ? ' day' : ' days') : '1–10 d'}</b></span>
            <span>Date
              <span className="gw-info">
                <button type="button" aria-label="What peak and off-peak mean" aria-describedby="gw-peak-help"><HelpCircle size={12} /></button>
                <span role="tooltip" id="gw-peak-help" className="gw-info-card">
                  <strong>Peak vs off-peak</strong>
                  <span><b>Peak days</b> are dates Frontier publishes as its busiest, mostly around holidays. GoWild still works on them with the 2027 Annual Pass, but Frontier may charge more than the usual $0.01 fare, and pass seats sell out fastest.</span>
                  <span><b>Off-peak</b> is every other day: the regular $0.01 per segment plus taxes and fees, when pass seats are available.</span>
                  <small>Peak days are marked in the departure calendar.</small>
                </span>
              </span>
              <b>{rules.peak ? 'Peak' : 'Off-peak'}</b></span>
          </div>
        </header>

        <form className="gw-deck" onSubmit={search}>
          <div className="gw-deck-top">
            <span className="gw-mode">{exploring ? <Compass size={14} /> : <Plane size={14} />} {exploring ? 'Explore everywhere' : 'One-way flight'}</span>
            <div className="gw-segment" role="group" aria-label="Departure day">
              {[0, 1].map((days) => {
                const date = localDate(days);
                return <button key={days} type="button" aria-pressed={!anyTime && draft.date === date} onClick={() => { setAnyTime(false); setDraft({ ...draft, date }); }}>{days === 0 ? 'Today' : 'Tomorrow'}</button>;
              })}
              <button type="button" aria-pressed={anyTime} onClick={() => setAnyTime(true)}>Any time</button>
            </div>
          </div>
          <div className="gw-itinerary">
            <AirportField label="From" inputRef={originInput} value={draft.origin} onChange={(value) => setDraft({ ...draft, origin: value })}
              onSelect={(airport) => setDraft((d) => ({ ...d, origin: airport.code }))} exclude={[destination]} />
            <button className="gw-swap" type="button" aria-label="Swap airports" disabled={!destination || !origin}
              onClick={() => setDraft({ ...draft, origin: draft.destination, destination: draft.origin })}><ArrowLeftRight size={18} /></button>
            <AirportField label="To" placeholder="Anywhere" value={draft.destination} onChange={(value) => setDraft({ ...draft, destination: value })}
              onSelect={(airport) => setDraft((d) => ({ ...d, destination: airport.code }))} choices={markets} exclude={[origin]} />
            <DateField value={draft.date} anyTime={anyTime} onChange={(date) => { setAnyTime(false); setDraft({ ...draft, date }); }} international={!!origin && !!destination && !!isInternational(origin, destination)} />
          </div>
          <div className="gw-deck-foot">
            <button type="submit" className="gw-go" disabled={!loaded || busy !== null}>
              {exploring ? <MapIcon size={17} /> : <Search size={17} />}{exploring ? 'Explore fares' : 'Find fares'}
            </button>
            {busy ? <button type="button" className="gw-ghost" disabled={stopping} onClick={() => { setStopping(true); request.current?.abort(); }}>Stop search</button>
              : <button type="button" className="gw-ghost" disabled={!loaded} onClick={() => void getFares('import')}><FileUp size={15} /> Import booking page</button>}
            {!busy && origin && <small className="gw-scan-note">{scanNote}</small>}
          </div>
          {exploring && markets.length > 0 && <div className="gw-regions" role="group" aria-label="Regions to explore">
            <span>Fly to</span>
            {REGIONS.map((region) => {
              const count = markets.filter((code) => code !== origin && (airportRegion(code) ?? 'United States') === region).length;
              if (!count) return null;
              const on = regions.includes(region);
              return <button key={region} type="button" aria-pressed={on} disabled={busy !== null}
                onClick={() => setRegions(on ? regions.filter((r) => r !== region) : [...regions, region])}>{region}<small>{count}</small></button>;
            })}
          </div>}
          {error && <p className="gw-error" role="alert">{error}</p>}
          <PassNotice query={{ origin, destination, date: draft.date }} />
        </form>

        {busy && <ScanBoard origin={busy.origin} log={log} done={busy.done} total={busy.total} stopping={stopping} />}

        {boards.length > 0 && !busy && <nav className="gw-recent" aria-label="Recent fare boards">
          <span>Recent</span>
          {boards.map((item) => <button key={boardKey(item.query)} type="button" aria-pressed={routeKey(item.query) === selected && results?.length === 1}
            onClick={() => { chooseBoard(routeKey(item.query)); setResults([item]); setAnyTime(false); setDraft(item.query); setError(''); }}>
            {routeName(item.query)}<small>{dayLabel(item.query.date)}</small></button>)}
        </nav>}

        <section className="gw-results" ref={resultsRef} aria-labelledby="gw-results-title" aria-busy={busy !== null}>
          <div className="gw-results-head">
            <div>
              <h2 id="gw-results-title">{busy ? 'Scanning from ' + (airportsByCode.get(busy.origin)?.city ?? busy.origin)
                : results && results.length > 1 ? 'Everywhere from ' + (airportsByCode.get(activeOrigin)?.city ?? activeOrigin)
                : board ? (airportsByCode.get(board.query.origin)?.city ?? board.query.origin) + ' to ' + (airportsByCode.get(board.query.destination)?.city ?? board.query.destination)
                : origin ? 'Where ' + (airportsByCode.get(origin)?.city ?? origin) + ' can take you' : 'Explore the map'}</h2>
              {board && !busy && <p>{multiDay ? 'Every date in the pass window' : dayLabel(board.query.date)} · {board.source} · Checked {new Date(board.capturedAt).toLocaleString()}</p>}
            </div>
            {results && results.length > 0 && <div className="gw-tally" role="status">
              <span>Places<b>{mapped.length}</b></span>
              <span>GoWild<b>{goWildCount}</b></span>
              <span>From<b>{Number.isFinite(cheapest) ? money.format(cheapest) : '—'}</b></span>
            </div>}
          </div>
          {totalFares > 0 && <div className="gw-filters" aria-label="Fare filters">
            <label><Switch checked={nonstop} onChange={setNonstop} label="Nonstop only" /> Nonstop</label>
            <label><Switch checked={standard} onChange={setStandard} label="Include standard fares" /> Standard fares</label>
            <label className="gw-budget">$<input type="number" min="0" step="1" placeholder="Max" aria-label="Maximum fare" value={budget} onChange={(e) => setBudget(e.target.value)} /></label>
            <div className="gw-segment" role="group" aria-label="Sort flights">
              <button type="button" aria-pressed={sort === 'price'} onClick={() => setSort('price')}>Cheapest</button>
              <button type="button" aria-pressed={sort === 'schedule'} onClick={() => setSort('schedule')}>Departure</button>
            </div>
          </div>}
          <RouteMap origin={activeOrigin} routes={mapped} selected={active?.key ?? ''} flight={flight} reveal={reveal} onSelect={chooseBoard}
            network={busy ? (busy.total > 1 ? markets.filter((c) => c !== busy.origin) : [busy.destination]) : !mapped.length ? (results?.length ? results.map((r) => r.query.destination) : markets) : []}
            scanning={busy?.destination} checked={log.filter((e) => e.kind !== 'current').map((e) => e.code)} />
          {mapped.length > 1 && <nav className="gw-strip" aria-label="Destinations">
            {mapped.map((route) => <button key={route.key} type="button" aria-pressed={route.key === active?.key} data-standard={route.standard} onClick={() => chooseBoard(route.key)}>
              <b>{route.board.query.destination}</b>
              <span>{airportsByCode.get(route.board.query.destination)?.city ?? ''}</span>
              <strong>{route.label}</strong>
            </button>)}
          </nav>}
          {storageError && <p className="gw-storage" role="status">Saved fare boards could not be loaded. Searches are available for this visit.</p>}
          {visible.length > 0 && board ? <>
            <div className="gw-route-detail">
              <strong>{routeName(board.query)} · {visible.length} {visible.length === 1 ? 'flight' : 'flights'}</strong>
              <span>Times are local to each airport</span>
            </div>
            {board.fares.every((fare) => fare.kind === 'standard') && <p className="gw-no-pass">Frontier’s public results show only standard fares on this route. Member availability can vary.</p>}
            <ul className="gw-fares">{visible.map((fare, index) => {
              const path = fare.path?.length ? fare.path : [board.query.origin, board.query.destination];
              return <li key={fare.id + ':' + index}>
                <button className="gw-fare" type="button" style={{ ['--i' as string]: index }} aria-pressed={fare === flight} onClick={() => setSelectedFare(fare.id)}>
                  <span className="gw-leg">
                    <span className="gw-leg-end"><strong>{fare.departure || '—'}</strong><small>{board.query.origin}{multiDay && fare.date ? ' · ' + shortDay.format(new Date(fare.date + 'T12:00:00Z')).toUpperCase() : ''}</small></span>
                    <span className="gw-leg-path">
                      <span>{fare.duration || ' '}</span>
                      <span className="gw-leg-track">
                        {path.slice(1, -1).map((stop, i) => <i key={stop + i} style={{ left: ((i + 1) / (path.length - 1)) * 100 + '%' }} title={stop} />)}
                        <Plane size={14} style={{ left: fare === flight ? 'calc(100% - 7px)' : '7px' }} />
                      </span>
                      <span>{fare.stops || (path.length > 2 ? path.slice(1, -1).join(' · ') : 'Nonstop')}</span>
                    </span>
                    <span className="gw-leg-end"><strong>{fare.arrival || '—'}{(fare.arrivalOffset ?? 0) > 0 && <sup>+{fare.arrivalOffset}</sup>}</strong><small>{board.query.destination}</small></span>
                  </span>
                  <span className="gw-price">
                    <strong>{farePrice(fare)}</strong>
                    <span className="gw-price-tag" data-kind={fare.kind ?? 'gowild'}>{fare.kind === 'standard' ? 'Standard' : 'GoWild'}</span>
                    {fare.seats != null && <small>{fare.seats} {fare.seats === 1 ? 'seat' : 'seats'} left</small>}
                  </span>
                </button>
              </li>;
            })}</ul>
            <footer className="gw-board-footer">
              <button type="button" className="gw-ghost" onClick={() => void bridge.win.openExternal(bookingUrl(board.query))}><ArrowUpRight size={15} /> Book on Frontier</button>
              <button type="button" className="gw-ghost" disabled={busy !== null} onClick={() => {
                const nextDay = format(addDays(parseISO(board.query.date), 1), 'yyyy-MM-dd');
                setDraft({ origin: board.query.destination, destination: board.query.origin, date: nextDay < localDate(1) ? localDate(1) : nextDay });
                setError('');
                originInput.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
              }}><ArrowLeftRight size={15} /> Plan return</button>
            </footer>
          </> : !busy && <div className="gw-empty">
            <Compass size={24} strokeWidth={1.4} />
            <strong>{!loaded ? 'Loading saved flights' : !results ? (origin ? 'Ready when you are' : 'Pick a departure airport') : onlyStandard && !standard ? 'No GoWild seats in these results' : totalFares ? 'No flights match these filters' : 'No flights were returned'}</strong>
            <p>{!results ? (origin ? `Leave “To” on Anywhere to scan all ${markets.length} Frontier destinations from ${origin}, or pick one route.` : 'Type a city or airport code above. Leave the destination on Anywhere to explore.')
              : onlyStandard && !standard ? 'Turn on Standard fares to see Frontier’s other prices, or try another date.' : totalFares ? 'Try adjusting your filters.' : 'Try a different route or departure date.'}</p>
          </div>}
        </section>
      </div>
    </div>
    <Takeoff run={takeoff} />
  </div>;
}
