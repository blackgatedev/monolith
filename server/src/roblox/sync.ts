import { readable, snapshot, refreshAds } from './adApi.ts';
import type { FastifyInstance } from 'fastify';
import type { Availability, PlaceVersion, RbxGame, RbxGranularity, RbxProduct } from '@monolith/shared';
import { db, run, get, tx } from '../db.ts';
import { D, H, defs } from './catalog.ts';
import { Client, Failure, check, icons, publicGames } from './client.ts';
import { day, demoPriceAge } from './fake.ts';
import { decode, push, save, row, unseal, state, put, tag, type Report, type Row } from './store.ts';
import { analyze } from './engine.ts';
import { digest } from './alerts.ts';

type Job = { m: string; g: RbxGranularity; dims: string[]; filters: Record<string, string>; days: number };
const core =
  'ItemMonetizationRevenue DailyActiveUsers MonthlyActiveUsers DailyRevenue PayingUsers PayingUsersCVR AverageRevenuePerUser AverageRevenuePerPayingUser Visits AveragePlayTimeMinutesPerDAU AverageSessionLengthMinutes TotalPlayTimeHours ForwardD1Retention ForwardD7Retention ForwardD30Retention DauMauStickiness UniqueUsersWithImpressions UniqueUsersWithClicks UniqueUsersWithPlaySessions ClickCVR ImpressionCVR EndToEndCVR QualifiedEndToEndCVR SponsoredAdsSpendUsd TotalAbuseReports RFYPlayThroughRate RFYD2To7PlayDays RFYD1Playtime EconomyAverageWalletBalance';
const perf =
  'PeakConcurrentPlayers ClientFpsP10 ClientFpsP50 ClientCrashRate15m ClientMemoryUsageP90 ServerFrameRateP10 ServerCrashCount MemoryUsageP90';
function plan(daily: boolean, place: string | null) {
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
  // Most valuable first: if Roblox rate-limits us mid-run, the next run resumes the rest.
  if (daily) add(core);
  const afterCore = jobs.length;
  add('ItemMonetizationRevenue', 'hour', [], 43);
  add('ItemMonetizationRevenue', 'hour', ['ProductKey'], 14);
  if (daily) add('ItemMonetizationRevenue', 'day', ['ProductKey']);
  add(perf);
  add('ClientFpsP10 ClientCrashRate15m ClientMemoryUsageP90', 'day', ['Platform']);
  // Roblox requires a Place filter with PlaceVersion; the root place is implied and not stored as a dimension.
  if (place) add('ClientFpsP10 ClientCrashRate15m', 'day', ['PlaceVersion'], 28, { Place: place });
  if (daily) {
    add('DailyActiveUsers ForwardD1Retention AverageSessionLengthMinutes', 'day', ['AcquisitionSource'], 42);
    add('DailyActiveUsers', 'day', ['Platform'], 42, { IsNewUser: 'true' });
    add('DailyActiveUsers', 'day', ['IsNewUser'], 90);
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
    // Profit view: the U.S. 18+ DevEx rate applies to verified-18+ U.S. spend, so split revenue by eligibility,
    // US-only first (exact) and game-wide as the fallback when Roblox rejects the Country filter.
    add('DailyRevenue', 'day', ['UserO18Eligibility'], 400, { Country: 'US' });
    add('DailyRevenue', 'day', ['UserO18Eligibility'], 400);
    add('TotalSessionsEndedInBucket', 'day', ['SessionTimeBucket'], 42);
    // Roblox caps cohort queries: 10 days for daily cohorts; 8 weeks verified for weekly.
    add('DailyCohortRetention', 'day', ['CohortDay'], 10);
    add('WeeklyCohortRetention', 'week', ['CohortWeek'], 56);
    add('EconomyTransactionCount EconomyTransactionAmount', 'day', ['FlowType', 'ItemSku'], 42);
    add('ThumbnailQualifiedPTR ThumbnailAverageSessionLengthMinutes ThumbnailImpressions', 'day', ['ThumbnailAsset']);
  }
  add(perf, 'hour', [], 28);
  add('DataStoreRequestsByStatus', 'day', ['DataStoreStatus']);
  add('ItemMonetizationRevenue', 'hour', ['ProductType'], 14);
  return { jobs, add, afterCore };
}

async function metadata(c: Client, g: RbxGame, current: () => boolean, daily: boolean) {
  // Open Cloud's universe resource has no root place; the public games API does.
  if (!g.rootPlaceId && !c.demo) {
    const pub = (await publicGames([g.universeId])).get(g.universeId);
    if (pub?.rootPlaceId && current()) {
      g.rootPlaceId = pub.rootPlaceId;
      if (!g.name || /^Experience \d+$/.test(g.name)) g.name = pub.name;
      save(g);
    }
  }
  if (g.rootPlaceId && g.keyScopes.includes('universe.place:read')) {
    // Published versions only (saves aren't releases). Newest first, cursor-paged.
    const raw: any[] = [];
    if (c.demo) {
      const v = await c.call(c.cloud + '/places/' + g.rootPlaceId + '/versions').catch(() => null);
      raw.push(
        ...(v?.placeVersions ?? v?.versions ?? []).map((a: any) => ({
          version: a.versionNumber ?? a.path?.split('/').pop(),
          createdTime: a.createTime,
          isPublished: true,
        })),
      );
    } else {
      let cursor = '';
      for (let page = 0; page < 8 && current(); page++) {
        const v = await c
          .call(
            '/place-version-history-api/v1/' +
              g.rootPlaceId +
              '/history' +
              (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
          )
          .catch(() => null);
        if (!v) break;
        raw.push(...(v.placeVersions ?? []));
        if (!v.hasMore || typeof v.nextCursor !== 'string' || !v.nextCursor) break;
        cursor = v.nextCursor;
      }
    }
    if (raw.length && current()) {
      const versions: PlaceVersion[] = raw
        .filter((a) => a.isPublished !== false)
        .map((a: any) => ({
          placeId: g.rootPlaceId!,
          versionNumber: Number(a.version ?? a.versionNumber),
          createdAt: Date.parse(a.createdTime ?? a.createTime),
          note: a.title || a.description || null,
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
          priceRobux: p.priceInformation?.defaultPriceInRobux ?? p.price ?? p.priceInRobux ?? null,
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
    const key = unseal(id, r.secret);
    const c = new Client(g.universeId, key);
    // Keys gain permissions after they're connected (e.g. ads added later). Re-read grants on the daily run;
    // keep the old list on any failure so a transient error never strips access.
    if (daily && g.universeId !== 'demo') {
      const k = await check(g.universeId, key).catch(() => null);
      if (k?.ok && current() && k.scopes.join() !== g.keyScopes.join()) {
        g.keyScopes = k.scopes;
        save(g);
      }
    }
    await metadata(c, g, current, daily);
    const { jobs, add, afterCore } = plan(daily, g.rootPlaceId);
    const before = jobs.length;
    if (daily) {
      for (const [m, d] of [
        ['CustomEventCount', 'CustomEventName'],
        ['FunnelUserTotalCount', 'FunnelName'],
        ['JourneyTotalUsers', 'JourneyName'],
      ] as const) {
        try {
          const names = await c.names(m, d);
          if (!current()) return;
          put(id, d, names.length ? 'ok' : 'not_instrumented');
          for (const name of names) {
            if (m === 'CustomEventCount') {
              add('CustomEventCount CustomEventCountUser', 'day', [], 42, { [d]: name });
              if (name.startsWith('FirstPlaySpendRobux:')) add('CustomEventSumValue', 'day', [], 42, { [d]: name });
            } else if (m === 'JourneyTotalUsers') {
              add('JourneyTotalUsers', 'none', [], 7, { [d]: name });
              add('JourneyTransitionCount', 'none', ['FromNode', 'ToNode'], 7, { [d]: name });
            } else add(m, 'none', ['FunnelStep'], 7, { [d]: name });
          }
        } catch (e) {
          if (current()) put(id, d, e instanceof Failure && [401, 403].includes(e.status) ? 'no_permission' : 'error');
        }
      }
      // Funnels and custom events are few and valuable: run them right after the core metrics, not last.
      jobs.splice(afterCore, 0, ...jobs.splice(before));
    }
    const insert = db.prepare('INSERT OR REPLACE INTO rb_points VALUES(?,?,?,?,?,?,?)');
    let failed = 0,
      denied = 0,
      limited = false;
    // All analytics use Client.read and its per-key reservation. Insert before optional breakdowns.
    const adsDue = readable(g) && (daily || Date.now() - snapshot(g).at >= 3 * H);
    const serving = new Set<string>();
    for (let index = 0; index < jobs.length; index++) {
      if (index === afterCore && adsDue && current() && (await refreshAds(c, g, current))) {
        const before = jobs.length;
        const campaigns = snapshot(g).campaigns;
        for (const x of campaigns) if (x.deliveryStatus === 'SERVING') serving.add(x.id);
        const recent =
          campaigns.some(
            (x) => x.status === 'active' || (x.status === 'ended' && x.endAt && x.endAt > Date.now() - 3 * D),
          ) || snapshot(g).events.some((e) => e.kind === 'paused' && e.at > Date.now() - 3 * D);
        if (recent || !state(id, 'adHistory', false)) {
          for (const d of ['CampaignId', 'AdId'])
            add('SponsoredAdsSpendUsd SponsoredAdsClicks SponsoredAdsImpressions', 'day', [d], 400);
          if (serving.size) add('SponsoredAdsSpendUsd SponsoredAdsClicks SponsoredAdsImpressions', 'hour', ['CampaignId'], 2);
          for (const d of ['Platform', 'OperatingSystem', 'AgeGroup', 'Gender'])
            add('SponsoredAdsClicks SponsoredAdsImpressions', 'day', [d], 400);
          add('ForwardD1Retention', 'day', ['FirstPlayAcquisitionSource', 'Platform'], 42);
          add('DailyActiveUsers AveragePlayTimeMinutesPerDAU', 'day', ['FirstPlayAcquisitionSource', 'Platform'], 42, {
            IsNewUser: 'true',
          });
        }
        jobs.splice(index, 0, ...jobs.splice(before));
      }
      const { m, g: gran, dims, days, filters } = jobs[index]!;
      if (!current()) return;
      const unit = gran === 'hour' ? H : gran === 'week' ? 7 * D : D;
      const end = gran === 'hour' ? Math.floor(Date.now() / H) * H : day();
      const key = tag(m, gran, [...dims, ...Object.keys(filters).filter((k) => k !== 'Place')]),
        old = state<(Report & { at?: number }) | null>(id, key, null);
      // Resuming after a rate limit: don't re-ask Roblox for slices settled in the last 25 minutes.
      const backfill =
        (m === 'FunnelUserTotalCount' || (m === 'DailyActiveUsers' && dims.length === 1 && dims[0] === 'IsNewUser')) &&
        !state(id, 'labelBackfill', false);
      if (!backfill && !c.demo && old?.at && Date.now() - old.at < 25 * 60_000 && old.availability !== 'error')
        continue;
      const start = Math.max(
        end - (c.demo && m === 'PeakConcurrentPlayers' && gran === 'hour' ? 43 : days) * D,
        !backfill &&
          old?.checked &&
          !m.includes('CohortRetention') &&
          gran !== 'none' &&
          !(c.demo && !state(id, 'demoCopyV3', false)) &&
          !(gran === 'hour' && !state(id, 'hourV2', false))
          ? Math.floor(old.checked / unit) * unit -
              (m.includes('D30')
                ? 34
                : m.includes('D7')
                  ? 11
                  : gran === 'hour'
                    ? 12
                    : m.startsWith('SponsoredAds')
                      ? 3
                      : 5) *
                unit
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
        if (gran === 'none' && (!old?.checked || backfill)) {
          for (const offset of [7, 14, 21, 28])
            parts.push(...(await c.read(m, gran, start - offset * D, end - offset * D, dims, filters)));
        }
        if (!current()) return;
        let count = 0;
        tx(() => {
          const labels = state<Record<string, Record<string, string>>>(id, 'labels:' + m, {});
          let changed = false;
          for (const part of parts.reverse()) {
            if (gran === 'hour' && dims.includes('CampaignId') && !serving.has(part.dims.CampaignId!)) continue;
            const k = JSON.stringify(part.dims, Object.keys(part.dims).sort());
            if (Object.keys(part.labels).length) {
              labels[k] = part.labels;
              changed = true;
            }
            for (const p of part.points) {
              insert.run(id, m, gran, k, p.t, p.v, p.s);
              count++;
              if (p.s === 'valid') through = Math.max(through ?? 0, p.t);
            }
          }
          if (changed) put(id, 'labels:' + m, labels);
          run(
            'DELETE FROM rb_points WHERE game=? AND m=? AND g=? AND t<?',
            id,
            m,
            gran,
            end -
              (gran === 'hour' && dims.includes('CampaignId')
                ? 2
                : gran === 'hour' && m === 'PeakConcurrentPlayers'
                  ? 43
                  : defs.get(m)!.retentionDays) *
                D,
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
        if (status === 429) {
          // Out of Roblox budget: keep what we have, leave this slice untouched, resume in a few minutes.
          limited = true;
          break;
        }
        if (availability === 'error' && ++failed >= 5) throw e;
      }
      const lag = through === null ? 0 : Math.max(0, Date.now() - through - unit);
      const delay =
        old?.through && through === old.through
          ? old.delay
          : old
            ? Math.round(0.75 * old.delay + 0.25 * lag)
            : Math.min(lag, 35 * D);
      put(id, key, {
        availability,
        delay,
        through,
        checked: availability === 'ok' ? end : (old?.checked ?? 0),
        at: Date.now(),
      });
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
    if (limited) {
      // Paused by Roblox rate limits: show what's imported, and continue shortly where we stopped.
      live.sync = {
        status: g.sync.lastSyncAt ? 'idle' : 'backfilling',
        lastSyncAt: g.sync.lastSyncAt ?? (failed ? null : Date.now()),
        nextSyncAt: Date.now() + 4 * 60_000,
        progress: g.sync.lastSyncAt ? undefined : live.sync.progress,
        error: 'rate_limited',
      };
      save(live);
      analyze(live);
      push(live);
      push(live, true);
      return;
    }
    live.sync = { status: failed ? 'error' : 'idle', lastSyncAt: Date.now(), nextSyncAt: Date.now() + H / 2 };
    if (failed) live.sync.error = 'partial_sync';
    if (daily && !failed) run('UPDATE rb_games SET daily=? WHERE id=?', Date.now(), id);
    save(live);
    if (!failed) {
      if (
        adsDue &&
        snapshot(g).campaigns.length &&
        !snapshot(g).error &&
        ['CampaignId', 'AdId'].every((d) =>
          ['SpendUsd', 'Clicks', 'Impressions'].every(
            (m) => state<Report | null>(id, tag('SponsoredAds' + m, 'day', [d]), null)?.availability === 'ok',
          ),
        )
      )
        put(id, 'adHistory', true);
      if (daily) put(id, 'labelBackfill', true);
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
