// GitHub API client: REST with ETag revalidation, GraphQL, a stale-while-revalidate cache with React hooks,
// optimistic mutations and the rate-limit readout.
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { rawDownload, rawRequest, type GhRawResponse } from './transport';

export class GhError extends Error {
  constructor(message: string, public status: number, public data?: unknown) { super(message); }
}

// ── Rate limit ──────────────────────────────────────────────────────────────
export interface RateLimit { resource: string; limit: number; remaining: number; reset: number }
export const useRateLimit = create<{ core?: RateLimit; graphql?: RateLimit; search?: RateLimit }>(() => ({}));
function trackRate(h: Record<string, string>) {
  const limit = Number(h['x-ratelimit-limit']);
  if (!Number.isFinite(limit) || !limit) return;
  const resource = h['x-ratelimit-resource'] ?? 'core';
  const r: RateLimit = { resource, limit, remaining: Number(h['x-ratelimit-remaining'] ?? 0), reset: Number(h['x-ratelimit-reset'] ?? 0) * 1000 };
  const key = resource === 'graphql' ? 'graphql' : resource === 'search' ? 'search' : resource === 'core' ? 'core' : null;
  if (key) useRateLimit.setState({ [key]: r });
}

/** Last seen OAuth scopes (x-oauth-scopes); null for fine-grained tokens. */
export let lastScopes: string[] | null = null;

// ── REST ────────────────────────────────────────────────────────────────────
const etags = new Map<string, { etag: string; body: string; headers: Record<string, string> }>();
const ETAG_MAX = 400;

export interface RestOpts { method?: string; body?: unknown; accept?: string; headers?: Record<string, string>; raw?: boolean }
export interface RestResult<T> { data: T; headers: Record<string, string>; status: number }

function errorFrom(res: GhRawResponse): GhError {
  let data: unknown;
  try { data = JSON.parse(res.body); } catch { data = res.body; }
  const d = data as { message?: string; errors?: { message?: string; code?: string; field?: string }[] } | undefined;
  const detail = d?.errors?.map((e) => e.message ?? [e.field, e.code].filter(Boolean).join(' ')).filter(Boolean).join('; ');
  let msg = d?.message ?? `GitHub returned ${res.status}`;
  if (detail) msg = `${msg}: ${detail}`;
  if (res.status === 401) msg = 'Your GitHub sign-in expired or was revoked. Sign in again.';
  if (res.status === 403 && res.headers['x-ratelimit-remaining'] === '0') msg = 'GitHub rate limit reached. It resets shortly.';
  if (res.status === 403 && res.headers['x-github-sso']) msg = 'This organization requires SSO authorization for your token.';
  return new GhError(msg, res.status, data);
}

export async function restFull<T>(path: string, o: RestOpts = {}): Promise<RestResult<T>> {
  const method = (o.method ?? 'GET').toUpperCase();
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (o.accept) headers.Accept = o.accept;
  const cacheKey = `${headers.Accept ?? ''} ${path}`;
  const cached = method === 'GET' ? etags.get(cacheKey) : undefined;
  if (cached) headers['If-None-Match'] = cached.etag;
  const res = await rawRequest({ method, path, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
  trackRate(res.headers);
  if (res.headers['x-oauth-scopes'] !== undefined) lastScopes = res.headers['x-oauth-scopes'].split(',').map((s) => s.trim()).filter(Boolean);
  if (res.status === 304 && cached) {
    return { data: (o.raw ? cached.body : parse(cached.body)) as T, headers: { ...cached.headers, ...res.headers }, status: 200 };
  }
  if (res.status < 200 || res.status >= 300) throw errorFrom(res);
  if (method === 'GET' && res.headers.etag) {
    etags.set(cacheKey, { etag: res.headers.etag, body: res.body, headers: res.headers });
    if (etags.size > ETAG_MAX) etags.delete(etags.keys().next().value!);
  }
  if (method !== 'GET') invalidateEtagsFor(path);
  return { data: (o.raw ? res.body : parse(res.body)) as T, headers: res.headers, status: res.status };
}

function parse(body: string): unknown {
  if (!body) return null;
  try { return JSON.parse(body); } catch { return body; }
}
function invalidateEtagsFor(path: string) {
  const m = /^\/repos\/[^/]+\/[^/]+/.exec(path);
  if (!m) return;
  for (const k of [...etags.keys()]) if (k.includes(m[0])) etags.delete(k);
}

export const rest = async <T>(path: string, o: RestOpts = {}): Promise<T> => (await restFull<T>(path, o)).data;
export const download = rawDownload;

/** Follows Link rel="next" up to `maxPages`. */
export async function restPages<T>(path: string, maxPages = 10, o: RestOpts = {}): Promise<T[]> {
  const out: T[] = [];
  let next: string | null = path;
  for (let i = 0; next && i < maxPages; i++) {
    const r: RestResult<T[] | { items?: T[] }> = await restFull<T[] | { items?: T[] }>(next, o);
    const arr = Array.isArray(r.data) ? r.data : (r.data?.items ?? []);
    out.push(...arr);
    next = nextLink(r.headers.link);
  }
  return out;
}
export function nextLink(link: string | undefined): string | null {
  if (!link) return null;
  const m = /<([^>]+)>;\s*rel="next"/.exec(link);
  if (!m) return null;
  return m[1]!.replace(/^https:\/\/api\.github\.com/, '');
}

// ── GraphQL ─────────────────────────────────────────────────────────────────
export async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const res = await rawRequest({ method: 'POST', path: '/graphql', body: JSON.stringify({ query, variables }) });
  trackRate({ ...res.headers, 'x-ratelimit-resource': res.headers['x-ratelimit-resource'] ?? 'graphql' });
  if (res.status < 200 || res.status >= 300) throw errorFrom(res);
  const j = JSON.parse(res.body) as { data?: T; errors?: { message: string; type?: string }[] };
  if (j.errors?.length && !j.data) throw new GhError(j.errors.map((e) => e.message).join('; '), 200, j.errors);
  if (j.errors?.length) {
    // partial data (e.g. a deleted ref): surface the first error but keep data when the root is present
    const nonNull = j.data && Object.values(j.data as object).some((v) => v != null);
    if (!nonNull) throw new GhError(j.errors[0]!.message, 200, j.errors);
  }
  return j.data as T;
}

// ── SWR cache ───────────────────────────────────────────────────────────────
interface Entry { data?: unknown; error?: unknown; at: number; promise?: Promise<unknown>; version: number }
const store = new Map<string, Entry>();
const subs = new Map<string, Set<() => void>>();
const MAX_ENTRIES = 300;

function emit(key: string) { subs.get(key)?.forEach((f) => f()); }
function entry(key: string): Entry {
  let e = store.get(key);
  if (!e) {
    e = { at: 0, version: 0 };
    store.set(key, e);
    if (store.size > MAX_ENTRIES) {
      for (const k of store.keys()) { if (!subs.get(k)?.size) { store.delete(k); break; } }
    }
  }
  return e;
}

export function revalidate<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const e = entry(key);
  if (e.promise) return e.promise as Promise<T>;
  const p = fetcher().then(
    (data) => { const cur = entry(key); cur.data = data; cur.error = undefined; cur.at = Date.now(); cur.promise = undefined; cur.version++; emit(key); return data; },
    (err) => { const cur = entry(key); cur.error = err; cur.promise = undefined; cur.version++; emit(key); throw err; },
  );
  e.promise = p;
  emit(key);
  return p;
}

export function peek<T>(key: string): T | undefined { return store.get(key)?.data as T | undefined; }
/** Optimistic local update. Returns an undo. */
export function mutateCache<T>(key: string, fn: (cur: T | undefined) => T | undefined): () => void {
  const e = entry(key);
  const prev = e.data;
  e.data = fn(prev as T | undefined);
  e.version++;
  emit(key);
  return () => { const cur = entry(key); cur.data = prev; cur.version++; emit(key); };
}
/** Marks keys with this prefix stale and refetches the ones on screen. */
export function invalidate(prefix: string) {
  for (const [k, e] of store) if (k.startsWith(prefix)) { e.at = 0; e.version++; emit(k); }
}
export function clearCache() { store.clear(); etags.clear(); for (const k of subs.keys()) emit(k); }

export interface QueryState<T> { data: T | undefined; error: unknown; loading: boolean; validating: boolean; refresh: () => Promise<T | undefined>; at: number }

/**
 * Stale-while-revalidate: renders cached data at once, refetches when older than `staleMs`
 * (and on window focus). `key = null` disables.
 */
export function useGh<T>(key: string | null, fetcher: () => Promise<T>, opts: { staleMs?: number; pollMs?: number } = {}): QueryState<T> {
  const staleMs = opts.staleMs ?? 30_000;
  const fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;
  const subscribe = useCallback((cb: () => void) => {
    if (!key) return () => {};
    let s = subs.get(key);
    if (!s) subs.set(key, (s = new Set()));
    s.add(cb);
    return () => { s!.delete(cb); };
  }, [key]);
  const version = useSyncExternalStore(subscribe, () => (key ? `${store.get(key)?.version ?? -1}` : 'x'));
  void version;
  const e = key ? store.get(key) : undefined;
  const refresh = useCallback(async () => {
    if (!key) return undefined;
    try { return await revalidate(key, () => fetchRef.current()); } catch { return undefined; }
  }, [key]);
  useEffect(() => {
    if (!key) return;
    const cur = store.get(key);
    if (!cur || (!cur.promise && Date.now() - cur.at > staleMs)) void refresh();
    const onFocus = () => { const c = store.get(key); if (c && !c.promise && Date.now() - c.at > staleMs) void refresh(); };
    window.addEventListener('focus', onFocus);
    const t = opts.pollMs ? setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, opts.pollMs) : null;
    return () => { window.removeEventListener('focus', onFocus); if (t) clearInterval(t); };
  }, [key, staleMs, refresh, opts.pollMs, e?.at === 0]);
  return {
    data: e?.data as T | undefined,
    error: e?.error,
    loading: !!key && e?.data === undefined && !e?.error,
    validating: !!e?.promise,
    refresh,
    at: e?.at ?? 0,
  };
}

/** Run a mutation with an optimistic cache patch; rolls back and rethrows on failure, then revalidates `keys`. */
export async function optimistic<R>(patches: { key: string; fn: (cur: never) => unknown }[], run: () => Promise<R>, refetch: string[] = []): Promise<R> {
  const undos = patches.map((p) => mutateCache(p.key, p.fn as (c: unknown) => unknown));
  try {
    const r = await run();
    for (const k of refetch) invalidate(k);
    return r;
  } catch (err) {
    undos.reverse().forEach((u) => u());
    throw err;
  }
}

export function errorText(e: unknown): string {
  if (!e) return '';
  if (e instanceof Error) return e.message;
  return String(e);
}
