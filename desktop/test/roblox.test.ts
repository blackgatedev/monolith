// Roblox analytics frontend logic: sample backend sanity, honest data states, release before/after, formatting.
// Run: cd .. && tsx --tsconfig desktop/tsconfig.json desktop/test/roblox.test.ts
import { mockBackend, DEMO_IDS } from '../src/integrations/roblox/mock';
import { beforeAfter } from '../src/integrations/roblox/format';
import { fmt, pct, mood } from '../src/integrations/roblox/format';

let failed = 0;
const check = (ok: boolean, name: string) => { if (!ok) { failed++; console.error('✗', name); } else console.log('✓', name); };
const D = 86_400_000;

const ov = await mockBackend.overview('demo', '7d');
check(ov.kpis.length === 6, 'overview has six vital signs');
check(ov.attention.every((a, i, arr) => i === 0 || arr[i - 1]!.priority >= a.priority), 'attention is ranked by priority');
check(ov.attention.every((a) => a.tone !== 'win') && ov.wins.every((w) => w.tone === 'win'), 'wins are kept apart from problems');
check(ov.health.score != null && ov.health.components.length === 5, 'health score with five components');

// Trust: recent days are pending (null), never zero.
const now = Date.now();
const d1 = await mockBackend.series('demo', { metrics: ['ForwardD1Retention'], granularity: 'day', from: now - 14 * D, to: now + D });
const tail = d1.series[0]!.points.slice(-2);
check(tail.every((p) => p.s === 'pending' && p.v === null), 'unreported retention days are pending with null, not 0');
const d7 = await mockBackend.series('demo', { metrics: ['ForwardD7Retention'], granularity: 'day', from: now - 14 * D, to: now + D });
check(d7.series[0]!.points.slice(-7).every((p) => p.v === null), 'D7 retention waits 7 days to mature');
const bad = await mockBackend.series('demo', { metrics: ['DailyRevenue'], granularity: 'day', from: now - 7 * D, to: now, breakdown: 'ProductKey' });
check(bad.series.length === 1 && bad.series[0]!.availability === 'unsupported', 'unsupported breakdown is reported, not faked');

// Planted story: mobile D1 drops after v142, desktop doesn't.
const plat = await mockBackend.series('demo', { metrics: ['ForwardD1Retention'], granularity: 'day', from: DEMO_IDS.TODAY + (DEMO_IDS.V142 - 6) * D, to: now, breakdown: 'Platform' });
const mobile = plat.series.find((s) => s.dims.Platform === 'Mobile')!, desktop = plat.series.find((s) => s.dims.Platform === 'Desktop')!;
const at = DEMO_IDS.TODAY + DEMO_IDS.V142 * D + 15 * 3600_000;
const bm = beforeAfter(mobile.points, at), bd = beforeAfter(desktop.points, at);
check(bm.complete && bm.change! < -0.15, `mobile D1 regression detected (${pct(bm.change)})`);
check(bd.complete && Math.abs(bd.change!) < 0.08, `desktop D1 steady (${pct(bd.change)})`);
const recent = beforeAfter(mobile.points, now - D);
check(!recent.complete, 'before/after of a 1-day-old release is marked incomplete');

// Products: shares sum to 1, the breakout product is flagged new vs. previous period when it didn't exist.
const prods = await mockBackend.products('demo', '28d');
const share = prods.products.reduce((a, p) => a + (p.share ?? 0), 0);
check(Math.abs(share - 1) < 1e-6, 'product shares sum to 100%');

// Formatting never turns missing into zero.
check(fmt(null, 'robux') === '—' && fmt(undefined, 'users') === '—', 'missing values render as an em dash');
check(fmt(0, 'robux') === 'R$ 0', 'a real zero still renders as zero');
check(fmt(0.181, 'ratio') === '18.1%' && fmt(12_400, 'users') === '12.4K', 'ratio and compact formatting');
check(pct(-0.057) === '−5.7%' && pct(0.24) === '+24%', 'signed percentages use a real minus sign');
check(mood(-0.1, 'down', true) === 'good' && mood(-0.1, 'up', false) === 'flat', 'polarity and significance drive mood');

// v2 reasoning: causal claims must be internally consistent.
const all = (await mockBackend.insights('demo', 'all')).insights;
for (const i of all) {
  if (i.control) {
    const c = i.control;
    if (c.verdict === 'likely_causal') check(!!c.interval && (c.interval[0] > 0 || c.interval[1] < 0) && (c.placeboRate ?? 1) <= 0.1 && c.timingOk !== false && !(c.confounders?.length), `${i.id}: 'likely caused' only with interval excluding 0, low placebo, timing ok, no confounders`);
    if (c.confounders?.length) check(c.verdict !== 'likely_causal', `${i.id}: confounders cap the verdict`);
  }
  if (i.explainedBy) { const byDim = new Map<string, number>(); for (const e of i.explainedBy) byDim.set(e.dim, (byDim.get(e.dim) ?? 0) + e.share); check([...byDim.values()].every((v) => v <= 1.0001), `${i.id}: segment shares per dimension sum ≤ 100%`); }
  for (const r of [i.impactRange?.robuxPerWeek, i.impactRange?.playersPerDay]) if (r) check(r[0] <= r[1], `${i.id}: ranges are low ≤ high`);
}
const ov2 = await mockBackend.overview('demo', '7d');
check(!!ov2.pacing?.length && ov2.pacing.every((p) => p.through < Date.now()), 'pacing stops at the last reported hour');
check(!!ov2.forecast?.interval && ov2.forecast.interval[0] <= ov2.forecast.projected! && ov2.forecast.projected! <= ov2.forecast.interval[1], 'forecast sits inside its interval');
check(ov2.releaseWatch?.checks.some((c) => c.status === 'pending' && c.now === null) ?? false, 'release watch marks not-yet-measurable checks pending');
const ex = (await mockBackend.experiments('demo')).experiments;
check(ex.every((e) => e.verdict !== 'too_early' || e.elasticity === null), 'too-early price tests make no elasticity claim');

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log('\nall roblox frontend checks passed');
