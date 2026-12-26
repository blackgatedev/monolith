import { setTimeout as sleep } from 'node:timers/promises';
import type { KeyCheckRes, RbxGranularity, RbxSeries } from '@monolith/shared';
import { wire, D, H } from './catalog.ts';
import { fake, day } from './fake.ts';
const paced = new Map<string, number>(),
  /** Earliest next call per key after Roblox reported its window nearly spent. */
  held = new Map<string, number>();
export class Failure extends Error {
  constructor(
    public status: number,
    public code = 0,
  ) {
    super('Roblox request failed');
  }
}
const adScopes = ['ad.campaign:read', 'ad.campaign:write', 'ad.billing:read'];
function adsGranted(scopes: any[], id?: string) {
  return adScopes.filter((key) =>
    scopes.some((s) => {
      const [name, op] = key.split(':');
      return (
        s.name === name &&
        s.operations?.includes(op) &&
        (!id || !Array.isArray(s.universeIds) || s.universeIds.some((v: unknown) => String(v) === id || v === '*'))
      );
    }),
  );
}
export class Client {
  constructor(
    readonly universe: string,
    private key: string,
  ) {}
  get demo() {
    return this.universe === 'demo' && process.env.ROBLOX_DEMO === '1';
  }
  get cloud() {
    return '/cloud/v2/universes/' + this.universe;
  }
  get passes() {
    return '/game-passes/v1/universes/' + this.universe + '/game-passes/creator';
  }
  get products() {
    return '/developer-products/v2/universes/' + this.universe + '/developer-products/creator';
  }
  async call(path: string, body?: unknown): Promise<any> {
    if (body && path.startsWith('/ads-management/')) throw new Failure(405);
    return this.request(path, body);
  }
  async changeCampaignState(id: string, state: 'active' | 'paused') {
    if (!/^[\w-]+$/.test(id) || !['active', 'paused'].includes(state)) throw new Failure(400);
    return this.request('/ads-management/v1/campaigns/' + id, { status: state.toUpperCase() }, true);
  }
  private async request(path: string, body?: unknown, patch = false): Promise<any> {
    if (this.demo) return fake(path, body);
    if (this.universe === 'demo') throw new Failure(404);
    const base = process.env.ROBLOX_API_BASE || 'https://apis.roblox.com';
    for (let n = 0; ; n++) {
      // Pace every key. Roblox allows 30 analytics requests a minute per owner (x-ratelimit-limit "30;w=60"),
      // shared by every game on that key, so analytics calls go out at most one per ~2.1 s, and we also stop
      // early when Roblox says the window is nearly spent.
      const analytics = path.startsWith('/analytics-query-api/');
      const slot = path.startsWith('/ads-management/')
        ? 'ads:' + this.key
        : analytics
          ? 'a:' + this.key
          : 'o:' + this.key;
      // Reserve the next slot before sleeping, so games syncing in parallel on one key never fire together.
      const at = Math.max(
        (paced.get(slot) ?? 0) + (analytics ? 2100 : path.startsWith('/ads-management/') ? 550 : 300),
        held.get(slot) ?? 0,
        Date.now(),
      );
      paced.set(slot, at);
      if (at > Date.now()) await sleep(at - Date.now());
      if (!/^https:\/\//.test(base) && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(base))
        throw new Failure(503);
      const res = await fetch(base + path, {
        method: patch ? 'PATCH' : body ? 'POST' : 'GET',
        body: JSON.stringify(body),
        headers: {
          ...(path === '/api-keys/v1/introspect' ? {} : { 'x-api-key': this.key }),
          'content-type': 'application/json',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      const remaining = Number(res.headers.get('x-ratelimit-remaining'));
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      if (Number.isFinite(remaining) && remaining <= 2 && Number.isFinite(reset))
        held.set(slot, Date.now() + (reset + 1) * 1000);
      const data = (await res.json().catch(() => null)) as any;
      if (res.ok && data) return data;
      const code = Number(data?.errors?.[0]?.code ?? data?.code ?? data?.error?.code);
      const limited = res.status === 429;
      if (code === 3000 || (!limited && res.status < 500) || n >= (limited ? 4 : 2))
        throw new Failure(res.status, code);
      // Honour Retry-After; otherwise back off 2s, 4s, 8s, 16s on rate limits (1s, 2s on server errors).
      const after = Number(res.headers.get('retry-after')) * 1000 || 0;
      await sleep(Math.min(60000, Math.max(after, (limited ? 2000 : 1000) * 2 ** n)));
    }
  }
  async operation(method: string, b: object) {
    const prefix = '/analytics-query-api/',
      root = 'v1/universes/' + this.universe + '/';
    let op = await this.call(prefix + root + method, b);
    for (let n = 0; !op.done; n++) {
      if (
        n >= 10 ||
        typeof op.path !== 'string' ||
        !op.path.startsWith(root + 'operations/' + method + '/') ||
        !/^[\w/-]+$/.test(op.path)
      )
        throw new Failure(504);
      await sleep(Math.min(5000, 500 * 2 ** n));
      op = await this.call(prefix + op.path);
    }
    if (op.error || !op.response) {
      const code = Number(op.error?.code);
      throw new Failure(code === 2001 ? 400 : code === 3000 ? 429 : code === 1000 ? 504 : 500, code);
    }
    return op.response.values ?? [];
  }
  async names(metric: string, dimension: string) {
    const rows = await this.operation('dimension-values', {
      metric,
      dimensions: [dimension],
      ...dates(day() - 14 * D, day()),
    });
    return (rows[0]?.values ?? []).slice(0, 12).map((a: any) => String(a.value)) as string[];
  }
  async read(
    metric: string,
    g: RbxGranularity,
    start: number,
    end: number,
    breakdown: string[] = [],
    filters: Record<string, string> = {},
  ): Promise<(RbxSeries & { labels: Record<string, string> })[]> {
    try {
      const rows = await this.operation('metrics', {
        metric,
        granularity: wire[g],
        ...dates(start, end),
        breakdown,
        filter: Object.entries(filters).map(([dimension, value]) => ({
          dimension,
          values: [toWire(dimension, value)],
          operation: 'In',
        })),
      });
      return rows.map((a: any): RbxSeries & { labels: Record<string, string> } => ({
        labels: Object.fromEntries(
          (a.breakdowns ?? [])
            .filter((p: any) => typeof p.displayValue === 'string' && p.displayValue.trim())
            .map((p: any) => [p.dimension, p.displayValue]),
        ),
        metric,
        granularity: g,
        availability: 'ok',
        dims: {
          ...Object.fromEntries(Object.entries(filters).filter(([k]) => k !== 'Place')),
          ...Object.fromEntries(
            (a.breakdowns ?? []).map((p: any) => [p.dimension, fromWire(p.dimension, String(p.value))]),
          ),
        },
        points: (a.dataPoints ?? [])
          .map((p: any) => ({
            t: p.time ? Date.parse(p.time) : g === 'none' ? start : NaN,
            v: typeof p.value === 'number' ? p.value : null,
            s:
              p.status === 'Projected'
                ? 'projected'
                : p.status === 'NotStatisticallySignificant'
                  ? 'insignificant'
                  : (p.status && p.status !== 'Valid') || typeof p.value !== 'number'
                    ? 'missing'
                    : 'valid',
          }))
          .filter((p: any) => p.t >= start && p.t < end),
      }));
    } catch (e) {
      const unit = g === 'hour' ? H : g === 'week' ? 7 * D : D;
      if (!(e instanceof Failure) || ![1000, 3000].includes(e.code) || end - start <= unit || g === 'none') throw e;
      const mid = start + unit * Math.floor((end - start) / unit / 2);
      await sleep(750);
      return [
        ...(await this.read(metric, g, start, mid, breakdown, filters)),
        ...(await this.read(metric, g, mid, end, breakdown, filters)),
      ];
    }
  }
}
/** Analytics reports ProductKey as `gamepass_<id>` / `devproduct_<id>`; configs are keyed by the bare id. */
/** Roblox's IsNewUser values are New/Returning; Monolith stores true/false. ProductKey carries a type prefix. */
const toWire = (d: string, v: string) =>
  d === 'IsNewUser' ? (v === 'true' ? 'New' : v === 'false' ? 'Returning' : v) : v;
const fromWire = (d: string, v: string) =>
  d === 'ProductKey' ? productId(v) : d === 'IsNewUser' ? (v === 'New' ? 'true' : v === 'Returning' ? 'false' : v) : v;
export const productId = (v: string) => v.replace(/^(?:gamepass|devproduct|game_pass|developer_product)_/i, '');
const dates = (a: number, b: number) => ({ startTime: new Date(a).toISOString(), endTime: new Date(b).toISOString() });
// Public thumbnail requests deliberately have no access to the Open Cloud credential.
export async function icons(kind: 'games/icons' | 'game-passes' | 'assets', ids: string[]) {
  const urls = new Map<string, string>();
  if (process.env.ROBLOX_API_BASE || !ids.length) return urls;
  const param = kind === 'games/icons' ? 'universeIds' : kind === 'game-passes' ? 'gamePassIds' : 'assetIds';
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50).filter((id) => /^\d+$/.test(id));
    if (!batch.length) continue;
    try {
      const r = await fetch(
        'https://thumbnails.roblox.com/v1/' + kind + '?size=150x150&format=Png&' + param + '=' + batch.join(','),
        { signal: AbortSignal.timeout(3500), redirect: 'error' },
      );
      if (!r.ok) continue;
      const payload = (await r.json()) as { data?: { targetId: number; imageUrl: string }[] };
      for (const entry of payload.data ?? [])
        if (/^https:\/\/[\w.-]+\.rbxcdn\.com\//.test(entry.imageUrl)) urls.set(String(entry.targetId), entry.imageUrl);
    } catch {
      /* Icons are optional. */
    }
  }
  return urls;
}
/** Public experience info (no credential): name, root place, owner. */
export async function publicGames(ids: string[]) {
  const out = new Map<
    string,
    {
      name: string;
      rootPlaceId: string;
      creator: { id: number; name: string; type: string };
      visits: number;
      playing: number;
    }
  >();
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50).filter((n) => /^\d+$/.test(n));
    if (!batch.length) continue;
    try {
      const r = await fetch('https://games.roblox.com/v1/games?universeIds=' + batch.join(','), {
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      });
      if (!r.ok) continue;
      const j = (await r.json()) as { data?: any[] };
      for (const g of j.data ?? [])
        out.set(String(g.id), {
          name: String(g.name ?? ''),
          rootPlaceId: String(g.rootPlaceId ?? ''),
          creator: g.creator ?? { id: 0, name: '', type: '' },
          visits: Number(g.visits ?? 0),
          playing: Number(g.playing ?? 0),
        });
    } catch {
      /* public info is optional */
    }
  }
  return out;
}
async function publicJson(url: string) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'error' });
    return r.ok ? ((await r.json()) as any) : null;
  } catch {
    return null;
  }
}
/** Every experience the key's owner can see: their own games and games of groups they belong to. */
async function ownedUniverses(userId: string) {
  const ids = new Set<string>();
  const mine = await publicJson(
    `https://games.roblox.com/v2/users/${userId}/games?accessFilter=2&limit=50&sortOrder=Desc`,
  );
  for (const g of mine?.data ?? []) ids.add(String(g.id));
  const groups = await publicJson(`https://groups.roblox.com/v1/users/${userId}/groups/roles`);
  for (const m of (groups?.data ?? []).slice(0, 25)) {
    const list = await publicJson(
      `https://games.roblox.com/v2/groups/${m.group.id}/games?accessFilter=2&limit=50&sortOrder=Desc`,
    );
    for (const g of list?.data ?? []) ids.add(String(g.id));
  }
  return [...ids].slice(0, 60);
}

/** Key check without a universe: list the games this key can read analytics for, with names and icons. */
export async function discover(key: string): Promise<KeyCheckRes> {
  const result: KeyCheckRes = { ok: false, scopes: [], missing: [], games: [] };
  const grants = await new Client('0', key).call('/api-keys/v1/introspect', { apiKey: key }).catch(() => null);
  if (!grants || grants.expired === true || grants.enabled === false) return { ...result, error: 'invalid_key' };
  const scopes = Array.isArray(grants.scopes) ? grants.scopes : [];
  const analytics = scopes.find((s: any) => s.name === 'universe.analytics' && s.operations?.includes('read'));
  if (!analytics)
    return {
      ...result,
      error: 'no_analytics_scope',
      missing: [{ scope: 'universe.analytics:read', unlocks: 'Analytics' }],
    };
  for (const s of scopes)
    if (
      s.operations?.includes('read') &&
      ['universe.place', 'game-pass', 'developer-product', 'universe'].includes(s.name)
    )
      result.scopes.push(s.name + ':read');
  result.scopes.push('universe.analytics:read', ...adsGranted(scopes));
  const listed: string[] = (analytics.universeIds ?? []).map(String);
  const candidates =
    listed.includes('*') || !listed.length
      ? await ownedUniverses(String(grants.authorizedUserId ?? ''))
      : listed.filter((n) => /^\d+$/.test(n));
  const [info, images] = await Promise.all([publicGames(candidates), icons('games/icons', candidates)]);
  // Confirm the key really reads each game (group roles can hide analytics), four at a time.
  const ok = new Set<string>();
  for (let i = 0; i < candidates.length; i += 4)
    await Promise.all(
      candidates.slice(i, i + 4).map(async (u) => {
        try {
          await new Client(u, key).read('DailyActiveUsers', 'day', day() - 3 * D, day() - 2 * D);
          ok.add(u);
        } catch {
          /* not readable */
        }
      }),
    );
  result.games = candidates
    .filter((u) => ok.has(u))
    .map((u) => {
      const g = info.get(u);
      return {
        universeId: u,
        name: g?.name || 'Experience ' + u,
        iconUrl: images.get(u) ?? null,
        rootPlaceId: g?.rootPlaceId || null,
        owner: g?.creator.type === 'Group' ? ('group' as const) : ('user' as const),
        ownerName: g?.creator.name ?? '',
        visits: g?.visits ?? null,
        playing: g?.playing ?? null,
      };
    })
    .sort((a, b) => (b.visits ?? 0) - (a.visits ?? 0));
  result.ok = result.games.length > 0;
  if (!result.ok) result.error = 'no_games';
  return result;
}

export async function check(id: string, key: string): Promise<KeyCheckRes> {
  const c = new Client(id, key),
    result: KeyCheckRes = { ok: false, scopes: [], missing: [] };
  // Check key lifecycle and resource grants. A real query still verifies effective permission.
  const grants = c.demo ? null : await c.call('/api-keys/v1/introspect', { apiKey: key }).catch(() => null);
  if (grants?.expired === true || grants?.enabled === false) return { ...result, error: 'invalid_key' };
  const scopes = new Set<string>(
    c.demo ? adScopes : adsGranted(Array.isArray(grants?.scopes) ? grants.scopes : [], id),
  );
  let otherUniverse = false;
  if (Array.isArray(grants?.scopes))
    for (const s of grants.scopes) {
      if (!Array.isArray(s.operations) || !s.operations.includes('read')) continue;
      const scope = s.name + ':read';
      if (Array.isArray(s.universeIds) && !s.universeIds.some((n: unknown) => String(n) === id || n === '*')) {
        if (scope === 'universe.analytics:read') otherUniverse = true;
        continue;
      }
      if (['universe.place:read', 'game-pass:read', 'developer-product:read', 'universe:read'].includes(scope))
        scopes.add(scope);
    }
  try {
    await c.read('DailyActiveUsers', 'day', day() - 3 * D, day() - 2 * D);
    result.ok = true;
    result.scopes.push('universe.analytics:read');
  } catch (e) {
    const status = e instanceof Failure ? e.status : 0;
    result.error =
      status === 401 && !Array.isArray(grants?.scopes)
        ? 'invalid_key'
        : status === 403 || status === 401
          ? otherUniverse
            ? 'wrong_universe'
            : 'no_analytics_scope'
          : status === 404
            ? 'wrong_universe'
            : 'roblox_unavailable';
    if (result.error === 'no_analytics_scope')
      result.missing.push({ scope: 'universe.analytics:read', unlocks: 'Analytics' });
    return result;
  }
  async function probe(scope: string, unlocks: string, path: string) {
    try {
      const data = await c.call(path);
      result.scopes.push(scope);
      return data;
    } catch (e) {
      if (e instanceof Failure && [401, 403].includes(e.status)) {
        scopes.delete(scope);
        result.missing.push({ scope, unlocks });
      }
    }
  }
  const [info, , , images] = await Promise.all([
    probe('universe:read', 'Experience name', c.cloud),
    probe('game-pass:read', 'Passes', c.passes),
    probe('developer-product:read', 'Products', c.products),
    icons('games/icons', [id]),
  ]);
  result.iconUrl = images.get(id) ?? null;
  const pub = c.demo ? undefined : (await publicGames([id])).get(id);
  result.name = info?.displayName ?? info?.name ?? pub?.name;
  const place = String(info?.rootPlaceId ?? info?.rootPlace ?? pub?.rootPlaceId ?? '')
    .split('/')
    .pop();
  if (place && /^\d+$/.test(place)) {
    result.rootPlaceId = place;
    await probe(
      'universe.place:read',
      'Release history',
      c.demo ? c.cloud + '/places/' + place : '/place-version-history-api/v1/' + place + '/history',
    );
  }
  result.scopes = [...new Set([...result.scopes, ...scopes])];
  return result;
}
