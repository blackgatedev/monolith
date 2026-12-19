import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { RBX_DEFAULT_SETTINGS, type RbxGame, type RbxDigest, type PlaceVersion } from '@monolith/shared';
import { authenticate, uid } from '../auth.ts';
import { bad, forbidden, notFound, parse } from '../http.ts';
import { newId } from '../ids.ts';
import { run, get } from '../db.ts';
import { metrics } from './catalog.ts';
import { game, games, visible, seal, save, state, insights, persist, push } from './store.ts';
import { confirmed, snapshot } from './adApi.ts';
import { HttpError } from '../http.ts';
import { unseal, row } from './store.ts';
import { adReport } from './read.ts';
import { Client, Failure, check, discover } from './client.ts';
import { schedule, worker } from './sync.ts';
import { report, overview, series, products, behavior, cohorts, range, query } from './read.ts';
const apiKey = z
  .string()
  .min(1)
  .max(8192)
  .regex(/^[ -~]+$/);
const credentials = z.object({ apiKey, universeId: z.string().regex(/^(?:[1-9]\d{0,19}|demo)$/) });
const create = credentials.extend({
  scope: z.string().regex(/^(user|ws):[\w-]{1,128}$/),
  githubRepo: z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/)
    .nullish(),
});
const ref = z.string().min(1).max(160).nullish();
const patch = create
  .omit({ universeId: true })
  .extend({
    name: z.string().trim().min(1).max(150),
    taskDatabaseId: ref,
    settings: z
      .object({
        notifyInsights: z.boolean(),
        dailyDigest: z.boolean(),
        digestHourUtc: z.int().min(0).max(23),
        salesPingMinRobux: z.number().nonnegative().nullable(),
        milestones: z.boolean(),
      })
      .partial(),
  })
  .partial()
  .strict();
const hint = (s: string) => (s.length > 4 ? s.slice(-4) : '****');
const limit = (max = 120) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });
export async function robloxRoutes(app: FastifyInstance) {
  app.addHook('preHandler', async (r) => {
    await authenticate(r);
  });
  worker(app);
  const path = '/roblox/games',
    base = path + '/:id';
  const id = (r: { params: unknown }) => parse(z.object({ id: z.string() }), r.params).id;
  app.get('/roblox/catalog', limit(), async (r) => {
    const { gameId } = parse(z.object({ gameId: z.string().optional() }), r.query);
    if (!gameId) return { metrics };
    const g = game(uid(r), gameId);
    return {
      metrics: metrics.map((m) => {
        const info = report(g, m.id, m.id === 'ItemMonetizationRevenue' ? 'hour' : 'day');
        return info.through === null ? m : { ...m, typicalDelayMs: info.delay };
      }),
    };
  });
  app.post('/roblox/key-check', limit(12), async (r) => {
    const b = parse(credentials.partial({ universeId: true }), r.body);
    // No universe: list every game the key can read. Demo mode keeps the single-universe path.
    return b.universeId ? check(b.universeId, b.apiKey) : discover(b.apiKey);
  });
  app.get(path, limit(), async (r) => ({ games: games(uid(r)) }));
  app.post(path, limit(8), async (r) => {
    const b = parse(create, r.body),
      u = uid(r);
    const g: RbxGame = {
      id: newId(),
      universeId: b.universeId,
      scope: b.scope as RbxGame['scope'],
      createdBy: u,
      createdAt: Date.now(),
      name: 'Universe ' + b.universeId,
      keyHint: hint(b.apiKey),
      keyScopes: [],
      iconUrl: null,
      rootPlaceId: null,
      githubRepo: b.githubRepo ?? null,
      taskDatabaseId: null,
      settings: RBX_DEFAULT_SETTINGS,
      canManage: true,
      sync: { status: 'backfilling', lastSyncAt: null, nextSyncAt: Date.now(), progress: 0 },
    };
    if (!visible(u, g)) throw forbidden();
    const c = await check(g.universeId, b.apiKey);
    if (!c.ok) throw bad(c.error);
    if (!visible(u, g)) throw forbidden();
    g.name = c.name || g.name;
    g.rootPlaceId = c.rootPlaceId ?? null;
    g.keyScopes = c.scopes;
    g.iconUrl = c.iconUrl ?? null;
    run(
      'INSERT INTO rb_games(id,data,secret,due) VALUES(?,?,?,?)',
      g.id,
      JSON.stringify(g),
      seal(g.id, b.apiKey),
      Date.now(),
    );
    if (process.env.ROBLOX_SYNC === 'off') {
      g.sync.status = 'idle';
      delete g.sync.progress;
      save(g);
    }
    schedule(g.id);
    return g;
  });
  app.patch(base, limit(15), async (r) => {
    const { apiKey, settings, scope, ...fields } = parse(patch, r.body),
      u = uid(r);
    let g = game(u, id(r), true);
    if (apiKey) {
      const c = await check(g.universeId, apiKey);
      if (!c.ok) throw bad(c.error);
      g = game(u, id(r), true);
      g.keyScopes = c.scopes;
      g.rootPlaceId = c.rootPlaceId ?? g.rootPlaceId;
      g.iconUrl = c.iconUrl ?? g.iconUrl;
      g.keyHint = hint(apiKey);
    }
    if (scope && scope !== g.scope) {
      if (u !== g.createdBy) throw forbidden();
      g.scope = scope as RbxGame['scope'];
      if (!visible(u, g)) throw forbidden();
      // Private portfolio comparisons must never follow a game into a shared scope.
      run("DELETE FROM rb_insights WHERE game=? AND fingerprint LIKE 'portfolio.conversion:%'", g.id);
      run("DELETE FROM rb_state WHERE game=? AND k='digest'", g.id);
    }
    Object.assign(g, fields);
    Object.assign(g.settings, settings);
    if (apiKey) {
      run("DELETE FROM rb_state WHERE game=? AND k='advertising'", g.id);
      run('UPDATE rb_games SET secret=?, daily=0 WHERE id=?', seal(g.id, apiKey), g.id);
      g.sync.nextSyncAt = Date.now();
      g.sync.status = process.env.ROBLOX_SYNC === 'off' ? 'idle' : 'syncing';
    }
    save(g);
    if (apiKey) schedule(g.id);
    return g;
  });
  app.delete(base, limit(20), async (r) => {
    run('DELETE FROM rb_games WHERE id=?', game(uid(r), id(r), true).id);
    return { ok: true };
  });
  app.post(base + '/sync', limit(5), async (r) => {
    const g = game(uid(r), id(r), true);
    schedule(g.id, true);
    return { sync: game(uid(r), g.id).sync };
  });
  app.get(base + '/overview', limit(), async (r) => overview(game(uid(r), id(r)), parse(range, r.query).range));
  app.post(base + '/series', limit(60), async (r) => series(game(uid(r), id(r)), parse(query, r.body)));
  app.get(base + '/insights', limit(), async (r) => ({
    insights: insights(
      game(uid(r), id(r)).id,
      parse(z.object({ status: z.enum(['all', 'open']).optional() }), r.query).status !== 'all',
    ),
  }));
  app.patch('/roblox/insights/:id', limit(), async (r) => {
    const link = get<{ game: string }>('SELECT game FROM rb_insights WHERE id=?', id(r));
    if (!link) throw notFound();
    const g = game(uid(r), link.game),
      i = insights(g.id, false).find((i) => i.id === id(r))!;
    Object.assign(
      i,
      parse(
        z.object({
          status: z.enum(['open', 'dismissed', 'resolved', 'snoozed']).optional(),
          taskId: ref,
          snoozedUntil: z.int().nullish(),
        }),
        r.body,
      ),
    );
    persist(i);
    push(g, true);
    return i;
  });
  app.get(base + '/experiments', limit(), async (r) => ({
    experiments: state(game(uid(r), id(r)).id, 'experiments', []),
  }));
  app.get(base + '/ads', limit(), async (r) => adReport(game(uid(r), id(r)), parse(range, r.query).range).result);
  app.post(base + '/ads/:campaignId/state', limit(12), async (r) => {
    const g = game(uid(r), id(r), true);
    const { state } = parse(
      z.object({ state: z.enum(['paused', 'active']), confirm: z.literal(true) }).strict(),
      r.body,
    );
    const { campaignId } = parse(z.object({ campaignId: z.string().regex(/^[\w-]+$/) }), r.params);
    if (!g.keyScopes.includes('ad.campaign:write') || !g.keyScopes.includes('ad.campaign:read')) throw forbidden();
    const s = snapshot(g),
      campaign = s.campaigns.find((x) => x.id === campaignId);
    if (!campaign || s.error) throw notFound();
    if (campaign.status !== (state === 'active' ? 'paused' : 'active')) throw bad('invalid_transition');
    const secret = row(g.id)!.secret;
    const client = new Client(g.universeId, unseal(g.id, secret));
    r.log.info({ actor: uid(r), game: g.id, campaignId, state }, 'Confirmed campaign state request');
    const updated = await client.changeCampaignState(campaignId, state).catch((e) => {
      if (e instanceof Failure && e.status === 403) throw forbidden();
      throw new HttpError(e instanceof Failure && e.status === 429 ? 429 : 502, 'roblox_unavailable');
    });
    if (updated.status !== state.toUpperCase() || row(g.id)?.secret !== secret)
      throw new HttpError(502, 'roblox_unavailable');
    confirmed(g, campaignId, state);
    r.log.info({ actor: uid(r), game: g.id, campaignId, state }, 'Campaign state changed');
    return adReport(g).result.campaigns.find((c) => c.id === campaignId);
  });
  app.get(base + '/products', limit(), async (r) => products(game(uid(r), id(r)), parse(range, r.query).range));
  app.get(base + '/behavior', limit(), async (r) => behavior(game(uid(r), id(r)), parse(range, r.query).range));
  app.get(base + '/versions', limit(), async (r) => {
    const { from, to } = parse(
      z.object({ from: z.coerce.number().default(0), to: z.coerce.number().default(Date.now) }),
      r.query,
    );
    return {
      versions: state<PlaceVersion[]>(game(uid(r), id(r)).id, 'versions', []).filter(
        (v) => v.createdAt >= from && v.createdAt < to,
      ),
    };
  });
  app.get(base + '/cohorts', limit(), async (r) =>
    cohorts(
      game(uid(r), id(r)),
      parse(z.object({ granularity: z.enum(['day', 'week']).default('day') }), r.query).granularity,
    ),
  );
  app.get(base + '/digest', limit(), async (r) => state<RbxDigest | null>(game(uid(r), id(r)).id, 'digest', null));
}
