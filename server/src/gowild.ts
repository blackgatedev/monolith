// Shared GoWild fare cache plus a server-side Frontier worker.
//
// Cache: Monolith clients fetch Frontier from their own connection, parse the booking page, and
// share the parsed fares here for an hour so other users' scans can skip that route-day.
//
// Worker (POST /gowild/fetch): the server also checks route-days itself from its own IP, one at a
// time through a single paced queue shared by every user, so a client scan can split work between
// its own connection and the server. Frontier throttles per IP; when it throttles the server, the
// worker cools down and tells clients when to come back. Set GOWILD_SERVER_FETCH=off to disable.
import type { FastifyInstance } from 'fastify';
// The parser is dependency-free and shared with the desktop app (bundled by esbuild at build time).
import { bookingUrl, parseFares, type Fare, type FlightQuery } from '../../desktop/src/integrations/gowild/fares.ts';
import { z } from 'zod';
import { authenticate, uid } from './auth.ts';
import { all, db, run } from './db.ts';
import { parse } from './http.ts';

export const GOWILD_TTL_MS = 60 * 60 * 1000;

db.exec(`
CREATE TABLE IF NOT EXISTS gowild_fares (
  origin TEXT NOT NULL,
  destination TEXT NOT NULL,
  date TEXT NOT NULL,
  fares TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (origin, destination, date)
);
CREATE INDEX IF NOT EXISTS gowild_fares_age ON gowild_fares(captured_at);
`);

const Code = z.string().regex(/^[A-Z]{3}$/);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Query = z.object({ origin: Code, destination: Code, date: Day });
const Text = (max: number) => z.string().max(max);
const Fare = z.object({
  id: Text(200),
  date: Day.optional(),
  kind: z.enum(['gowild', 'standard']).optional(),
  departure: Text(20),
  arrival: Text(20),
  arrivalOffset: z.number().int().min(-2).max(3).optional(),
  path: z.array(Code).max(6).optional(),
  duration: Text(40),
  stops: Text(80),
  price: z.number().min(0).max(10_000).nullable(),
  seats: z.number().int().min(0).max(999).nullable(),
}).strict();
const LookupB = z.object({ queries: z.array(Query).min(1).max(600) });
const StoreB = Query.extend({ fares: z.array(Fare).max(120) });

/** Only dates someone could plausibly be scanning: yesterday through two weeks out. */
function plausible(date: string) {
  const at = Date.parse(date + 'T12:00:00Z');
  const now = Date.now();
  return Number.isFinite(at) && at > now - 2 * 86_400_000 && at < now + 15 * 86_400_000;
}

// ── Server worker ───────────────────────────────────────────────────────────
const FETCH_ENABLED = (process.env.GOWILD_SERVER_FETCH ?? 'on') !== 'off';
const BROWSER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const MAX_QUEUE = 24;
/** Escalating cooldowns after successive throttles (lockouts can outlast 40 min; probing extends them). */
const COOLDOWNS_MS = [5, 15, 30].map((m) => m * 60_000);

class Throttled extends Error {}

/** One Frontier booking page, following its redirect with the cookies it sets (like a browser). */
async function frontierPage(query: FlightQuery): Promise<string> {
  const signal = AbortSignal.timeout(20_000);
  const headers = {
    'User-Agent': BROWSER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
  };
  const jar = new Map<string, string>();
  let url = new URL(bookingUrl(query));
  let page = await fetch(url, { redirect: 'manual', signal, headers });
  for (let hop = 0; page.status >= 300 && page.status < 400 && hop < 4; hop++) {
    for (const cookie of page.headers.getSetCookie()) {
      const [name, ...value] = (cookie.split(';')[0] ?? '').split('=');
      if (name?.trim()) jar.set(name.trim(), value.join('=').trim());
    }
    const next = new URL(page.headers.get('location') ?? '', url);
    await page.body?.cancel();
    if (next.protocol !== 'https:' || next.host !== url.host) throw new Error('unexpected_redirect');
    url = next;
    page = await fetch(url, { redirect: 'manual', signal, headers: { ...headers, Cookie: [...jar].map(([n, v]) => n + '=' + v).join('; ') } });
  }
  if ([403, 406, 429].includes(page.status)) { await page.body?.cancel(); throw new Throttled(); }
  if (!page.ok || !page.body) throw new Error('frontier_unavailable');
  const length = Number(page.headers.get('content-length') ?? 0);
  if (length > MAX_PAGE_BYTES) { await page.body.cancel(); throw new Error('too_large'); }
  const html = await page.text();
  if (html.length > MAX_PAGE_BYTES) throw new Error('too_large');
  return html;
}

const worker = {
  queue: [] as { query: FlightQuery; resolve: (v: { fares: Fare[]; capturedAt: number }) => void; reject: (e: unknown) => void }[],
  running: false,
  blockedUntil: 0,
  strikes: 0,
  lastAt: 0,
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Answer any queued request whose route-day the cache now covers (e.g. two users asked at once). */
function fromCache(query: FlightQuery) {
  const row = all<{ fares: string; captured_at: number }>(
    `SELECT fares, captured_at FROM gowild_fares WHERE origin = ? AND destination = ? AND date = ? AND captured_at >= ?`,
    query.origin, query.destination, query.date, Date.now() - GOWILD_TTL_MS,
  )[0];
  return row ? { fares: JSON.parse(row.fares) as Fare[], capturedAt: row.captured_at } : null;
}

function store(query: FlightQuery, fares: Fare[], userId: string) {
  const now = Date.now();
  run(
    `INSERT INTO gowild_fares (origin, destination, date, fares, captured_at, user_id) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (origin, destination, date) DO UPDATE SET fares = excluded.fares, captured_at = excluded.captured_at, user_id = excluded.user_id`,
    query.origin, query.destination, query.date, JSON.stringify(fares), now, userId,
  );
  if (now - lastPrune > 60_000) { lastPrune = now; pruneGoWild(); }
  return now;
}

async function drain() {
  if (worker.running) return;
  worker.running = true;
  try {
    while (worker.queue.length) {
      if (Date.now() < worker.blockedUntil) {
        // Throttled: everyone waiting gets told when to come back instead of hanging.
        for (const job of worker.queue.splice(0)) job.reject(new Throttled());
        break;
      }
      const job = worker.queue.shift()!;
      const hit = fromCache(job.query);
      if (hit) { job.resolve(hit); continue; }
      // Pace like a person clicking through: 2.5–4s between Frontier requests.
      const wait = worker.lastAt + 2500 + Math.random() * 1500 - Date.now();
      if (wait > 0) await sleep(wait);
      worker.lastAt = Date.now();
      try {
        const fares = parseFares(await frontierPage(job.query), job.query);
        if (worker.strikes && Date.now() - worker.blockedUntil > 30 * 60_000) worker.strikes = 0;
        job.resolve({ fares, capturedAt: store(job.query, fares, 'server') });
      } catch (error) {
        if (error instanceof Throttled) {
          worker.blockedUntil = Date.now() + COOLDOWNS_MS[Math.min(worker.strikes, COOLDOWNS_MS.length - 1)]!;
          worker.strikes += 1;
        }
        job.reject(error);
      }
    }
  } finally {
    worker.running = false;
  }
}

function enqueue(query: FlightQuery) {
  return new Promise<{ fares: Fare[]; capturedAt: number }>((resolve, reject) => {
    worker.queue.push({ query, resolve, reject });
    void drain();
  });
}

let lastPrune = 0;
export function pruneGoWild() {
  run(`DELETE FROM gowild_fares WHERE captured_at < ?`, Date.now() - GOWILD_TTL_MS);
}

export async function goWildRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook('preHandler', async (req) => {
      await authenticate(req);
    });

    // Every fresh entry for a batch of route-days, in one round trip.
    r.post('/gowild/lookup', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
      const { queries } = parse(LookupB, req.body);
      const fresh = Date.now() - GOWILD_TTL_MS;
      const wanted = new Set(queries.map((q) => `${q.origin}|${q.destination}|${q.date}`));
      const origins = [...new Set(queries.map((q) => q.origin))].slice(0, 20);
      const hits = origins.flatMap((origin) => all<{ origin: string; destination: string; date: string; fares: string; captured_at: number }>(
        `SELECT origin, destination, date, fares, captured_at FROM gowild_fares WHERE origin = ? AND captured_at >= ?`, origin, fresh,
      )).filter((row) => wanted.has(`${row.origin}|${row.destination}|${row.date}`));
      return {
        ttlMs: GOWILD_TTL_MS,
        hits: hits.map((row) => ({
          query: { origin: row.origin, destination: row.destination, date: row.date },
          fares: JSON.parse(row.fares) as unknown[],
          capturedAt: row.captured_at,
        })),
      };
    });

    // Check one route-day from the server's own connection (cache first).
    r.post('/gowild/fetch', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
      if (!FETCH_ENABLED) return reply.code(404).send({ error: 'not_found' });
      const query = parse(Query, req.body);
      if (query.origin === query.destination || !plausible(query.date)) return reply.code(400).send({ error: 'invalid' });
      const hit = fromCache(query);
      if (hit) return { ...hit, cached: true };
      const retryAfter = () => Math.max(1, Math.ceil((worker.blockedUntil - Date.now()) / 1000));
      if (Date.now() < worker.blockedUntil) return reply.code(429).send({ error: 'frontier_throttled', retryAfter: retryAfter() });
      if (worker.queue.length >= MAX_QUEUE) return reply.code(503).send({ error: 'busy', retryAfter: 10 });
      try {
        return { ...(await enqueue(query)), cached: false };
      } catch (error) {
        if (error instanceof Throttled) return reply.code(429).send({ error: 'frontier_throttled', retryAfter: retryAfter() });
        req.log.warn({ err: String(error), query }, 'gowild fetch failed');
        return reply.code(502).send({ error: 'frontier_unavailable' });
      }
    });

    r.put('/gowild/fares', { config: { rateLimit: { max: 240, timeWindow: '1 minute' } } }, async (req, reply) => {
      const body = parse(StoreB, req.body);
      if (body.origin === body.destination || !plausible(body.date)) return reply.code(400).send({ error: 'invalid' });
      const { fares, ...query } = body;
      return { capturedAt: store(query, fares as Fare[], uid(req)) };
    });
  });
}
