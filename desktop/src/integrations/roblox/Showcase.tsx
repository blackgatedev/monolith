// The connect showcase: a short, cinematic walkthrough that plays right after a key is accepted, while
// the server imports the game's history. Each chapter is a live composition of the real chart kit fed
// with the sample game, so what you see is exactly how the dashboard behaves. The last chapter waits
// for the import and hands off to the real dashboard.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, Bell, Check, ChevronLeft, ChevronRight, CircleDollarSign, ListPlus, Megaphone, Pause, Play, Rocket, Users, X } from 'lucide-react';
import type { RbxInsight, RbxOverview, RbxSeries } from '@monolith/shared';
import { HealthOrb, Quadrant, TimeChart, Waterfall } from './charts';
import { fmt } from './format';
import { mockBackend, DEMO_IDS } from './mock';
import { StudField } from './StudField';
import { HowWeKnow } from './Reasoning';
import { useRoblox } from './store';
import { rbx } from './api';

const EASE = [0.22, 1, 0.36, 1] as const;
const D = 86_400_000;

interface Sample { ov: RbxOverview; dau: RbxSeries; d1: RbxSeries[]; insights: RbxInsight[] }

interface Chapter { id: string; kicker: string; title: ReactNode; body: ReactNode; ms: number; Stage: (p: { s: Sample; t: number }) => ReactNode }

const fade = { initial: { opacity: 0, y: 14, filter: 'blur(6px)' }, animate: { opacity: 1, y: 0, filter: 'blur(0px)' }, exit: { opacity: 0, y: -10, filter: 'blur(6px)' } };
const at = (t: number, from: number) => t >= from;

const CHAPTERS: Chapter[] = [
  {
    id: 'hello', kicker: 'Connected', ms: 6200,
    title: <>Your game is in.</>,
    body: <>While Monolith imports your history from Roblox, here’s a one-minute look at what it does with it.</>,
    Stage: ({ t }) => <div className="sc-hello">
      {[0, 1, 2].map((i) => <motion.span key={i} className="sc-orbit" style={{ ['--r' as string]: 120 + i * 70 }} initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 1.4, delay: 0.2 + i * 0.2, ease: EASE }} />)}
      <motion.div className="sc-hello-core" initial={{ scale: 0.5, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 1, ease: EASE }}>
        <span>R$</span>
      </motion.div>
      {at(t, 1600) && <motion.ul className="sc-hello-tags" initial="h" animate="v" variants={{ v: { transition: { staggerChildren: 0.18 } } }}>
        {['Revenue', 'Retention', 'Players', 'Discovery', 'Crashes', 'Releases'].map((x) => <motion.li key={x} variants={{ h: { opacity: 0, y: 8 }, v: { opacity: 1, y: 0 } }}>{x}</motion.li>)}
      </motion.ul>}
    </div>,
  },
  {
    id: 'health', kicker: 'At a glance', ms: 8200,
    title: <>One number, honestly explained.</>,
    body: <>A health score built from five parts, each compared with <em>your</em> game’s own history, never someone else’s, with the reason written next to it.</>,
    Stage: ({ s, t }) => <div className="sc-health">
      <HealthOrb score={s.ov.health.score} components={s.ov.health.components} trend={s.ov.health.trend} size={250} />
      <div className="sc-health-side">
        {at(t, 900) && <motion.p className="sc-headline" {...fade} transition={{ duration: 0.6, ease: EASE }}>{s.ov.health.headline}</motion.p>}
        <ul>{s.ov.health.components.map((c, i) => at(t, 1500 + i * 350) && <motion.li key={c.key} {...fade} transition={{ duration: 0.5, ease: EASE }} data-m={c.value! > 0.15 ? 'up' : c.value! < -0.15 ? 'down' : 'flat'}><i />{c.label}<small>{c.note}</small></motion.li>)}</ul>
      </div>
    </div>,
  },
  {
    id: 'normal', kicker: 'Learns your rhythm', ms: 8600,
    title: <>Normal isn’t a straight line.</>,
    body: <>Roblox games breathe weekly. Monolith compares each day with the same weekday in recent weeks, so a quiet Tuesday never sets off an alarm, and only a real break from the pattern does.</>,
    Stage: ({ s, t }) => {
      const pts = s.dau.points;
      const vals = pts.filter((p) => p.v != null).map((p) => p.v!);
      const med = [...vals].sort((a, b) => a - b)[Math.floor(vals.length / 2)] ?? 0;
      return <div className="sc-chart">
        <TimeChart height={300} granularity="day" series={[{ id: 'dau', label: 'Daily players', points: pts, unit: 'users', area: true }]}
          band={at(t, 2200) ? { low: med * 0.86, high: med * 1.16 } : null} />
        {at(t, 3800) && <motion.div className="sc-callout" style={{ right: '9%', top: '8%' }} {...fade} transition={{ duration: 0.5, ease: EASE }}><b>Saturdays peak.</b> Expected, not news.</motion.div>}
        {at(t, 5600) && <motion.div className="sc-callout" style={{ left: '12%', bottom: '18%' }} {...fade} transition={{ duration: 0.5, ease: EASE }}><b>Shaded band</b> = your normal range</motion.div>}
      </div>;
    },
  },
  {
    id: 'why', kicker: 'Explains why', ms: 8600,
    title: <>Not just “up 19%”. Why.</>,
    body: <>Revenue is players × conversion × spend per payer. Monolith splits every change into those parts, so you know whether to fix discovery, your offers, or your prices.</>,
    Stage: ({ t }) => <div className="sc-why">
      <Waterfall unit="robux" start={{ label: 'Last month', value: 1_480_000 }} end={{ label: 'This month', value: 1_761_000 }}
        steps={[{ label: 'More players', value: 92_000, note: '+6%' }, { label: 'Conversion', value: -41_000, note: '−0.2 pts' }, { label: 'Spend per payer', value: 230_000, note: '+16%' }]} />
      {at(t, 3000) && <motion.p className="sc-verdict" {...fade} transition={{ duration: 0.6, ease: EASE }}><CircleDollarSign size={16} /> Revenue +19%, <b>mostly because buyers spent more</b>. Fewer players actually bought something.</motion.p>}
    </div>,
  },
  {
    id: 'release', kicker: 'Releases on the timeline', ms: 9800,
    title: <>See what each update really did.</>,
    body: <>Every place version (and your GitHub releases) sits on every chart. Monolith compares before and after by platform, and says plainly when it’s a correlation.</>,
    Stage: ({ s, t }) => {
      const v = s.ov.versions.find((x) => x.versionNumber === 142);
      return <div className="sc-chart">
        <TimeChart height={290} granularity="day" zero={false}
          series={s.d1.map((x) => ({ id: x.dims.Platform ?? '', label: x.dims.Platform ?? '', points: x.points, unit: 'ratio' as const, tone: x.dims.Platform === 'Mobile' && at(t, 2600) ? 'bad' as const : x.dims.Platform === 'Mobile' ? 'primary' as const : 'secondary' as const }))}
          markers={v ? [{ t: v.createdAt, label: 'v142', sub: v.note ?? undefined, kind: 'roblox', id: 'v142' }] : []} activeMarker={at(t, 1600) ? 'v142' : null}
          window={at(t, 2600) && v ? { from: Math.floor(v.createdAt / D) * D, to: Date.now() } : null} />
        {at(t, 3800) && <motion.div className="sc-card" style={{ right: '4%', top: '6%' }} {...fade} transition={{ duration: 0.5, ease: EASE }}>
          <span className="sc-card-k"><Rocket size={12} /> v142 · Mines 2.0</span>
          <b>Mobile D1 retention 24% → 18%</b>
          <small>Desktop unchanged · crashes 3× on mobile</small>
          <small className="sc-dim">Correlation, 86% confidence</small>
        </motion.div>}
      </div>;
    },
  },
  {
    id: 'proof', kicker: 'Proves it', ms: 10500,
    title: <>Correlation isn’t enough. It checks.</>,
    body: <>Every claim is tested against a comparison group that got the same week but not the problem, rerun on random past dates, and checked for a mechanism and timing. Then it says how sure it is, and what it’s worth.</>,
    Stage: ({ s }) => { const i = s.insights.find((x) => x.id === 'i-v142-mobile'); return i ? <div className="sc-proof"><HowWeKnow insight={i} /></div> : null; },
  },
  {
    id: 'attention', kicker: 'Attention, ranked', ms: 9800,
    title: <>The few things that need you.</>,
    body: <>Ranked by players affected, Robux at stake, urgency and confidence. Related signals fold into one item, normal wobbles stay quiet, and good news gets its own lane.</>,
    Stage: ({ s, t }) => <div className="sc-attn">
      {s.insights.slice(0, 4).map((i, n) => at(t, 500 + n * 600) && <motion.div key={i.id} className="sc-ins" data-tone={i.tone} data-sev={i.severity} initial={{ opacity: 0, x: 30 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.55, ease: EASE }}>
        <span className="sc-rank">{n + 1}</span>
        <div><b>{i.title}</b><small>
          {i.affectedPlayers != null && <><Users size={11} /> ~{fmt(i.affectedPlayers, 'users')}/day</>}
          {i.robuxImpact != null && <> · <CircleDollarSign size={11} /> {fmt(i.robuxImpact, 'robux')}/wk</>}
          {i.related.length > 0 && at(t, 3600) && <em> · {i.related.length + 1} signals folded into one</em>}
        </small></div>
        <span className="sc-conf">{Array.from({ length: 5 }, (_, k) => <i key={k} data-on={k < Math.round(i.confidence * 5) || undefined} />)}</span>
      </motion.div>)}
      {at(t, 4400) && <motion.div className="sc-ins" data-tone="win" {...fade} transition={{ duration: 0.5, ease: EASE }}><span className="sc-rank">★</span><div><b>Golden Pickaxe is a breakout hit</b><small>23% of item revenue in 12 days</small></div></motion.div>}
    </div>,
  },
  {
    id: 'growth', kicker: 'Acquisition quality', ms: 9000,
    title: <>Find the players worth paying for.</>,
    body: <>Volume is easy to buy. Monolith puts each traffic source’s share next to how many of its players come back, and works out what a <em>returning</em> player costs you.</>,
    Stage: ({ t }) => <div className="sc-chart">
      <Quadrant xLabel="Share of new players" yLabel="Day-1 retention" xUnit="ratio" yUnit="ratio" xMid={0.2} yMid={0.21}
        labels={['Small but loyal', 'Your best sources', 'Small and leaky', 'Big but leaky']}
        points={[
          { id: 'h', label: 'Home', x: 0.44, y: 0.25, size: 4400 }, { id: 's', label: 'Search', x: 0.14, y: 0.23, size: 1400 },
          { id: 'f', label: 'Friends', x: 0.12, y: 0.34, size: 1200, flag: 'good' }, { id: 'a', label: 'Sponsored ads', x: 0.22, y: 0.085, size: 2200, flag: at(t, 2000) ? 'bad' : undefined },
        ]} />
      {at(t, 3200) && <motion.div className="sc-card" style={{ right: '6%', bottom: '14%' }} {...fade} transition={{ duration: 0.5, ease: EASE }}>
        <span className="sc-card-k"><Megaphone size={12} /> Sponsored ads</span><b>$3.40 per returning player</b><small>22% of new players · 8.5% come back</small>
      </motion.div>}
    </div>,
  },
  {
    id: 'work', kicker: 'Wired into Monolith', ms: 9400,
    title: <>From insight to done.</>,
    body: <>Turn any insight into a task with the evidence and a checklist attached, and follow its status right on the insight. You get a daily digest and alerts for anything urgent, nothing more.</>,
    Stage: ({ t }) => <div className="sc-work">
      <motion.div className="sc-ins sc-ins-big" data-sev="critical" {...fade} transition={{ duration: 0.5, ease: EASE }}>
        <span className="sc-rank">1</span><div><b>Mobile players are leaving faster since v142</b><small>~1.7K players/day · R$ 21.4K/wk at stake</small></div>
        <motion.span className="sc-btn" animate={at(t, 1400) ? { scale: [1, 0.94, 1] } : {}} transition={{ duration: 0.3 }}><ListPlus size={13} /> Create task</motion.span>
      </motion.div>
      {at(t, 1900) && <motion.div className="sc-task" initial={{ opacity: 0, y: 20, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.6, ease: EASE }}>
        <span className="sc-task-db">Bugs · Pickaxe Tycoon</span>
        <b>Mobile players are leaving faster since v142</b>
        <span className="sc-task-props"><i>Urgent</i><i>Todo</i></span>
        {['Profile v142 lighting on a low-end Android', 'Check mobile crash logs since v142', 'Consider rolling back lighting on mobile'].map((x, i) => at(t, 2600 + i * 400) && <motion.span key={x} className="sc-check" {...fade}><Check size={11} /> {x}</motion.span>)}
      </motion.div>}
      {at(t, 4600) && <motion.div className="sc-notif" initial={{ opacity: 0, x: 40 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.6, ease: EASE }}>
        <Bell size={14} /><div><b>Pickaxe Tycoon · daily digest</b><span>R$ 61.2K yesterday (+17%) · Golden Pickaxe led sales · mobile D1 still down</span></div>
      </motion.div>}
    </div>,
  },
  {
    id: 'honest', kicker: 'Trustworthy', ms: 8200,
    title: <>Honest about what it doesn’t know.</>,
    body: <>Roblox reports some numbers late and flags others as estimates. Monolith shows the difference instead of hiding it, and never draws a missing value as zero.</>,
    Stage: ({ t }) => <div className="sc-honest">
      {[
        ['pending', 'Not reported yet', 'Recent days still filling in. Hatched, never a fake dip.'],
        ['dashed', 'Projected', 'Roblox’s estimate for an unfinished day. Dashed.'],
        ['hollow', 'Small sample', 'Not statistically significant. Hollow, and never alerted on.'],
        ['dash', '—', 'No data means no data. It’s never shown as 0.'],
      ].map(([k, a, b], i) => at(t, 400 + i * 700) && <motion.div key={k} className="sc-legend-row" data-k={k} {...fade} transition={{ duration: 0.5, ease: EASE }}><i /><b>{a}</b><span>{b}</span></motion.div>)}
    </div>,
  },
];

export function Showcase({ gameId }: { gameId: string }) {
  const game = useRoblox((s) => s.games.find((g) => g.id === gameId));
  const [sample, setSample] = useState<Sample | null>(null);
  const [i, setI] = useState(0);
  const [t, setT] = useState(0);
  const [paused, setPaused] = useState(false);
  const ready = i >= CHAPTERS.length;

  useEffect(() => {
    void (async () => {
      const ov = await mockBackend.overview('demo', '28d');
      const now = Date.now();
      const [dau, d1, ins] = await Promise.all([
        mockBackend.series('demo', { metrics: ['DailyActiveUsers'], granularity: 'day', from: now - 42 * D, to: now + D }),
        mockBackend.series('demo', { metrics: ['ForwardD1Retention'], granularity: 'day', from: DEMO_IDS.TODAY + (DEMO_IDS.V142 - 18) * D, to: now + D, breakdown: 'Platform' }),
        mockBackend.insights('demo', 'open'),
      ]);
      setSample({ ov, dau: dau.series[0]!, d1: d1.series.filter((x) => x.dims.Platform === 'Mobile' || x.dims.Platform === 'Desktop'), insights: ins.insights.filter((x) => x.tone !== 'win').sort((a, b) => b.priority - a.priority) });
    })();
  }, []);

  // follow the import (pushes also arrive over the socket; this covers the demo and missed pushes)
  const importing = game?.sync.status === 'backfilling';
  useEffect(() => {
    if (!importing) return;
    const h = setInterval(() => { void rbx.games().then(({ games }) => useRoblox.setState({ games })).catch(() => {}); }, 2500);
    return () => clearInterval(h);
  }, [importing]);

  // chapter clock
  useEffect(() => {
    if (!sample || paused || ready) return;
    const ch = CHAPTERS[i]!;
    const t0 = performance.now() - t;
    let raf = 0;
    const tick = (now: number) => {
      const el = now - t0;
      if (el >= ch.ms) { setI((x) => x + 1); setT(0); return; }
      setT(el);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sample, i, paused, ready]);

  const close = useCallback(() => useRoblox.setState({ showcase: null }), []);
  const go = useCallback((n: number) => { setI(Math.max(0, Math.min(CHAPTERS.length, n))); setT(0); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === ' ') { e.preventDefault(); setPaused((p) => !p); }
      else if (e.key === 'ArrowRight') go(i + 1);
      else if (e.key === 'ArrowLeft') go(i - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [i, go, close]);

  const ch = CHAPTERS[i];
  const progress = game?.sync.status === 'backfilling' ? game.sync.progress ?? 0 : game?.sync.status === 'error' || game?.sync.status === 'key_invalid' ? null : 1;
  const name = game?.name ?? 'Your game';

  return <motion.div className="sc" role="dialog" aria-modal="true" aria-label="Roblox analytics showcase" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.5, ease: EASE }}>
    <div className="sc-bg" aria-hidden="true"><StudField intensity={1.8} /><div className="sc-vignette" /></div>
    <header className="sc-top">
      <div className="sc-bars">{CHAPTERS.map((c, n) => <button key={c.id} type="button" aria-label={`Chapter ${n + 1}: ${c.kicker}`} onClick={() => go(n)}>
        <i style={{ transform: `scaleX(${n < i ? 1 : n === i ? Math.min(1, t / c.ms) : 0})` }} /></button>)}</div>
      <div className="sc-ctl">
        <span className="sc-game">{name}{progress != null && progress < 1 ? <small> · importing {Math.round(progress * 100)}%</small> : null}</span>
        {!ready && <>
          <button type="button" aria-label="Previous" onClick={() => go(i - 1)} disabled={i === 0}><ChevronLeft size={16} /></button>
          <button type="button" aria-label={paused ? 'Play' : 'Pause'} onClick={() => setPaused(!paused)}>{paused ? <Play size={15} /> : <Pause size={15} />}</button>
          <button type="button" aria-label="Next" onClick={() => go(i + 1)}><ChevronRight size={16} /></button>
        </>}
        <button type="button" className="sc-skip" onClick={close}>{ready ? 'Close' : 'Skip'} <X size={14} /></button>
      </div>
    </header>

    <AnimatePresence mode="wait">
      {!sample ? <motion.div key="load" className="sc-loading" exit={{ opacity: 0 }}><span className="rx-boot-dot" /></motion.div>
        : ch ? <motion.main key={ch.id} className="sc-main" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, filter: 'blur(8px)' }} transition={{ duration: 0.45, ease: EASE }}>
          <div className="sc-copy">
            <motion.span className="sc-kicker" {...fade} transition={{ duration: 0.6, ease: EASE }}>{String(i + 1).padStart(2, '0')} · {ch.kicker}</motion.span>
            <motion.h1 {...fade} transition={{ duration: 0.8, delay: 0.08, ease: EASE }}>{i === 0 ? <>{name} is in.</> : ch.title}</motion.h1>
            <motion.p {...fade} transition={{ duration: 0.8, delay: 0.18, ease: EASE }}>{ch.body}</motion.p>
            {i > 0 && <motion.span className="sc-example" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.6 }}>Example data · your numbers appear on the dashboard</motion.span>}
          </div>
          <motion.div className="sc-stage" initial={{ opacity: 0, y: 20, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.9, delay: 0.15, ease: EASE }}>
            <ch.Stage s={sample} t={t} />
          </motion.div>
        </motion.main>
        : <motion.main key="ready" className="sc-ready" {...fade} transition={{ duration: 0.7, ease: EASE }}>
          <ReadyRing progress={progress} />
          <h1>{progress == null ? 'The import hit a problem' : progress < 1 ? 'Almost there' : 'Your dashboard is ready'}</h1>
          <p>{progress == null ? 'Monolith will keep retrying in the background. Check the key’s permissions in Game settings if it continues.'
            : progress < 1 ? `Importing ${name}’s history from Roblox. Charts fill in as data arrives, so you can open it now.`
            : `Monolith has learned ${name}’s normal and will keep watching it every 30 minutes.`}</p>
          <div className="sc-ready-actions">
            <button type="button" className="rx-go" onClick={close}>Open dashboard <ArrowRight size={16} /></button>
            <button type="button" className="rx-ghost" onClick={() => go(0)}>Watch again</button>
          </div>
        </motion.main>}
    </AnimatePresence>
    {paused && !ready && <div className="sc-paused">Paused · Space to resume</div>}
  </motion.div>;
}

function ReadyRing({ progress }: { progress: number | null }) {
  const p = progress ?? 0;
  const r = 52, c = 2 * Math.PI * r;
  const label = useMemo(() => progress == null ? '!' : p >= 1 ? '✓' : Math.round(p * 100) + '%', [progress, p]);
  return <div className="sc-readyring" data-done={p >= 1 || undefined}>
    <svg width={128} height={128}><circle cx={64} cy={64} r={r} className="rc-ring-track" /><circle cx={64} cy={64} r={r} className="rc-ring-arc" strokeDasharray={`${c * p} ${c}`} transform="rotate(-90 64 64)" style={{ transition: 'stroke-dasharray .5s var(--ease-out)' }} /></svg>
    <b>{label}</b>
  </div>;
}
