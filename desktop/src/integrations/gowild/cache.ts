import { authedFetch } from '../../lib/api';
import type { Fare, FlightQuery } from './fares';

/** A route-day another Monolith user (or you) checked within the last hour. */
export interface CachedBoard { query: FlightQuery; fares: Fare[]; capturedAt: number }

const key = (q: FlightQuery) => `${q.origin}|${q.destination}|${q.date}`;

/**
 * Fresh shared results for these route-days, keyed by route-day.
 * Best effort: local profiles, offline, or an older server simply mean no hits.
 */
export async function cachedBoards(queries: FlightQuery[], signal?: AbortSignal): Promise<Map<string, CachedBoard>> {
  const hits = new Map<string, CachedBoard>();
  if (!queries.length) return hits;
  try {
    const response = await Promise.race([
      authedFetch('/gowild/lookup', { method: 'POST', body: JSON.stringify({ queries: queries.slice(0, 600) }), signal }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 6000)),
    ]);
    if (!response.ok) return hits;
    const data = await response.json() as { hits?: CachedBoard[] };
    for (const hit of data.hits ?? []) hits.set(key(hit.query), hit);
  } catch { /* no cache this time */ }
  return hits;
}

export const cacheKey = key;

/** Share a freshly parsed Frontier result. Fire-and-forget. */
export function shareBoard(query: FlightQuery, fares: Fare[]) {
  void authedFetch('/gowild/fares', { method: 'PUT', body: JSON.stringify({ ...query, fares: fares.slice(0, 120) }) }).catch(() => {});
}

export type ServerCheck =
  | { kind: 'ok'; fares: Fare[]; capturedAt: number }
  | { kind: 'wait'; seconds: number }   // the server is throttled or busy; try again later
  | { kind: 'error' }                   // this route-day failed on the server
  | { kind: 'off' };                    // no server worker (local profile, offline, or disabled)

/** Ask the Monolith server to check one route-day from its own connection. */
export async function serverCheck(query: FlightQuery, signal: AbortSignal): Promise<ServerCheck> {
  let response: Response;
  try {
    response = await authedFetch('/gowild/fetch', { method: 'POST', body: JSON.stringify(query), signal });
  } catch {
    return { kind: 'off' };
  }
  if (response.ok) {
    const data = await response.json().catch(() => null) as { fares?: Fare[]; capturedAt?: number } | null;
    return Array.isArray(data?.fares) ? { kind: 'ok', fares: data.fares, capturedAt: data.capturedAt ?? Date.now() } : { kind: 'error' };
  }
  if (response.status === 429 || response.status === 503) {
    const data = await response.json().catch(() => null) as { retryAfter?: number } | null;
    return { kind: 'wait', seconds: Math.min(300, Math.max(5, data?.retryAfter ?? 60)) };
  }
  if (response.status === 502 || response.status === 400) return { kind: 'error' };
  return { kind: 'off' };
}
