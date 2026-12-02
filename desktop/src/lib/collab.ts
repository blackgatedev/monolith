// Real-time page bodies on the desktop: one Y.Doc (+ awareness) per open page.
//
//   persistence  bridge.docs (append log, compacted here; dirty = not yet acked by the server)
//   transport    the sync WebSocket (sync.ts attaches itself): ysub/ysync/yupdate/yack/yaware, see protocol.ts
//   snapshot     PageRecord.content is re-derived from the Y.Doc ~1.2 s after local edits (search, MCP reads,
//                previews, templates, export and older clients keep using it)
//   migration    a page without Y state is seeded from its JSON content: from the server when online (it
//                seeds deterministically), else locally with the same deterministic seed (collab.ts), so the
//                two never duplicate the body. A page the record says is already Yjs-owned but whose state
//                we don't have is edited "detached" offline and merged 3-way into the real state on reconnect.
//   demo pages   (tour sandbox) live in memory only: never persisted, never sent.
import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';
import type { ID, PageRecord, Role, SpaceRecord, YClientMsg, YServerMsg } from '@monolith/shared';
import { applyPmToDoc, docToPm, fromB64, isEmptyUpdate, samePmContent, seedUpdate, toB64, userColor, Y_FIELD } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { getState, isDemoMode, mutate } from '@/store';

const PERSIST_MS = 250;
const COMPACT_ROWS = 60;
const SNAPSHOT_MS = 1_200;
const SNAPSHOT_MAX_MS = 5_000;
const EVICT_MS = 30_000;
const FIRST_SYNC_WAIT_MS = 3_500;
const PENDING_RETRY_MS = 61_000;

export interface CollabUser { id: string; name: string; color: string }

/** What the editor binds to. Obtain with acquireDoc(), always release(). */
export interface CollabHandle {
  readonly pageId: ID;
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
  readonly ready: Promise<void>;
  isReady(): boolean;
  /** Effective role from the server ('viewer' = read-only), null for local pages / unknown. */
  role(): Role | null;
  /** True while waiting for a body another device owns (shown read-only until it arrives). */
  waiting(): boolean;
  subscribe(cb: () => void): () => void;
  release(): void;
}

interface Entry {
  pageId: ID;
  spaceId: string;
  mode: 'local' | 'cloud' | 'demo';
  doc: Y.Doc;
  awareness: Awareness;
  refs: number;
  background: number;
  ready: Promise<void>;
  isReady: boolean;
  role: Role | null;
  waiting: boolean;
  listeners: Set<() => void>;
  // transport
  sub: 'none' | 'pending' | 'live';
  firstSync: ((got: boolean) => void) | null;
  inflight: Set<number>;
  detachedBase: unknown;
  pendingTimer: ReturnType<typeof setTimeout> | null;
  // persistence
  queue: Uint8Array[];
  queueDirty: boolean;
  persistTimer: ReturnType<typeof setTimeout> | null;
  persisting: Promise<void>;
  lastId: number;
  rows: number;
  // snapshot
  snapTimer: ReturnType<typeof setTimeout> | null;
  snapFirst: number;
  recentSnaps: unknown[];
  snapSv: string;
  evictTimer: ReturnType<typeof setTimeout> | null;
  destroyed: boolean;
}

const entries = new Map<ID, Entry>();
let refSeq = 0;

// ── transport (attached by sync.ts) ─────────────────────────────────────────
interface Transport { send(msg: YClientMsg): boolean }
let transport: Transport | null = null;
let serverY = false; // socket open AND server announced 'yjs'

/** 'legacy' = the server never announced Yjs (older deployment): bodies then sync as JSON content only. */
let serverKind: 'unknown' | 'yjs' | 'legacy' = 'unknown';
let welcomeTimer: ReturnType<typeof setTimeout> | null = null;
void Promise.resolve().then(() => bridge.kv.get<'yjs' | 'legacy'>('collab.serverKind')).then((k) => { if (k && serverKind === 'unknown') serverKind = k; }).catch(() => {});
function setServerKind(k: 'yjs' | 'legacy') {
  if (serverKind === k) return;
  serverKind = k;
  void bridge.kv.set('collab.serverKind', k).catch(() => {});
}

export function attachCollabTransport(t: Transport | null) {
  transport = t;
  serverY = false; // until this socket's 'welcome'
  if (welcomeTimer) { clearTimeout(welcomeTimer); welcomeTimer = null; }
  if (!t) { onDisconnected(); return; }
  welcomeTimer = setTimeout(() => { welcomeTimer = null; if (transport === t && !serverY) setServerKind('legacy'); }, 5_000);
}
const online = () => !!transport && serverY;
const send = (msg: YClientMsg) => (online() ? transport!.send(msg) : false);
/** True while page bodies stream over the socket (sync.ts then omits derived `content` from pushes). */
export const collabOnline = () => online();

// ── helpers ─────────────────────────────────────────────────────────────────
const isDemoPage = (pageId: ID, spaceId: string) => isDemoMode() && (pageId.startsWith('demo-') || spaceId.startsWith('demo-'));
function pageOf(id: ID): PageRecord | undefined {
  const r = getState().records.get(id);
  return r && r.type === 'page' ? r : undefined;
}
function modeOf(pageId: ID, spaceId: string): Entry['mode'] {
  if (isDemoPage(pageId, spaceId)) return 'demo';
  if (spaceId.startsWith('user:')) return getState().session?.mode === 'cloud' ? 'cloud' : 'local';
  const sp = getState().records.get(spaceId) as SpaceRecord | undefined;
  return sp && sp.type === 'space' && sp.storage === 'cloud' && getState().session?.mode === 'cloud' ? 'cloud' : 'local';
}
const notify = (e: Entry) => { for (const l of e.listeners) { try { l(); } catch (err) { console.error(err); } } };
const docEmpty = (d: Y.Doc) => d.getXmlFragment(Y_FIELD).length === 0;
const canWrite = (e: Entry) => e.role !== 'viewer';

export function localUser(): CollabUser {
  const u = getState().session?.user;
  const id = u?.id ?? 'local';
  return { id, name: u?.name || 'You', color: userColor(id) };
}

// ── lifecycle ───────────────────────────────────────────────────────────────
function create(pageId: ID): Entry {
  const rec = pageOf(pageId);
  const spaceId = rec?.spaceId ?? '';
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  awareness.setLocalState(null);
  const e: Entry = {
    pageId, spaceId, mode: modeOf(pageId, spaceId), doc, awareness, refs: 0, background: 0,
    ready: Promise.resolve(), isReady: false, role: null, waiting: false, listeners: new Set(),
    sub: 'none', firstSync: null, inflight: new Set(), detachedBase: undefined, pendingTimer: null,
    queue: [], queueDirty: false, persistTimer: null, persisting: Promise.resolve(), lastId: 0, rows: 0,
    snapTimer: null, snapFirst: 0, recentSnaps: [], snapSv: '', evictTimer: null, destroyed: false,
  };
  doc.on('update', (u: Uint8Array, origin: unknown) => onDocUpdate(e, u, origin));
  awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    if (origin !== 'local' || e.sub !== 'live') return;
    const changed = [...added, ...updated, ...removed];
    if (changed.length) send({ t: 'yaware', pageId, update: toB64(encodeAwarenessUpdate(awareness, changed)) });
  });
  e.ready = load(e).catch((err) => console.error('[collab] load failed', pageId, err)).finally(() => { e.isReady = true; notify(e); });
  entries.set(pageId, e);
  return e;
}

function handleOf(e: Entry): CollabHandle {
  let released = false;
  return {
    pageId: e.pageId, doc: e.doc, awareness: e.awareness, ready: e.ready,
    isReady: () => e.isReady,
    role: () => e.role,
    waiting: () => e.waiting,
    subscribe(cb) { e.listeners.add(cb); return () => { e.listeners.delete(cb); }; },
    release() { if (released) return; released = true; releaseEntry(e); },
  };
}

/** Open (or reuse) the Y.Doc of a page. */
export function acquireDoc(pageId: ID): CollabHandle {
  let e = entries.get(pageId);
  if (e && e.destroyed) e = undefined;
  if (!e) e = create(pageId);
  if (e.evictTimer) { clearTimeout(e.evictTimer); e.evictTimer = null; }
  e.refs++;
  if (e.refs === 1 && e.mode === 'cloud') void e.ready.then(() => { if (e!.refs > 0 && e!.sub === 'none') subscribe(e!); });
  return handleOf(e);
}

function releaseEntry(e: Entry) {
  e.refs = Math.max(0, e.refs - 1);
  if (e.refs > 0) return;
  e.awareness.setLocalState(null); // tells the others my cursor is gone (sent while still subscribed)
  if (e.sub !== 'none' && !e.background) { send({ t: 'yunsub', pageId: e.pageId }); e.sub = 'none'; clearRemoteAwareness(e); }
  scheduleEvict(e);
}

function scheduleEvict(e: Entry) {
  if (e.evictTimer || e.refs > 0 || e.background) return;
  e.evictTimer = setTimeout(() => { e.evictTimer = null; void evict(e); }, EVICT_MS);
}

async function evict(e: Entry) {
  if (e.refs > 0 || e.background || e.destroyed) return;
  await flushEntry(e);
  if (e.refs > 0 || e.background) return;
  e.destroyed = true;
  if (e.pendingTimer) clearTimeout(e.pendingTimer);
  entries.delete(e.pageId);
  e.awareness.destroy();
  e.doc.destroy();
}

// ── loading / seeding ───────────────────────────────────────────────────────
async function load(e: Entry) {
  const rec = pageOf(e.pageId);
  if (e.mode === 'demo') { Y.applyUpdate(e.doc, seedUpdate(e.pageId, rec?.content ?? null), 'remote'); return; }
  const st = await bridge.docs.load(e.pageId);
  if (st) {
    e.doc.transact(() => { for (const u of st.updates) { try { Y.applyUpdate(e.doc, fromB64(u), 'load'); } catch (err) { console.error('[collab] bad stored update', err); } } }, 'load');
    e.lastId = st.upto;
    e.rows = st.updates.length;
    if (e.mode === 'cloud') {
      const base = await bridge.kv.get<{ base: unknown }>(`collab.detached.${e.pageId}`).catch(() => null);
      if (base) e.detachedBase = base.base;
    }
    if (!docEmpty(e.doc)) return;
  }
  if (e.mode === 'local') { seed(e, rec); return; }
  // Cloud page without local state: let the server answer first (it seeds deterministically).
  if (online()) {
    const got = await subscribe(e, FIRST_SYNC_WAIT_MS);
    if (got || e.waiting) return;
    if (!docEmpty(e.doc)) return;
  }
  if (rec?.yjs) {
    // Yjs-owned elsewhere but we have no state (offline): edit detached, merge on reconnect.
    e.detachedBase = rec.content ?? null;
    await bridge.kv.set(`collab.detached.${e.pageId}`, { base: e.detachedBase }).catch(() => {});
  }
  seed(e, rec);
}

function seed(e: Entry, rec: PageRecord | undefined) {
  if (!docEmpty(e.doc)) return;
  Y.applyUpdate(e.doc, seedUpdate(e.pageId, rec?.content ?? null), 'seed');
}

// ── local changes → persistence, server, snapshot ───────────────────────────
function onDocUpdate(e: Entry, u: Uint8Array, origin: unknown) {
  if (origin === 'load' || e.mode === 'demo') {
    if (e.mode === 'demo' && origin !== 'remote' && origin !== 'load') scheduleSnapshot(e);
    return;
  }
  if (origin === 'remote-json') { enqueuePersist(e, u, false); return; }
  const local = origin !== 'remote';
  enqueuePersist(e, u, local && e.mode === 'cloud');
  if (!local) return;
  if (origin !== 'seed') scheduleSnapshot(e);
  if (e.sub === 'live' && canWrite(e) && origin !== 'seed') sendUpdate(e, u);
}

function sendUpdate(e: Entry, u: Uint8Array) {
  const ref = ++refSeq;
  if (send({ t: 'yupdate', pageId: e.pageId, update: toB64(u), ref })) e.inflight.add(ref);
}

function enqueuePersist(e: Entry, u: Uint8Array, dirty: boolean) {
  e.queue.push(u);
  e.queueDirty ||= dirty;
  if (!e.persistTimer) e.persistTimer = setTimeout(() => { e.persistTimer = null; void persistNow(e); }, PERSIST_MS);
}

function persistNow(e: Entry): Promise<void> {
  if (e.persistTimer) { clearTimeout(e.persistTimer); e.persistTimer = null; }
  if (!e.queue.length) return e.persisting;
  const batch = e.queue.splice(0);
  const dirty = e.queueDirty;
  e.queueDirty = false;
  e.persisting = e.persisting.then(async () => {
    const merged = batch.length === 1 ? batch[0]! : Y.mergeUpdates(batch);
    e.lastId = await bridge.docs.append(e.pageId, toB64(merged), dirty);
    e.rows++;
    if (e.rows > COMPACT_ROWS && !e.destroyed) {
      await bridge.docs.compact(e.pageId, toB64(Y.encodeStateAsUpdate(e.doc)), e.lastId);
      e.rows = 1;
    }
  }).catch((err) => console.error('[collab] persist failed', e.pageId, err));
  return e.persisting;
}

function scheduleSnapshot(e: Entry) {
  const now = Date.now();
  if (!e.snapTimer) e.snapFirst = now;
  else clearTimeout(e.snapTimer);
  const wait = Math.max(0, Math.min(SNAPSHOT_MS, e.snapFirst + SNAPSHOT_MAX_MS - now));
  e.snapTimer = setTimeout(() => { e.snapTimer = null; void writeSnapshot(e); }, wait);
}

/** Write the derived JSON snapshot into PageRecord.content (marked `yjs: true`). */
function writeSnapshot(e: Entry): Promise<unknown> {
  if (e.snapTimer) { clearTimeout(e.snapTimer); e.snapTimer = null; }
  const rec = pageOf(e.pageId);
  if (!rec || rec.deleted || e.role === 'viewer' || e.destroyed) return Promise.resolve();
  // cheap no-op check first (big docs): nothing integrated since the last snapshot
  const sv = toB64(Y.encodeStateVector(e.doc));
  if (rec.yjs && sv === e.snapSv) return Promise.resolve();
  const json = docToPm(e.doc);
  e.snapSv = sv;
  if (rec.yjs && samePmContent(rec.content, json)) return Promise.resolve();
  e.recentSnaps = [json, ...e.recentSnaps].slice(0, 4);
  return mutate('page', rec.id, rec.spaceId, { content: json, yjs: true }).catch((err) => console.error('[collab] snapshot failed', err));
}

/**
 * A server without Yjs (older deployment) only syncs `content`: merge remote bodies into the open doc
 * like the editor used to (3-way against our last snapshot; stale echoes of our own snapshots ignored).
 */
function onRemoteRecords(recs: { id: string; type: string; content?: unknown }[]) {
  // Only for a server known to lack Yjs: with a Yjs server, record content is derived from the Y state and may
  // lag behind (or predate offline edits); applying it would revert typing.
  if (serverY || serverKind !== 'legacy') return;
  for (const r of recs) {
    if (r.type !== 'page') continue;
    const e = entries.get(r.id);
    if (!e || e.destroyed || !e.isReady || e.mode !== 'cloud') continue;
    if (e.recentSnaps.some((s) => samePmContent(s, r.content)) || samePmContent(docToPm(e.doc), r.content)) continue;
    applyPmToDoc(e.doc, r.content, { base: e.recentSnaps[0], origin: 'remote-json' });
  }
}

async function flushEntry(e: Entry) {
  const snap = e.snapTimer ? writeSnapshot(e) : Promise.resolve();
  await Promise.all([snap, persistNow(e)]);
}

/** Persist every pending Y update and snapshot now (window hide, quit, before an app update restarts us). */
export async function flushAllDocs(): Promise<void> {
  await Promise.all([...entries.values()].map(flushEntry));
}

// ── server sync ─────────────────────────────────────────────────────────────
/** Subscribe; resolves true when the server returned real state (not pending / not empty). */
function subscribe(e: Entry, waitMs = 0): Promise<boolean> {
  if (e.mode !== 'cloud' || !online()) return Promise.resolve(false);
  const fresh = docEmpty(e.doc) || e.detachedBase !== undefined;
  const sv = fresh ? '' : toB64(Y.encodeStateVector(e.doc));
  e.sub = 'pending';
  return new Promise((resolve) => {
    let done = false;
    const finish = (got: boolean) => { if (done) return; done = true; e.firstSync = null; resolve(got); };
    e.firstSync = finish;
    if (!send({ t: 'ysub', pageId: e.pageId, sv })) { e.sub = 'none'; finish(false); return; }
    if (waitMs) setTimeout(() => finish(false), waitMs);
  });
}

function onSync(e: Entry, msg: Extract<YServerMsg, { t: 'ysync' }>) {
  const update = fromB64(msg.update);
  const got = !isEmptyUpdate(update) && !msg.pending;
  e.role = msg.role;
  if (e.detachedBase !== undefined && got) {
    // Offline edits made on a locally seeded copy: drop that copy's items, take the real state, then
    // re-apply what changed offline as a 3-way merge (so nothing is duplicated and nothing typed is lost).
    const mine = docToPm(e.doc);
    const base = e.detachedBase;
    e.doc.transact(() => { const f = e.doc.getXmlFragment(Y_FIELD); f.delete(0, f.length); }, 'detach');
    Y.applyUpdate(e.doc, update, 'remote');
    applyPmToDoc(e.doc, mine, { base, origin: 'detach' });
    e.detachedBase = undefined;
    void bridge.kv.set(`collab.detached.${e.pageId}`, null).catch(() => {});
  } else {
    Y.applyUpdate(e.doc, update, 'remote');
  }
  e.waiting = !!msg.pending && docEmpty(e.doc);
  if (e.pendingTimer) { clearTimeout(e.pendingTimer); e.pendingTimer = null; }
  if (e.waiting) {
    // Another device owns this body and hasn't uploaded it yet: ask again after the server's grace period.
    e.pendingTimer = setTimeout(() => { e.pendingTimer = null; if (e.waiting && e.refs > 0) void subscribe(e); }, PENDING_RETRY_MS);
  }
  e.sub = 'live';
  if (canWrite(e)) {
    const diff = Y.encodeStateAsUpdate(e.doc, fromB64(msg.sv));
    if (!isEmptyUpdate(diff)) sendUpdate(e, diff);
  }
  // announce my cursor (if the editor already set it)
  if (e.awareness.getLocalState()) send({ t: 'yaware', pageId: e.pageId, update: toB64(encodeAwarenessUpdate(e.awareness, [e.doc.clientID])) });
  e.firstSync?.(got);
  notify(e);
  maybeClean(e);
}

function maybeClean(e: Entry) {
  if (e.inflight.size || e.queue.length || e.mode !== 'cloud') return;
  void e.persisting.then(() => {
    if (e.inflight.size || e.queue.length) return;
    return bridge.docs.markClean(e.pageId, e.lastId);
  }).catch(() => {}).finally(() => { if (e.background && !e.inflight.size) endBackground(e); });
}

function clearRemoteAwareness(e: Entry) {
  const others = [...e.awareness.getStates().keys()].filter((id) => id !== e.doc.clientID);
  if (others.length) removeAwarenessStates(e.awareness, others, 'remote');
}

/** Messages from sync.ts. */
export function onCollabMessage(msg: YServerMsg) {
  const e = entries.get(msg.pageId);
  if (!e || e.destroyed) return;
  switch (msg.t) {
    case 'ysync': onSync(e, msg); break;
    case 'yupdate':
      if (e.detachedBase !== undefined) break; // resolved on the next sync
      try { Y.applyUpdate(e.doc, fromB64(msg.update), 'remote'); } catch (err) { console.error('[collab] bad remote update', err); }
      if (e.waiting && !docEmpty(e.doc)) { e.waiting = false; notify(e); }
      break;
    case 'yack': e.inflight.delete(msg.ref); maybeClean(e); break;
    case 'yerror':
      if (msg.ref !== undefined) e.inflight.delete(msg.ref);
      if (msg.error === 'forbidden') {
        if (e.role !== 'viewer') { e.role = 'viewer'; notify(e); }
        if (e.mode === 'cloud') void bridge.docs.markClean(e.pageId, e.lastId).catch(() => {}); // can't push: stop retrying
      }
      if (e.sub === 'pending') { e.sub = 'none'; e.firstSync?.(false); }
      if (msg.error === 'not_found' && e.refs > 0) {
        // page record not on the server yet (outbox still flushing): try again shortly
        setTimeout(() => { if (e.refs > 0 && e.sub === 'none' && !e.destroyed) void subscribe(e); }, 2_000);
      }
      if (e.background && !e.inflight.size && e.sub === 'none') endBackground(e);
      break;
    case 'yaware':
      try { applyAwarenessUpdate(e.awareness, fromB64(msg.update), 'remote'); } catch { /* malformed */ }
      break;
  }
}

/** Socket open + server announced its features. */
export function onCollabWelcome(features: string[]) {
  if (welcomeTimer) { clearTimeout(welcomeTimer); welcomeTimer = null; }
  serverY = features.includes('yjs');
  setServerKind(serverY ? 'yjs' : 'legacy');
  if (!serverY) return;
  for (const e of entries.values()) {
    if (e.destroyed || e.mode !== 'cloud') continue;
    e.sub = 'none';
    if (e.refs > 0 || e.background) void e.ready.then(() => subscribe(e));
  }
  void syncDirty();
}

function onDisconnected() {
  serverY = false;
  for (const e of entries.values()) {
    e.sub = 'none';
    e.inflight.clear();
    e.firstSync?.(false);
    clearRemoteAwareness(e);
  }
}

/** Push unacked offline edits of pages that aren't open. */
async function syncDirty() {
  let ids: ID[] = [];
  try { ids = await bridge.docs.dirty(); } catch { return; }
  for (const id of ids) {
    if (!online()) return;
    const cur = entries.get(id);
    if (cur && !cur.destroyed && (cur.refs > 0 || cur.background)) continue;
    if (!pageOf(id)) continue;
    const e = cur && !cur.destroyed ? cur : create(id);
    if (e.mode !== 'cloud') continue;
    if (e.evictTimer) { clearTimeout(e.evictTimer); e.evictTimer = null; }
    e.background++;
    await e.ready;
    const got = await subscribe(e, 10_000);
    if (!got && e.sub !== 'live') endBackground(e);
  }
}

function endBackground(e: Entry) {
  if (!e.background) return;
  e.background = 0;
  if (e.refs === 0) {
    if (e.sub !== 'none') { send({ t: 'yunsub', pageId: e.pageId }); e.sub = 'none'; }
    scheduleEvict(e);
  }
}

// ── writes from outside the editor (MCP host, store.updatePage) ─────────────
/**
 * Apply a full body (PM JSON) to a page as a Yjs transaction, merged 3-way against `base` (the content
 * the writer read) so concurrent typing survives. Also refreshes the JSON snapshot immediately.
 */
export async function applyPageContent(pageId: ID, content: unknown, base?: unknown): Promise<void> {
  const h = acquireDoc(pageId);
  try {
    await h.ready;
    const e = entries.get(pageId)!;
    if (e.role === 'viewer') throw new Error('forbidden');
    applyPmToDoc(e.doc, content, { base: base === undefined ? undefined : base, origin: 'apply' });
    await writeSnapshot(e);
  } finally {
    h.release();
  }
}

/** After a backup restore: forget every in-memory doc (the stored Y state was replaced). */
export function resetAllDocs() {
  for (const e of entries.values()) {
    e.destroyed = true;
    for (const t of [e.persistTimer, e.snapTimer, e.evictTimer, e.pendingTimer]) if (t) clearTimeout(t);
    if (e.sub !== 'none') send({ t: 'yunsub', pageId: e.pageId });
    e.awareness.destroy();
    e.doc.destroy();
    notify(e);
  }
  entries.clear();
  epoch++;
  for (const l of epochListeners) l();
}
let epoch = 0;
const epochListeners = new Set<() => void>();
/** Bumps when every doc was reset (editors remount). */
export const collabEpoch = () => epoch;
export function onCollabEpoch(cb: () => void) { epochListeners.add(cb); return () => { epochListeners.delete(cb); }; }

// Quit / hide: get Y state onto disk.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => { void flushAllDocs(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void flushAllDocs(); });
  // capture phase: before the sync engine drains the outbox, so the last snapshot is in it
  window.addEventListener('monolith:before-update', (ev) => {
    (ev as CustomEvent<{ waitUntil?: (p: Promise<unknown>) => void } | null>).detail?.waitUntil?.(flushAllDocs().catch(() => {}));
  }, true);
  bridge.db.onChange((ev) => {
    if (ev.source === 'restore') resetAllDocs();
    else if (ev.source === 'remote') onRemoteRecords(ev.records as { id: string; type: string; content?: unknown }[]);
  });
}

/** Debug/QA handle. */
export const __collab = { entries, online, kind: () => serverKind };
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as { __mnCollab: typeof __collab }).__mnCollab = __collab;
