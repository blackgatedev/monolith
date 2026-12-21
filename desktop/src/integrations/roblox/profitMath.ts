// Profit math: DevEx dollar value of earned Robux (U.S. 18+ at the higher rate) minus Sponsored Ads spend.
import type { RbxSeries, SeriesResult } from '@monolith/shared';

/** DevEx USD per earned Robux. Standard rate, and the U.S. 18+ rate (from June 8, 2026, for qualifying games). */
export const DEVEX_STANDARD = 0.0038;
export const DEVEX_ADULT = 0.0054;

/** Roblox doesn't document UserO18Eligibility's values; read anything that clearly says "eligible / 18+" as eligible. */
export function isAdultValue(v: string) {
  if (/(not|non|in|un)[\s_-]?(eligible|verified)|false|^no$|under|u18|minor|unknown/i.test(v)) return false;
  return /eligible|true|^yes$|o18|18\+|adult|verified|over/i.test(v);
}

type Source = 'us' | 'all' | 'none';
export interface Day { t: number; robux: number; adultRobux: number; value: number; spend: number; net: number }

function adultByDay(r: SeriesResult | null) {
  const lines = (r?.series ?? []).filter((s) => s.availability === 'ok' && s.points.some((p) => p.v != null));
  if (!lines.length) return null;
  const m = new Map<number, number>();
  for (const s of lines) {
    const val = s.dims.UserO18Eligibility;
    for (const p of s.points) {
      if (p.v == null) continue;
      if (!m.has(p.t)) m.set(p.t, 0);
      if (val && isAdultValue(val)) m.set(p.t, m.get(p.t)! + p.v);
    }
  }
  return { m, values: [...new Set(lines.map((s) => s.dims.UserO18Eligibility).filter(Boolean))] as string[] };
}

export function computeProfit(input: { revenue?: RbxSeries; spend?: RbxSeries; usSplit: SeriesResult | null; allSplit: SeriesResult | null; qualifies: boolean }) {
  const us = adultByDay(input.usSplit), all = adultByDay(input.allSplit);
  const source: Source = !input.qualifies ? 'none' : us ? 'us' : all ? 'all' : 'none';
  const split = source === 'us' ? us : source === 'all' ? all : null;
  const spendBy = new Map((input.spend?.points ?? []).map((p) => [p.t, p.v]));
  const days: Day[] = [];
  for (const p of input.revenue?.points ?? []) {
    if (p.v == null || p.s === 'pending' || p.s === 'missing') continue;
    const adultRobux = Math.min(p.v, Math.max(0, split?.m.get(p.t) ?? 0));
    const value = (p.v - adultRobux) * DEVEX_STANDARD + adultRobux * DEVEX_ADULT;
    const spend = spendBy.get(p.t) ?? 0;
    days.push({ t: p.t, robux: p.v, adultRobux, value, spend, net: value - spend });
  }
  return { days, source, values: (us ?? all)?.values ?? [] };
}

