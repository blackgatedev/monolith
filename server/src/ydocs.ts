// Real-time page bodies (Yjs). See protocol.ts "Real-time page bodies" and packages/shared/src/collab.ts.
//
// Per page: an append-only log of Yjs updates in SQLite (compacted into one merged update when it grows),
// a live Y.Doc + awareness while anyone is subscribed (evicted when idle), fan-out of updates and
// awareness to the page's subscribers, and a debounced derivation of `PageRecord.content` from the
// Y state (so search, MCP reads, previews and older clients keep working).
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import type { PageRecord, Role, YServerMsg } from '@monolith/shared';
import { applyPmToDoc, docToPm, fromB64, samePmContent, seedUpdate, toB64, userColor } from '@monolith/shared';
import { atLeast, canReadScope, roleOf, userScopeOf } from './access.ts';
import { db, get, memberCache, q, tx } from './db.ts';
import type { Conn } from './hub.ts';
import { getRecord, serverWriteAs, setContentInterceptor } from './records.ts';
import { featureOn, workspaceOfScope } from './features.ts';

/** Live cursors / "who's here" (awareness) are off in workspaces that disable "liveCursors". Cached briefly: awareness is chatty. */
const cursorsCache = new Map<string, { at: number; off: boolean }>();
function cursorsOff(pageId: string): boolean {
  const hit = cursorsCache.get(pageId);
  if (hit && Date.now() - hit.at < 3_000) return hit.off;
  const sp = get<{ space_id: string }>(`SELECT space_id FROM records WHERE id = ?`, pageId)?.space_id;
  const off = !!sp && !featureOn(workspaceOfScope(sp), 'liveCursors');
  if (cursorsCache.size > 5000) cursorsCache.clear();
  cursorsCache.set(pageId, { at: Date.now(), off });
  return off;
}

db.exec(`
CREATE TABLE IF NOT EXISTS ydoc_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  page_id TEXT NOT NULL,
  data BLOB NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ydoc_updates_page ON ydoc_updates(page_id, id);
`);

/** Compact a page's log into one update past these sizes (bounded growth). */
const COMPACT_ROWS = 200;
const COMPACT_BYTES = 1_000_000;
/** Derive `content` this long after the last change (and at least every DERIVE_MAX_MS while typing). */
const DERIVE_MS = 1_000;
const DERIVE_MAX_MS = 4_000;
/** A record flagged `yjs` by a client whose state hasn't arrived yet: wait this long before seeding ourselves. */
const PENDING_MS = 60_000;
const IDLE_EVICT_MS = 60_000;

interface Entry {
  pageId: string;
  doc: Y.Doc;
  aw: awarenessProtocol.Awareness;
  subs: Set<Conn>;
  /** awareness client ids announced by each socket (removed when it leaves) */
  awBy: Map<Conn, Set<number>>;
  rows: number;
  bytes: number;
  deriveTimer: NodeJS.Timeout | null;
  deriveFirst: number;
  lastEditor: string | null;
  idleTimer: NodeJS.Timeout | null;
}

const live = new Map<string, Entry>();

const send = (c: Conn, msg: YServerMsg | string) => {
  if (c.ws.readyState === 1) c.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
};

// ── persistence ─────────────────────────────────────────────────────────────
function insertRow(pageId: string, u: Uint8Array) {
  q(`INSERT INTO ydoc_updates (page_id, data, at) VALUES (?, ?, ?)`).run(pageId, u, Date.now());
}

export function hasState(pageId: string): boolean {
  const e = live.get(pageId);
  if (e && (e.rows > 0 || e.doc.store.clients.size > 0)) return true;
  return !!get(`SELECT 1 AS x FROM ydoc_updates WHERE page_id = ? LIMIT 1`, pageId);
}

function compact(e: Entry) {
  const merged = Y.encodeStateAsUpdate(e.doc);
  tx(() => {
    q(`DELETE FROM ydoc_updates WHERE page_id = ?`).run(e.pageId);
    insertRow(e.pageId, merged);
  });
  e.rows = 1;
  e.bytes = merged.length;
}

function persist(e: Entry, u: Uint8Array) {
  insertRow(e.pageId, u);
  e.rows++;
  e.bytes += u.length;
  if (e.rows > COMPACT_ROWS || e.bytes > COMPACT_BYTES) compact(e);
}

// ── live docs ───────────────────────────────────────────────────────────────
function load(pageId: string): Entry {
  let e = live.get(pageId);
  if (e) {
    if (e.idleTimer) { clearTimeout(e.idleTimer); e.idleTimer = null; }
    return e;
  }
  const doc = new Y.Doc();
  const rows = q(`SELECT data FROM ydoc_updates WHERE page_id = ? ORDER BY id`).all(pageId) as { data: Uint8Array }[];
  let bytes = 0;
  doc.transact(() => {
    for (const r of rows) {
      const u = r.data instanceof Uint8Array ? r.data : new Uint8Array(r.data as ArrayBuffer);
      bytes += u.length;
      try { Y.applyUpdate(doc, u, 'load'); } catch (err) { console.error('[ydocs] bad stored update', pageId, err); }
    }
  }, 'load');
  const aw = new awarenessProtocol.Awareness(doc);
  aw.setLocalState(null);
  e = { pageId, doc, aw, subs: new Set(), awBy: new Map(), rows: rows.length, bytes, deriveTimer: null, deriveFirst: 0, lastEditor: null, idleTimer: null };
  const entry = e;
  doc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin === 'load') return;
    persist(entry, u);
    const raw = JSON.stringify({ t: 'yupdate', pageId, update: toB64(u) } satisfies YServerMsg);
    for (const c of entry.subs) if (c !== origin && canRead(c.userId, pageId)) send(c, raw);
    scheduleDerive(entry);
  });
  aw.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    const changed = [...added, ...updated, ...removed];
    if (!changed.length) return;
    const from = origin && typeof origin === 'object' && 'ws' in (origin as object) ? (origin as Conn) : null;
    if (from) {
      let mine = entry.awBy.get(from);
      if (!mine) entry.awBy.set(from, (mine = new Set()));
      for (const id of [...added, ...updated]) {
        mine.add(id);
        // Identity comes from the socket, never from the client: no impersonating someone else's cursor.
        const st = aw.getStates().get(id) as { user?: Record<string, unknown> } | undefined;
        if (st && st.user && typeof st.user === 'object') {
          st.user = { ...st.user, id: from.userId, name: from.name, color: userColor(from.userId) };
        }
      }
      for (const id of removed) mine.delete(id);
    }
    const msg = JSON.stringify({ t: 'yaware', pageId, update: toB64(awarenessProtocol.encodeAwarenessUpdate(aw, changed)) } satisfies YServerMsg);
    for (const c of entry.subs) if (c !== from) send(c, msg);
  });
  live.set(pageId, e);
  return e;
}

function maybeEvict(e: Entry) {
  if (e.subs.size || e.idleTimer) return;
  e.idleTimer = setTimeout(() => {
    e.idleTimer = null;
    if (e.subs.size) return;
    if (e.deriveTimer) { clearTimeout(e.deriveTimer); e.deriveTimer = null; derive(e); }
    e.aw.destroy();
    e.doc.destroy();
    live.delete(e.pageId);
  }, IDLE_EVICT_MS);
  e.idleTimer.unref();
}

// ── access ──────────────────────────────────────────────────────────────────
const readCache = memberCache<boolean>();
function canRead(userId: string, pageId: string): boolean {
  const sp = spaceOf(pageId);
  return !!sp && readCache(`${userId}|${sp}`, () => canReadScope(userId, sp));
}
function spaceOf(pageId: string): string | null {
  return get<{ s: string }>(`SELECT space_id AS s FROM records WHERE id = ? AND type = 'page'`, pageId)?.s ?? null;
}
function roleIn(userId: string, spaceId: string): Role | null {
  const owner = userScopeOf(spaceId);
  if (owner !== null) return owner === userId ? 'owner' : null;
  return roleOf(userId, spaceId);
}

// ── derived content ─────────────────────────────────────────────────────────
function scheduleDerive(e: Entry) {
  const now = Date.now();
  if (!e.deriveTimer) e.deriveFirst = now;
  else clearTimeout(e.deriveTimer);
  const wait = Math.max(0, Math.min(DERIVE_MS, e.deriveFirst + DERIVE_MAX_MS - now));
  e.deriveTimer = setTimeout(() => { e.deriveTimer = null; derive(e); }, wait);
  e.deriveTimer.unref();
}

function derive(e: Entry) {
  try {
    const rec = getRecord(e.pageId);
    if (!rec || rec.type !== 'page') return;
    const json = docToPm(e.doc);
    const same = samePmContent(rec.content, json);
    if (rec.yjs && same) return;
    // seeding / adoption only flags the record: don't make every migrated page look freshly edited
    if (same) serverWriteAs(e.pageId, { yjs: true }, null, { touch: false });
    else serverWriteAs(e.pageId, { content: json, yjs: true }, e.lastEditor);
  } catch (err) {
    console.error('[ydocs] derive failed', e.pageId, err);
  }
}

/** Write any pending derived content now (MCP reads must see what people typed a moment ago). */
export function flushDerived(pageId?: string) {
  for (const e of pageId ? [live.get(pageId)].filter(Boolean) as Entry[] : live.values()) {
    if (e.deriveTimer) { clearTimeout(e.deriveTimer); e.deriveTimer = null; derive(e); }
  }
}

function seed(e: Entry, rec: PageRecord) {
  Y.applyUpdate(e.doc, seedUpdate(rec.id, rec.content), 'seed');
  if (e.deriveTimer) { clearTimeout(e.deriveTimer); e.deriveTimer = null; }
  derive(e); // marks the record `yjs: true`
}

// ── content writes from outside Yjs (older clients, MCP, REST) ──────────────
/**
 * Called by records.applyOne for page patches that carry `content`. Returns:
 *   null    → page has no Y state: plain field LWW as before
 *   'drop'  → a Yjs-aware client's derived snapshot: ignore (we derive content ourselves)
 *   {content} → the patch was merged into the Y.Doc (3-way against `base`, or the stored snapshot);
 *              `content` is the merged result to store.
 */
export function interceptContent(pageId: string, patch: Record<string, unknown>, prev: PageRecord, actorId: string, base?: unknown):
  null | 'drop' | { content: unknown } {
  if (!hasState(pageId)) return null;
  if (patch.yjs === true) return 'drop';
  const e = load(pageId);
  e.lastEditor = actorId;
  applyPmToDoc(e.doc, patch.content, { base: base === undefined ? prev.content : base, origin: 'legacy' });
  maybeEvict(e); // the doc's update handler persisted, fanned out and scheduled a (no-op if stored) derive
  return { content: docToPm(e.doc) };
}

setContentInterceptor(interceptContent);

// ── socket protocol ─────────────────────────────────────────────────────────
const isEmptySv = (sv: Uint8Array | null) => !sv || sv.length <= 1;

export function subscribe(c: Conn, pageId: string, svB64: string) {
  const rec = getRecord(pageId);
  if (!rec || rec.type !== 'page') return send(c, { t: 'yerror', pageId, error: 'not_found' });
  const role = roleIn(c.userId, rec.spaceId);
  if (!role) return send(c, { t: 'yerror', pageId, error: 'forbidden' });
  let sv: Uint8Array | null = null;
  try { sv = svB64 ? fromB64(svB64) : null; } catch { return send(c, { t: 'yerror', pageId, error: 'invalid' }); }
  const e = load(pageId);
  let pending = false;
  if (!hasState(pageId) && isEmptySv(sv)) {
    // First Yjs open of a page that only has JSON content: seed it (deterministically), unless a client
    // already flagged the page as Yjs-owned a moment ago and its state is on the way.
    if (!rec.yjs || Date.now() - Number(rec.updatedAt || 0) > PENDING_MS) seed(e, rec);
    else pending = true;
  }
  e.subs.add(c);
  (c.ysubs ??= new Set()).add(pageId);
  let update: Uint8Array;
  try { update = Y.encodeStateAsUpdate(e.doc, isEmptySv(sv) ? undefined : sv!); } catch { update = Y.encodeStateAsUpdate(e.doc); }
  send(c, { t: 'ysync', pageId, update: toB64(update), sv: toB64(Y.encodeStateVector(e.doc)), role, ...(pending ? { pending } : {}) });
  const others = [...e.aw.getStates().keys()];
  if (others.length && !cursorsOff(pageId)) send(c, { t: 'yaware', pageId, update: toB64(awarenessProtocol.encodeAwarenessUpdate(e.aw, others)) });
}

export function unsubscribe(c: Conn, pageId: string) {
  c.ysubs?.delete(pageId);
  const e = live.get(pageId);
  if (!e || !e.subs.delete(c)) return;
  const ids = e.awBy.get(c);
  e.awBy.delete(c);
  if (ids?.size) awarenessProtocol.removeAwarenessStates(e.aw, [...ids], 'server');
  maybeEvict(e);
}

export function update(c: Conn, pageId: string, b64: string, ref: number) {
  const rec = getRecord(pageId);
  if (!rec || rec.type !== 'page') return send(c, { t: 'yerror', pageId, ref, error: 'not_found' });
  if (!atLeast(roleIn(c.userId, rec.spaceId), 'editor')) return send(c, { t: 'yerror', pageId, ref, error: 'forbidden' });
  let u: Uint8Array;
  try { u = fromB64(b64); } catch { return send(c, { t: 'yerror', pageId, ref, error: 'invalid' }); }
  const e = load(pageId);
  e.lastEditor = c.userId;
  try {
    Y.applyUpdate(e.doc, u, c);
  } catch (err) {
    console.error('[ydocs] rejected update', pageId, err);
    maybeEvict(e);
    return send(c, { t: 'yerror', pageId, ref, error: 'invalid' });
  }
  // Parts that depend on state we don't have yet stay pending inside the doc: keep the raw update too,
  // so they survive a restart and integrate once the missing parts arrive.
  if (e.doc.store.pendingStructs || e.doc.store.pendingDs) persist(e, u);
  send(c, { t: 'yack', pageId, ref });
  maybeEvict(e);
}

export function awareness(c: Conn, pageId: string, b64: string) {
  const e = live.get(pageId);
  if (!e || !e.subs.has(c)) return;
  if (cursorsOff(pageId)) return;
  try { awarenessProtocol.applyAwarenessUpdate(e.aw, fromB64(b64), c); } catch { /* malformed */ }
}

export function dropConn(c: Conn) {
  for (const pageId of [...(c.ysubs ?? [])]) unsubscribe(c, pageId);
}

/** Test/ops helper: Y state of a page as PM JSON (null when none). */
export function currentContent(pageId: string): unknown {
  if (!hasState(pageId)) return null;
  const e = load(pageId);
  const out = docToPm(e.doc);
  maybeEvict(e);
  return out;
}

// ── cross-space moves (moves.ts) ────────────────────────────────────────────
/** Rewrite a page's Y body (e.g. remapped asset ids after a move). Returns the new body JSON, or null without Y state. */
export function rewriteBody(pageId: string, fn: (body: unknown) => unknown): unknown {
  if (!hasState(pageId)) return null;
  const e = load(pageId);
  const cur = docToPm(e.doc);
  const next = fn(cur);
  if (!samePmContent(cur, next)) applyPmToDoc(e.doc, next, { origin: 'move' });
  const out = docToPm(e.doc);
  maybeEvict(e);
  return out;
}

/** After pages changed space: drop subscriptions of sockets whose user can't read them anymore. */
export function revalidateSubs(pageIds: string[]) {
  for (const id of pageIds) {
    const e = live.get(id);
    if (!e) continue;
    for (const c of [...e.subs]) {
      const sp = spaceOf(id);
      if (sp && canReadScope(c.userId, sp)) continue;
      unsubscribe(c, id);
      send(c, { t: 'yerror', pageId: id, error: 'forbidden' });
    }
  }
}
