// Deep dives below the fold: Money, Players, Growth, Stability, Behavior. Each section reads its own
// slice of stored data, so the landing view stays fast and these load as you scroll to them.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Code2, Copy } from 'lucide-react';
import type {
  Availability, BehaviorResult, Forecast, Pacing, ReleaseWatch, CohortGrid, MetricUnit, PlaceVersion, ProductsResult, RbxGame, RbxGranularity, RbxRange, RbxSeries,
} from '@monolith/shared';
import { RBX_RANGE_MS } from '@monolith/shared';
import { copyText } from '@/app/actions';
import { CohortHeatmap, Funnel, JourneyFlow, Quadrant, Sparkline, TimeChart, Waterfall, type Marker } from './charts';
import { AVAILABILITY_TEXT, fmt, pct, pts } from './format';
import { beforeAfter } from './links';
import { ExperimentsCard, ForecastCard, PacingCard, ReleaseWatchCard } from './Reasoning';
import { rbx, errorText } from './api';
import { useRoblox } from './store';

const H = 3600_000, D = 86_400_000;

/** Fetch once the section scrolls near the viewport; refetch when deps change. */
function useLazy<T>(fn: () => Promise<T>, deps: unknown[]): [React.RefObject<HTMLElement | null>, T | null, string | null] {
  const ref = useRef<HTMLElement>(null);
  const [seen, setSeen] = useState(false);
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { setSeen(true); io.disconnect(); } }, { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  useEffect(() => {
    if (!seen) return;
    let live = true;
    fn().then((d) => { if (live) { setData(d); setErr(null); } }).catch((e) => { if (live) setErr(errorText(e)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seen, ...deps]);
  return [ref, data, err];
}

function windowOf(range: RbxRange) {
  const span = Math.max(RBX_RANGE_MS[range], 7 * D);
  const to = Math.floor(Date.now() / D) * D + D;
  return { from: to - span, to, prevFrom: to - 2 * span, span };
}
const avg = (s?: RbxSeries) => { const v = s?.points.filter((p) => p.v != null).map((p) => p.v!) ?? []; return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const total = (s?: RbxSeries) => { const v = s?.points.filter((p) => p.v != null).map((p) => p.v!) ?? []; return v.length ? v.reduce((a, b) => a + b, 0) : null; };
/** Latest measured value (retention metrics mature late, so the newest buckets are pending). */
const latest = (s?: RbxSeries, n = 7) => { const v = s?.points.filter((p) => p.v != null && p.s !== 'pending').slice(-n).map((p) => p.v!) ?? []; return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };

function Section({ id, kicker, title, note, children, innerRef }: { id: string; kicker: string; title: ReactNode; note?: ReactNode; children: ReactNode; innerRef?: React.Ref<HTMLElement> }) {
  return <section id={'rx-' + id} className="rx-section" ref={innerRef} data-tour={'rx-' + id}>
    <header className="rx-sec-head"><div><span className="rx-kicker">{kicker}</span><h2>{title}</h2></div>{note && <span className="rx-sec-note">{note}</span>}</header>
    {children}
  </section>;
}
function Unavailable({ a, detail }: { a: Availability; detail?: string }) {
  return <div className="rx-unavail" data-a={a}><b>{AVAILABILITY_TEXT[a] || 'No data'}</b>{detail && <span>{detail}</span>}</div>;
}
function Loading({ h = 180 }: { h?: number }) { return <div className="rx-skel" style={{ height: h }} />; }

const PLATFORM_TONE: Record<string, 'primary' | 'secondary' | 'muted'> = { Mobile: 'primary', Phone: 'primary', Desktop: 'secondary', Computer: 'secondary', Console: 'muted', Tablet: 'muted' };

// ── Money ────────────────────────────────────────────────────────────────────
export function MoneySection({ game, range, pacing, forecast }: { game: RbxGame; range: RbxRange; pacing?: Pacing[]; forecast?: Forecast | null }) {
  const w = windowOf(range);
  const [ref, data] = useLazy(async () => {
    const metrics = ['DailyRevenue', 'DailyActiveUsers', 'PayingUsersCVR', 'AverageRevenuePerPayingUser'];
    const [cur, prev, live, products] = await Promise.all([
      rbx.series(game.id, { metrics, granularity: 'day', from: w.from, to: w.to }),
      rbx.series(game.id, { metrics, granularity: 'day', from: w.prevFrom, to: w.from }),
      rbx.series(game.id, { metrics: ['ItemMonetizationRevenue'], granularity: 'hour', from: Math.floor(Date.now() / H) * H - 48 * H, to: Math.floor(Date.now() / H) * H + H }),
      rbx.products(game.id, range),
    ]);
    return { cur, prev, live, products };
  }, [game.id, range]);

  const decomp = useMemo(() => {
    if (!data) return null;
    const by = (r: typeof data.cur, m: string) => r.series.find((s) => s.metric === m);
    const r0 = total(by(data.prev, 'DailyRevenue')), r1 = total(by(data.cur, 'DailyRevenue'));
    const f0 = [avg(by(data.prev, 'DailyActiveUsers')), avg(by(data.prev, 'PayingUsersCVR')), avg(by(data.prev, 'AverageRevenuePerPayingUser'))];
    const f1 = [avg(by(data.cur, 'DailyActiveUsers')), avg(by(data.cur, 'PayingUsersCVR')), avg(by(data.cur, 'AverageRevenuePerPayingUser'))];
    if (r0 == null || r1 == null || f0.some((x) => !x) || f1.some((x) => !x) || r0 === r1) return null;
    // Log (LMDI) decomposition: each factor's share of the change is proportional to the log of its ratio.
    const logs = f1.map((v, i) => Math.log(v! / f0[i]!));
    const sumLog = logs.reduce((a, b) => a + b, 0) || 1;
    const delta = r1 - r0;
    const parts = logs.map((l) => (delta * l) / sumLog);
    const names = ['More players', 'Conversion', 'Spend per payer'];
    const notes = [pct(f1[0]! / f0[0]! - 1), pts(f1[1]!, f0[1]!, 'ratio'), pct(f1[2]! / f0[2]! - 1)];
    const lead = parts.map((p, i) => [Math.abs(p), i] as const).sort((a, b) => b[0] - a[0])[0]![1];
    const reason = delta > 0
      ? ['mostly because more people played', 'mostly because more players bought something', 'mostly because buyers spent more each']
      : ['mostly because fewer people played', 'mostly because fewer players bought something', 'mostly because buyers spent less each'];
    return { r0, r1, parts, names, notes, sentence: `Revenue ${pct(r1 / r0 - 1)}, ${reason[lead]}.` };
  }, [data]);

  const live = data?.live.series[0];
  const liveTotal = live ? live.points.filter((p) => p.t >= Date.now() - 24 * H).reduce((a, p) => a + (p.v ?? 0), 0) : null;
  const lastHour = live?.points.filter((p) => p.v != null).at(-1);

  return <Section id="money" kicker="Money" title={decomp?.sentence ?? 'Where your Robux come from'} innerRef={ref}
    note="Previous period of the same length, same weekdays">
    {(pacing?.length || forecast) && <div className="rx-liverow">{pacing?.map((p) => <PacingCard key={p.metric} p={p} />)}{forecast && <ForecastCard f={forecast} />}</div>}
    <div className="rx-grid rx-grid-money">
      <div className="rx-card rx-card-wide">
        <div className="rx-card-h"><b>Why revenue changed</b><small>Revenue = players × conversion × spend per payer</small></div>
        {!data ? <Loading /> : decomp ? <Waterfall unit="robux" start={{ label: 'Before', value: decomp.r0 }} end={{ label: 'Now', value: decomp.r1 }}
          steps={decomp.parts.map((v, i) => ({ label: decomp.names[i]!, value: v, note: decomp.notes[i] }))} /> : <Unavailable a="not_eligible" detail="Not enough paying players in both periods to split the change." />}
      </div>
      <div className="rx-card" data-tour="rx-live">
        <div className="rx-card-h"><b>Robux spent, last 48 h</b><small><i className="rx-live-dot" /> {lastHour ? 'last reported hour ' + fmt(lastHour.v, 'robux') : 'hourly'}</small></div>
        {!data ? <Loading h={150} /> : live && live.availability === 'ok'
          ? <><TimeChart height={150} granularity="hour" series={[{ id: 'imr', label: 'Robux spent', points: live.points, unit: 'robux', area: true }]} />
            <p className="rx-foot">{fmt(liveTotal, 'robux')} in the last 24 hours. Roblox reports this hourly, usually 1–3 hours behind.</p></>
          : <Unavailable a={live?.availability ?? 'error'} detail={live?.detail} />}
      </div>
    </div>
    <Products data={data?.products ?? null} />
    <ExperimentsCard game={game} />
  </Section>;
}

function Products({ data }: { data: ProductsResult | null }) {
  const [sort, setSort] = useState<'revenue' | 'change'>('revenue');
  if (!data) return <Loading h={220} />;
  if (data.availability !== 'ok') return <Unavailable a={data.availability} detail={data.detail} />;
  const rows = [...data.products].sort((a, b) => sort === 'revenue' ? (b.revenue ?? 0) - (a.revenue ?? 0)
    : ((b.revenue ?? 0) / (b.previousRevenue || 1)) - ((a.revenue ?? 0) / (a.previousRevenue || 1)));
  const top = data.products[0];
  const concentrated = top && (top.share ?? 0) > 0.6;
  return <div className="rx-card rx-products" data-tour="rx-products">
    <div className="rx-card-h"><b>Products</b>
      <div className="rx-seg-ctl" role="group" aria-label="Sort products">
        <button type="button" aria-pressed={sort === 'revenue'} onClick={() => setSort('revenue')}>Top earners</button>
        <button type="button" aria-pressed={sort === 'change'} onClick={() => setSort('change')}>Fastest growing</button>
      </div>
    </div>
    {concentrated && <p className="rx-warnline">{top.name} makes {Math.round((top.share ?? 0) * 100)}% of item revenue. One change to it moves everything.</p>}
    <table className="rx-table">
      <thead><tr><th>Product</th><th>Price</th><th>Share</th><th className="num">Revenue</th><th className="num">Change</th><th>Trend</th></tr></thead>
      <tbody>{rows.map((p) => {
        const isNew = !p.previousRevenue && (p.revenue ?? 0) > 0;
        const change = p.previousRevenue ? (p.revenue ?? 0) / p.previousRevenue - 1 : null;
        return <tr key={p.key}>
          <td><span className="rx-prod"><i data-kind={p.kind} />{p.name}<small>{({ gamePass: 'Pass', developerProduct: 'Product', subscription: 'Subscription', privateServer: 'Server', other: '' })[p.kind]}</small></span></td>
          <td className="mono">{p.priceRobux != null ? 'R$ ' + p.priceRobux : '—'}</td>
          <td><span className="rx-share"><b style={{ width: Math.round((p.share ?? 0) * 100) + '%' }} /></span><small className="mono">{Math.round((p.share ?? 0) * 100)}%</small></td>
          <td className="num mono">{fmt(p.revenue, 'robux')}</td>
          <td className="num mono" data-mood={isNew ? 'new' : change == null ? undefined : change > 0.05 ? 'good' : change < -0.05 ? 'bad' : undefined}>{isNew ? 'New' : pct(change)}</td>
          <td><Sparkline points={p.points} height={24} width={110} /></td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

// ── Players ──────────────────────────────────────────────────────────────────
export function PlayersSection({ game, range, markers }: { game: RbxGame; range: RbxRange; markers: Marker[] }) {
  const w = windowOf(range === '24h' || range === '7d' ? '28d' : range);
  const [grain, setGrain] = useState<'day' | 'week'>('day');
  const [ref, data] = useLazy(async () => {
    const [ret, byPlat, eng] = await Promise.all([
      rbx.series(game.id, { metrics: ['ForwardD1Retention', 'ForwardD7Retention', 'ForwardD30Retention', 'DauMauStickiness'], granularity: 'day', from: w.from - 30 * D, to: w.to }),
      rbx.series(game.id, { metrics: ['ForwardD1Retention'], granularity: 'day', from: w.from, to: w.to, breakdown: 'Platform' }),
      rbx.series(game.id, { metrics: ['AveragePlayTimeMinutesPerDAU', 'AverageSessionLengthMinutes'], granularity: 'day', from: w.from, to: w.to }),
    ]);
    return { ret, byPlat, eng };
  }, [game.id, range]);
  const [cref, cohorts] = useLazy<CohortGrid>(() => rbx.cohorts(game.id, grain), [game.id, grain]);

  const by = (m: string) => data?.ret.series.find((s) => s.metric === m);
  const curve = [['Day 1', by('ForwardD1Retention')], ['Day 7', by('ForwardD7Retention')], ['Day 30', by('ForwardD30Retention')]] as const;
  const plats = data?.byPlat.series.filter((s) => s.availability === 'ok') ?? [];
  const worst = plats.map((s) => ({ s, v: latest(s, 5) })).filter((x) => x.v != null).sort((a, b) => a.v! - b.v!)[0];
  const best = plats.map((s) => ({ s, v: latest(s, 5) })).filter((x) => x.v != null).sort((a, b) => b.v! - a.v!)[0];

  return <Section id="players" kicker="Players" innerRef={ref}
    title={worst && best && best.v! - worst.v! > 0.04 ? `${worst.s.dims.Platform} players come back least: ${fmt(worst.v, 'ratio')} vs ${fmt(best.v, 'ratio')} on ${best.s.dims.Platform}` : 'Who comes back, and for how long'}
    note="Retention matures over time: recent days fill in as Roblox reports them">
    <div className="rx-grid">
      <div className="rx-card">
        <div className="rx-card-h"><b>Retention</b><small>last 7 reported days</small></div>
        <div className="rx-curve">
          {curve.map(([label, s], i) => {
            const v = latest(s);
            return <div key={label} style={{ ['--h' as string]: v == null ? 0 : Math.min(1, v / 0.35), ['--i' as string]: i }}>
              <b>{fmt(v, 'ratio')}</b><i /><span>{label}</span>
            </div>;
          })}
          <div className="rx-curve-stick"><span>Stickiness</span><b>{fmt(latest(by('DauMauStickiness')), 'ratio')}</b><small>of monthly players play on a given day</small></div>
        </div>
      </div>
      <div className="rx-card rx-card-wide">
        <div className="rx-card-h"><b>Day-1 retention by platform</b><small>new players who came back the next day</small></div>
        {!data ? <Loading /> : plats.length ? <TimeChart height={200} granularity="day" markers={markers}
          series={plats.map((s) => ({ id: s.dims.Platform ?? 'x', label: s.dims.Platform ?? '—', points: s.points, unit: 'ratio' as MetricUnit, tone: s === worst?.s && worst.v! < (best?.v ?? 0) - 0.04 ? 'bad' as const : PLATFORM_TONE[s.dims.Platform ?? ''] ?? 'muted' }))} />
          : <Unavailable a={data.byPlat.series[0]?.availability ?? 'error'} detail={data.byPlat.series[0]?.detail} />}
      </div>
    </div>
    <div className="rx-card" ref={cref as React.Ref<HTMLDivElement>} data-tour="rx-cohorts">
      <div className="rx-card-h"><b>Cohorts</b><small>each row is the players who started that {grain}; cells show who was still playing. Red cells are below the column’s average.</small>
        <div className="rx-seg-ctl" role="group" aria-label="Cohort size">
          <button type="button" aria-pressed={grain === 'day'} onClick={() => setGrain('day')}>Daily</button>
          <button type="button" aria-pressed={grain === 'week'} onClick={() => setGrain('week')}>Weekly</button>
        </div>
      </div>
      {!cohorts ? <Loading h={300} /> : cohorts.availability === 'ok' ? <CohortHeatmap granularity={cohorts.granularity}
        rows={[...cohorts.rows].sort((a, b) => b.cohort - a.cohort).slice(0, cohorts.granularity === 'day' ? 14 : 10).map((r) => ({ ...r, values: r.values.slice(0, cohorts.granularity === 'day' ? 15 : 11) }))} /> : <Unavailable a={cohorts.availability} />}
    </div>
    {data && <div className="rx-pair">
      {data.eng.series.map((s) => <div key={s.metric} className="rx-card rx-mini">
        <div className="rx-card-h"><b>{s.metric === 'AverageSessionLengthMinutes' ? 'Session length' : 'Playtime per player'}</b><small>{fmt(avg(s), 'minutes')} average</small></div>
        <TimeChart height={110} granularity="day" series={[{ id: s.metric, label: 'Minutes', points: s.points, unit: 'minutes', area: true }]} markers={markers} />
      </div>)}
    </div>}
  </Section>;
}

// ── Growth ───────────────────────────────────────────────────────────────────
/** Source name, whichever acquisition dimension the series carries. */
const src = (s: RbxSeries) => s.dims.FirstPlayAcquisitionSource ?? s.dims.AcquisitionSource ?? 'Other';
export function GrowthSection({ game, range }: { game: RbxGame; range: RbxRange }) {
  const w = windowOf(range === '24h' ? '7d' : range);
  const [ref, data] = useLazy(async () => {
    const [disc, prev, src, d1, ads] = await Promise.all([
      rbx.series(game.id, { metrics: ['UniqueUsersWithImpressions', 'ImpressionCVR', 'ClickCVR'], granularity: 'day', from: w.from, to: w.to }),
      rbx.series(game.id, { metrics: ['UniqueUsersWithImpressions', 'ImpressionCVR', 'ClickCVR'], granularity: 'day', from: w.prevFrom, to: w.from }),
      rbx.series(game.id, { metrics: ['DailyActiveUsers'], granularity: 'day', from: w.from, to: w.to, breakdown: 'FirstPlayAcquisitionSource', filter: { IsNewUser: 'true' } }),
      rbx.series(game.id, { metrics: ['ForwardD1Retention'], granularity: 'day', from: w.from - 14 * D, to: w.to, breakdown: 'FirstPlayAcquisitionSource' }),
      rbx.series(game.id, { metrics: ['SponsoredAdsSpendUsd'], granularity: 'day', from: w.from, to: w.to }),
    ]);
    return { disc, prev, src, d1, ads };
  }, [game.id, range]);

  const stages = useMemo(() => {
    if (!data) return null;
    const f = (r: typeof data.disc, m: string) => r.series.find((s) => s.metric === m);
    const imp = avg(f(data.disc, 'UniqueUsersWithImpressions')), ictr = avg(f(data.disc, 'ImpressionCVR')), c2p = avg(f(data.disc, 'ClickCVR'));
    const pimp = avg(f(data.prev, 'UniqueUsersWithImpressions')), pictr = avg(f(data.prev, 'ImpressionCVR')), pc2p = avg(f(data.prev, 'ClickCVR'));
    if (imp == null || ictr == null || c2p == null) return null;
    const rows = [
      { label: 'Saw your game', value: imp, rate: null as number | null, change: pimp ? imp / pimp - 1 : null },
      { label: 'Clicked', value: imp * ictr, rate: ictr, change: pictr ? ictr / pictr - 1 : null },
      { label: 'Started playing', value: imp * ictr * c2p, rate: c2p, change: pc2p ? c2p / pc2p - 1 : null },
    ];
    const weakest = rows.slice(1).sort((a, b) => (a.change ?? 0) - (b.change ?? 0))[0]!;
    return { rows, weakest };
  }, [data]);

  const quad = useMemo(() => {
    if (!data) return null;
    const newBy = new Map(data.src.series.filter((s) => s.availability === 'ok').map((s) => [src(s), total(s) ?? 0]));
    const all = [...newBy.values()].reduce((a, b) => a + b, 0) || 1;
    const pts2 = data.d1.series.flatMap((s) => {
      const name = src(s);
      const ret = latest(s, 10), n = newBy.get(name) ?? 0;
      return ret == null || !n ? [] : [{ id: name, label: name, x: n / all, y: ret, size: n }];
    });
    if (!pts2.length) return null;
    const mid = pts2.reduce((a, p) => a + p.y * p.size, 0) / pts2.reduce((a, p) => a + p.size, 0);
    return { points: pts2.map((p) => ({ ...p, flag: p.y < mid * 0.6 && p.x > 0.1 ? 'bad' as const : p.y > mid * 1.25 ? 'good' as const : undefined })), mid };
  }, [data]);

  const spend = total(data?.ads.series[0]);
  const isAds = (s: RbxSeries) => /sponsor|ads?/i.test(src(s));
  const adNew = data?.src.series.find(isAds);
  const adRet = data?.d1.series.find(isAds);
  const retained = adNew && adRet ? (total(adNew) ?? 0) * (latest(adRet, 10) ?? 0) : null;

  return <Section id="growth" kicker="Growth" innerRef={ref}
    title={stages ? (stages.weakest.change != null && stages.weakest.change < -0.03 ? `${stages.weakest.label === 'Clicked' ? 'Fewer people click' : 'Fewer clicks turn into play'} than before (${pct(stages.weakest.change)})` : 'How players find you') : 'How players find you'}>
    <div className="rx-grid">
      <div className="rx-card">
        <div className="rx-card-h"><b>Discovery</b><small>daily average</small></div>
        {!stages ? <Loading h={200} /> : <ol className="rx-disc">
          {stages.rows.map((r, i) => <li key={r.label} data-weak={r === stages.weakest && (r.change ?? 0) < -0.03 || undefined} style={{ ['--w' as string]: Math.max(0.06, Math.pow(r.value / stages.rows[0]!.value, 0.35)), ['--i' as string]: i }}>
            <span>{r.label}</span><i /><b>{fmt(r.value, 'users')}</b>
            {r.rate != null && <small>{fmt(r.rate, 'ratio')} <em data-mood={r.change == null ? undefined : r.change > 0.02 ? 'good' : r.change < -0.02 ? 'bad' : undefined}>{pct(r.change)}</em></small>}
          </li>)}
        </ol>}
      </div>
      <div className="rx-card rx-card-wide" data-tour="rx-quadrant">
        <div className="rx-card-h"><b>Where good players come from</b><small>share of new players vs. how many come back the next day</small></div>
        {!data ? <Loading h={260} /> : quad ? <Quadrant points={quad.points} xLabel="Share of new players" yLabel="Day-1 retention" xUnit="ratio" yUnit="ratio" xMid={0.2} yMid={quad.mid}
          labels={['Small but loyal', 'Your best sources', 'Small and leaky', 'Big but leaky']} /> : <Unavailable a="not_eligible" detail="Roblox hasn’t reported retention by source for your game yet." />}
        {spend != null && spend > 0 && <p className="rx-foot">Ads: {fmt(spend, 'usd')} spent · ~{fmt(retained, 'users')} players came back · <b>{retained ? fmt(spend / retained, 'usd') : '—'} per returning player</b></p>}
      </div>
    </div>
  </Section>;
}

// ── Stability ────────────────────────────────────────────────────────────────
export function StabilitySection({ game, versions, markers, watch }: { game: RbxGame; versions: PlaceVersion[]; markers: Marker[]; watch?: ReleaseWatch | null }) {
  const to = Math.floor(Date.now() / H) * H + H, from = to - 21 * D;
  const [metric, setMetric] = useState<'ClientCrashRate15m' | 'ClientFpsP10'>('ClientCrashRate15m');
  const [ref, data] = useLazy(async () => {
    const [plat, overall] = await Promise.all([
      rbx.series(game.id, { metrics: [metric], granularity: 'day', from, to, breakdown: 'Platform' }),
      rbx.series(game.id, { metrics: ['ClientCrashRate15m', 'ClientFpsP10', 'ForwardD1Retention', 'AverageSessionLengthMinutes'], granularity: 'day', from: from - 14 * D, to }),
    ]);
    return { plat, overall };
  }, [game.id, metric]);
  const recent = [...versions].sort((a, b) => b.createdAt - a.createdAt).slice(0, 6);
  const cols: { m: string; label: string; unit: MetricUnit; good: 'up' | 'down' }[] = [
    { m: 'ClientCrashRate15m', label: 'Crash rate', unit: 'ratio', good: 'down' }, { m: 'ClientFpsP10', label: 'FPS (worst 10%)', unit: 'fps', good: 'up' },
    { m: 'AverageSessionLengthMinutes', label: 'Session', unit: 'minutes', good: 'up' }, { m: 'ForwardD1Retention', label: 'D1', unit: 'ratio', good: 'up' },
  ];
  const unit: MetricUnit = metric === 'ClientFpsP10' ? 'fps' : 'ratio';
  return <Section id="stability" kicker="Stability" title="How each release ran" innerRef={ref} note="Before/after compares 3 days on each side of a release, skipping release day">
    {watch && <div className="rx-liverow"><ReleaseWatchCard w={watch} /></div>}
    <div className="rx-card">
      <div className="rx-card-h"><b>{metric === 'ClientFpsP10' ? 'Frame rate for the slowest 10%' : 'Crashes in the first 15 minutes'}, by platform</b>
        <div className="rx-seg-ctl" role="group" aria-label="Metric">
          <button type="button" aria-pressed={metric === 'ClientCrashRate15m'} onClick={() => setMetric('ClientCrashRate15m')}>Crashes</button>
          <button type="button" aria-pressed={metric === 'ClientFpsP10'} onClick={() => setMetric('ClientFpsP10')}>FPS</button>
        </div>
      </div>
      {!data ? <Loading /> : <TimeChart height={200} granularity="day" markers={markers} zero={metric !== 'ClientFpsP10'}
        series={data.plat.series.filter((s) => s.availability === 'ok').map((s) => ({ id: s.dims.Platform ?? '', label: s.dims.Platform ?? '', points: s.points, unit, tone: PLATFORM_TONE[s.dims.Platform ?? ''] ?? 'muted' }))} />}
    </div>
    <div className="rx-card" data-tour="rx-releases">
      <div className="rx-card-h"><b>Release report card</b><small>{recent.length ? 'change after each version' : 'no place versions in this period'}</small></div>
      {!data ? <Loading h={200} /> : <table className="rx-table rx-versions">
        <thead><tr><th>Version</th><th>Shipped</th>{cols.map((c) => <th key={c.m} className="num">{c.label}</th>)}</tr></thead>
        <tbody>{recent.map((v) => <tr key={v.versionNumber}>
          <td><b className="mono">v{v.versionNumber}</b>{v.note && <small>{v.note}</small>}</td>
          <td className="mono">{new Date(v.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</td>
          {cols.map((c) => {
            const s = data.overall.series.find((x) => x.metric === c.m);
            const r = s ? beforeAfter(s.points, v.createdAt) : null;
            const ch = r?.change ?? null;
            const sig = ch != null && Math.abs(ch) > (c.m === 'ClientCrashRate15m' ? 0.25 : 0.06);
            const good = ch != null && (c.good === 'up' ? ch > 0 : ch < 0);
            return <td key={c.m} className="num mono" data-mood={!r?.complete ? 'pending' : sig ? (good ? 'good' : 'bad') : undefined}
              title={r?.complete ? `${fmt(r.before, c.unit)} → ${fmt(r.after, c.unit)}` : `Waiting for ${3 - (r?.n ?? 0)} more day(s) of data`}>
              {!r?.complete ? 'pending' : c.unit === 'ratio' ? pts(r.after, r.before, 'ratio') : pct(ch)}
            </td>;
          })}
        </tr>)}</tbody>
      </table>}
    </div>
  </Section>;
}

// ── Behavior ─────────────────────────────────────────────────────────────────
const SNIPPET = `local AnalyticsService = game:GetService("AnalyticsService")

-- Onboarding funnel: call once per step, in order
AnalyticsService:LogOnboardingFunnelStepEvent(player, 1, "Spawned")
AnalyticsService:LogOnboardingFunnelStepEvent(player, 2, "Finished tutorial")

-- Custom events (count, sum, average per player)
AnalyticsService:LogCustomEvent(player, "RebirthCompleted", 1)

-- Economy: where currency comes from and where it goes
AnalyticsService:LogEconomyEvent(player, Enum.AnalyticsEconomyFlowType.Source,
  "Coins", 50, balance, Enum.AnalyticsEconomyTransactionType.Gameplay.Name)`;

const funnelLabel = (n: string) => n === 'FUNNEL_TYPE_ONBOARDING' ? 'Onboarding' : n.replace(/([a-z])([A-Z])/g, '$1 $2');

export function BehaviorSection({ game, range }: { game: RbxGame; range: RbxRange }) {
  const [ref, data, err] = useLazy<BehaviorResult>(() => rbx.behavior(game.id, range), [game.id, range]);
  const [fi, setFi] = useState(0);
  const [ji, setJi] = useState(0);
  const funnels = data?.funnels.filter((f) => f.availability === 'ok' && f.steps.length) ?? [];
  const journeys = data?.journeys?.filter((j) => j.nodes.length) ?? [];
  const none = data && !funnels.length && !journeys.length && data.availability.customEvents !== 'ok' && data.availability.economy !== 'ok';
  const funnel = funnels[Math.min(fi, funnels.length - 1)];
  const journey = journeys[Math.min(ji, journeys.length - 1)];
  const jWorst = journey?.nodes.reduce<(typeof journey.nodes)[number] | null>((b, n) => (n.dropOff > (b?.dropOff ?? 0) ? n : b), null);
  const sources = data?.economy.filter((e) => e.flow === 'source') ?? [];
  const sinks = data?.economy.filter((e) => e.flow === 'sink') ?? [];
  const inflow = sources.reduce((a, e) => a + (e.amount ?? 0), 0), outflow = sinks.reduce((a, e) => a + (e.amount ?? 0), 0);
  const maxFlow = Math.max(1, ...(data?.economy.map((e) => e.amount ?? 0) ?? [1]));
  return <Section id="behavior" kicker="Behavior" innerRef={ref} title={journey && jWorst && jWorst.dropOff > 0 ? `In ${funnelLabel(journey.name)}, the most players stop at “${jWorst.name}”` : funnels.length ? 'What players actually do' : 'What players do in your game'}
    note="From your game’s AnalyticsService events · latest 7 days">
    {err && <Unavailable a="error" detail={err} />}
    {!data && !err ? <Loading h={240} /> : none ? <div className="rx-card rx-instrument">
      <div><Code2 size={20} strokeWidth={1.5} /><b>Add a few lines to see funnels, journeys, events and your economy</b>
        <p>Roblox only knows what happens inside your game if you tell it. Monolith picks these up automatically within a day, with no extra setup here.</p></div>
      <pre><button type="button" className="rx-copy" onClick={() => void copyText(SNIPPET, 'Copied Luau')}><Copy size={13} /> Copy</button><code>{SNIPPET}</code></pre>
    </div> : data && <>
      {journey && <div className="rx-card" data-tour="rx-journey">
        <div className="rx-card-h"><b>Journeys</b><small>{journey.users != null ? `${fmt(journey.users, 'users')} players started “${funnelLabel(journey.name)}”` : ''}</small>
          {journeys.length > 1 && <div className="rx-seg-ctl" role="group" aria-label="Journey">{journeys.map((j, i) => <button key={j.name} type="button" aria-pressed={j === journey} onClick={() => setJi(i)}>{funnelLabel(j.name)}</button>)}</div>}
        </div>
        <JourneyFlow nodes={journey.nodes} transitions={journey.transitions} />
        {jWorst && jWorst.dropOff > 0 && <p className="rx-foot"><b>{fmt(jWorst.dropOff, 'users')} players ({Math.round((jWorst.dropRate ?? 0) * 100)}%) stop at {jWorst.name}</b>, the most of any step in this journey.</p>}
      </div>}
      <div className="rx-grid">
        {funnel && <div className="rx-card rx-card-wide" data-tour="rx-funnel">
          <div className="rx-card-h"><b>{funnelLabel(funnel.name)} funnel</b><small>{fmt(funnel.steps[0]?.users ?? null, 'users')} players started</small>
            {funnels.length > 1 && <div className="rx-seg-ctl rx-seg-wrap" role="group" aria-label="Funnel">{funnels.map((f, i) => <button key={f.name} type="button" aria-pressed={f === funnel} onClick={() => setFi(i)}>{funnelLabel(f.name)}</button>)}</div>}
          </div>
          <Funnel steps={funnel.steps} />
        </div>}
        {sources.length > 0 && <div className="rx-card">
          <div className="rx-card-h"><b>Economy</b><small>{outflow ? (inflow / outflow).toFixed(2) + ' earned per 1 spent' : ''}</small></div>
          {inflow > outflow * 1.15 && <p className="rx-warnline">Players earn {pct(inflow / outflow - 1)} more than they spend. Balances will inflate and prices will feel cheap.</p>}
          <div className="rx-flow">
            {[...sources.map((e) => ({ ...e, side: 'in' })), ...sinks.map((e) => ({ ...e, side: 'out' }))].map((e) => <div key={e.flow + e.sku} data-side={e.side}>
              <span>{e.sku}</span><i><b style={{ width: Math.round(((e.amount ?? 0) / maxFlow) * 100) + '%' }} /></i><em>{fmt(e.amount, 'count')}</em>
            </div>)}
          </div>
        </div>}
      </div>
      {data.customEvents.length > 0 && <div className="rx-card">
        <div className="rx-card-h"><b>Custom events</b></div>
        <div className="rx-events">{data.customEvents.map((e) => <div key={e.name}>
          <span className="mono">{e.name}</span><b>{fmt(e.count, 'count')}</b><small>{fmt(e.users, 'users')} players · {e.count && e.users ? (e.count / e.users).toFixed(1) : '—'} each</small>
          <Sparkline points={e.points} height={26} />
        </div>)}</div>
      </div>}
    </>}
  </Section>;
}

export type { RbxGranularity };
