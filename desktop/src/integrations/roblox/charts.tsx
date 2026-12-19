// Chart kit for Roblox analytics. Plain SVG, monochrome, honest about data quality:
//   projected points draw dashed, Roblox's not-significant points are hollow, gaps stay gaps,
//   and the not-yet-reported tail is a hatched zone, never a dip to zero.
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MetricUnit, RbxGranularity, RbxPoint } from '@monolith/shared';
import { day, dayL, fmt, hour, hourL, STATUS_TEXT } from './format';

export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(([e]) => setW(Math.round(e!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

export type Tone = 'primary' | 'secondary' | 'muted' | 'bad' | 'good' | 'warn';
export interface ChartSeries {
  id: string;
  label: string;
  points: RbxPoint[];
  unit: MetricUnit;
  tone?: Tone;
  axis?: 'left' | 'right';
  area?: boolean;
}
export interface Marker { t: number; label: string; sub?: string; kind: 'roblox' | 'github'; id: string }

const niceTicks = (lo: number, hi: number, n = 4) => {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw)), f = raw / mag;
  const step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(v);
  return out;
};

function extent(series: ChartSeries[], band?: { low: number; high: number } | null, zero = true) {
  let lo = Infinity, hi = -Infinity;
  for (const s of series) for (const p of s.points) if (p.v != null) { lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); }
  if (band) { lo = Math.min(lo, band.low); hi = Math.max(hi, band.high); }
  if (!Number.isFinite(lo)) return [0, 1] as const;
  if (zero && lo > 0 && lo < hi * 0.55) lo = 0;
  const pad = (hi - lo) * 0.12 || Math.abs(hi) * 0.1 || 1;
  return [zero && lo === 0 ? 0 : lo - pad * 0.6, hi + pad] as const;
}

/** Split a series into drawable runs: contiguous measured points; a projected point dashes the run into it. */
function runs(points: RbxPoint[], x: (t: number) => number, y: (v: number) => number) {
  const solid: string[] = [], dashed: string[] = [];
  let cur: [number, number][] = [];
  let prev: RbxPoint | null = null;
  const flush = () => { if (cur.length > 1) solid.push(cur.map(([a, b], i) => (i ? 'L' : 'M') + a.toFixed(1) + ' ' + b.toFixed(1)).join('')); cur = []; };
  for (const p of points) {
    if (p.v == null) { flush(); prev = null; continue; }
    const pt: [number, number] = [x(p.t), y(p.v)];
    if (p.s === 'projected' && prev?.v != null) {
      flush();
      dashed.push(`M${x(prev.t).toFixed(1)} ${y(prev.v).toFixed(1)}L${pt[0].toFixed(1)} ${pt[1].toFixed(1)}`);
      prev = p;
      continue;
    }
    if (prev?.s === 'projected') cur = [[x(prev.t), y(prev.v!)]];
    cur.push(pt);
    prev = p;
  }
  flush();
  return { solid, dashed };
}

const TONE_CLASS: Record<Tone, string> = { primary: 'rc-primary', secondary: 'rc-secondary', muted: 'rc-muted', bad: 'rc-bad', good: 'rc-good', warn: 'rc-warn' };

export interface TimeChartProps {
  series: ChartSeries[];
  granularity: RbxGranularity;
  height?: number;
  band?: { low: number; high: number } | null;
  window?: { from: number; to: number } | null;
  markers?: Marker[];
  activeMarker?: string | null;
  onMarker?: (m: Marker) => void;
  /** Domain override (e.g. align with another chart). */
  domain?: [number, number];
  compact?: boolean;
  zero?: boolean;
  label?: string;
  /** Extra hover row content. */
  footnote?: (t: number) => ReactNode;
  /** Per-bucket interval (forecast fan). */
  fan?: { t: number; low: number; high: number }[];
}

export const TimeChart = memo(function TimeChart({ series, granularity, height = 220, band, window: win, markers = [], activeMarker, onMarker, domain, compact, zero = true, label, footnote, fan }: TimeChartProps) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const uid = useId().replace(/:/g, '');
  const [hover, setHover] = useState<number | null>(null);
  const pad = compact ? { l: 2, r: 2, t: 8, b: 6 } : { l: 48, r: series.some((s) => s.axis === 'right') ? 52 : 14, t: 14, b: 24 };
  const iw = Math.max(10, w - pad.l - pad.r), ih = height - pad.t - pad.b;

  const all = series.flatMap((s) => s.points);
  const t0 = domain?.[0] ?? Math.min(...all.map((p) => p.t));
  const t1 = domain?.[1] ?? Math.max(...all.map((p) => p.t));
  const span = Math.max(1, t1 - t0);
  const x = (t: number) => pad.l + ((t - t0) / span) * iw;
  const left = series.filter((s) => s.axis !== 'right'), right = series.filter((s) => s.axis === 'right');
  const fanBand = fan?.length ? { low: Math.min(...fan.map((f) => f.low)), high: Math.max(...fan.map((f) => f.high)) } : null;
  const [lo, hi] = extent(left, band ?? fanBand, zero);
  const [rlo, rhi] = extent(right, null, zero);
  const y = (v: number) => pad.t + ih - ((v - lo) / (hi - lo || 1)) * ih;
  const yr = (v: number) => pad.t + ih - ((v - rlo) / (rhi - rlo || 1)) * ih;
  const ticks = niceTicks(lo, hi, compact ? 2 : 4);
  const unit = left[0]?.unit ?? 'count';
  const runit = right[0]?.unit ?? 'count';

  // the not-yet-reported tail
  const pendingFrom = useMemo(() => {
    const main = series[0]?.points ?? [];
    let i = main.length;
    while (i > 0 && main[i - 1]!.s === 'pending') i--;
    return i < main.length ? main[i]!.t : null;
  }, [series]);

  const times = useMemo(() => [...new Set((series[0]?.points ?? []).map((p) => p.t))], [series]);
  const step = times.length > 1 ? times[1]! - times[0]! : 86_400_000;
  const xTicks = useMemo(() => {
    if (compact || !times.length) return [];
    const n = Math.max(2, Math.min(7, Math.floor(iw / 110)));
    const every = Math.max(1, Math.ceil(times.length / n));
    return times.filter((_, i) => i % every === 0);
  }, [times, iw, compact]);

  const nearest = (clientX: number) => {
    const el = ref.current;
    if (!el || !times.length) return null;
    const px = clientX - el.getBoundingClientRect().left;
    const t = t0 + ((px - pad.l) / iw) * span;
    let best = times[0]!;
    for (const tt of times) if (Math.abs(tt - t) < Math.abs(best - t)) best = tt;
    return best;
  };

  const ht = hover;
  const hx = ht != null ? x(ht) : 0;
  const tip = ht != null ? series.map((s) => ({ s, p: s.points.find((p) => p.t === ht) })) : [];
  const flipTip = hx > pad.l + iw * 0.62;
  const fmtT = granularity === 'hour' ? hourL : dayL;

  return (
    <div className="rc-chart" ref={ref} style={{ height }} aria-label={label} role="img"
      onPointerMove={(e) => setHover(nearest(e.clientX))} onPointerLeave={() => setHover(null)}>
      {w > 0 && <svg width={w} height={height}>
        <defs>
          <pattern id={`h${uid}`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" className="rc-hatch" /></pattern>
          <linearGradient id={`g${uid}`} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#fff" stopOpacity=".16" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
          <linearGradient id={`gb${uid}`} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="var(--danger)" stopOpacity=".18" /><stop offset="1" stopColor="var(--danger)" stopOpacity="0" /></linearGradient>
        </defs>
        {!compact && ticks.map((v) => <g key={v}>
          <line x1={pad.l} x2={pad.l + iw} y1={y(v)} y2={y(v)} className="rc-grid" />
          <text x={pad.l - 8} y={y(v)} className="rc-tick" textAnchor="end" dominantBaseline="middle">{fmt(v, unit)}</text>
        </g>)}
        {!compact && right.length > 0 && niceTicks(rlo, rhi, 4).map((v) => <text key={v} x={pad.l + iw + 8} y={yr(v)} className="rc-tick" dominantBaseline="middle">{fmt(v, runit)}</text>)}
        {fan && fan.length > 1 && <path className="rc-fan" d={fan.map((f, i) => (i ? 'L' : 'M') + x(f.t).toFixed(1) + ' ' + y(f.high).toFixed(1)).join('') + [...fan].reverse().map((f) => 'L' + x(f.t).toFixed(1) + ' ' + y(f.low).toFixed(1)).join('') + 'Z'} />}
        {band && <rect x={pad.l} width={iw} y={y(band.high)} height={Math.max(1, y(band.low) - y(band.high))} className="rc-band" />}
        {band && !compact && <text x={pad.l + 6} y={y(band.high) - 5} className="rc-band-label">normal range</text>}
        {win && <rect x={x(Math.max(t0, win.from))} width={Math.max(2, x(Math.min(t1 + step, win.to)) - x(Math.max(t0, win.from)))} y={pad.t} height={ih} className="rc-window" />}
        {pendingFrom != null && <g>
          <rect x={x(pendingFrom) - (step / span) * iw * 0.5} width={pad.l + iw - x(pendingFrom) + (step / span) * iw * 0.5} y={pad.t} height={ih} fill={`url(#h${uid})`} className="rc-pending" />
          {!compact && <text x={pad.l + iw - 4} y={pad.t + 10} className="rc-pending-label" textAnchor="end">not reported yet</text>}
        </g>}
        {series.map((s, si) => {
          const yy = s.axis === 'right' ? yr : y;
          const { solid, dashed } = runs(s.points, x, yy);
          const cls = TONE_CLASS[s.tone ?? (si === 0 ? 'primary' : 'secondary')];
          const area = s.area && solid.length ? solid.map((d) => {
            const m = d.match(/[ML]([\d.]+) [\d.]+/g) ?? [];
            const xs = m.map((q) => Number(q.slice(1).split(' ')[0]));
            return d + `L${xs[xs.length - 1]} ${pad.t + ih}L${xs[0]} ${pad.t + ih}Z`;
          }) : [];
          return <g key={s.id} className={cls}>
            {area.map((d, i) => <path key={'a' + i} d={d} fill={`url(#${s.tone === 'bad' ? 'gb' : 'g'}${uid})`} className="rc-area" />)}
            {solid.map((d, i) => <path key={i} d={d} className="rc-line" />)}
            {dashed.map((d, i) => <path key={'d' + i} d={d} className="rc-line rc-dashed" />)}
            {s.points.filter((p) => p.s === 'insignificant' && p.v != null).map((p) => <circle key={p.t} cx={x(p.t)} cy={yy(p.v!)} r={2.6} className="rc-hollow" />)}
          </g>;
        })}
        {markers.filter((m) => m.t >= t0 && m.t <= t1 + step).map((m) => {
          const mx = x(m.t);
          const on = activeMarker === m.id;
          return <g key={m.kind + m.id} className="rc-marker" data-kind={m.kind} data-active={on || undefined}>
            <line x1={mx} x2={mx} y1={pad.t} y2={pad.t + ih} />
            {!compact && <g transform={`translate(${mx},${pad.t + ih + 1})`} onClick={() => onMarker?.(m)} style={{ cursor: onMarker ? 'pointer' : undefined }}>
              <rect x={-14} y={2} width={28} height={16} rx={5} className="rc-marker-hit" />
              <path d={m.kind === 'github' ? 'M-3.5 6 L0 2.5 L3.5 6 L0 9.5Z' : 'M-3 4h6v6h-6z'} transform="translate(0,4)" className="rc-marker-glyph" />
            </g>}
          </g>;
        })}
        {!compact && xTicks.map((t) => <text key={t} x={x(t)} y={height - 6} className="rc-tick" textAnchor="middle">{granularity === 'hour' ? hour(t) : day(t)}</text>)}
        {ht != null && <g className="rc-cross">
          <line x1={hx} x2={hx} y1={pad.t} y2={pad.t + ih} />
          {tip.map(({ s, p }) => p?.v != null && <circle key={s.id} cx={hx} cy={(s.axis === 'right' ? yr : y)(p.v)} r={3.5} className={TONE_CLASS[s.tone ?? 'primary']} />)}
        </g>}
      </svg>}
      {ht != null && !compact && <div className="rc-tip" style={{ left: flipTip ? undefined : hx + 12, right: flipTip ? w - hx + 12 : undefined, top: pad.t }}>
        <div className="rc-tip-t">{fmtT(ht)}</div>
        {tip.map(({ s, p }) => <div key={s.id} className="rc-tip-row" data-tone={s.tone ?? 'primary'}>
          <i /><span>{s.label}</span><b>{p?.v != null ? fmt(p.v, s.unit, { compact: false }) : '—'}</b>
          {p && p.s !== 'valid' && <small>{STATUS_TEXT[p.s]}</small>}
        </div>)}
        {markers.filter((m) => Math.abs(m.t - ht) < step / 2 + 1).map((m) => <div key={m.id} className="rc-tip-marker"><em>{m.kind === 'github' ? 'GitHub' : 'Roblox'}</em> {m.label}{m.sub ? <small> · {m.sub}</small> : null}</div>)}
        {footnote?.(ht)}
      </div>}
    </div>
  );
});

/** Tiny trend line with an optional normal band. */
export const Sparkline = memo(function Sparkline({ points, height = 34, band, tone = 'primary', width, area }: { points: RbxPoint[]; height?: number; band?: { low: number; high: number } | null; tone?: Tone; width?: number; area?: boolean }) {
  const gid = useId().replace(/:/g, '');
  const [ref, mw] = useWidth<HTMLDivElement>();
  const w = width ?? mw;
  const vals = points.filter((p) => p.v != null).map((p) => p.v!);
  if (!vals.length) return <div ref={ref} className="rc-spark rc-spark-empty" style={{ height }} />;
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (band) { lo = Math.min(lo, band.low); hi = Math.max(hi, band.high); }
  const padY = (hi - lo) * 0.15 || 1;
  lo -= padY; hi += padY;
  const t0 = points[0]!.t, t1 = points[points.length - 1]!.t;
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * (w - 4) + 2;
  const y = (v: number) => height - 2 - ((v - lo) / (hi - lo)) * (height - 4);
  const { solid, dashed } = runs(points, x, y);
  const last = [...points].reverse().find((p) => p.v != null);
  const known = points.filter((p) => p.v != null);
  const fill = area && known.length > 1
    ? known.map((p, i) => (i ? 'L' : 'M') + x(p.t).toFixed(1) + ' ' + y(p.v!).toFixed(1)).join('') + `L${x(known[known.length - 1]!.t).toFixed(1)} ${height}L${x(known[0]!.t).toFixed(1)} ${height}Z`
    : null;
  return <div ref={ref} className={`rc-spark ${TONE_CLASS[tone]}`} style={{ height, width }}>
    {w > 0 && <svg width={w} height={height}>
      <defs><linearGradient id={`s${gid}`} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="currentColor" stopOpacity=".22" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></linearGradient></defs>
      {fill && <path d={fill} fill={`url(#s${gid})`} />}
      {band && <rect x={0} width={w} y={y(band.high)} height={Math.max(1, y(band.low) - y(band.high))} className="rc-band" />}
      {solid.map((d, i) => <path key={i} d={d} className="rc-line" />)}
      {dashed.map((d, i) => <path key={'d' + i} d={d} className="rc-line rc-dashed" />)}
      {last && <circle cx={x(last.t)} cy={y(last.v!)} r={2.4} className="rc-dot" />}
    </svg>}
  </div>;
});

/** Health score ring: the arc is the score; five ticks around it are the components (filled = above baseline). */
export function HealthRing({ score, components, size = 168, animate = true }: { score: number | null; components: { key: string; label: string; value: number | null }[]; size?: number; animate?: boolean }) {
  const r = size / 2 - 14, c = 2 * Math.PI * r;
  const [shown, setShown] = useState(animate ? 0 : score ?? 0);
  useEffect(() => {
    if (score == null) return;
    if (!animate || document.documentElement.dataset.reduceMotion === 'true') { setShown(score); return; }
    let raf = 0; const t0 = performance.now();
    const tick = (t: number) => { const k = Math.min(1, (t - t0) / 1400); setShown(score * (1 - Math.pow(1 - k, 4))); if (k < 1) raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [score, animate]);
  const frac = Math.max(0, Math.min(1, shown / 100));
  return <div className="rc-ring" style={{ width: size, height: size }}>
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <circle cx={size / 2} cy={size / 2} r={r} className="rc-ring-track" />
      <circle cx={size / 2} cy={size / 2} r={r} className="rc-ring-arc" strokeDasharray={`${c * frac} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      {components.map((k, i) => {
        const a = -Math.PI / 2 + (i / components.length) * Math.PI * 2 + Math.PI / components.length;
        const cx = size / 2 + Math.cos(a) * (r + 9), cy = size / 2 + Math.sin(a) * (r + 9);
        return <circle key={k.key} cx={cx} cy={cy} r={3} className="rc-ring-tick" data-state={k.value == null ? 'none' : k.value > 0.15 ? 'up' : k.value < -0.15 ? 'down' : 'flat'}><title>{k.label}</title></circle>;
      })}
    </svg>
    <div className="rc-ring-label"><b>{score == null ? '—' : Math.round(shown)}</b><span>health</span></div>
  </div>;
}

/** The health orb: five arcs (one per component, length = weight) around the score. Each arc lights by how that
 *  part compares with the game's own baseline: green above, red below, grey within normal. */
export function HealthOrb({ score, components, trend, size = 236 }: {
  score: number | null; components: { key: string; label: string; value: number | null; weight: number; note: string }[];
  trend?: 'improving' | 'worsening' | 'stable' | 'unknown'; size?: number;
}) {
  const [hot, setHot] = useState<string | null>(null);
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (score == null) return;
    if (document.documentElement.dataset.reduceMotion === 'true') { setShown(score); return; }
    let raf = 0; const t0 = performance.now();
    const tick = (t: number) => { const k = Math.min(1, (t - t0) / 1500); setShown(score * (1 - Math.pow(1 - k, 4))); if (k < 1) raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [score]);
  const c = size / 2, r = size / 2 - 26, gap = 0.07;
  const total = components.reduce((a, k) => a + k.weight, 0) || 1;
  let a0 = -Math.PI / 2;
  const arcs = components.map((k, i) => {
    const sweep = (k.weight / total) * Math.PI * 2;
    const from = a0 + gap / 2, to = a0 + sweep - gap / 2;
    a0 += sweep;
    const p = (a: number, rr = r) => [c + Math.cos(a) * rr, c + Math.sin(a) * rr] as const;
    const [x1, y1] = p(from), [x2, y2] = p(to);
    const mid = (from + to) / 2;
    const [lx, ly] = p(mid, r + 18);
    const state = k.value == null ? 'none' : k.value > 0.15 ? 'up' : k.value < -0.15 ? 'down' : 'flat';
    return { k, i, d: `M${x1} ${y1}A${r} ${r} 0 ${to - from > Math.PI ? 1 : 0} 1 ${x2} ${y2}`, len: r * (to - from), state, lx, ly, mid };
  });
  const focus = arcs.find((a) => a.k.key === hot);
  return <div className="rc-orb" style={{ width: size, height: size }} onPointerLeave={() => setHot(null)}>
    <div className="rc-orb-glow" data-trend={trend} />
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <circle cx={c} cy={c} r={r - 16} className="rc-orb-inner" />
      {arcs.map((a) => <g key={a.k.key} className="rc-orb-seg" data-state={a.state} data-hot={hot === a.k.key || undefined} onPointerEnter={() => setHot(a.k.key)}>
        <path d={a.d} className="rc-orb-track" />
        <path d={a.d} className="rc-orb-arc" style={{ strokeDasharray: a.len, strokeDashoffset: a.len, animationDelay: 200 + a.i * 140 + 'ms' }} />
        <path d={a.d} className="rc-orb-hit" />
      </g>)}
    </svg>
    <div className="rc-orb-center">
      {focus ? <>
        <span className="rc-orb-k" data-state={focus.state}>{focus.k.label}</span>
        <p>{focus.k.note}</p>
      </> : <>
        <b>{score == null ? '—' : Math.round(shown)}</b>
        <span className="rc-orb-k">Health{trend === 'worsening' ? ' · slipping' : trend === 'improving' ? ' · rising' : ''}</span>
      </>}
    </div>
  </div>;
}

/** Cohort retention triangle. */
export function CohortHeatmap({ rows, granularity, onCell }: { rows: { cohort: number; size: number | null; values: (number | null)[] }[]; granularity: 'day' | 'week'; onCell?: (r: number, c: number) => void }) {
  const cols = Math.max(0, ...rows.map((r) => r.values.length));
  const [hot, setHot] = useState<[number, number] | null>(null);
  const colAvg = Array.from({ length: cols }, (_, c) => {
    const v = rows.map((r) => r.values[c]).filter((x): x is number => x != null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  });
  return <div className="rx-cohort" style={{ ['--cols' as string]: cols }} onPointerLeave={() => setHot(null)}>
    <div className="rx-cohort-head"><span>{granularity === 'day' ? 'Started' : 'Week of'}</span><span>Players</span>{Array.from({ length: cols }, (_, c) => <span key={c}>{granularity === 'day' ? 'D' : 'W'}{c}</span>)}</div>
    {rows.map((r, ri) => <div key={r.cohort} className="rx-cohort-row">
      <span>{day(r.cohort)}</span><span>{r.size != null ? fmt(r.size, 'users') : '—'}</span>
      {r.values.map((v, ci) => {
        const avg = colAvg[ci];
        const rel = v != null && avg ? v / avg - 1 : 0;
        return <button key={ci} type="button" className="rx-cell" data-empty={v == null || undefined} data-hot={hot?.[0] === ri || hot?.[1] === ci || undefined}
          data-rel={ci > 0 && v != null ? (rel < -0.08 ? 'low' : rel > 0.08 ? 'high' : undefined) : undefined}
          style={{ ['--v' as string]: v == null ? 0 : ci === 0 ? 0.9 : Math.min(1, Math.sqrt(v / 0.3)) }}
          onPointerEnter={() => setHot([ri, ci])} onClick={() => onCell?.(ri, ci)}
          aria-label={v == null ? 'Not reported yet' : `${(v * 100).toFixed(1)}%`}>
          {v == null ? '' : ci === 0 ? '' : (v * 100).toFixed(v < 0.1 ? 1 : 0)}
        </button>;
      })}
    </div>)}
  </div>;
}

/** Waterfall: previous → contributions → current. */
export function Waterfall({ start, end, steps, unit }: { start: { label: string; value: number }; end: { label: string; value: number }; steps: { label: string; value: number; note?: string }[]; unit: MetricUnit }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const h = 190, padT = 26, padB = 40;
  const bars = [{ ...start, kind: 'total' as const, from: 0 }, ...(() => { let acc = start.value; return steps.map((s) => { const from = acc; acc += s.value; return { ...s, kind: 'step' as const, from }; }); })(), { ...end, kind: 'total' as const, from: 0 }];
  const vals = bars.flatMap((b) => b.kind === 'total' ? [0, b.value] : [b.from, b.from + b.value]);
  const lo = Math.min(...vals) * 0.92, hi = Math.max(...vals) * 1.04;
  const floor = Math.min(lo, start.value * 0.75);
  const y = (v: number) => padT + (h - padT - padB) * (1 - (v - floor) / (hi - floor || 1));
  const bw = w ? Math.min(64, (w - 20) / bars.length - 14) : 0;
  const gap = w ? (w - bars.length * bw) / (bars.length + 1) : 0;
  return <div ref={ref} className="rc-waterfall" style={{ height: h }}>
    {w > 0 && <svg width={w} height={h}>
      {bars.map((b, i) => {
        const x0 = gap + i * (bw + gap);
        const a = b.kind === 'total' ? b.value : b.from, z = b.kind === 'total' ? floor : b.from + b.value;
        const top = y(Math.max(a, z)), bottom = y(Math.min(a, z));
        const tone = b.kind === 'total' ? 'total' : b.value >= 0 ? 'up' : 'down';
        const next = bars[i + 1];
        return <g key={b.label} className="rc-wf" data-tone={tone} style={{ ['--i' as string]: i }}>
          <rect x={x0} width={bw} y={top} height={Math.max(2, bottom - top)} rx={4} />
          {next && <line x1={x0 + bw} x2={x0 + bw + gap} y1={y(b.kind === 'total' ? b.value : b.from + b.value)} y2={y(b.kind === 'total' ? b.value : b.from + b.value)} className="rc-wf-link" />}
          <text x={x0 + bw / 2} y={top - 7} textAnchor="middle" className="rc-wf-val">{b.kind === 'total' ? fmt(b.value, unit) : (b.value >= 0 ? '+' : '−') + fmt(Math.abs(b.value), unit)}</text>
          <text x={x0 + bw / 2} y={h - padB + 16} textAnchor="middle" className="rc-wf-label">{b.label}</text>
          {'note' in b && b.note && <text x={x0 + bw / 2} y={h - padB + 30} textAnchor="middle" className="rc-wf-note">{b.note}</text>}
        </g>;
      })}
    </svg>}
  </div>;
}

/** Quadrant scatter: x = share/volume, y = quality, bubble = size. Quadrant labels explain the reading. */
export function Quadrant({ points, xLabel, yLabel, xUnit, yUnit, xMid, yMid, labels }: {
  points: { id: string; label: string; x: number; y: number; size: number; flag?: 'bad' | 'good' }[];
  xLabel: string; yLabel: string; xUnit: MetricUnit; yUnit: MetricUnit; xMid: number; yMid: number;
  labels: [string, string, string, string]; // TL, TR, BL, BR
}) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const h = 260, pad = { l: 46, r: 18, t: 14, b: 34 };
  const iw = Math.max(10, w - pad.l - pad.r), ih = h - pad.t - pad.b;
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const x0 = 0, x1 = Math.max(...xs, xMid) * 1.18, y0 = Math.max(0, Math.min(...ys, yMid) * 0.6), y1 = Math.max(...ys, yMid) * 1.18;
  const x = (v: number) => pad.l + ((v - x0) / (x1 - x0 || 1)) * iw;
  const y = (v: number) => pad.t + ih - ((v - y0) / (y1 - y0 || 1)) * ih;
  const maxSize = Math.max(...points.map((p) => p.size), 1);
  const [hot, setHot] = useState<string | null>(null);
  return <div ref={ref} className="rc-quad" style={{ height: h }}>
    {w > 0 && <svg width={w} height={h}>
      <line x1={x(xMid)} x2={x(xMid)} y1={pad.t} y2={pad.t + ih} className="rc-quad-axis" />
      <line x1={pad.l} x2={pad.l + iw} y1={y(yMid)} y2={y(yMid)} className="rc-quad-axis" />
      <text x={pad.l + 6} y={pad.t + 12} className="rc-quad-label">{labels[0]}</text>
      <text x={pad.l + iw - 6} y={pad.t + 12} textAnchor="end" className="rc-quad-label">{labels[1]}</text>
      <text x={pad.l + 6} y={pad.t + ih - 6} className="rc-quad-label">{labels[2]}</text>
      <text x={pad.l + iw - 6} y={pad.t + ih - 6} textAnchor="end" className="rc-quad-label" data-warn>{labels[3]}</text>
      {niceTicks(y0, y1, 3).map((v) => <text key={v} x={pad.l - 8} y={y(v)} textAnchor="end" dominantBaseline="middle" className="rc-tick">{fmt(v, yUnit)}</text>)}
      <text x={pad.l + iw / 2} y={h - 6} textAnchor="middle" className="rc-tick">{xLabel} →</text>
      <text transform={`translate(12 ${pad.t + ih / 2}) rotate(-90)`} textAnchor="middle" className="rc-tick">{yLabel} →</text>
      {points.map((p) => {
        const r = 6 + Math.sqrt(p.size / maxSize) * 18;
        return <g key={p.id} className="rc-bubble" data-flag={p.flag} data-hot={hot === p.id || undefined} onPointerEnter={() => setHot(p.id)} onPointerLeave={() => setHot(null)}>
          <circle cx={x(p.x)} cy={y(p.y)} r={r} />
          <text x={x(p.x)} y={y(p.y) - r - 6} textAnchor="middle">{p.label}</text>
          {hot === p.id && <text x={x(p.x)} y={y(p.y) + r + 14} textAnchor="middle" className="rc-bubble-sub">{fmt(p.x, xUnit)} · {fmt(p.y, yUnit)}</text>}
        </g>;
      })}
    </svg>}
  </div>;
}

/** Funnel from player counts: bar = share of the first step, drop = loss from the previous step, biggest loss called out. */
export function Funnel({ steps }: { steps: { name: string; users: number | null; completionRate: number | null; churnRate: number | null }[] }) {
  const first = steps.find((s) => s.users != null)?.users ?? null;
  const lost = steps.map((s, i) => (i && s.users != null && steps[i - 1]?.users != null ? steps[i - 1]!.users! - s.users : 0));
  const worst = lost.reduce((b, v, i) => (v > (lost[b] ?? 0) ? i : b), 0);
  return <ol className="rc-funnel">
    {steps.map((s, i) => {
      const share = first && s.users != null ? s.users / first : null;
      const prev = steps[i - 1]?.users;
      const drop = i && s.users != null && prev ? 1 - s.users / prev : null;
      return <li key={s.name + i} data-worst={(i === worst && lost[i]! > 0) || undefined} style={{ ['--w' as string]: share ?? 0, ['--i' as string]: i }}>
        <span className="rc-funnel-name" title={s.name}>{s.name}</span>
        <span className="rc-funnel-bar"><i /></span>
        <span className="rc-funnel-val">{s.users != null ? fmt(s.users, 'users') : '—'}</span>
        <span className="rc-funnel-drop">{drop != null ? (drop > 0 ? '−' : '+') + Math.round(Math.abs(drop) * 100) + '%' : ''}{i === worst && lost[i]! > 0 ? ' · biggest leak' : ''}</span>
      </li>;
    })}
  </ol>;
}

/** Journey flow: steps as columns by depth, links sized by players, the step that loses the most players highlighted. */
export function JourneyFlow({ nodes, transitions }: { nodes: { name: string; depth: number; users: number; dropOff: number; dropRate: number | null }[]; transitions: { from: string; to: string; users: number }[] }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hot, setHot] = useState<string | null>(null);
  const shown = nodes.filter((n) => n.depth < 7);
  const cols = new Map<number, typeof shown>();
  for (const n of shown) cols.set(n.depth, [...(cols.get(n.depth) ?? []), n].slice(0, 6));
  const depths = [...cols.keys()].sort((a, b) => a - b);
  const h = Math.max(220, Math.max(...depths.map((d) => cols.get(d)!.length)) * 58 + 30);
  const maxUsers = Math.max(1, ...shown.map((n) => n.users));
  const colW = depths.length > 1 ? (w - 150) / (depths.length - 1) : 0;
  const pos = new Map<string, { x: number; y: number; hgt: number }>();
  for (const d of depths) {
    const list = cols.get(d)!;
    const slot = (h - 20) / list.length;
    list.forEach((n, i) => {
      const hgt = Math.max(6, (n.users / maxUsers) * Math.min(slot - 18, 90));
      pos.set(n.name, { x: 10 + depths.indexOf(d) * colW, y: 10 + i * slot + (slot - hgt) / 2, hgt });
    });
  }
  const worst = shown.reduce<typeof shown[number] | null>((b, n) => (n.dropOff > (b?.dropOff ?? 0) ? n : b), null);
  const links = transitions.filter((t) => pos.has(t.from) && pos.has(t.to) && pos.get(t.to)!.x > pos.get(t.from)!.x);
  return <div ref={ref} className="rc-journey" style={{ height: h }} onPointerLeave={() => setHot(null)}>
    {w > 0 && <svg width={w} height={h}>
      {links.map((t, i) => {
        const a = pos.get(t.from)!, b = pos.get(t.to)!;
        const x1 = a.x + 10, x2 = b.x, y1 = a.y + a.hgt / 2, y2 = b.y + b.hgt / 2, mx = (x1 + x2) / 2;
        const sw = Math.max(1.5, (t.users / maxUsers) * 40);
        return <path key={i} d={`M${x1} ${y1}C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`} className="rc-jlink" data-hot={hot === t.from || hot === t.to || undefined} style={{ strokeWidth: sw }}><title>{`${t.from} → ${t.to}: ${t.users}`}</title></path>;
      })}
      {shown.filter((n) => pos.has(n.name)).map((n) => {
        const p = pos.get(n.name)!;
        const bad = worst?.name === n.name;
        return <g key={n.name} className="rc-jnode" data-worst={bad || undefined} onPointerEnter={() => setHot(n.name)}>
          <rect x={p.x} y={p.y} width={10} height={p.hgt} rx={3} />
          <text x={p.x + 16} y={p.y + p.hgt / 2 - 6} className="rc-jname">{n.name.length > 22 ? n.name.slice(0, 21) + '…' : n.name}</text>
          <text x={p.x + 16} y={p.y + p.hgt / 2 + 9} className="rc-jval">{fmt(n.users, 'users')}{n.dropRate != null && n.dropOff > 0 ? ` · ${Math.round(n.dropRate * 100)}% stop` : ''}</text>
        </g>;
      })}
    </svg>}
  </div>;
}
