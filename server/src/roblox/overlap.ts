import { productName } from './names.ts';
import type { ControlTest, RbxSeries, PlaceVersion, PriceExperiment } from '@monolith/shared';
import { D } from './catalog.ts';
import { indexPoints, valid } from './stats.ts';
type Event = { key: string; label: string; at: number };
export function eventsFor(
  versions: PlaceVersion[],
  spend: Map<number, number>,
  prices: PriceExperiment[],
  products: RbxSeries[],
  partitions: RbxSeries[][],
  names = new Map<string, string>(),
  campaigns: { at: number; label: string }[] = [],
) {
  const events: Event[] = versions.map((v) => ({
    at: v.createdAt,
    key: 'release:' + v.versionNumber,
    label: 'v' + v.versionNumber + ' shipped',
  }));
  for (const p of prices)
    events.push({
      key: 'price:' + p.productKey,
      at: p.changedAt,
      label: p.name + ' price changed from R$ ' + p.priceBefore + ' to ' + p.priceAfter,
    });
  for (const e of campaigns) events.push({ ...e, at: Math.floor(e.at / D) * D, key: 'ads' });
  for (const [at, v] of spend) {
    if (campaigns.some((e) => Math.abs(e.at - at) < 2 * D)) continue;
    const old = spend.get(at - D),
      next = spend.get(at + D);
    if (old === undefined || next === undefined) continue;
    const up = v > 0 && v >= old * 2 && next >= v * 0.7,
      down = old > 0 && v <= old * 0.5 && next <= old * 0.5;
    if (up || down)
      events.push({
        at,
        key: 'ads',
        label: 'Sponsored spend ' + (up ? (old ? 'stepped up' : 'started') : v ? 'stepped down' : 'stopped'),
      });
  }
  const history = new Set(products.flatMap((l) => l.points.filter(valid).map((p) => p.t)));
  for (const l of products) {
    const first = l.points.find((p) => valid(p) && p.v > 0);
    if (!first || l.points.some((p) => p.t < first.t && !valid(p))) continue;
    if (Array.from({ length: 7 }, (_, i) => history.has(first.t - (i + 1) * D)).every(Boolean))
      events.push({
        key: 'first:' + l.dims.ProductKey,
        label: 'First sales of ' + productName(l.dims.ProductKey!, names.get(l.dims.ProductKey!)),
        at: first.t,
      });
  }
  const seen = new Set<number>();
  for (const partition of partitions) {
    if (partition.length < 2) continue;
    const maps = partition.map((l) => indexPoints(l.points));
    const dip = (t: number) =>
      maps.every(
        (m) =>
          m.get(t)! >= 100 &&
          m.get(t - 7 * D)! >= 500 &&
          m.get(t)! < 0.8 * m.get(t - 7 * D)! &&
          m.get(t)! < 0.8 * m.get(t - 14 * D)!,
      );
    for (const at of maps[0]!.keys())
      if (!seen.has(at) && dip(at) && !dip(at - D)) {
        seen.add(at);
        events.push({
          key: 'common',
          at,
          label: 'DAU fell across all ' + Object.keys(partition[0]!.dims)[0] + ' groups (possible Roblox-wide dip)',
        });
      }
  }
  return events.sort((a, b) => a.at - b.at);
}
export function audit(test: ControlTest, events: Event[], trigger: string) {
  const times = test.treated.map((p) => p.t);
  const from = Math.min(...times, test.at),
    until = Math.max(...times, test.at) + D;
  test.confounders = events
    .filter((e) => e.at >= from && e.at < until && !(e.key === trigger && e.at === test.at))
    .map(({ label, at }) => ({ label, at }));
  if (test.timingOk === false) test.verdict = 'inconclusive';
  else if (test.confounders.length && test.verdict === 'likely_causal') test.verdict = 'plausible';
  return [
    ...(test.timingOk === false ? ['The treated series began changing before the trigger.'] : []),
    ...test.confounders.map(
      (e) => 'Overlapping event on ' + new Date(e.at).toISOString().slice(0, 10) + ' — ' + e.label + '.',
    ),
  ];
}
