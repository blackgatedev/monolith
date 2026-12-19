import type { RbxPoint, Forecast, Pacing, ReleaseWatch, PlaceVersion } from '@monolith/shared';
import { defs, D, H } from './catalog.ts';
import { valid, mean, median, sd, sum, indexPoints, cosine, pairedInterval, type Range } from './stats.ts';
const seq = (n: number) => Array.from({ length: n }, (_, i) => i);
const bounds = (a: number[]): Range => [Math.min(...a), Math.max(...a)];
export function pace(metric: string, points: RbxPoint[], today: number): Pacing | null {
  const data = indexPoints(points),
    peak = metric === 'PeakConcurrentPlayers';
  function curve(t: number) {
    const out: number[] = [];
    for (const i of seq(24)) {
      const v = data.get(t + i * H);
      if (v === undefined) break;
      const prev = out.at(-1) ?? 0;
      out.push(peak ? Math.max(v, prev) : v + prev);
    }
    return out;
  }
  const current = curve(today),
    i = current.length - 1,
    history = seq(6)
      .map((n) => curve(today - (n + 1) * 7 * D))
      .filter((c) => c.length === 24);
  if (i < 0 || history.length < 4) return null;
  const actual = current[i]!,
    past = history.map((c) => c[i]!),
    band = bounds(past),
    expected = median(past);
  const project = history.filter((c) => c[i]! > 0).map((c) => (actual * c[23]!) / c[i]!);
  const def = defs.get(metric)!;
  return {
    metric,
    label: def.label,
    unit: def.unit,
    actual,
    expected,
    band,
    through: today + i * H,
    projected: project.length >= 4 ? bounds(project) : null,
    today: current.map((v, j) => ({ t: today + j * H, v, s: 'valid' })),
    typical: seq(24).map((j) => ({ t: today + j * H, v: median(history.map((c) => c[j]!)), s: 'projected' })),
    verdict: actual < band[0] ? 'behind' : actual > band[1] ? 'ahead' : 'on_track',
  };
}
export function monthly(history: RbxPoint[], today: number): Forecast | null {
  const metric = 'DailyRevenue',
    def = defs.get(metric)!,
    date = new Date(today);
  const month = (offset: number) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1);
  const points: RbxPoint[] = history.filter(valid).filter((p) => p.t < today),
    data = indexPoints(points);
  function total(from: number, to: number) {
    let n = 0;
    for (let t = from; t < to; t += D) {
      const v = data.get(t);
      if (v === undefined) return null;
      n += v;
    }
    return n;
  }
  const monthToDate = total(month(0), today);
  if (monthToDate === null) return null;
  let projected = monthToDate,
    variance = 0;
  const bands: Forecast['bands'] = [];
  for (let i = 0; i < 7; i++) {
    const sample = seq(8)
      .map((j) => data.get(today + i * D - (j + 1) * 7 * D))
      .filter((v) => v !== undefined);
    if (sample.length < 4) return null;
    const v = mean(sample),
      sigma = sd(sample),
      width = 1.282 * sigma * Math.sqrt(1 + 1 / sample.length);
    let count = 0;
    for (let t = today + i * D; t < month(1); t += 7 * D) {
      count++;
      projected += v;
      points.push({ t, v, s: 'projected' });
      bands.push({ t, low: Math.max(0, v - width), high: v + width });
    }
    // Future residuals plus shared uncertainty in each weekday mean.
    variance += sigma ** 2 * (count + count ** 2 / sample.length);
  }
  const width = 1.282 * Math.sqrt(variance),
    previous = seq(12)
      .map((i) => total(month(-1 - i), month(-i)))
      .filter((n) => n !== null);
  const last = total(month(-1), month(0));
  const note =
    (previous.length >= 2 && projected > Math.max(...previous)
      ? 'On pace for the best of ' + (previous.length + 1) + ' months. '
      : '') +
    (last ? Math.round(100 * (projected / last - 1)) + '% vs last month. ' : '') +
    '80% seasonal estimate assumes stable, independent daily deviations.';
  return {
    metric,
    label: def.label,
    unit: def.unit,
    monthToDate,
    projected,
    note,
    interval: [Math.max(monthToDate, projected - width), projected + width],
    points: points.sort((a, b) => a.t - b.t),
    bands: bands.sort((a, b) => a.t - b.t),
  };
}
export const watchMetrics = ['ClientCrashRate15m', 'ClientFpsP10', 'PeakConcurrentPlayers', 'ItemMonetizationRevenue'];
export function watch(
  versions: PlaceVersion[],
  hourly: (m: string) => RbxPoint[],
  bad: Set<number>,
  now: number,
): ReleaseWatch | null {
  const [latest, prev] = versions;
  if (!latest || latest.createdAt > now || now - latest.createdAt > 72 * H) return null;
  const start = (v: PlaceVersion) => Math.ceil(v.createdAt / H) * H;
  const hoursIn = Math.floor((now - latest.createdAt) / H),
    n = Math.min(12, Math.floor((now - start(latest)) / H));
  const data = watchMetrics.map((m) => indexPoints(hourly(m)));
  function sample(v: PlaceVersion, j: number) {
    const values = data[j]!,
      a: number[] = [],
      base: number[] = [];
    for (const i of seq(n)) {
      const t = start(v) + i * H,
        x = values.get(t),
        b = values.get(t - D);
      if (
        x === undefined ||
        b === undefined ||
        b <= 0 ||
        versions.some((other) => other.createdAt > v.createdAt && other.createdAt < t + H)
      )
        break;
      a.push(x);
      base.push(b);
    }
    return { a, base };
  }
  const checks: ReleaseWatch['checks'] = watchMetrics.map((metric, j) => {
    const def = defs.get(metric)!,
      { a, base } = sample(latest, j),
      prior = prev ? sample(prev, j).a : [];
    const count = Math.min(a.length, prior.length),
      current = count ? mean(a.slice(0, count)) : null,
      before = count ? mean(prior.slice(0, count)) : null;
    const change = current !== null && before ? current / before - 1 : null;
    const sign = j === 0 ? 1 : -1,
      threshold = [0.35, 0.12, 0.2, 0.2][j]!;
    const lower = (ref: number[]) => pairedInterval(a.slice(0, count).map((x, i) => sign * (x / ref[i]! - 1)))[0];
    const ready =
      count >= 4 &&
      change !== null &&
      prior.slice(0, count).every((x) => x > 0) &&
      sample(latest, 2)
        .a.slice(0, count)
        .filter((x) => x >= 100).length === count &&
      sample(prev!, 2)
        .a.slice(0, count)
        .filter((x) => x >= 100).length === count &&
      (j !== 3 || Math.min(current!, before!) >= 500);
    return {
      metric,
      label: def.label,
      unit: def.unit,
      polarity: def.polarity,
      now: current,
      before,
      change,
      status: !ready
        ? 'pending'
        : lower(base) > threshold && lower(prior) > threshold
          ? 'bad'
          : Math.max(lower(base), lower(prior)) > threshold
            ? 'watch'
            : 'ok',
    };
  });
  let resemblesBad: ReleaseWatch['resemblesBad'] = null;
  for (const v of versions.slice(1).filter((v) => bad.has(v.versionNumber))) {
    const x: number[] = [],
      y: number[] = [];
    for (const j of seq(4)) {
      const a = sample(latest, j),
        b = sample(v, j);
      for (const i of seq(Math.min(a.a.length, b.a.length))) {
        x.push(a.a[i]! / a.base[i]! - 1);
        y.push(b.a[i]! / b.base[i]! - 1);
      }
    }
    const similarity = cosine(x, y);
    if (x.length >= 12 && similarity > (resemblesBad?.similarity ?? 0))
      resemblesBad = { versionNumber: v.versionNumber, similarity };
  }
  const concern = checks.filter((c) => c.status === 'bad').length;
  return {
    versionNumber: latest.versionNumber,
    shippedAt: latest.createdAt,
    hoursIn,
    checks,
    resemblesBad,
    verdict:
      concern >= 2 && checks.slice(0, 2).some((c) => c.status === 'bad')
        ? 'regressing'
        : concern || checks.some((c) => c.status === 'watch')
          ? 'watch'
          : checks.some((c) => c.status === 'pending')
            ? 'too_early'
            : 'healthy',
  };
}
