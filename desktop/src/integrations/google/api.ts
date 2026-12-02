// Minimal Google Calendar v3 client with auth refresh, backoff on rate limits, and typed errors.
import { getAccessToken } from './auth';

const BASE = 'https://www.googleapis.com/calendar/v3';

export class GoneError extends Error { constructor() { super('Sync token expired (410)'); } }
export class ApiError extends Error { constructor(msg: string, readonly status: number) { super(msg); } }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function gfetch<T>(path: string, init: RequestInit & { query?: Record<string, string | number | boolean | undefined> } = {}): Promise<T> {
  const qs = init.query ? `?${new URLSearchParams(Object.entries(init.query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]))}` : '';
  let refreshed = false;
  for (let attempt = 0; ; attempt++) {
    const token = await getAccessToken();
    const res = await fetch(`${BASE}${path}${qs}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
    });
    if (res.status === 204) return undefined as T;
    if (res.ok) return (await res.json()) as T;
    if (res.status === 410) throw new GoneError();
    if (res.status === 401 && !refreshed) { refreshed = true; await getAccessToken(true); continue; }
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; errors?: { reason?: string }[] } };
    const reason = body.error?.errors?.[0]?.reason ?? '';
    const limited = res.status === 429 || (res.status === 403 && /rateLimit|userRateLimit|quotaExceeded/i.test(reason)) || res.status >= 500;
    if (limited && attempt < 5) {
      const ra = Number(res.headers.get('Retry-After'));
      await sleep(Number.isFinite(ra) && ra > 0 ? ra * 1000 : Math.min(32_000, 2 ** attempt * 1000) + Math.random() * 500);
      continue;
    }
    throw new ApiError(body.error?.message ?? `Google API ${res.status}`, res.status);
  }
}

export interface GCalendar { id: string; summary: string; summaryOverride?: string; primary?: boolean; backgroundColor?: string; accessRole: 'owner' | 'writer' | 'reader' | 'freeBusyReader'; selected?: boolean }
export interface GTime { date?: string; dateTime?: string; timeZone?: string }
export interface GEvent {
  id: string; status?: 'confirmed' | 'tentative' | 'cancelled'; etag?: string; summary?: string; description?: string; location?: string;
  start?: GTime; end?: GTime; updated?: string; htmlLink?: string;
  extendedProperties?: { private?: Record<string, string> };
}
interface Page<T> { items?: T[]; nextPageToken?: string; nextSyncToken?: string }

export async function listCalendars(): Promise<GCalendar[]> {
  const out: GCalendar[] = [];
  let pageToken: string | undefined;
  do {
    const p = await gfetch<Page<GCalendar>>('/users/me/calendarList', { query: { maxResults: 250, pageToken } });
    out.push(...(p.items ?? []));
    pageToken = p.nextPageToken;
  } while (pageToken);
  return out;
}

/** Incremental listing. Throws GoneError when the sync token is no longer valid. */
export async function listEvents(calendarId: string, syncToken: string | null): Promise<{ events: GEvent[]; nextSyncToken: string | null }> {
  const events: GEvent[] = [];
  let pageToken: string | undefined;
  let next: string | null = null;
  const timeMin = new Date(Date.now() - 60 * 86_400_000).toISOString();
  do {
    const p = await gfetch<Page<GEvent>>(`/calendars/${encodeURIComponent(calendarId)}/events`, {
      query: syncToken
        ? { syncToken, pageToken, maxResults: 250, showDeleted: true, singleEvents: true }
        : { timeMin, pageToken, maxResults: 250, showDeleted: true, singleEvents: true },
    });
    events.push(...(p.items ?? []));
    pageToken = p.nextPageToken;
    if (p.nextSyncToken) next = p.nextSyncToken;
  } while (pageToken);
  return { events, nextSyncToken: next };
}

export const insertEvent = (cal: string, ev: Partial<GEvent>) => gfetch<GEvent>(`/calendars/${encodeURIComponent(cal)}/events`, { method: 'POST', body: JSON.stringify(ev) });
export const patchEvent = (cal: string, id: string, ev: Partial<GEvent>) => gfetch<GEvent>(`/calendars/${encodeURIComponent(cal)}/events/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(ev) });
export async function deleteEvent(cal: string, id: string) {
  try { await gfetch<void>(`/calendars/${encodeURIComponent(cal)}/events/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
  catch (e) { if (!(e instanceof GoneError) && !(e instanceof ApiError && e.status === 404)) throw e; }
}
