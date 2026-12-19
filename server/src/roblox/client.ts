import { setTimeout as sleep } from 'node:timers/promises';
import type { KeyCheckRes, RbxGranularity, RbxSeries } from '@monolith/shared';
import { wire, D, H } from './catalog.ts';
import { fake, day } from './fake.ts';
export class Failure extends Error {
  constructor(
    public status: number,
    public code = 0,
  ) {
    super('Roblox request failed');
  }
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
    if (this.demo) return fake(path, body);
    if (this.universe === 'demo') throw new Failure(404);
    const base = process.env.ROBLOX_API_BASE || 'https://apis.roblox.com';
    for (let n = 0; ; n++) {
      await sleep(125);
      if (!/^https:\/\//.test(base) && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(base))
        throw new Failure(503);
      const res = await fetch(base + path, {
        method: body ? 'POST' : 'GET',
        body: JSON.stringify(body),
        headers: {
          ...(path === '/api-keys/v1/introspect' ? {} : { 'x-api-key': this.key }),
          'content-type': 'application/json',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      const data = (await res.json().catch(() => null)) as any;
      if (res.ok && data) return data;
      const code = Number(data?.errors?.[0]?.code ?? data?.code ?? data?.error?.code);
      if (n >= 2 || code === 3000 || (res.status !== 429 && res.status < 500)) throw new Failure(res.status, code);
      await sleep(Math.min(30000, Math.max(1000 * 2 ** n, Number(res.headers.get('retry-after')) * 1000 || 0)));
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
  ): Promise<RbxSeries[]> {
    try {
      const rows = await this.operation('metrics', {
        metric,
        granularity: wire[g],
        ...dates(start, end),
        breakdown,
        filter: Object.entries(filters).map(([dimension, value]) => ({ dimension, values: [value], operation: 'In' })),
      });
      return rows.map(
        (a: any): RbxSeries => ({
          metric,
          granularity: g,
          availability: 'ok',
          dims: {
            ...filters,
            ...Object.fromEntries((a.breakdowns ?? []).map((p: any) => [p.dimension, String(p.value)])),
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
        }),
      );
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
export async function check(id: string, key: string): Promise<KeyCheckRes> {
  const c = new Client(id, key),
    result: KeyCheckRes = { ok: false, scopes: [], missing: [] };
  // Check key lifecycle and resource grants. A real query still verifies effective permission.
  const grants = c.demo ? null : await c.call('/api-keys/v1/introspect', { apiKey: key }).catch(() => null);
  if (grants?.expired === true || grants?.enabled === false) return { ...result, error: 'invalid_key' };
  const scopes = new Set<string>();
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
  result.name = info?.displayName ?? info?.name;
  const place = String(info?.rootPlaceId ?? info?.rootPlace ?? '')
    .split('/')
    .pop();
  if (place && /^\d+$/.test(place)) {
    result.rootPlaceId = place;
    await probe('universe.place:read', 'Place details', c.cloud + '/places/' + place);
  }
  result.scopes = [...new Set([...result.scopes, ...scopes])];
  return result;
}
