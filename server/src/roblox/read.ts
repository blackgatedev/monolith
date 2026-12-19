export { adReport } from './ads.ts';
import { productName, stepName } from './names.ts';
import { z } from 'zod';
import {
  RBX_RANGE_MS,
  type RbxGame,
  type RbxPoint,
  type RbxRange,
  type RbxSeries,
  type RbxOverview,
  type RbxGranularity,
  type ProductsResult,
  type BehaviorResult,
  type JourneyStat,
  type CohortGrid,
  type HealthScore,
  type PlaceVersion,
  type Availability,
  type RbxProduct,
} from '@monolith/shared';
import { all, get } from '../db.ts';
import { bad } from '../http.ts';
import { state, insights, type Row } from './store.ts';
import { D, H, defs } from './catalog.ts';
import { day } from './fake.ts';
import { tag, type Report } from './store.ts';
import { valid, sum, mean, change, testWindow } from './stats.ts';
export const range = z.object({ range: z.enum(['24h', '7d', '28d', '90d', '365d']).default('28d') });
export const query = z
  .object({
    metrics: z.array(z.string().max(100)).min(1).max(32),
    granularity: z.enum(['minute', 'halfHour', 'hour', 'day', 'week', 'month', 'none']),
    from: z.int().nonnegative(),
    to: z.int().positive().max(8640000000000000),
    breakdown: z.string().max(80).optional(),
    filter: z.record(z.string().regex(/^[A-Za-z]\w{0,70}$/), z.string().max(256)).optional(),
  })
  .refine((q) => q.to > q.from);
type Labeled = RbxSeries & { labels?: Record<string, string> };
export function funnelLabel(l: Labeled) {
  const v = l.dims.FunnelStep!;
  return l.labels?.FunnelStep ?? (/^\d+\s+\D/.test(v) ? stepName(v) : v);
}
export function raw(id: string, m: string, g: RbxGranularity, from: number, to: number, dims: string[] = []) {
  const groups = new Map<string, Labeled>();
  const labels = state<Record<string, Record<string, string>>>(id, 'labels:' + m, {});
  const where = dims.length ? "k<>'{}'" : "k='{}'";
  const rows = all<RbxPoint & { k: string }>(
    'SELECT k,t,v,s FROM rb_points WHERE game=? AND m=? AND g=? AND t>=? AND t<? AND ' +
      where +
      ' ORDER BY t LIMIT 100001',
    id,
    m,
    g,
    from,
    to,
  );
  if (rows.length > 100000) throw bad('range_too_large');
  for (const { k, t, v, s } of rows) {
    let line = groups.get(k);
    if (!line) {
      const d = JSON.parse(k);
      if (Object.keys(d).length !== dims.length || !dims.every((key) => Object.hasOwn(d, key))) continue;
      line = {
        ...(labels[k] ? { labels: labels[k] } : {}),
        metric: m,
        granularity: g,
        dims: d,
        points: [],
        availability: 'ok',
      };
      groups.set(k, line);
    }
    line.points.push({ t, v, s });
  }
  return [...groups.values()];
}
export const values = (a: RbxPoint[]) => a.filter(valid).map((p) => p.v);
export const total = (a: RbxPoint[]) => (a.some(valid) ? sum(values(a)) : null);
const additive = (m: string) =>
  /^(DailyRevenue|ItemMonetizationRevenue|TotalPlayTimeHours|Visits|SponsoredAdsSpendUsd|ServerCrashCount|TotalAbuseReports|DataStoreRequestsByStatus|EconomyTransactionAmount|CustomEventCount)$/.test(
    m,
  );
export const report = (g: RbxGame, m: string, gran: string, dims: string[] = []) =>
  state<Report>(g.id, tag(m, gran, dims), {
    availability: g.sync.lastSyncAt ? 'unsupported' : 'syncing',
    through: null,
    delay: 0,
    checked: 0,
  });
const freshness = (g: RbxGame) => ({
  lastSyncAt: g.sync.lastSyncAt,
  dailyThrough: report(g, 'DailyActiveUsers', 'day').through,
  hourlyThrough: report(g, 'ItemMonetizationRevenue', 'hour').through,
});
export function series(g: RbxGame, q: z.infer<typeof query>, full = false) {
  const { from, to, granularity: gran, filter = {}, breakdown } = q;
  const unit = { day: D, hour: H, week: 7 * D, minute: 60000, halfHour: H / 2, none: 0, month: 0 }[gran];
  if (unit && ((to - from) / unit) * q.metrics.length > 40000) throw bad('range_too_large');
  const dims = [...new Set([...Object.keys(filter), ...(breakdown ? [breakdown] : [])])];
  return {
    freshness: freshness(g),
    series: q.metrics.flatMap((m): RbxSeries[] => {
      const info = report(g, m, gran, [...dims]);
      if (g.sync.status === 'key_invalid' || g.sync.error === 'no_permission') info.availability = 'no_permission';
      if ((!full || !info.checked) && (!defs.has(m) || !defs.get(m)?.granularities.includes(gran)))
        info.availability = 'unsupported';
      const lines = raw(g.id, m, gran, from, to, dims).filter((l) =>
        Object.entries(filter).every(([k, v]) => l.dims[k] === v),
      );
      if (!lines.length)
        lines.push({ metric: m, granularity: gran, dims: filter, points: [], availability: info.availability });
      lines.sort((a, b) => (total(b.points) ?? 0) - (total(a.points) ?? 0));
      if (!full && lines.length > 12 && breakdown) {
        const rest = lines.splice(12),
          buckets = new Map<number, RbxPoint[]>();
        for (const l of rest)
          for (const p of l.points) {
            const a = buckets.get(p.t) ?? [];
            a.push(p);
            buckets.set(p.t, a);
          }
        lines.push({
          metric: m,
          granularity: gran,
          dims: { ...filter, [breakdown]: 'Other' },
          availability: additive(m) ? 'ok' : 'unsupported',
          points: [...buckets].map(([t, a]) =>
            a.length === rest.length && a.every(valid) && additive(m)
              ? { t, v: total(a), s: 'valid' }
              : { t, v: null, s: 'missing' },
          ),
        });
      }
      for (const line of lines) {
        if (info.availability !== 'ok') line.availability = info.availability;
        if (info.availability === 'ok' && gran === 'day' && info.checked && Date.now() - info.checked > 2 * D)
          line.detail = 'Reporting is delayed.';
        if (line.availability !== 'ok' || !unit || gran === 'week') continue;
        const byTime = new Map(line.points.map((p) => [p.t, p]));
        line.points = [];
        for (let t = Math.ceil(from / unit) * unit; t < to; t += unit)
          line.points.push(
            byTime.get(t) ?? { t, v: null, s: t + unit + info.delay > Date.now() ? 'pending' : 'missing' },
          );
      }
      return lines;
    }),
  };
}
export const emptyHealth: HealthScore = {
  score: null,
  components: [],
  headline: 'Waiting for enough comparable days.',
  trend: 'unknown',
};
export function overview(g: RbxGame, r: RbxRange): RbxOverview {
  const span = RBX_RANGE_MS[r],
    end = r === '24h' ? Math.floor(Date.now() / H) * H : day(),
    gran = r === '24h' ? 'hour' : 'day';
  const list = insights(g.id),
    metrics =
      gran === 'hour'
        ? ['ItemMonetizationRevenue', 'PeakConcurrentPlayers', 'ClientFpsP10', 'ClientCrashRate15m']
        : [
            'DailyActiveUsers',
            'DailyRevenue',
            'ForwardD1Retention',
            'AveragePlayTimeMinutesPerDAU',
            'PeakConcurrentPlayers',
            'PayingUsersCVR',
            'AverageRevenuePerUser',
            'Visits',
          ];
  const lines = series(g, {
    metrics,
    granularity: gran,
    from: end - Math.max(2 * span + 5 * D, gran === 'day' ? 31 * D : 0),
    to: end,
  }).series;
  return {
    game: g,
    range: r,
    ...state(g.id, 'outlook', {}),
    health: state(g.id, 'health', emptyHealth),
    freshness: freshness(g),
    attention: list.filter((i) => i.tone !== 'win').slice(0, 8),
    wins: list.filter((i) => i.tone === 'win').slice(0, 6),
    versions: state<PlaceVersion[]>(g.id, 'versions', []).filter((v) => v.createdAt >= end - span),
    kpis: lines.map((l) => {
      const m = defs.get(l.metric)!,
        spark = l.points.filter((p) => p.t >= end - span);
      const cutoff = Math.min(end, (report(g, m.id, gran).through ?? end) + (gran === 'day' ? D : H));
      const agg = (a: RbxPoint[]) =>
        !a.length || !a.every(valid)
          ? null
          : additive(m.id)
            ? total(a)
            : m.id === 'PeakConcurrentPlayers'
              ? Math.max(...values(a))
              : mean(values(a));
      const period = (until: number) => {
        const a = l.points.filter((p) => p.t >= until - span && p.t < until);
        return a.length === span / (gran === 'day' ? D : H) ? agg(a) : null;
      };
      const value = period(cutoff),
        previous = period(cutoff - span);
      const test = gran === 'day' ? testWindow(l.points, cutoff - D) : null;
      return {
        metric: m.id,
        label: m.label,
        unit: m.unit,
        polarity: m.polarity,
        value,
        previous,
        change: change(value, previous),
        significant:
          !!test?.significant &&
          value !== null &&
          previous !== null &&
          !!lines[0]?.points.slice(-2).every((p) => valid(p) && p.v >= 500),
        detail: cutoff < end ? 'Finalized through ' + new Date(cutoff - 1).toISOString().slice(0, 10) : undefined,
        band: test?.band ?? null,
        spark,
        availability: l.availability,
      };
    }),
  };
}
export function products(g: RbxGame, r: RbxRange): ProductsResult {
  const end = Math.floor(Date.now() / H) * H,
    span = RBX_RANGE_MS[r],
    from = end - span;
  const availability = report(g, 'ItemMonetizationRevenue', 'hour', ['ProductKey']).availability;
  const long = span > 14 * D;
  const lines = raw(
    g.id,
    'ItemMonetizationRevenue',
    long ? 'day' : 'hour',
    long ? day() - 2 * span : from - span,
    long ? day() : end,
    ['ProductKey'],
  );
  const cutoff = long ? day() - span : from;
  const totalRevenue = total(
    raw(g.id, 'ItemMonetizationRevenue', long ? 'day' : 'hour', cutoff, long ? day() : end)[0]?.points ?? [],
  );
  const rawHours = new Map(
    (long ? raw(g.id, 'ItemMonetizationRevenue', 'hour', from, end, ['ProductKey']) : []).map((l) => [
      l.dims.ProductKey,
      l.points,
    ]),
  );
  const products = lines
    .map((l): RbxProduct => {
      const key = l.dims.ProductKey!,
        row = get<Row>('SELECT data FROM rb_prices WHERE game=? AND k=? ORDER BY t DESC LIMIT 1', g.id, key);
      const revenue = total(l.points.filter((p) => p.t >= cutoff)),
        points = long ? (rawHours.get(key) ?? []) : l.points.filter((p) => p.t >= from);
      return {
        key,

        kind: 'other',
        priceRobux: null,
        iconUrl: null,
        forSale: null,
        ...(row ? JSON.parse(row.data) : {}),
        name: productName(key, row && JSON.parse(row.data).name),
        points,
        revenue,
        previousRevenue: total(l.points.filter((p) => p.t < cutoff)),
        share: totalRevenue && revenue !== null ? revenue / totalRevenue : null,
      };
    })
    .sort((a, b) => (b.revenue ?? 0) - (a.revenue ?? 0));
  return { availability, products, totalRevenue, detail: 'Totals cover reported hours only.' };
}
export function behavior(g: RbxGame, r: RbxRange): BehaviorResult {
  const end = day(),
    from = end - RBX_RANGE_MS[r];
  const read = (m: string, d: string[], gran: RbxGranularity = 'day') => raw(g.id, m, gran, from, end, d);
  const steps = raw(g.id, 'FunnelUserTotalCount', 'none', end - 7 * D, end, ['FunnelName', 'FunnelStep']);
  const events = read('CustomEventCountUser', ['CustomEventName']),
    counts = read('EconomyTransactionCount', ['FlowType', 'ItemSku']);
  const fallback: Availability = g.sync.lastSyncAt ? 'unsupported' : 'syncing';
  return {
    availability: {
      funnels: state(g.id, 'FunnelName', fallback),
      customEvents: state(g.id, 'CustomEventName', fallback),
      economy: report(g, 'EconomyTransactionAmount', 'day', ['FlowType', 'ItemSku']).availability,
      journeys: state(g.id, 'JourneyName', fallback),
    },
    journeys: journeys(g, end),
    funnels: [...new Set(steps.map((l) => l.dims.FunnelName!))].map((name) => {
      const lines = steps
        .filter((l) => l.dims.FunnelName === name)
        .sort((a, b) => a.dims.FunnelStep!.localeCompare(b.dims.FunnelStep!, undefined, { numeric: true }));
      const users = lines.map((l) => {
        const p = l.points.at(-1);
        return p && valid(p) ? p.v : null;
      });
      return {
        name,
        availability: 'ok',
        steps: lines.map((l, i) => {
          const n = users[i]!,
            prev = users[i - 1],
            next = users[i + 1];
          return {
            step: Number.parseInt(l.dims.FunnelStep!, 10) || i + 1,
            name: funnelLabel(l),
            users: n,
            completionRate: n !== null && prev ? n / prev : null,
            churnRate: n && next != null ? 1 - next / n : null,
          };
        }),
      };
    }),
    customEvents: read('CustomEventCount', ['CustomEventName']).map((l) => ({
      name: l.dims.CustomEventName!,
      points: l.points,
      count: total(l.points),
      users:
        events
          .find((a) => a.dims.CustomEventName === l.dims.CustomEventName)
          ?.points.filter(valid)
          .at(-1)?.v ?? null,
    })),
    economy: read('EconomyTransactionAmount', ['FlowType', 'ItemSku']).map((l) => ({
      flow: l.dims.FlowType?.toLowerCase() === 'sink' ? 'sink' : 'source',
      sku: l.dims.ItemSku!,
      amount: total(l.points),
      count: total(counts.find((a) => JSON.stringify(l.dims) === JSON.stringify(a.dims))?.points ?? []),
    })),
  };
}
/** Journeys from the latest 7-day snapshot of FromNode → ToNode transitions. */
function journeys(g: RbxGame, end: number): JourneyStat[] {
  const latest = (l: RbxSeries) => {
    const p = l.points.filter(valid).at(-1);
    return p ? p.v : null;
  };
  const edges = raw(g.id, 'JourneyTransitionCount', 'none', end - 35 * D, end, ['JourneyName', 'FromNode', 'ToNode']);
  const totals = raw(g.id, 'JourneyTotalUsers', 'none', end - 35 * D, end, ['JourneyName']);
  return [...new Set(edges.map((l) => l.dims.JourneyName!))]
    .map((name) => {
      const transitions = edges
        .filter((l) => l.dims.JourneyName === name)
        .map((l) => ({ from: l.dims.FromNode!, to: l.dims.ToNode!, users: latest(l) ?? 0 }))
        .filter((t) => t.users > 0);
      const inflow = new Map<string, number>(),
        outflow = new Map<string, number>();
      for (const t of transitions) {
        inflow.set(t.to, (inflow.get(t.to) ?? 0) + t.users);
        outflow.set(t.from, (outflow.get(t.from) ?? 0) + t.users);
      }
      // Depth by breadth-first walk from the synthetic entry node.
      const depth = new Map<string, number>([['__entry__', 0]]);
      for (let changed = true, guard = 0; changed && guard < 50; guard++) {
        changed = false;
        for (const t of transitions) {
          const d = depth.get(t.from);
          if (d !== undefined && !depth.has(t.to)) {
            depth.set(t.to, d + 1);
            changed = true;
          }
        }
      }
      const nodes = [...inflow.keys()]
        .filter((n) => n !== '__entry__' && !n.startsWith('__exit'))
        .map((n) => {
          const users = inflow.get(n) ?? 0,
            next = outflow.get(n) ?? 0,
            dropOff = Math.max(0, users - next);
          return { name: n, depth: depth.get(n) ?? 99, users, next, dropOff, dropRate: users ? dropOff / users : null };
        })
        .sort((a, b) => a.depth - b.depth || b.users - a.users);
      const total = totals.find((l) => l.dims.JourneyName === name);
      return { name, users: total ? latest(total) : (outflow.get('__entry__') ?? null), nodes, transitions };
    })
    .sort((a, b) => (b.users ?? 0) - (a.users ?? 0));
}
export function cohorts(g: RbxGame, granularity: 'day' | 'week'): CohortGrid {
  const daily = granularity === 'day',
    m = daily ? 'DailyCohortRetention' : 'WeeklyCohortRetention',
    d = daily ? 'CohortDay' : 'CohortWeek';
  // No cohort-size companion. First arrivals are unique across days, so sum New DAU over each UTC week.
  const unit = daily ? D : 7 * D,
    start = day() - (daily ? 10 : 56) * D;
  const arrivals = new Map(
    raw(g.id, 'DailyActiveUsers', 'day', start, day(), ['IsNewUser'])
      .find((l) => l.dims.IsNewUser === 'true')
      ?.points.filter(valid)
      .map((p) => [p.t, p.v]),
  );
  function size(t: number) {
    let count = 0;
    for (let u = t; u < t + unit; u += D) {
      if (!arrivals.has(u)) return null;
      count += arrivals.get(u)!;
    }
    return count;
  }
  const rows = new Map<number, (number | null)[]>();
  for (const l of raw(g.id, m, granularity, start, day(), [d])) {
    const n = Number(l.dims[d]);
    if (!Number.isInteger(n) || n < 0 || n > 365) continue;
    for (const p of l.points) {
      const a = rows.get(p.t) ?? [1];
      while (a.length <= n) a.push(null);
      if (n > 0) a[n] = valid(p) && p.t + (n + 1) * unit <= day() ? p.v : null;
      rows.set(p.t, a);
    }
  }
  return {
    granularity,
    availability: report(g, m, granularity, [d]).availability,
    rows: [...rows]
      .map(([cohort, values]) => ({ cohort, size: size(cohort), values }))
      .sort((a, b) => a.cohort - b.cohort),
  };
}
