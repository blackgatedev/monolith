import { compact, productName } from './names.ts';
import type { RbxGame, RbxInsight, RbxDigest, NotificationKind, Forecast } from '@monolith/shared';
import { notify } from '../notify.ts';
import { state, put, audience, insights, type Row } from './store.ts';
import { day } from './fake.ts';
import { H, D } from './catalog.ts';
import { emptyHealth, raw } from './read.ts';
import { valid } from './stats.ts';
import { get } from '../db.ts';
function send(g: RbxGame, kind: NotificationKind, title: string, body: string, i?: RbxInsight) {
  for (const userId of audience(g))
    notify({
      userId,
      kind,
      title: g.name + ' — ' + title,
      body,
      actor: null,
      icon: null,
      target: { robloxGameId: g.id, robloxInsightId: i?.id },
    });
}
export function digest(g: RbxGame) {
  const today = day();
  if (
    !g.sync.lastSyncAt ||
    new Date().getUTCHours() < g.settings.digestHourUtc ||
    state<RbxDigest | null>(g.id, 'digest', null)?.day === today
  )
    return;
  const top = insights(g.id)
      .sort((a, b) => Number(b.control?.verdict === 'likely_causal') - Number(a.control?.verdict === 'likely_causal'))
      .slice(0, 4),
    health = state(g.id, 'health', emptyHealth);
  const d: RbxDigest = {
    gameId: g.id,
    day: today,
    headline: health.headline,
    lines: top.map((i) => i.title),
    topInsightIds: top.map((i) => i.id),
  };
  const projection = state<{ forecast?: Forecast }>(g.id, 'outlook', {}).forecast;
  if (projection?.interval && projection.monthToDate != null)
    d.lines.push(
      'R$ ' +
        compact(projection.monthToDate) +
        ' this month. 80% seasonal month-end estimate R$ ' +
        projection.interval.map(compact).join(' to ') +
        '.',
    );
  put(g.id, 'digest', d);
  if (g.settings.dailyDigest) send(g, 'roblox.digest', d.headline, d.lines.join('\n'));
}
export function alerts(g: RbxGame, fresh: RbxInsight[]) {
  const settings = g.settings;
  for (const i of fresh.sort((a, b) => b.priority - a.priority)) {
    const win = i.category === 'milestone';
    if (win ? !settings.milestones : !settings.notifyInsights || !['high', 'critical'].includes(i.severity)) continue;
    const k = win ? 'winAt' : 'pingAt';
    if (Date.now() - state(g.id, k, 0) < 6 * H) continue;
    put(g.id, k, Date.now());
    send(g, win ? 'roblox.milestone' : 'roblox.insight', i.title, i.summary, i);
  }
  const min = settings.salesPingMinRobux,
    now = Date.now();
  if (min !== null) {
    const m = 'ItemMonetizationRevenue',
      last = raw(g.id, m, 'hour', now - 24 * H, now)[0]
        ?.points.filter(valid)
        .at(-1);
    if (last && last.t > state(g.id, 'lastSale', 0) && last.v >= min && last.v > 0) {
      put(g.id, 'lastSale', last.t);
      const leader = raw(g.id, m, 'hour', last.t, last.t + H, ['ProductKey'])
        .filter((a) => a.points.some(valid))
        .sort((a, b) => b.points[0]!.v! - a.points[0]!.v!)[0];
      const key = leader?.dims.ProductKey;
      const config =
        key && get<Row>('SELECT data FROM rb_prices WHERE game=? AND k=? ORDER BY t DESC LIMIT 1', g.id, key);
      send(
        g,
        'roblox.sales',
        'R$ ' + compact(last.v) + ' in the last reported hour',
        (key ? productName(key, config && JSON.parse(config.data).name) + ' led sales at ' : '') +
          new Date(last.t).toISOString(),
      );
    }
  }
  digest(g);
}
