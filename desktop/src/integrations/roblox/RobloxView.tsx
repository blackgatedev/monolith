// Roblox analytics: one calm surface that answers "how is my game doing, what needs me, where's the upside".
// Top to bottom: pulse (health + headline + vitals + the selected metric over time with releases),
// attention (ranked insights + wins), then deep dives that load as you scroll.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronDown, Clapperboard, Gamepad2, Plus, RefreshCw, Settings2, Sparkles } from 'lucide-react';
import type { Kpi, RbxGame, RbxOverview, RbxPoint, RbxRange } from '@monolith/shared';
import { RBX_RANGE_MS } from '@monolith/shared';
import { useActiveWorkspaceId, useSession } from '@/store';
import { Menu, Popover } from '@/ui/Popover';
import { toast } from '@/ui/Toast';
import { Attention, TopPriority, WhatsWorking } from './Attention';
import { HealthOrb, Sparkline, TimeChart, type ChartSeries, type Marker } from './charts';
import { Connect } from './Connect';
import { AVAILABILITY_TEXT, ago, day, fmt, hour, mood, pct, until } from './format';
import { beforeAfter, githubMarkers, versionMarkers } from './links';
import { BehaviorSection, GrowthSection, MoneySection, PlayersSection, StabilitySection } from './Sections';
import { AdsSection } from './Ads';
import { ProfitSection } from './Profit';
import { GameSettings } from './Settings';
import { Showcase } from './Showcase';
import { StudField } from './StudField';
import { isDemo, rbx, useDemoBackend } from './api';
import { loadGames, loadOverview, resetForWorkspace, selectGame, setRange, useRoblox } from './store';
import './roblox.css';

const EASE = [0.22, 1, 0.36, 1] as const;
const RANGES: { id: RbxRange; label: string }[] = [{ id: '24h', label: '24h' }, { id: '7d', label: '7 days' }, { id: '28d', label: '28 days' }, { id: '90d', label: '90 days' }, { id: '365d', label: 'Year' }];
const SECTIONS = [['money', 'Money'], ['players', 'Players'], ['growth', 'Growth'], ['ads', 'Ads'], ['profit', 'Profit'], ['stability', 'Stability'], ['behavior', 'Behavior']] as const;

export default function RobloxView({ insight }: { insight?: string }) {
  const session = useSession();
  const cloud = session?.mode === 'cloud';
  const { loaded, games, gameId, error, showcase } = useRoblox();
  const [demo, setDemo] = useState(isDemo());
  const [adding, setAdding] = useState(false);

  useEffect(() => { if (insight) useRoblox.setState({ focusInsight: insight }); }, [insight]);
  const workspace = useActiveWorkspaceId();
  useEffect(() => { resetForWorkspace(); if (cloud || demo) void loadGames(); }, [cloud, demo, workspace]);

  const game = games.find((g) => g.id === gameId) ?? null;
  const startDemo = async () => { await useDemoBackend(); setDemo(true); };

  let body: React.ReactNode;
  if (!cloud && !demo) body = <Connect offline onDemo={() => void startDemo()} />;
  else if (!loaded) body = <div className="rx-boot"><span className="rx-boot-dot" /></div>;
  else if (error && !games.length) body = <Connect error={error} onDemo={() => void startDemo()} />;
  else if (!game || adding) body = <Connect onDemo={demo ? undefined : () => void startDemo()} onCancel={game ? () => setAdding(false) : undefined} onConnected={() => setAdding(false)} />;
  else body = <Dashboard game={game} onAdd={() => setAdding(true)} />;

  return <div className="rx-surface">
    <div className="rx-bg" aria-hidden="true"><StudField live={!!game && !showcase} /><div className="rx-bg-shade" /></div>
    <div className="scroll rx-scroll">{body}</div>
    <AnimatePresence>{showcase && <Showcase key="showcase" gameId={showcase} />}</AnimatePresence>
  </div>;
}

function Dashboard({ game, onAdd }: { game: RbxGame; onAdd: () => void }) {
  const { overview, range, loadingOverview, focusInsight, games } = useRoblox();
  const [metric, setMetric] = useState('DailyRevenue');
  const [gh, setGh] = useState<Marker[]>([]);
  const [settings, setSettings] = useState(false);
  useEffect(() => { let live = true; void githubMarkers(game.githubRepo).then((m) => { if (live) setGh(m); }); return () => { live = false; }; }, [game.githubRepo]);
  const ov = overview?.game.id === game.id ? overview : null;
  const markers = useMemo(() => [...versionMarkers(ov?.versions ?? []), ...gh], [ov?.versions, gh]);
  const onFocused = useCallback(() => useRoblox.setState({ focusInsight: null }), []);
  const syncing = game.sync.status === 'backfilling' || game.sync.status === 'syncing';
  const top = ov?.attention.find((i) => i.status === 'open' || (i.status === 'snoozed' && (i.snoozedUntil ?? 0) < Date.now())) ?? null;

  return <div className="rx rx-dash">
    <TopBar game={game} ov={ov} games={games} onAdd={onAdd} onSettings={() => setSettings(true)} />
    {game.sync.status === 'key_invalid' && <div className="rx-banner" data-kind="bad">Roblox stopped accepting this game’s API key. {game.canManage ? <button type="button" onClick={() => setSettings(true)}>Update the key</button> : 'Ask the person who connected it to update the key.'}</div>}
    {game.sync.status === 'backfilling' && <div className="rx-banner"><span className="rx-boot-dot" /> Importing your history from Roblox · {Math.round((game.sync.progress ?? 0) * 100)}%. Charts fill in as it arrives.</div>}
    <Hero game={game} ov={ov} />
    {!ov ? <div className="rx-skel rx-skel-hero" /> : <>
      {top && <TopPriority game={game} insight={top} focus={focusInsight === top.id} />}
      <WhatsWorking wins={ov.wins} items={ov.attention} />
      <Vitals kpis={ov.kpis} selected={metric} onSelect={setMetric} />
      <Pulse game={game} ov={ov} metric={metric} range={range} markers={markers} />
      <Attention game={game} items={ov.attention} wins={ov.wins} focus={focusInsight} onFocused={onFocused} skip={top?.id} />
      <SectionNav />
      <MoneySection game={game} range={range} pacing={ov.pacing} forecast={ov.forecast} />
      <PlayersSection game={game} range={range} markers={markers} />
      <GrowthSection game={game} range={range} />
      <AdsSection game={game} range={range} />
      <ProfitSection game={game} range={range} />
      <StabilitySection game={game} versions={ov.versions} markers={markers} watch={ov.releaseWatch} />
      <BehaviorSection game={game} range={range} />
      <footer className="rx-foot-note">
        <span>Data from Roblox’s Open Cloud Analytics API{syncing ? ' · syncing now' : game.sync.lastSyncAt ? ` · synced ${ago(game.sync.lastSyncAt)}` : ''}{game.sync.nextSyncAt ? ` · next ${until(game.sync.nextSyncAt)}` : ''}.</span>
        <span>“—” means Roblox hasn’t reported a value; it never means zero.</span>
      </footer>
    </>}
    {loadingOverview && ov && <div className="rx-refreshing" aria-live="polite">Updating…</div>}
    <GameSettings open={settings} game={game} onClose={() => setSettings(false)} />
  </div>;
}

function TopBar({ game, ov, games, onAdd, onSettings }: { game: RbxGame; ov: RbxOverview | null; games: RbxGame[]; onAdd: () => void; onSettings: () => void }) {
  const { range } = useRoblox();
  const menuRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const fresh = ov?.freshness;
  const bad = game.sync.status === 'error' || game.sync.status === 'key_invalid';
  return <div className="rx-topbar">
    <button ref={menuRef} type="button" className="rx-game" onClick={() => setMenu(true)} aria-haspopup="menu">
      <span className="rx-game-icon">{game.iconUrl ? <img src={game.iconUrl} alt="" /> : <Gamepad2 size={15} />}</span>
      <span className="rx-game-meta"><b>{game.name}</b><small><i className="rx-live-dot" data-off={bad || undefined} />{bad ? 'Sync problem' : isDemo() ? 'Sample data' : game.sync.lastSyncAt ? 'Live · synced ' + ago(game.sync.lastSyncAt) : 'Live'}</small></span>
      <ChevronDown size={14} />
    </button>
    <Popover open={menu} onClose={() => setMenu(false)} anchor={menuRef.current}>
      <Menu onClose={() => setMenu(false)} items={[
        ...games.map((g, i) => ({ id: g.id, label: g.name, checked: g.id === game.id, section: i === 0 ? 'Games' : undefined, onSelect: () => selectGame(g.id) })),
        { id: 'add', label: 'Connect another game', icon: Plus, separatorBefore: true, onSelect: onAdd },
        { id: 'sync', label: 'Sync now', icon: RefreshCw, disabled: !game.canManage, onSelect: () => { void rbx.sync(game.id).then(() => { toast('Syncing with Roblox'); setTimeout(() => void loadOverview(true), 3000); }).catch(() => toast.error('Couldn’t start a sync')); } },
        { id: 'show', label: 'Replay showcase', icon: Clapperboard, onSelect: () => useRoblox.setState({ showcase: game.id }) },
        { id: 'settings', label: 'Game settings', icon: Settings2, onSelect: onSettings },
      ]} />
    </Popover>
    <span className="rx-fresh">{fresh?.dailyThrough ? `Daily data through ${day(fresh.dailyThrough)}` : ''}{fresh?.hourlyThrough ? ` · hourly through ${hour(fresh.hourlyThrough)}` : ''}</span>
    <div className="rx-range" role="group" aria-label="Time range">
      {RANGES.map((r) => <button key={r.id} type="button" aria-pressed={range === r.id} onClick={() => setRange(r.id)}>
        {range === r.id && <motion.span layoutId="rx-range" className="rx-range-bg" transition={{ duration: 0.28, ease: EASE }} />}<span className="rx-range-t">{r.label}</span>
      </button>)}
    </div>
  </div>;
}

function Hero({ game, ov }: { game: RbxGame; ov: RbxOverview | null }) {
  const [digest, setDigest] = useState<string | null>(null);
  useEffect(() => { let live = true; void rbx.digest(game.id).then((d) => { if (live) setDigest(d?.headline ?? null); }).catch(() => {}); return () => { live = false; }; }, [game.id]);
  const health = ov?.health;
  return <header className="rx-hero" data-tour="rx-hero">
    <div className="rx-hero-main">
      <span className="rx-kicker"><i className="rx-live-dot" /> Roblox · {health?.trend === 'worsening' ? 'Needs a look' : health?.trend === 'improving' ? 'Trending up' : 'Steady'}</span>
      <h1>{game.name}</h1>
      <p className="rx-headline">{health?.headline ?? 'Reading your game…'}</p>
      {digest && <p className="rx-digest"><Sparkles size={13} /> <span>Yesterday</span> {digest}</p>}
    </div>
    <div className="rx-hero-orb">
      {health && <HealthOrb key={game.id} score={health.score} components={health.components} trend={health.trend} />}
      {health && <ul className="rx-orb-legend">{health.components.map((c) => <li key={c.key} data-m={c.value == null ? 'none' : c.value > 0.15 ? 'up' : c.value < -0.15 ? 'down' : 'flat'}><i />{c.label}<small>{c.note}</small></li>)}</ul>}
    </div>
  </header>;
}

function Vitals({ kpis, selected, onSelect }: { kpis: Kpi[]; selected: string; onSelect: (m: string) => void }) {
  return <div className="rx-vitals" role="tablist" aria-label="Vital signs" data-tour="rx-vitals" style={{ ['--n' as string]: Math.min(kpis.length, 8) }}>
    {kpis.map((k, i) => {
      const m = mood(k.change, k.polarity, k.significant);
      return <button key={k.metric} type="button" role="tab" aria-selected={selected === k.metric} className="rx-vital" data-mood={m} style={{ ['--i' as string]: i }} onClick={() => onSelect(k.metric)}>
        <span className="rx-vital-label">{k.label}</span>
        {k.availability !== 'ok' ? <span className="rx-vital-na">{AVAILABILITY_TEXT[k.availability]}</span> : <>
          <b>{fmt(k.value, k.unit)}</b>
          <span className="rx-vital-change" title={k.detail}>{k.change == null ? <em>no comparison yet</em> : k.significant ? <span className="rx-pill" data-mood={m}>{pct(k.change)}</span> : <><span className="rx-pill">normal</span><small>{pct(k.change)}</small></>}</span>
          <div className="rx-vital-spark"><Sparkline points={k.spark} tone={m === 'bad' ? 'bad' : m === 'good' ? 'good' : 'primary'} height={38} area /></div>
        </>}
      </button>;
    })}
  </div>;
}

function Pulse({ game, ov, metric, range, markers }: { game: RbxGame; ov: RbxOverview; metric: string; range: RbxRange; markers: Marker[] }) {
  const kpi = ov.kpis.find((k) => k.metric === metric) ?? ov.kpis[0]!;
  const [compare, setCompare] = useState(true);
  const [split, setSplit] = useState(false);
  const [series, setSeries] = useState<ChartSeries[] | null>(null);
  const [active, setActive] = useState<Marker | null>(null);
  const [cur, setCur] = useState<RbxPoint[]>([]);
  const g = range === '24h' ? 'hour' : 'day';
  useEffect(() => {
    let live = true;
    const span = RBX_RANGE_MS[range];
    const step = g === 'hour' ? 3600_000 : 86_400_000;
    const to = Math.floor(Date.now() / step) * step + step;
    void (async () => {
      const [now, prev, plat] = await Promise.all([
        rbx.series(game.id, { metrics: [kpi.metric], granularity: g, from: to - span, to }),
        compare ? rbx.series(game.id, { metrics: [kpi.metric], granularity: g, from: to - 2 * span, to: to - span }) : null,
        split ? rbx.series(game.id, { metrics: [kpi.metric], granularity: g, from: to - span, to, breakdown: 'Platform' }) : null,
      ]);
      if (!live) return;
      const main = now.series[0];
      const out: ChartSeries[] = [];
      if (split && plat && plat.series.some((s) => s.availability === 'ok')) {
        plat.series.filter((s) => s.availability === 'ok').forEach((s, i) => out.push({ id: 'p' + i, label: s.dims.Platform ?? '—', points: s.points, unit: kpi.unit, tone: i === 0 ? 'primary' : i === 1 ? 'secondary' : 'muted' }));
      } else if (main) out.push({ id: 'cur', label: kpi.label, points: main.points, unit: kpi.unit, area: true });
      if (compare && prev?.series[0] && !split) out.push({ id: 'prev', label: 'Previous period', points: prev.series[0].points.map((p) => ({ ...p, t: p.t + span })), unit: kpi.unit, tone: 'muted' });
      setSeries(out);
      setCur(main?.points ?? []);
    })().catch(() => { if (live) setSeries([]); });
    return () => { live = false; };
  }, [game.id, kpi.metric, kpi.label, kpi.unit, range, g, compare, split]);

  // The band must live on the same scale as the chart's buckets; drop it if it doesn't.
  const band = useMemo(() => {
    if (split || !kpi.band) return null;
    const v = cur.filter((p) => p.v != null).map((p) => p.v!);
    if (!v.length) return null;
    const hi = Math.max(...v), lo = Math.min(...v);
    return kpi.band.low > hi * 3 || kpi.band.high < lo / 3 ? null : kpi.band;
  }, [kpi.band, cur, split]);
  const impact = active ? beforeAfter(cur, active.t) : null;
  const m = mood(kpi.change, kpi.polarity, kpi.significant);
  return <section className="rx-pulse" data-tour="rx-pulse">
    <div className="rx-pulse-head">
      <div>
        <span className="rx-kicker">{kpi.label} · {RANGES.find((r) => r.id === range)?.label}</span>
        <h2><span>{fmt(kpi.value, kpi.unit)}</span>{kpi.change != null && <span className="rx-pill rx-pill-lg" data-mood={m}>{pct(kpi.change)}</span>}</h2>
        <p className="rx-pulse-sub">{kpi.change == null ? 'Not enough reported data to compare yet.' : kpi.significant ? `vs the previous ${RANGES.find((r) => r.id === range)?.label.toLowerCase()} · outside your normal range` : `vs the previous ${RANGES.find((r) => r.id === range)?.label.toLowerCase()} · within your normal range`}{kpi.detail ? ` · ${kpi.detail}` : ''}</p>
      </div>
      <div className="rx-toggles">
        <button type="button" className="rx-toggle" aria-pressed={compare} disabled={split} onClick={() => setCompare(!compare)}>Previous period</button>
        <button type="button" className="rx-toggle" aria-pressed={split} onClick={() => setSplit(!split)}>By platform</button>
      </div>
    </div>
    {series ? series.length ? <TimeChart series={series} granularity={g} height={300} band={band} markers={markers} activeMarker={active?.id}
      onMarker={(mk) => setActive(active?.id === mk.id ? null : mk)} label={`${kpi.label} over time`} />
      : <div className="rx-unavail" data-a="error"><b>{AVAILABILITY_TEXT[kpi.availability] || 'No data for this range'}</b></div>
      : <div className="rx-skel" style={{ height: 300 }} />}
    <div className="rx-legend">
      <span><i data-k="line" /> {split ? 'Platforms' : kpi.label}</span>
      {compare && !split && <span><i data-k="ghost" /> Previous period</span>}
      {band && <span><i data-k="band" /> Normal range</span>}
      <span><i data-k="pending" /> Not reported yet</span>
      {markers.some((mk) => mk.kind === 'roblox') && <span><i data-k="roblox" /> Roblox release</span>}
      {markers.some((mk) => mk.kind === 'github') && <span><i data-k="github" /> GitHub release</span>}
    </div>
    <AnimatePresence>{active && <motion.div className="rx-peek" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} transition={{ duration: 0.22, ease: EASE }}>
      <b>{active.label}</b>{active.sub && <span>{active.sub}</span>}
      <span className="rx-peek-k">{kpi.label}: {impact?.complete ? <>{fmt(impact.before, kpi.unit)} → {fmt(impact.after, kpi.unit)} <em data-mood={mood(impact.change, kpi.polarity, Math.abs(impact.change ?? 0) > 0.05)}>{pct(impact.change)}</em></> : 'waiting for 3 days of data after release'}</span>
      <button type="button" onClick={() => document.getElementById('rx-stability')?.scrollIntoView({ behavior: 'smooth' })}>Release report card ↓</button>
    </motion.div>}</AnimatePresence>
  </section>;
}

function SectionNav() {
  const [on, setOn] = useState<string>('money');
  useEffect(() => {
    const io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) setOn(e.target.id.slice(3)); }, { rootMargin: '-40% 0px -55% 0px' });
    for (const [id] of SECTIONS) { const el = document.getElementById('rx-' + id); if (el) io.observe(el); }
    return () => io.disconnect();
  }, []);
  return <nav className="rx-secnav" aria-label="Sections">
    {SECTIONS.map(([id, label]) => <button key={id} type="button" aria-current={on === id || undefined} onClick={() => document.getElementById('rx-' + id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>{label}</button>)}
  </nav>;
}
