import { productName } from './names.ts';
import type { PriceExperiment, RbxSeries, ControlTest } from '@monolith/shared';
import { all } from '../db.ts';
import { D } from './catalog.ts';
import { did, indexPoints, mean, pairedInterval, elasticity, type Range } from './stats.ts';
// Constant elasticity has no interior maximum. Suggest a small follow-up test.
export function nextPrice(current: number, elasticity: number) {
  if (elasticity === -1) return null;
  const direction = elasticity > -1 ? 1 : -1,
    step = current >= 334 ? 50 : current >= 100 ? 10 : current >= 40 ? 5 : 1;
  const target =
    direction > 0 ? Math.floor((current + 1) / step + 1) * step - 1 : Math.ceil((current + 1) / step - 1) * step - 1;
  return target > 0 && Math.abs(target - current) <= current * 0.15 ? target : null;
}
export function experiments(id: string, lines: RbxSeries[], end: number) {
  const snapshots = new Map<string, { t: number; price: number; name: string }[]>();
  for (const r of all<{ k: string; t: number; data: string }>(
    'SELECT k,t,data FROM rb_prices WHERE game=? ORDER BY t',
    id,
  )) {
    const { name, priceRobux } = JSON.parse(r.data),
      list = snapshots.get(r.k) ?? [];
    if (list.at(-1)?.price !== priceRobux) list.push({ t: r.t, price: priceRobux, name });
    snapshots.set(r.k, list);
  }
  const results: { item: PriceExperiment; control?: ControlTest; range?: Range; line?: RbxSeries }[] = [];
  for (const [productKey, list] of snapshots)
    for (const [i, s] of list.entries()) {
      const prev = list[i - 1],
        next = list[i + 1],
        priceBefore = prev?.price,
        priceAfter = s.price;
      if (!prev || !priceBefore || priceBefore <= 0 || !(priceAfter > 0)) continue;
      const item: PriceExperiment = {
        productKey,
        name: productName(productKey, s.name),
        changedAt: s.t,
        priceBefore,
        priceAfter,
        unitsBefore: null,
        unitsAfter: null,
        revenueBefore: null,
        revenueAfter: null,
        elasticity: null,
        verdict: 'too_early',
        suggestedPrice: null,
        note: 'Need a complete matched week and sufficient sales at both prices.',
      };
      const result: (typeof results)[number] = { item };
      results.push(result);
      const line = lines.find((l) => l.dims.ProductKey === productKey),
        start = Math.ceil(s.t / D) * D,
        shift = start === s.t ? 7 * D : 14 * D;
      if (!line || prev.t > start - shift || Math.min(end, next?.t ?? end) < start + 7 * D) continue;
      const data = indexPoints(line.points),
        before: number[] = [],
        after: number[] = [];
      for (let t = start; t < start + 7 * D; t += D) {
        const a = data.get(t - shift),
          b = data.get(t);
        if (a !== undefined && b !== undefined) {
          before.push(a);
          after.push(b);
        }
      }
      if (before.length !== 7) continue;
      const revenueBefore = mean(before),
        revenueAfter = mean(after),
        unitsBefore = revenueBefore / priceBefore,
        unitsAfter = revenueAfter / priceAfter;
      const e = elasticity(unitsBefore, unitsAfter, priceBefore, priceAfter);
      Object.assign(item, { revenueBefore, revenueAfter, unitsBefore, unitsAfter, elasticity: e });
      if (Math.min(unitsBefore, unitsAfter) < 20 || e === null) continue;
      const floor = 1.645 * Math.sqrt((unitsBefore * priceBefore ** 2 + unitsAfter * priceAfter ** 2) / 7);
      const interval = pairedInterval(
        after.map((x, j) => x - before[j]!),
        floor,
      );
      result.line = line;
      result.range = interval;
      const demand = pairedInterval(
        after.map((x, j) => x / priceAfter - before[j]! / priceBefore),
        1.645 * Math.sqrt((unitsBefore + unitsAfter) / 7),
      );
      const credible = demand[0] * demand[1] > 0 && e < 0 && Math.abs(priceAfter / priceBefore - 1) >= 0.1;
      // Only use products with a stable observed price and stable, substantial sales.
      for (const peer of lines) {
        const key = peer.dims.ProductKey!,
          records = snapshots.get(key);
        if (
          peer === line ||
          !records?.some((r) => r.t <= start - shift && r.price > 0) ||
          records.some((r) => r.t > start - shift && r.t < start + 7 * D)
        )
          continue;
        const values = indexPoints(peer.points);
        if (
          !before.every((_, j) => {
            const a = values.get(start + j * D - shift),
              b = values.get(start + j * D);
            return a && b && a >= 500 && Math.abs(b / a - 1) < 0.1;
          })
        )
          continue;
        result.control = did(
          line,
          peer,
          item.name,
          productName(key, records.at(-1)!.name),
          s.t,
          start + 7 * D,
          list.map((r) => r.t),
          credible,
          floor,
        );
        break;
      }
      const controlled = result.control?.interval ?? interval;
      if (result.control?.interval) result.range = controlled;
      item.verdict =
        Math.abs(revenueAfter / revenueBefore - 1) < 0.08
          ? 'inconclusive'
          : interval[0] > 0 && controlled[0] > 0
            ? 'keep'
            : interval[1] < 0 && controlled[1] < 0
              ? 'revert'
              : 'inconclusive';
      if (
        credible &&
        item.verdict !== 'inconclusive' &&
        !next &&
        demand.every((d) => ((1 + d / unitsBefore) * priceAfter) / priceBefore > 1 === (item.verdict === 'keep'))
      )
        item.suggestedPrice = nextPrice(priceAfter, e);
      item.note =
        'Estimated daily change R$ ' +
        interval.map(Math.round).join(' to ') +
        '. ' +
        (result.control?.verdict.replace('_', ' ') ?? 'Causality inconclusive without a stable comparison') +
        '. Assumes listed price per sale and stable placement.' +
        (item.suggestedPrice
          ? ' The model extrapolates to a boundary. R$ ' +
            item.suggestedPrice +
            ' is a cautious next test, not an estimated optimum.'
          : '');
    }
  return results.sort((a, b) => b.item.changedAt - a.item.changedAt);
}
