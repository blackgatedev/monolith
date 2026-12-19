import { productName, country, stepName } from './names.ts';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createServer } from 'node:http';
import { Client, check } from './client.ts';
import { fake, day, demoPriceAge } from './fake.ts';
import { randomUUID } from 'node:crypto';
import { D, H } from './catalog.ts';
import { did, contributions, elasticity, cosine, median, decompose, testWindow } from './stats.ts';
import { eventsFor, audit } from './overlap.ts';
import { monthly, pace, watch } from './outlook.ts';
import type { RbxSeries, RbxPoint, RbxInsight } from '@monolith/shared';
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'monolith-rbx-'));
process.env.ROBLOX_DEMO = '1';
process.env.ROBLOX_SYNC = 'on';
process.env.LOG_LEVEL = 'silent';
const { buildApp } = await import('../app.ts');
const { db, run } = await import('../db.ts');
const { seal, unseal, row, game } = await import('./store.ts');
const { evaluate, analyze } = await import('./engine.ts');
const app = await buildApp();
const secret = 'fixture-secret-never-return';
const encrypted = seal('a', secret);
assert.equal(unseal('a', encrypted), secret);
assert.throws(() => unseal('b', encrypted));
assert.equal(median([1, 2, 100]), 2);
assert.equal(productName('103'), 'a product (ID 103)');
assert.equal(country('BR'), 'Brazil');
assert.equal(stepName('2 Tutorial'), 'Tutorial');
assert.deepEqual(decompose([2, 2, 1], [1, 2, 1]), [Math.log(2), 0, 0]);
const sample: RbxPoint[] = Array.from({ length: 30 }, (_, i) => ({
  t: i * D,
  v: i >= 28 ? 140 : i % 7 === 0 ? 110 : 100,
  s: 'valid',
}));
assert(testWindow(sample, 29 * D)?.significant);
sample[29]!.s = 'projected';
assert(!testWindow(sample, 29 * D));
sample[29]!.s = 'insignificant';
assert(!testWindow(sample, 29 * D));
sample[29]!.s = 'valid';
sample[29]!.v = 100;
assert(!testWindow(sample, 29 * D)?.significant);
const seriesFixture = (offset: number): RbxSeries => ({
  metric: 'DailyRevenue',
  availability: 'ok',
  granularity: 'day',
  dims: {},
  points: Array.from({ length: 60 }, (_, i) => ({
    t: i * D,
    v: 100 + (i % 7) + (i >= 53 ? 10 + offset : 0),
    s: 'valid',
  })),
});
const treated = seriesFixture(-20),
  control = seriesFixture(0);
const compare = (a: RbxSeries, mechanism = true) =>
  did(a, control, 'Phone', 'Computer', 53 * D, 60 * D, [53 * D], mechanism);
const effect = compare(treated);
assert.equal(effect.effect, -20);
assert(effect.interval && effect.interval[0] <= -20 && effect.interval[1] >= -20);
assert.equal(effect.placeboRate, 0);
assert.equal(effect.verdict, 'likely_causal');
const pre = seriesFixture(-20);
pre.points[52]!.v! -= 10;
pre.points[51]!.v! -= 10;
assert.equal(compare(pre).timingOk, false);
assert.equal(compare(pre).verdict, 'inconclusive');
assert.equal(compare(treated, false).verdict, 'plausible');
assert.equal(compare(control).verdict, 'inconclusive');
const mock = seriesFixture(0);
mock.dims = { ProductKey: '987' };
const debut = { ...mock, points: mock.points.slice(54) };
const dips = mock.points.map((p) => ({ ...p, v: p.t === 54 * D ? 600 : 1000 }));
const events = eventsFor(
  [{ versionNumber: 7, createdAt: 54 * D, placeId: '1' }],
  new Map([
    [51 * D, 0],
    [52 * D, 200],
    [53 * D, 200],
    [54 * D, 0],
    [55 * D, 0],
  ]),
  [],
  [mock, debut],
  [
    [
      { ...mock, dims: { Platform: 'Phone' }, points: dips },
      { ...mock, dims: { Platform: 'Computer' }, points: dips },
    ],
  ],
);
const capped = compare(treated);
audit(capped, events, 'other');
assert.equal(capped.verdict, 'plausible');
assert.equal(capped.confounders?.length, 5);
const noisy = seriesFixture(-20);
for (const p of noisy.points) if (p.t < 46 * D) p.v! += (Math.floor(p.t / (7 * D)) % 2) * 100;
assert(compare(noisy).placeboRate! > 0.1);
treated.points[59]!.s = 'projected';
assert.equal(compare(treated).effect, null);
const partial = seriesFixture(0);
partial.points[52]!.v = 50000;
const clean = did(partial, control, 'A', 'B', 52 * D + H, 60 * D, [], false);
assert.equal(clean.effect, 0);
assert(!clean.treated.some((p) => p.t === 52 * D));
const shares = contributions(
  [
    { value: 'A', before: 0.3, after: 0.2, w0: 0.6, w1: 0.5 },
    { value: 'B', before: 0.4, after: 0.42, w0: 0.4, w1: 0.5 },
  ],
  -0.03,
);
assert.equal(shares.length, 1);
assert(shares[0]!.mix < 0 && shares[0]!.rate < 0 && shares[0]!.share <= 1);
assert(Math.abs(elasticity(100, 88, 299, 399)! + 0.3588) < 1e-6);
assert.equal(elasticity(100, 99, 299, 299), null);
assert.equal(cosine([1, -1], [2, -2]), 1);
assert.equal(cosine([0], [0]), 0);
const today = Date.UTC(2026, 11, 19);
const hours: RbxPoint[] = Array.from({ length: 28 * 24 + 5 }, (_, i) => ({
  t: today + (i - 28 * 24) * H,
  v: i < 28 * 24 ? 100 : 90,
  s: 'valid',
}));
hours.at(-1)!.s = 'projected';
const pacing = pace('ItemMonetizationRevenue', hours, today)!;
assert.equal(pacing.through, today + 3 * H);
assert.equal(pacing.actual, 360);
assert.equal(pacing.verdict, 'behind');
assert.deepEqual(pacing.projected, [2160, 2160]);
assert.equal(pace('PeakConcurrentPlayers', hours, today)?.actual, 90);
assert.equal(pace('PeakConcurrentPlayers', hours.slice(1), today), null);
const daily: RbxPoint[] = Array.from({ length: 100 }, (_, i) => ({
  t: today - (100 - i) * D,
  v: 100 + (i % 7) + (i % 2 ? 1 : -1),
  s: 'valid',
}));
const month = monthly(daily, today)!;
assert(month.interval![0] < month.projected! && month.interval![1] > month.projected!);
assert.equal(month.bands.length, 13);
assert(month.points.slice(-13).every((p) => p.s === 'projected'));
daily.at(-1)!.s = 'insignificant';
assert.equal(monthly(daily, today), null);
const releases = [today, today - 5 * D].map((createdAt, i) => ({ createdAt, versionNumber: 2 - i, placeId: '1' }));
assert.equal(watch(releases, () => hours, new Set(), today + 2 * H)?.verdict, 'too_early');
assert.equal(
  watch(releases, () => hours.map((p) => ({ ...p, v: 1000, s: 'valid' })), new Set(), today + 5 * H)?.verdict,
  'healthy',
);
async function api(
  method: 'POST' | 'GET' | 'PATCH' | 'DELETE',
  url: string,
  token = '',
  payload?: object,
  status = 200,
) {
  const res = await app.inject({ method, url, headers: token ? { authorization: 'Bearer ' + token } : {}, payload });
  assert(!res.body.includes(secret));
  assert.equal(res.statusCode, status, url + ' ' + res.body.slice(0, 180));
  return res.json();
}
try {
  // Exercise the real HTTP adapter, including a split and an asynchronous operation.
  let polls = 0,
    split = false;
  let pending: unknown;
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    const b = data ? JSON.parse(data) : undefined;
    const send = (obj: unknown, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.url?.includes('introspect')) return send({ enabled: false });
    if (req.headers['x-api-key'] !== secret) return send({}, 401);
    if (!b) {
      polls++;
      return send(pending);
    }
    if (b.dimensions) return send(fake(req.url!, b, false));
    if (!split) {
      split = true;
      return send({ errors: [{ code: 3000 }] }, 429);
    }
    pending = fake(req.url!, b);
    send({ done: false, path: 'v1/universes/1/operations/metrics/test' }, 202);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  process.env.ROBLOX_API_BASE = 'http://127.0.0.1:' + address.port;
  try {
    const c = new Client('1', secret);
    assert.equal((await check('1', secret)).error, 'invalid_key');
    const parts = await c.read('DailyActiveUsers', 'day', day() - 4 * D, day());
    assert.equal(parts.flatMap((a) => a.points).length, 4);
    assert.equal(polls, 2);
    assert.deepEqual(await c.names('FunnelUserTotalCount', 'FunnelName'), []);
  } finally {
    server.close();
    delete process.env.ROBLOX_API_BASE;
  }
  const register = (username: string) =>
    api('POST', '/auth/register', '', {
      username,
      email: username + '@example.com',
      name: username,
      password: 'correct horse battery',
    });
  const a = await register('tester1'),
    b = await register('tester2'),
    A = a.accessToken,
    B = b.accessToken;
  const path = '/roblox/games';
  const g = await api('POST', path, A, { apiKey: secret, universeId: 'demo', scope: 'user:' + a.user.id });
  assert(!JSON.stringify(row(g.id)).includes(secret));
  const base = path + '/' + g.id;
  await api('GET', base + '/overview', B, undefined, 404);
  for (let i = 0; i < 200 && game(a.user.id, g.id).sync.status === 'backfilling'; i++) await wait(25);
  const live = game(a.user.id, g.id);
  assert.equal(live.sync.status, 'idle', JSON.stringify(live.sync));
  const overview = await api('GET', base + '/overview', A);
  const start = performance.now();
  await api('GET', base + '/overview', A);
  assert(performance.now() - start < 100);
  console.log('warm overview ms', performance.now() - start, overview.health.score);
  const list: RbxInsight[] = (await api('GET', base + '/insights', A)).insights;
  console.log(list.map((i) => i.rule));
  for (const rule of ['release.platform', 'storage.errors', 'product.change', 'acquisition.quality', 'funnel.loss'])
    assert(
      list.some((i) => i.rule === rule),
      rule,
    );
  for (const p of ['behavior', 'cohorts', 'products', 'versions', 'digest']) await api('GET', base + '/' + p, A);
  const q = await api('POST', base + '/series', A, {
    metrics: ['DailyActiveUsers'],
    from: Date.now() - 7 * D,
    to: Date.now(),
    granularity: 'day',
    breakdown: 'Platform',
  });
  assert.equal(q.series.length, 2);
  const { readRoblox } = await import('./tools.ts');
  assert.throws(() => readRoblox(b.user.id, 'roblox_overview', { gameId: g.id }));
  assert.equal((readRoblox(a.user.id, 'roblox_games', {}) as { games: unknown[] }).games.length, 1);
  const priorNotifications = db.prepare("SELECT count(*) AS n FROM notifications WHERE kind LIKE 'roblox.%'").get()!.n;
  assert(Number(priorNotifications) > 0);
  analyze(live);
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM notifications WHERE kind LIKE 'roblox.%'").get()!.n,
    priorNotifications,
  );
  assert.deepEqual(
    (await api('GET', base + '/insights', A)).insights.map((i: RbxInsight) => i.id).sort(),
    list.map((i) => i.id).sort(),
  );

  run("UPDATE rb_points SET v=140 WHERE game=? AND m='DataStoreRequestsByStatus' AND k LIKE '%Throttled%'", g.id);
  analyze(live);
  assert.equal(
    (await api('GET', base + '/insights?status=all', A)).insights.find((i: RbxInsight) => i.rule === 'storage.errors')
      .status,
    'resolved',
  );
  run(
    "UPDATE rb_points SET v=3000 WHERE game=? AND m='DataStoreRequestsByStatus' AND k LIKE '%Throttled%' AND t>=?",
    g.id,
    day() - 3 * D,
  );
  analyze(live);
  assert((await api('GET', base + '/insights', A)).insights.some((i: RbxInsight) => i.rule === 'storage.errors'));
  const { series } = await import('./read.ts');
  const period = { metrics: ['DailyRevenue'], granularity: 'day' as const, from: day() - 3 * D, to: day() + D };
  db.exec('SAVEPOINT zeroes');
  run("UPDATE rb_points SET v=0 WHERE game=? AND m='DailyRevenue' AND t=?", g.id, day() - 3 * D);
  run("DELETE FROM rb_points WHERE game=? AND m='DailyRevenue' AND t=?", g.id, day() - 2 * D);
  const buckets = series(live, period).series[0]!.points;
  assert.equal(buckets[0]?.v, 0);
  assert.deepEqual(
    buckets.map((p) => p.s),
    ['valid', 'missing', 'valid', 'pending'],
  );
  db.exec('ROLLBACK TO zeroes; RELEASE zeroes');
  const regression = list.find((i) => i.rule === 'release.platform')!;
  assert.equal(regression.versionNumber, 142);
  assert.equal(regression.control?.placeboRate, 0);
  assert(Math.abs(regression.control!.effect! + 0.12) < 1e-6);
  assert.equal(regression.control?.treated.length, 8);
  assert.equal(regression.control?.control.length, 8);
  assert.equal(regression.robuxImpact, Math.round(regression.impactRange!.robuxPerWeek!.reduce((a, b) => a + b) / 2));
  assert.equal(regression.control?.verdict, 'likely_causal');
  assert.deepEqual(regression.control.confounders, []);
  const priceWin = list.find((i) => i.rule === 'price.keep')!;
  assert.equal(priceWin.control?.verdict, 'plausible');
  assert(priceWin.control?.confounders?.some((e) => e.label.includes('Sponsored')));
  assert(priceWin.caveats.some((c) => c.includes('Sponsored')));
  assert.equal(regression.control.timingOk, true);
  assert.equal(regression.control.controlLabel, 'Computer');
  assert(regression.impactRange?.robuxPerWeek?.[1]! < 0 && regression.impactRange?.playersPerDay?.[1]! < 0);
  assert(regression.whatIf?.robuxPerWeek?.[0]! > 0);
  assert.equal(regression.explainedBy?.[0]?.value, 'Phone');
  assert(regression.coMoving?.some((m) => m.metric === 'ClientCrashRate15m'));
  assert.equal(regression.chain?.at(-1)?.kind, 'money');
  assert.match(overview.health.headline, /but .*v142/);
  const { digest } = await import('./alerts.ts');
  digest({ ...live, settings: { ...live.settings, dailyDigest: false, digestHourUtc: 0 } });
  const daily = await api('GET', base + '/digest', A);
  assert.equal(daily.headline, overview.health.headline);
  const titles = [...list.map((i) => i.title), overview.health.headline];
  console.log('DEMO', JSON.stringify(titles));
  for (const title of [...titles, daily.headline]) {
    assert(title.length <= 80, title);
    assert.doesNotMatch(title.replace(/R\$ [\d,]+|\bv\d+\b|\d+%/g, ''), /·|\b[A-Z]{2}\b|\b\d+\b/, title);
  }
  assert.equal(regression.title, 'Phone players are leaving faster since v142');
  assert(list.some((i) => i.title === 'Coin Pouch sales fell 25%'));
  assert(list.some((i) => i.title === 'Golden Pickaxe is a breakout hit'));
  assert(list.some((i) => i.title.includes('Brazil')));
  assert(list.some((i) => i.title === 'More new players quit before finishing the tutorial'));
  assert.equal(priceWin.title, 'Raising VIP Pass to R$ 399 paid off');
  const catalog = await api('GET', base + '/products', A);
  assert.deepEqual(
    catalog.products.map((p: { name: string }) => p.name).sort(),
    ['VIP Pass', 'Golden Pickaxe', '2× Coins', 'Coin Vault', 'Mystery Pet Egg', 'Coin Pouch'].sort(),
  );
  assert(regression.chain?.some((s) => s.label === 'Phone D1 −12 pts'));
  for (const i of list)
    for (const step of i.chain ?? [])
      assert(step.label.split(/\s+/).length >= 2 && step.label.split(/\s+/).length <= 6, step.label);
  assert.equal(overview.releaseWatch.verdict, 'regressing');
  assert.equal(overview.releaseWatch.resemblesBad.versionNumber, 142);
  assert(overview.releaseWatch.resemblesBad.similarity > 0.9);
  assert(overview.forecast.interval);
  if (new Date().getUTCHours() >= 2) assert.equal(overview.pacing[0].verdict, 'behind');
  const ads = list.find((i) => i.rule === 'acquisition.quality')!;
  assert.equal(ads.control?.controlLabel, 'Organic');
  assert(ads.evidence.some((e) => e.metric === 'ForwardD7Retention'));
  assert(ads.whatIf?.playersPerDay?.[0]! > 0);
  assert(list.find((i) => i.rule === 'funnel.loss')?.whatIf);
  assert(!list.some((i) => i.evidence[0]?.dims?.Platform === 'Computer'));
  assert(list.every((i) => i.chain?.length));
  for (const name of ['price.keep', 'release.watch', 'payer.concentration', 'leading.dau'])
    assert(
      list.some((i) => i.rule === name),
      name,
    );
  const { experiments } = await api('GET', base + '/experiments', A);
  await api('GET', base + '/experiments', B, undefined, 404);
  assert.equal(experiments.length, 1);
  assert.equal(experiments[0].verdict, 'keep');
  assert.equal(experiments[0].unitsBefore, 100);
  assert.equal(experiments[0].unitsAfter, 88);
  assert.equal(experiments[0].suggestedPrice, 449);
  assert.match(experiments[0].note, /cautious next test/);
  assert(!list.find((i) => i.rule === 'product.change')?.explainedBy?.some((p) => p.value === '104'));
  const wins = list.filter((i) => i.tone === 'win');
  assert(wins.length >= 3);
  for (const rule of ['price.keep', 'acquisition.best', 'product.breakout']) {
    const win = wins.find((i) => i.rule === rule)!;
    assert(win?.impactRange?.robuxPerWeek?.[0]! > 0, rule);
    assert(['trigger', 'mechanism', 'effect', 'money'].every((k) => win.chain?.some((s) => s.kind === k)));
  }
  assert.equal(list.find((i) => i.rule === 'storage.errors')?.trend, 'improving');
  db.exec('SAVEPOINT projectedPrice');
  run(
    "UPDATE rb_points SET s='projected' WHERE game=? AND m='ItemMonetizationRevenue' AND g='day' AND k LIKE '%101%' AND t=?",
    g.id,
    day() - (demoPriceAge - 1) * D,
  );
  const incomplete = evaluate(live);
  assert.equal(incomplete.experiments[0]?.verdict, 'too_early');
  assert(!incomplete.results.some((i) => i.rule.startsWith('price.')));
  db.exec('ROLLBACK TO projectedPrice; RELEASE projectedPrice');
  for (const [value, expected] of [
    [399 * 30, 'revert'],
    [29900, 'inconclusive'],
    [399, 'too_early'],
  ] as const) {
    db.exec('SAVEPOINT price');
    run(
      "UPDATE rb_points SET v=? WHERE game=? AND m='ItemMonetizationRevenue' AND g='day' AND k LIKE '%101%' AND t>=?",
      value,
      g.id,
      day() - demoPriceAge * D,
    );
    const analysis = evaluate(live);
    assert.equal(analysis.experiments[0]?.verdict, expected);
    assert.equal(
      analysis.results.some((i) => i.rule === 'price.revert'),
      expected === 'revert',
    );
    db.exec('ROLLBACK TO price; RELEASE price');
  }
  db.exec('SAVEPOINT flat');
  run(
    "UPDATE rb_points SET v=CASE m WHEN 'ClientCrashRate15m' THEN .008 WHEN 'ClientFpsP10' THEN 45 WHEN 'PayingUsers' THEN 375 WHEN 'RFYPlayThroughRate' THEN .05 WHEN 'ForwardD1Retention' THEN .26 WHEN 'ForwardD7Retention' THEN .13 ELSE v END WHERE game=?",
    g.id,
  );
  assert(
    !evaluate(live).results.some((i) =>
      ['release.watch', 'leading.dau', 'payer.concentration', 'acquisition.quality', 'campaign.retention'].includes(
        i.rule,
      ),
    ),
  );
  db.exec('ROLLBACK TO flat; RELEASE flat');
  console.log(
    overview.health.headline,
    list.map((i) => [i.rule, i.control?.verdict, i.robuxImpact, i.explainedBy?.[0]?.value]),
    overview.releaseWatch?.resemblesBad,
  );
  run("UPDATE rb_points SET v=.05 WHERE game=? AND m='RFYPlayThroughRate'", g.id);
  db.exec('SAVEPOINT portfolio');
  const peer = { ...live, id: randomUUID(), universeId: '987654', name: 'Other game' };
  run('INSERT INTO rb_games(id,data,secret) VALUES(?,?,?)', peer.id, JSON.stringify(peer), 'fixture');
  run("INSERT INTO rb_state SELECT ?,k,data FROM rb_state WHERE game=? AND k LIKE '%:day'", peer.id, g.id);
  run(
    "INSERT INTO rb_points SELECT ?,m,g,k,t,CASE WHEN m='PayingUsersCVR' THEN 2.5*v ELSE v END,s FROM rb_points WHERE game=? AND k='{}' AND g='day' AND m IN ('DailyActiveUsers','PayingUsers','PayingUsersCVR')",
    peer.id,
    g.id,
  );
  const portfolio = () => evaluate(live).results.some((i) => i.rule === 'portfolio.conversion');
  assert(portfolio());
  run("UPDATE rb_points SET s='projected' WHERE game=? AND m='PayingUsersCVR'", peer.id);
  assert(!portfolio());
  run("UPDATE rb_points SET s='valid',v=1 WHERE game=? AND m='PayingUsers'", peer.id);
  assert(!portfolio());
  run('UPDATE rb_games SET data=? WHERE id=?', JSON.stringify({ ...peer, scope: 'user:' + b.user.id }), peer.id);
  run("UPDATE rb_points SET v=500 WHERE game=? AND m='PayingUsers'", peer.id);
  assert(!portfolio());
  db.exec('ROLLBACK TO portfolio; RELEASE portfolio');
  db.exec('SAVEPOINT campaign');
  run("UPDATE rb_points SET v=.26 WHERE game=? AND m='ForwardD1Retention'", g.id);
  assert(evaluate(live).results.some((i) => i.rule === 'campaign.retention'));
  run("UPDATE rb_points SET s='projected' WHERE game=? AND m='ForwardD7Retention'", g.id);
  assert(!evaluate(live).results.some((i) => i.rule === 'campaign.retention'));
  db.exec('ROLLBACK TO campaign; RELEASE campaign');
  assert(
    list.find((i) => i.rule === 'segment.value' && i.evidence[0]?.dims?.Country === 'BR')?.whatIf?.playersPerDay?.[0]! >
      0,
  );
  run(
    "UPDATE rb_points SET v=CASE WHEN m='PayingUsersCVR' THEN .018 ELSE 31 END WHERE game=? AND m IN ('PayingUsersCVR','AveragePlayTimeMinutesPerDAU') AND k LIKE '%BR%'",
    g.id,
  );
  db.exec('SAVEPOINT positive');
  run(
    "UPDATE rb_points SET v=26 WHERE game=? AND m='AverageSessionLengthMinutes' AND k LIKE '%Phone%' AND t>=?",
    g.id,
    day() - 5 * D,
  );
  const controlled = evaluate(live).results.find((i) => i.rule === 'release.gain');
  assert.equal(controlled?.control?.controlLabel, 'Computer');
  assert.equal(controlled?.control?.verdict, 'plausible');
  run("UPDATE rb_points SET v=26 WHERE game=? AND m='AverageSessionLengthMinutes' AND t>=?", g.id, day() - 5 * D);
  const broad = evaluate(live).results.find((i) => i.rule === 'release.gain');
  assert(broad && !broad.control && broad.caveats.some((c) => c.includes('No unaffected control')));
  run(
    "UPDATE rb_points SET s='projected' WHERE game=? AND m IN ('AverageSessionLengthMinutes','CustomEventSumValue','CustomEventCountUser') AND t>=?",
    g.id,
    day() - 2 * D,
  );
  assert(
    !evaluate(live).results.some((i) => ['acquisition.best', 'product.breakout', 'release.gain'].includes(i.rule)),
  );
  db.exec('ROLLBACK TO positive; RELEASE positive');
  db.exec('SAVEPOINT segment');
  run(
    "UPDATE rb_points SET v=v*CASE WHEN m='PayingUsersCVR' THEN .4 ELSE 1.6 END WHERE game=? AND m IN ('PayingUsersCVR','AveragePlayTimeMinutesPerDAU') AND k LIKE '%BR%' AND t>=?",
    g.id,
    day() - 2 * D,
  );
  assert(evaluate(live).results.find((i) => i.rule === 'segment.value')?.whatIf?.robuxPerWeek?.[0]! > 0);
  db.exec('ROLLBACK TO segment; RELEASE segment');
  db.exec('SAVEPOINT record');
  run(
    "UPDATE rb_points SET v=v*CASE WHEN k='{}' THEN 1.6 ELSE 2 END WHERE game=? AND m='AveragePlayTimeMinutesPerDAU' AND (k='{}' OR k LIKE '%Phone%') AND t>=?",
    g.id,
    day() - 2 * D,
  );
  run("UPDATE rb_points SET v=v*1.7 WHERE game=? AND m='Visits' AND t>=?", g.id, day() - 3 * D);
  const record = evaluate(live).results.find((i) => i.rule === 'record.AveragePlayTimeMinutesPerDAU');
  assert(
    record?.chain?.some((s) => s.kind === 'mechanism' && s.metric === 'Visits'),
    JSON.stringify(record?.chain),
  );
  assert.equal(record?.control?.controlLabel, 'Computer');
  assert.equal(record?.coMoving?.find((m) => m.metric === 'Visits')?.lagDays, 1);
  db.exec('ROLLBACK TO record; RELEASE record');
  const original = new Set(evaluate(live).results.map((i) => i.rule));
  const cases: [string, string, number, string?][] = [
    ['shift.PayingUsersCVR', 'PayingUsersCVR', 0.6],
    ['shift.AveragePlayTimeMinutesPerDAU', 'AveragePlayTimeMinutesPerDAU', 0.6],
    ['revenue.drivers', 'DailyRevenue', 1.5],
    ['drop.DailyActiveUsers', 'DailyActiveUsers', 0.5],
    ['record.PeakConcurrentPlayers', 'PeakConcurrentPlayers', 2],
    ['growth.mix', 'DailyActiveUsers', 1.6, 'true'],
    ['growth.churn', 'DauMauStickiness', 0.5],
    ['safety.reports', 'TotalAbuseReports', 5],
    ['server.health', 'ServerFrameRateP10', 0.6],
    ['session.exits', 'TotalSessionsEndedInBucket', 3, '0-60'],
    ['discovery.stage', 'ClickCVR', 0.5],
    ['recommendation.signals', 'RFYPlayThroughRate', 0.5],
    ['engagement.value', 'AverageRevenuePerUser', 0.5],
    ['thumbnail.fit', 'ThumbnailQualifiedPTR', 2, '123'],
    ['segment.value', 'PayingUsersCVR', 0.5, 'Phone'],
    ['economy.balance', 'EconomyAverageWalletBalance', 2],
  ];
  for (const [rule, m, factor, dim] of cases) {
    assert(!original.has(rule));
    db.exec('SAVEPOINT condition');
    function alter(metric: string, multiple: number, slice?: string) {
      run(
        'UPDATE rb_points SET v=v*? WHERE game=? AND m=? AND g=? AND t>=? AND k LIKE ?',
        multiple,
        g.id,
        metric,
        'day',
        day() - 2 * D,
        slice ? '%' + slice + '%' : '{}',
      );
    }
    alter(m, factor, dim);
    if (rule === 'engagement.value' || rule === 'segment.value') alter('AveragePlayTimeMinutesPerDAU', 1.6, dim);
    if (rule === 'growth.mix') alter('DailyActiveUsers', 0.5, 'false');
    if (rule === 'thumbnail.fit') alter('ThumbnailAverageSessionLengthMinutes', 0.5, dim);
    if (rule === 'session.exits') alter('ClientCrashRate15m', 3);
    if (rule === 'economy.balance') alter('EconomyTransactionAmount', 2, 'Source');
    assert(
      evaluate(live).results.some((i) => i.rule === rule),
      rule,
    );
    db.exec('SAVEPOINT tiny');
    run("UPDATE rb_points SET v=10 WHERE game=? AND m='DailyActiveUsers' AND t>=?", g.id, day() - 2 * D);
    assert(!evaluate(live).results.some((i) => i.rule === rule), rule + ' tiny');
    db.exec('ROLLBACK TO tiny; RELEASE tiny');
    run("UPDATE rb_points SET s='projected' WHERE game=? AND m=? AND t>=?", g.id, m, day() - D);
    assert(!evaluate(live).results.some((i) => i.rule === rule), rule + ' projected');
    db.exec('ROLLBACK TO condition; RELEASE condition');
  }
  db.exec('SAVEPOINT concentration');
  run(
    "UPDATE rb_points AS a SET v=.72*(SELECT v FROM rb_points AS b WHERE b.game=a.game AND b.m=a.m AND b.g=a.g AND b.t=a.t AND b.k='{}') WHERE game=? AND m='ItemMonetizationRevenue' AND g='day' AND k LIKE '%101%'",
    g.id,
  );
  assert(evaluate(live).results.some((i) => i.rule === 'product.concentration'));
  db.exec('ROLLBACK TO concentration; RELEASE concentration');
  const w = await api('POST', '/workspaces', A, {
    record: { id: randomUUID(), name: 'Fixture', openSpaceRole: 'editor' },
  });
  await api('POST', '/workspaces/join', B, { inviteCode: w.inviteCode });
  await api('POST', '/workspaces/' + w.id + '/requests/' + b.user.id + '/approve', A, {});
  await api('PATCH', base, A, { scope: 'ws:' + w.id });
  run("UPDATE records SET data=json_set(data,'$.features.roblox',json('true')) WHERE id=?", w.id);
  assert.equal((await api('GET', base + '/overview', B)).game.canManage, false);
  await api('PATCH', base, B, { name: 'Forbidden' }, 403);
  const link = '/roblox/insights/' + list[0]!.id;
  await api('PATCH', link, B, { status: 'dismissed' });
  run("UPDATE records SET data=json_set(data,'$.features.roblox',json('false')) WHERE id=?", w.id);
  await api('GET', base + '/overview', B, undefined, 404);
  await api('PATCH', link, B, { status: 'open' }, 404);
  for (const sql of ["s='projected'", "s='insignificant'", 'v=1']) {
    db.exec('SAVEPOINT fixture');
    run('UPDATE rb_points SET ' + sql + ' WHERE game=?', g.id);
    assert.equal(evaluate(live).results.length, 0);
    db.exec('ROLLBACK TO fixture; RELEASE fixture');
  }
  await api('DELETE', base, A, undefined, 404);
  run("UPDATE records SET data=json_set(data,'$.features.roblox',json('true')) WHERE id=?", w.id);
  await api('DELETE', base, A);
  console.log('Roblox checks passed');
} finally {
  await app.close();
}
