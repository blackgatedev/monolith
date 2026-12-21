import { computeProfit, isAdultValue, DEVEX_ADULT, DEVEX_STANDARD } from '../src/integrations/roblox/profitMath';
import { mockBackend } from '../src/integrations/roblox/mock';
const D = 86_400_000, to = Math.floor(Date.now() / D) * D + D, from = to - 34 * D;
const q = { granularity: 'day' as const, from, to };
const base = await mockBackend.series('demo', { ...q, metrics: ['DailyRevenue', 'SponsoredAdsSpendUsd'] });
const us = await mockBackend.series('demo', { ...q, metrics: ['DailyRevenue'], breakdown: 'UserO18Eligibility', filter: { Country: 'US' } });
const all = await mockBackend.series('demo', { ...q, metrics: ['DailyRevenue'], breakdown: 'UserO18Eligibility' });
const revenue = base.series.find((s) => s.metric === 'DailyRevenue'), spend = base.series.find((s) => s.metric === 'SponsoredAdsSpendUsd');
const a = computeProfit({ revenue, spend, usSplit: us, allSplit: all, qualifies: true });
const b = computeProfit({ revenue, spend, usSplit: null, allSplit: all, qualifies: true });
const c = computeProfit({ revenue, spend, usSplit: us, allSplit: all, qualifies: false });
const ok = (x: boolean, m: string) => { if (!x) { console.error('FAIL', m); process.exit(1); } };
ok(a.source === 'us' && b.source === 'all' && c.source === 'none', 'source fallback');
ok(a.days.length > 20, 'days');
for (const d of a.days) {
  ok(d.adultRobux >= 0 && d.adultRobux <= d.robux, 'adult within total');
  ok(Math.abs(d.value - ((d.robux - d.adultRobux) * DEVEX_STANDARD + d.adultRobux * DEVEX_ADULT)) < 1e-9, 'value');
  ok(Math.abs(d.net - (d.value - d.spend)) < 1e-9, 'net');
}
ok(c.days.every((d) => d.adultRobux === 0), 'not qualifying = standard');
ok(isAdultValue('Eligible') && !isAdultValue('Ineligible') && !isAdultValue('NotEligible') && isAdultValue('true') && !isAdultValue('false') && !isAdultValue('Unknown'), 'labels');
const sum = (k: 'value' | 'spend' | 'net') => a.days.reduce((s, d) => s + d[k], 0);
console.log({ days: a.days.length, value: sum('value').toFixed(2), spend: sum('spend').toFixed(2), net: sum('net').toFixed(2), sample: a.days.at(-1) });
console.log('profit checks passed');
