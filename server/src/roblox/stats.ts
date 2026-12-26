import type { ControlTest, RbxSeries, RbxPoint } from '@monolith/shared';
import { defs, D } from './catalog.ts';
export const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
export const mean = (a: number[]) => sum(a) / a.length;
export function median(a: number[]) {
  const s = a.slice().sort((x, y) => x - y);
  return (s[Math.floor(s.length / 2)]! + s[Math.floor((s.length - 1) / 2)]!) / 2;
}
export const valid = (p: RbxPoint): p is RbxPoint & { v: number } =>
  p.s === 'valid' && p.v !== null && Number.isFinite(p.v);
export const change = (a: number | null, b: number | null) => (a !== null && b ? a / b - 1 : null);
export function decompose(now: number[], before: number[]) {
  if (now.length !== 3 || before.length !== 3 || [...now, ...before].some((n) => !(n > 0))) return null;
  return now.map((n, i) => Math.log(n / before[i]!));
}
export function testWindow(points: RbxPoint[], end: number, minEffect = 0.15) {
  const map = new Map(points.filter(valid).map((p) => [p.t, p.v]));
  const days = [end - D, end].map((t) => {
    const sample = [1, 2, 3, 4].map((n) => map.get(t - n * 7 * D)).filter((x) => x !== undefined);
    const observed = map.get(t);
    if (sample.length < 3 || observed === undefined) return null;
    const baseline = median(sample),
      noise = Math.max(1.4826 * median(sample.map((x) => Math.abs(x - baseline))), Math.abs(baseline) * 0.04, 1e-8);
    const delta = observed - baseline;
    return { observed, baseline, noise, z: delta / noise, effect: baseline ? delta / baseline : 0 };
  });
  const [a, b] = days;
  if (!a || !b) return null;
  const baseline = (a.baseline + b.baseline) / 2,
    observed = (a.observed + b.observed) / 2,
    width = (1.96 * (a.noise + b.noise)) / 2;
  const score = Math.min(Math.abs(a.z), Math.abs(b.z));
  return {
    baseline,
    observed,
    change: change(observed, baseline),
    score,
    band: { low: Math.max(0, baseline - width), high: baseline + width },
    significant: a.z * b.z > 0 && score >= 3.5 && Math.min(Math.abs(a.effect), Math.abs(b.effect)) >= minEffect,
  };
}
export function forecast(points: RbxPoint[], t: number) {
  const sample = points
    .filter((p) => p.t < t && p.t >= t - 28 * D && (t - p.t) % (7 * D) === 0)
    .filter(valid)
    .map((p) => p.v);
  if (sample.length < 3) return null;
  const estimate = median(sample),
    width = Math.max(0.1 * estimate, 2.96 * median(sample.map((x) => Math.abs(x - estimate))));
  return { estimate, width };
}

export type Range = [number, number];
export const indexPoints = (p: RbxPoint[]) => new Map(p.filter(valid).map((x) => [x.t, x.v]));
export const scale = (r: Range, k: number): Range => (k >= 0 ? [r[0] * k, r[1] * k] : [r[1] * k, r[0] * k]);
export const sd = (x: number[]) => {
  const m = mean(x);
  return Math.sqrt(sum(x.map((v) => (v - m) ** 2)) / Math.max(1, x.length - 1));
};
export function pairedInterval(x: number[], floor = 0): Range {
  const m = mean(x),
    width = Math.max(
      floor,
      (([0, 0, 6.314, 2.92, 2.353, 2.132, 2.015, 1.943][x.length] ?? 1.9) * sd(x)) / Math.sqrt(x.length),
    );
  return [m - width, m + width];
}
// Same offsets for all mock events. Exclude incomplete windows and known interventions.
export function did(
  a: RbxSeries,
  b: RbxSeries,
  treatedLabel: string,
  controlLabel: string,
  at: number,
  until: number,
  events: number[],
  mechanism: boolean,
  floor = 0,
): ControlTest {
  const x = indexPoints(a.points),
    y = indexPoints(b.points),
    start = Math.ceil(at / D) * D;
  const times = Array.from({ length: 7 }, (_, i) => start + i * D).filter((t) => t < until);
  // A partial launch day must not be used as the seventh pre-event day.
  const shift = at !== start && times.length === 7 ? 14 * D : 7 * D;
  function sample(t: number) {
    const out: number[] = [];
    for (const u of times) {
      const r = t + u - start,
        l = r - shift;
      if (!x.has(r) || !x.has(l) || !y.has(r) || !y.has(l)) return [];
      out.push(x.get(r)! - x.get(l)! - (y.get(r)! - y.get(l)!));
    }
    return out;
  }
  const obs = sample(start),
    effect = obs.length >= 3 ? mean(obs) : null,
    interval = effect === null ? null : pairedInterval(obs, floor);
  // Compare the last complete pre-event days with previous matching weekdays.
  const last = Math.floor(at / D) * D - D;
  function shifted(t: number) {
    const past = [1, 2, 3, 4].map((w) => x.get(t - w * 7 * D)).filter((n) => n !== undefined);
    if (past.length < 2 || !x.has(t) || !effect) return false;
    const base = median(past);
    return (
      (x.get(t)! - base) * Math.sign(effect) >
      Math.max(Math.abs(effect) * 0.35, Math.abs(base) * 0.04, 3 * median(past.map((n) => Math.abs(n - base))))
    );
  }
  const timingOk = !(shifted(last) && (shifted(last - D) || shifted(start)));
  const mocks: number[] = [];
  for (const t of x.keys()) {
    if (t + times.length * D > at || events.some((e) => e >= t - shift && e < t + times.length * D)) continue;
    const p = sample(t);
    if (p.length) mocks.push(Math.abs(mean(p)));
  }
  const placeboRate =
    effect !== null && mocks.length >= 10 ? mocks.filter((n) => n >= Math.abs(effect)).length / mocks.length : null;
  const clip = (l: RbxSeries) =>
    l.points.filter(
      (p) =>
        valid(p) &&
        ((p.t >= start - shift && p.t < start - shift + times.length * D) ||
          (p.t >= start && p.t < start + times.length * D)),
    );
  return {
    treatedLabel,
    controlLabel,
    at,
    treated: clip(a),
    control: clip(b),
    metric: a.metric,
    unit: defs.get(a.metric)!.unit,
    effect,
    interval,
    placeboRate,
    timingOk,
    confounders: [],
    verdict:
      !timingOk || !interval || interval[0] * interval[1] <= 0
        ? 'inconclusive'
        : mechanism && placeboRate !== null && placeboRate <= 0.1
          ? 'likely_causal'
          : 'plausible',
  };
}
export function contributions(
  rows: { value: string; before: number; after: number; w0: number; w1: number }[],
  totalDelta: number,
) {
  const parts = rows.map(({ value, before, after, w0, w1 }) => {
    const mix = ((after + before) * (w1 - w0)) / 2,
      rate = ((after - before) * (w1 + w0)) / 2;
    return {
      value,
      mix,
      rate,
      change: change(after, before),
      aligned: Math.max(0, (mix + rate) * Math.sign(totalDelta)),
    };
  });
  const den = Math.max(Math.abs(totalDelta), sum(parts.map((p) => p.aligned)), 1e-12);
  return parts
    .map((p) => ({ ...p, share: p.aligned / den }))
    .filter((p) => p.share > 0)
    .sort((a, b) => b.share - a.share);
}
export function cosine(x: number[], y: number[]) {
  const dot = (a: number[], b: number[]) => sum(a.map((n, i) => n * b[i]!));
  return x.length === y.length ? Math.max(0, Math.min(1, dot(x, y) / Math.sqrt(dot(x, x) * dot(y, y)) || 0)) : 0;
}
export const elasticity = (u0: number, u1: number, p0: number, p1: number) =>
  u0 > 0 && p0 > 0 && p1 !== p0 ? (u1 / u0 - 1) / (p1 / p0 - 1) : null;
