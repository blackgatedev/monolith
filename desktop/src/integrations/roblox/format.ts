// Number and wording helpers. A null is never shown as 0: it renders as an em dash with a reason.
import type { Availability, MetricUnit, PointStatus, Polarity, RbxPoint } from '@monolith/shared';

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const one = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const two = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

/** Big numbers compact (12.4K), small ones exact. */
function num(v: number, exactBelow = 10_000) {
  const a = Math.abs(v);
  if (a >= exactBelow) return compact.format(v);
  if (a >= 100) return whole.format(v);
  if (a >= 10) return one.format(v);
  return two.format(v);
}

export function fmt(v: number | null | undefined, unit: MetricUnit, opts: { compact?: boolean } = {}): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const exact = opts.compact === false ? Infinity : 10_000;
  switch (unit) {
    case 'robux': return 'R$ ' + num(v, exact);
    case 'usd': return usd.format(v);
    case 'percent': return (Math.abs(v) < 100 ? one.format(v) : whole.format(v)) + '%';
    case 'ratio': return (Math.abs(v) < 1 ? one.format(v * 100) : whole.format(v * 100)) + '%';
    case 'minutes': return v >= 120 ? one.format(v / 60) + ' h' : one.format(v) + ' min';
    case 'seconds': return v >= 120 ? one.format(v / 60) + ' min' : whole.format(v) + ' s';
    case 'hours': return num(v, exact) + ' h';
    case 'fps': return one.format(v);
    case 'ms': return whole.format(v) + ' ms';
    case 'bytes': {
      const u = ['B', 'KB', 'MB', 'GB', 'TB'];
      let i = 0, x = v;
      while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
      return one.format(x) + ' ' + u[i];
    }
    default: return num(v, exact);
  }
}

/** "+12%" / "−4.1%" with a real minus sign. */
export function pct(change: number | null | undefined, digits = 0): string {
  if (change == null || !Number.isFinite(change)) return '—';
  const p = change * 100;
  const d = Math.abs(p) < 10 && digits === 0 ? 1 : digits;
  const s = Math.abs(p).toFixed(d).replace(/\.0$/, '');
  return (p > 0.05 ? '+' : p < -0.05 ? '−' : '±') + s + '%';
}

/** Percentage points for rates ("+2.1 pts"). */
export function pts(a: number | null, b: number | null, unit: MetricUnit): string {
  if (a == null || b == null) return '—';
  const d = unit === 'ratio' ? (a - b) * 100 : a - b;
  return (d > 0 ? '+' : d < 0 ? '−' : '±') + Math.abs(d).toFixed(1) + ' pts';
}

export type Mood = 'good' | 'bad' | 'flat';
export function mood(change: number | null, polarity: Polarity, significant = true): Mood {
  if (change == null || !significant || Math.abs(change) < 0.005 || polarity === 'neutral') return 'flat';
  return (change > 0) === (polarity === 'up') ? 'good' : 'bad';
}

export const AVAILABILITY_TEXT: Record<Availability, string> = {
  ok: '',
  syncing: 'Still importing from Roblox',
  not_instrumented: 'Needs in-game tracking',
  not_eligible: 'Roblox doesn’t report this for your game yet',
  no_permission: 'Your API key doesn’t include this',
  unsupported: 'Roblox doesn’t offer this',
  error: 'Couldn’t load from Roblox',
};

export const STATUS_TEXT: Record<PointStatus, string> = {
  valid: '',
  projected: 'Projected by Roblox (bucket not finished)',
  insignificant: 'Small sample: not statistically significant',
  pending: 'Not reported by Roblox yet',
  missing: 'Roblox returned no data for this period',
};

const dayFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const dayLong = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const hourFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', timeZone: 'UTC' });
const hourLong = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
export const day = (t: number) => dayFmt.format(t);
export const dayL = (t: number) => dayLong.format(t);
export const hour = (t: number) => hourFmt.format(t) + ' UTC';
export const hourL = (t: number) => hourLong.format(t) + ' UTC';

export function ago(t: number | null | undefined, now = Date.now()): string {
  if (!t) return 'never';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return Math.round(s / 60) + 'm ago';
  if (s < 86_400) return Math.round(s / 3600) + 'h ago';
  return Math.round(s / 86_400) + 'd ago';
}
export function until(t: number | null | undefined, now = Date.now()): string {
  if (!t) return '';
  const s = Math.max(0, Math.round((t - now) / 1000));
  if (s < 60) return 'in a moment';
  if (s < 3600) return 'in ' + Math.round(s / 60) + 'm';
  return 'in ' + Math.round(s / 3600) + 'h';
}

/** Only points that are real measurements. */
export const measured = (p: RbxPoint) => p.v != null && (p.s === 'valid' || p.s === 'projected' || p.s === 'insignificant');

export function sum(points: RbxPoint[]) { let s = 0, n = 0; for (const p of points) if (p.v != null) { s += p.v; n++; } return n ? s : null; }
export function mean(points: RbxPoint[]) { const s = sum(points); const n = points.filter((p) => p.v != null).length; return s == null || !n ? null : s / n; }

/** Like-for-like before/after: the same number of whole days on each side of `t`, skipping the release day. */
export function beforeAfter(points: RbxPoint[], t: number, days = 3) {
  const D = 86_400_000;
  const day0 = Math.floor(t / D) * D;
  const pick = (from: number, to: number) => points.filter((p) => p.t >= from && p.t < to && p.v != null && p.s !== 'pending').map((p) => p.v!);
  const before = pick(day0 - days * D, day0), after = pick(day0 + D, day0 + (days + 1) * D);
  const avg = (a: number[]) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  const b = avg(before), a = avg(after);
  return { before: b, after: a, change: b && a != null ? a / b - 1 : null, complete: after.length >= days, n: after.length };
}

/** Insert explicit gaps where buckets are missing, so a chart never draws a line across days with no data. */
export function withGaps(points: RbxPoint[], step = 86_400_000): RbxPoint[] {
  const out: RbxPoint[] = [];
  const sorted = [...points].sort((a, b) => a.t - b.t);
  for (const p of sorted) {
    const prev = out[out.length - 1];
    if (prev && p.t - prev.t > step * 1.5) out.push({ t: prev.t + step, v: null, s: 'missing' });
    out.push(p);
  }
  return out;
}

/** Short labels for the metric ids that show up in reasoning panels. */
export const METRIC_LABEL: Record<string, string> = {
  ForwardD1Retention: 'Day-1 retention', ForwardD7Retention: 'Day-7 retention', ForwardD30Retention: 'Day-30 retention',
  DailyActiveUsers: 'Daily players', DailyRevenue: 'Revenue', AverageSessionLengthMinutes: 'Session length',
  AveragePlayTimeMinutesPerDAU: 'Playtime per player', ClientCrashRate15m: 'Crash rate', ClientFpsP10: 'FPS (worst 10%)',
  PayingUsersCVR: 'Payer conversion', AverageRevenuePerPayingUser: 'Spend per payer', AverageRevenuePerUser: 'Revenue per player',
  PeakConcurrentPlayers: 'Peak players', ItemMonetizationRevenue: 'Robux spent',
};
