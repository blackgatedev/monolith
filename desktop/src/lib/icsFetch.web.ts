// Browser implementation of bridge.calendar.fetchIcs (mock bridge, tests).
// Limits: a plain `fetch` is subject to CORS, so most public feeds fail here; the desktop app uses
// the Rust `ics_fetch` command instead. Errors never contain the feed URL (it carries a token).
import type { IcsFetchRequest, IcsFetchResult } from '@monolith/shared';
import { normalizeFeedUrl } from '@monolith/shared';

const MAX = 10 * 1024 * 1024;

export async function webFetchIcs(req: IcsFetchRequest, f: typeof fetch = fetch): Promise<IcsFetchResult> {
  const url = normalizeFeedUrl(req.url);
  if (!/^https?:\/\//i.test(url)) throw new Error('Only http(s) and webcal calendar links are supported.');
  const headers: Record<string, string> = { Accept: 'text/calendar, text/plain;q=0.9, */*;q=0.5' };
  if (req.etag) headers['If-None-Match'] = req.etag;
  if (req.lastModified) headers['If-Modified-Since'] = req.lastModified;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20_000);
  let res: Response;
  try {
    res = await f(url, { headers, signal: ctl.signal, redirect: 'follow', cache: 'no-store' });
  } catch (e) {
    clearTimeout(timer);
    if ((e as Error)?.name === 'AbortError') throw new Error("The calendar server didn't respond within 20 seconds.");
    throw new Error('Couldn’t fetch the calendar in the browser (the server may not allow cross-origin requests). Use the desktop app.');
  }
  try {
    const etag = res.headers.get('etag');
    const lastModified = res.headers.get('last-modified');
    if (res.status === 304 || !res.ok) return { status: res.status, body: '', etag, lastModified };
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > MAX) throw new Error('The calendar is larger than 10 MB.');
    const body = await res.text();
    if (body.length > MAX) throw new Error('The calendar is larger than 10 MB.');
    return { status: res.status, body, etag, lastModified };
  } finally {
    clearTimeout(timer);
  }
}
