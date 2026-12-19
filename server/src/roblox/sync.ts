import type { FastifyInstance } from 'fastify';
import type { Availability, PlaceVersion, RbxGame, RbxGranularity, RbxProduct } from '@monolith/shared';
import { db, run, get, tx } from '../db.ts';
import { D, H, defs } from './catalog.ts';
import { Client, Failure, icons } from './client.ts';
import { day, demoPriceAge } from './fake.ts';
import { decode, push, save, row, unseal, state, put, tag, type Report, type Row } from './store.ts';
import { analyze } from './engine.ts';
import { digest } from './alerts.ts';

type Job = { m: string; g: RbxGranularity; dims: string[]; filters: Record<string, string>; days: number };
const core =
  'ItemMonetizationRevenue DailyActiveUsers MonthlyActiveUsers DailyRevenue PayingUsers PayingUsersCVR AverageRevenuePerUser AverageRevenuePerPayingUser Visits AveragePlayTimeMinutesPerDAU AverageSessionLengthMinutes TotalPlayTimeHours ForwardD1Retention ForwardD7Retention ForwardD30Retention DauMauStickiness UniqueUsersWithImpressions UniqueUsersWithClicks UniqueUsersWithPlaySessions ClickCVR ImpressionCVR EndToEndCVR QualifiedEndToEndCVR SponsoredAdsSpendUsd TotalAbuseReports RFYPlayThroughRate RFYD2To7PlayDays RFYD1Playtime EconomyAverageWalletBalance';
const perf =
  'PeakConcurrentPlayers ClientFpsP10 ClientFpsP50 ClientCrashRate15m ClientMemoryUsageP90 ServerFrameRateP10 ServerCrashCount MemoryUsageP90';
function plan(daily: boolean) {
  const jobs: Job[] = [];
  function add(
    names: string,
    g: RbxGranularity = 'day',
    dims: string[] = [],
    days = 400,
    filters: Record<string, string> = {},
  ) {
    for (const m of names.split(' ')) {
      const def = defs.get(m);
      if (def?.granularities.includes(g) && dims.every((d) => def.breakdowns.includes(d)))
        jobs.push({ m, g, dims, filters, days: Math.min(def.retentionDays, days) });
    }
  }
  if (daily) {
    add(core);
    add('DailyActiveUsers ForwardD1Retention AverageSessionLengthMinutes', 'day', ['AcquisitionSource'], 42);
    add('DailyActiveUsers', 'day', ['Platform'], 42, { IsNewUser: 'true' });
    add('DailyActiveUsers', 'day', ['IsNewUser'], 42);
    for (const d of ['Platform', 'Country', 'AgeGroupV2'])
      add(
        'DailyRevenue DailyActiveUsers PayingUsers PayingUsersCVR AveragePlayTimeMinutesPerDAU ForwardD1Retention AverageSessionLengthMinutes',
        'day',
        [d],
        42,
      );
    add('DailyActiveUsers AveragePlayTimeMinutesPerDAU', 'day', ['FirstPlayAcquisitionSource'], 90, {
      IsNewUser: 'true',
    });
    add('ForwardD1Retention ForwardD7Retention ForwardD30Retention', 'day', ['FirstPlayAcquisitionSource'], 90);
    add('TotalSessionsEndedInBucket', 'day', ['SessionTimeBucket'], 42);
    add('DailyCohortRetention', 'day', ['CohortDay'], 60);
    add('WeeklyCohortRetention', 'week', ['CohortWeek'], 180);
    add('EconomyTransactionCount EconomyTransactionAmount', 'day', ['FlowType', 'ItemSku'], 42);
    add('ThumbnailQualifiedPTR ThumbnailAverageSessionLengthMinutes ThumbnailImpressions', 'day', ['ThumbnailAsset']);
    add('ItemMonetizationRevenue', 'day', ['ProductKey']);
  }
  add(perf);
  add(perf, 'hour', [], 28);
  add('ClientFpsP10 ClientCrashRate15m ClientMemoryUsageP90', 'day', ['Platform']);
  add('ClientFpsP10 ClientCrashRate15m', 'day', ['PlaceVersion']);
  add('DataStoreRequestsByStatus', 'day', ['DataStoreStatus']);
  add('ItemMonetizationRevenue', 'hour', ['ProductType'], 14);
  add('ItemMonetizationRevenue', 'hour', [], 43);
  add('ItemMonetizationRevenue', 'hour', ['ProductKey'], 14);
  return { jobs, add };
}

async function metadata(c: Client, g: RbxGame, current: () => boolean, daily: boolean) {
  if (g.rootPlaceId && g.keyScopes.includes('universe.place:read')) {
    const v = await c.call(c.cloud + '/places/' + g.rootPlaceId + '/versions').catch(() => null);
    if (v && current()) {
      const versions: PlaceVersion[] = (v.placeVersions ?? v.versions ?? []).map((a: any) => ({
        placeId: g.rootPlaceId,
        versionNumber: Number(a.versionNumber ?? a.path?.split('/').pop()),
        createdAt: Date.parse(a.createTime),
      }));
      const old = state<PlaceVersion[]>(g.id, 'versions', []);
      put(g.id, 'versions', [
        ...new Map(
          [...old, ...versions.filter((a) => a.versionNumber && a.createdAt)].map((a) => [a.versionNumber, a]),
        ).values(),
      ]);
    }
  }
  if (!daily) return;
  for (const kind of ['gamePass', 'developerProduct'] as const) {
    const pass = kind === 'gamePass';
    if (!g.keyScopes.includes(pass ? 'game-pass:read' : 'developer-product:read')) continue;
    const pages = new Set<string>();
    let token = '';
    while (current() && pages.size < 50 && !pages.has(token)) {
      pages.add(token);
      const data = await c
        .call((pass ? c.passes : c.products) + (token ? '?pageToken=' + encodeURIComponent(token) : ''))
        .catch(() => null);
      if (!current() || !data) break;
      const items: any[] =
        (pass ? (data.gamePasses ?? data.gamePassConfigs) : (data.developerProducts ?? data.developerProductConfigs)) ??
        data.data ??
        [];
      const target = (p: any) => String(pass ? (p.id ?? p.gamePassId) : (p.iconImageAssetId ?? p.iconAssetId));
      const images = c.demo
        ? new Map<string, string>()
        : await icons(pass ? 'game-passes' : 'assets', items.map(target));
      if (!current()) return;
      for (const p of items) {
        const k = String(p.id ?? p.productId ?? p.gamePassId);
        if (!/^\d+$/.test(k)) continue;
        const item: Partial<RbxProduct> = {
          key: k,
          name: p.name,
          kind,
          priceRobux: p.price ?? p.priceInRobux ?? null,
          forSale: p.isForSale ?? null,
          iconUrl: images.get(target(p)) ?? null,
        };
        const prev = get<Row>('SELECT data FROM rb_prices WHERE game=? AND k=? ORDER BY t DESC LIMIT 1', g.id, k);
        if (c.demo && k === '102' && !state(g.id, 'demoCopyV3', false))
          run('INSERT OR REPLACE INTO rb_prices VALUES(?,?,?,?)', g.id, k, day() - 60 * D, JSON.stringify(item));
        else if (c.demo && k === '101' && !state(g.id, 'demoCopyV3', false)) {
          run('DELETE FROM rb_prices WHERE game=? AND k=?', g.id, k);
          for (const [age, priceRobux] of [
            [60, 299],
            [demoPriceAge, 399],
          ] as const)
            run(
              'INSERT OR REPLACE INTO rb_prices VALUES(?,?,?,?)',
              g.id,
              k,
              day() - age * D,
              JSON.stringify({ ...item, priceRobux }),
            );
        } else if (prev?.data !== JSON.stringify(item))
          run('INSERT OR REPLACE INTO rb_prices VALUES(?,?,?,?)', g.id, k, Date.now(), JSON.stringify(item));
      }
      token = typeof data.nextPageToken === 'string' ? data.nextPageToken : '';
    }
  }
}
async function sync(r: Row, force: boolean) {
  const id = r.id,
    current = () => row(id)?.secret === r.secret;
  const g = decode(r),
    daily = force || (g.universeId === 'demo' && !state(id, 'demoCopyV3', false)) || Date.now() - r.daily >= 6 * H;
  try {
    const c = new Client(g.universeId, unseal(id, r.secret));
    const { jobs, add } = plan(daily);
    await metadata(c, g, current, daily);
    if (daily) {
      for (const [m, d] of [
        ['CustomEventCount', 'CustomEventName'],
        ['FunnelUserTotalCount', 'FunnelName'],
      ] as const) {
        try {
          const names = await c.names(m, d);
          if (!current()) return;
          put(id, d, names.length ? 'ok' : 'not_instrumented');
          for (const name of names) {
            if (m === 'CustomEventCount') {
              add('CustomEventCount CustomEventCountUser', 'day', [], 42, { [d]: name });
              if (name.startsWith('FirstPlaySpendRobux:')) add('CustomEventSumValue', 'day', [], 42, { [d]: name });
            } else add(m, 'none', ['FunnelStep'], 7, { [d]: name });
          }
        } catch (e) {
          if (current()) put(id, d, e instanceof Failure && [401, 403].includes(e.status) ? 'no_permission' : 'error');
        }
      }
    }
    const insert = db.prepare('INSERT OR REPLACE INTO rb_points VALUES(?,?,?,?,?,?,?)');
    let failed = 0,
      denied = 0;
    for (const [index, { m, g: gran, dims, days, filters }] of jobs.entries()) {
      if (!current()) return;
      const unit = gran === 'hour' ? H : gran === 'week' ? 7 * D : D;
      const end = gran === 'hour' ? Math.floor(Date.now() / H) * H : day();
      const key = tag(m, gran, [...dims, ...Object.keys(filters)]),
        old = state<Report | null>(id, key, null);
      const start = Math.max(
        end - (c.demo && m === 'PeakConcurrentPlayers' && gran === 'hour' ? 43 : days) * D,
        old?.checked &&
          gran !== 'none' &&
          !(c.demo && !state(id, 'demoCopyV3', false)) &&
          !(gran === 'hour' && !state(id, 'hourV2', false))
          ? Math.floor(old.checked / unit) * unit -
              (m.includes('D30') ? 34 : m.includes('D7') ? 11 : gran === 'hour' ? 12 : 5) * unit
          : 0,
      );
      let availability: Availability = 'ok',
        through = old?.through ?? null;
      try {
        let parts;
        try {
          parts = await c.read(m, gran, start, end, dims, filters);
        } catch (e) {
          // A rolling retention cutoff can exclude the first partial UTC day.
          if (
            !(e instanceof Failure) ||
            e.code !== 2001 ||
            days !== defs.get(m)!.retentionDays ||
            end - start < days * D
          )
            throw e;
          parts = await c.read(m, gran, start + D, end, dims, filters);
        }
        if (gran === 'none' && !old?.checked) {
          for (const offset of [7, 14, 21, 28])
            parts.push(...(await c.read(m, gran, start - offset * D, end - offset * D, dims, filters)));
        }
        if (!current()) return;
        let count = 0;
        tx(() => {
          for (const part of parts) {
            const k = JSON.stringify(part.dims, Object.keys(part.dims).sort());
            for (const p of part.points) {
              insert.run(id, m, gran, k, p.t, p.v, p.s);
              count++;
              if (p.s === 'valid') through = Math.max(through ?? 0, p.t);
            }
          }
          run(
            'DELETE FROM rb_points WHERE game=? AND m=? AND g=? AND t<?',
            id,
            m,
            gran,
            end - (gran === 'hour' && m === 'PeakConcurrentPlayers' ? 43 : defs.get(m)!.retentionDays) * D,
          );
        });
        if (!count && !through && defs.get(m)?.needsInstrumentation) availability = 'not_instrumented';
      } catch (e) {
        if (!current()) return;
        const status = e instanceof Failure ? e.status : 0;
        availability =
          status === 401 || status === 403
            ? 'no_permission'
            : status === 400 || status === 404
              ? 'unsupported'
              : status === 412
                ? 'not_eligible'
                : 'error';
        if (status === 401) {
          put(id, key, { availability, delay: 0, through, checked: 0 });
          const info = await c.call('/api-keys/v1/introspect', { apiKey: unseal(id, r.secret) }).catch(() => null);
          if (info?.enabled && !info.expired) throw new Failure(403);
          throw e;
        }
        if (status === 403) denied++;
        if (availability === 'error' && ++failed >= 5) throw e;
      }
      const lag = through === null ? 0 : Math.max(0, Date.now() - through - unit);
      const delay =
        old?.through && through === old.through
          ? old.delay
          : old
            ? Math.round(0.75 * old.delay + 0.25 * lag)
            : Math.min(lag, 35 * D);
      put(id, key, { availability, delay, through, checked: availability === 'ok' ? end : (old?.checked ?? 0) });
      if (index % 10 === 0 && !g.sync.lastSyncAt) {
        const live = decode(row(id)!);
        live.sync.progress = index / jobs.length;
        save(live);
        push(live);
      }
      if (index % 5 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    if (!current()) return;
    if (denied === jobs.length) throw new Failure(403);
    const live = decode(row(id)!);
    live.sync = { status: failed ? 'error' : 'idle', lastSyncAt: Date.now(), nextSyncAt: Date.now() + H / 2 };
    if (failed) live.sync.error = 'partial_sync';
    if (daily && !failed) run('UPDATE rb_games SET daily=? WHERE id=?', Date.now(), id);
    save(live);
    if (!failed) {
      put(id, 'hourV2', true);
      if (c.demo && daily) put(id, 'demoCopyV3', true);
    }
    analyze(live);
    push(live);
    push(live, true);
  } catch (e) {
    if (!current()) return;
    const live = decode(row(id)!),
      invalid = e instanceof Failure && e.status === 401;
    live.sync = {
      status: invalid ? 'key_invalid' : 'error',
      error: invalid ? 'invalid_key' : e instanceof Failure && e.status === 403 ? 'no_permission' : 'sync_failed',
      lastSyncAt: g.sync.lastSyncAt,
      nextSyncAt: invalid ? null : Date.now() + H / 2,
    };
    save(live);
    push(live);
  }
}
const active = new Set<string>(),
  queue = new Map<string, boolean>();
function drain() {
  for (const [id, force] of queue) {
    if (active.size >= 2) break;
    if (active.has(id)) continue;
    queue.delete(id);
    const r = row(id);
    if (!r) continue;
    active.add(id);
    void sync(r, force)
      .catch(() => {
        /* A failed persistence attempt remains due for the next tick. */
      })
      .finally(() => {
        active.delete(id);
        drain();
      });
  }
}
export function schedule(id: string, force = false) {
  if (!force && process.env.ROBLOX_SYNC === 'off') return;
  const r = row(id);
  if (!r) return;
  const g = decode(r);
  g.sync.status = g.sync.lastSyncAt ? 'syncing' : 'backfilling';
  g.sync.nextSyncAt = Date.now();
  save(g);
  push(g);
  queue.set(id, force || !!queue.get(id));
  drain();
}
export function worker(app: FastifyInstance) {
  if (process.env.ROBLOX_SYNC === 'off') return;
  const tick = () => {
    for (const r of db.prepare('SELECT id,data,due FROM rb_games').all() as unknown as (Row & {
      due: number | null;
    })[]) {
      if (r.due !== null && r.due <= Date.now() && !active.has(r.id) && !queue.has(r.id)) schedule(r.id);
      digest(decode(r));
    }
  };
  const timer = setInterval(tick, 30000);
  timer.unref();
  tick();
  app.addHook('onClose', async () => {
    clearInterval(timer);
  });
}
