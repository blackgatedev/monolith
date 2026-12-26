// JS sync engine (shell agent). See CONTRACT.md §Sync and protocol.ts.
// pull → applyRemote → push outbox (≤200/batch) → ack/fail; realtime over WebSocket;
// exponential backoff with jitter; asset upload after push, lazy download of missing bytes.
import { create } from 'zustand';
import type {
  AiSession, AnyRecord, Change, ClientWsMsg, DeviceActivity, ID, MutationResult, Role, ServerWsMsg, SpaceRecord, User, WorkspaceInvite, WorkspaceRecord, WorkspaceRole,
} from '@monolith/shared';
import { fetchAiLastActive, setAiLastActive, upsertAiSessions, useAiStore } from '@/store/ai';
import { pushNotification, loadNotifications } from '@/store/notifications';
import { setActivities, startActivityReporter } from '@/store/devices';
import { bridge } from '@/lib/bridge';
import { apiJson, authedFetch, getAccessToken } from '@/lib/api';
import { announceAsset } from '@/lib/assetFetch';
import { getState as getStore, selectActiveWorkspaceId, setSession, useStore } from '@/store';
import { attachCollabTransport, collabOnline, flushAllDocs, onCollabMessage, onCollabWelcome, resetAllDocs } from '@/lib/collab';

export type SyncState = 'synced' | 'syncing' | 'offline' | 'error' | 'local';

export interface PresenceUser { userId: ID; name: string; pageId: ID | null; color: string }

interface SyncSlice {
  state: SyncState;
  pending: number;
  lastSyncAt: number | null;
  error: string | null;
  roles: Record<ID, Role>;
  presence: Record<ID, PresenceUser[]>; // by spaceId
  /** bumps on membership events so space views can refetch members/requests */
  membershipRev: number;
  notifications: { id: string; spaceId: ID; text: string; at: number }[];
  wsRoles: Record<ID, WorkspaceRole>;
  invites: WorkspaceInvite[];
  /** First full pull on a new device: number of items received so far. */
  initialPull: { received: number } | null;
}

export const useSyncStore = create<SyncSlice>(() => ({
  state: 'local', pending: 0, lastSyncAt: null, error: null, roles: {}, presence: {}, membershipRev: 0, notifications: [],
  wsRoles: {}, invites: [], initialPull: null,
}));

export function useSyncStatus() {
  const state = useSyncStore((s) => s.state);
  const pending = useSyncStore((s) => s.pending);
  const lastSyncAt = useSyncStore((s) => s.lastSyncAt);
  return { state, pending, lastSyncAt };
}

const setS = (p: Partial<SyncSlice>) => useSyncStore.setState(p);

const BATCH = 200;
const MAX_ATTEMPTS = 8;

let running = false;
let ws: WebSocket | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let attempt = 0;
let repaired = false;
const repairTried = new Set<ID>();
let cycling: Promise<void> | null = null;
let again = false;
const cleanups: (() => void)[] = [];

const isCloudSession = () => getStore().session?.mode === 'cloud';

async function refreshPending() {
  try { setS({ pending: await bridge.outbox.count() }); } catch { /* ignore */ }
}

// ── Lifecycle ───────────────────────────────────────────────────────────────
export function startSync() {
  if (running) return;
  if (!isCloudSession()) { setS({ state: 'local' }); return; }
  running = true;
  attempt = 0;
  repaired = false;
  const onOnline = () => { attempt = 0; void kick(); };
  const onOffline = () => { setS({ state: 'offline' }); closeWs(); };
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  cleanups.push(() => { window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOffline); });
  cleanups.push(bridge.db.onChange((e) => {
    if (e.source === 'remote') return;
    void refreshPending();
    scheduleFlush();
  }));
  // Flush immediately when the user may be switching devices; pull immediately when they come back.
  const flushNow = () => { if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; } void kick(true); };
  const resume = () => { attempt = 0; void kick(); };
  const onVis = () => (document.visibilityState === 'hidden' ? flushNow() : resume());
  window.addEventListener('blur', flushNow);
  window.addEventListener('focus', resume);
  window.addEventListener('beforeunload', flushNow);
  document.addEventListener('visibilitychange', onVis);
  const offPower = bridge.app.onPower((ev) => (ev === 'suspend' || ev === 'lock' ? flushNow() : resume()));
  // App update about to install (core/updater.ts): flush now and ack via waitUntil.
  const onBeforeUpdate = (e: Event) => {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    (e as CustomEvent<{ waitUntil?: (p: Promise<unknown>) => void }>).detail?.waitUntil?.(drain());
  };
  window.addEventListener('monolith:before-update', onBeforeUpdate);
  cleanups.push(() => window.removeEventListener('monolith:before-update', onBeforeUpdate));
  cleanups.push(() => {
    window.removeEventListener('blur', flushNow); window.removeEventListener('focus', resume);
    window.removeEventListener('beforeunload', flushNow); document.removeEventListener('visibilitychange', onVis); offPower();
  });
  cleanups.push(startActivityReporter(sendWs));
  void refreshPending();
  void loadNotifications();
  void kick();
}

/** Send a client WS message if connected (returns false when offline). */
export function sendWs(msg: ClientWsMsg): boolean {
  if (ws?.readyState !== 1) return false;
  ws.send(JSON.stringify(msg));
  return true;
}

/** Relay a local-MCP AI session so other members of a cloud space see it. */
export function relayAiPresence(session: AiSession) {
  if (!running) return;
  const sp = session.spaceId ? getStore().records.get(session.spaceId) : undefined;
  if (!sp || sp.type !== 'space' || sp.storage !== 'cloud') return;
  if (session.endedAt) sendWs({ t: 'aiPresence', op: 'end', sessionId: session.id, outcome: session.outcome, summary: session.summary });
  else sendWs({ t: 'aiPresence', op: 'upsert', session });
}

export function stopSync() {
  running = false;
  cleanups.splice(0).forEach((f) => f());
  closeWs();
  if (retryTimer) clearTimeout(retryTimer);
  if (flushTimer) clearTimeout(flushTimer);
  retryTimer = flushTimer = null;
  setS({ state: 'local', presence: {} });
}

/** Stop applying in-flight changes before the browser switches to a different local replica. */
export async function stopWebSync() {
  stopSync();
  await cycling?.catch(() => {});
  await applyChain;
  setS({ state: 'local', error: null, pending: 0, lastSyncAt: null });
}

/** Run a full cycle now (Settings → "Sync now"). */
export function forceSync() {
  attempt = 0;
  return kick();
}

/**
 * Flush until the outbox is empty (or we're offline / erroring). kick() called while a cycle runs
 * returns THAT cycle and only queues a follow-up, so awaiting kick(true) alone could resolve before
 * edits made after the running cycle's peek were pushed (e.g. right before an update installs).
 */
async function drain(): Promise<void> {
  for (let i = 0; i < 6 && running; i++) {
    if (cycling) await cycling;
    await kick(true);
    if (!(await bridge.outbox.count().catch(() => 0))) return;
    const st = useSyncStore.getState().state;
    if (st === 'offline' || st === 'error') return;
  }
}

/** Push pending changes now and wait for them (move engine: pages must exist on the server before it moves them). */
export function flushOutboxNow(): Promise<void> {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  return drain();
}

function scheduleFlush() {
  if (!running) return;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => { flushTimer = null; void kick(true); }, 150);
}

/** Runs a sync cycle; coalesces concurrent requests into one follow-up. */
function kick(flushOnly = false): Promise<void> {
  if (!running) return Promise.resolve();
  if (cycling) { again = true; return cycling; }
  cycling = (async () => {
    try {
      if (!navigator.onLine) throw Object.assign(new Error('offline'), { offline: true });
      setS({ state: 'syncing', error: null });
      if (!flushOnly || !ws) {
        await refreshSpaces();
        await replayMoves();
        await pullAll();
        if (!repaired) { repaired = true; await repairStuck([]); }
      } else await replayMoves();
      await flush();
      await uploadPendingAssets();
      void downloadMissingAssets();
      attempt = 0;
      setS({ state: 'synced', lastSyncAt: Date.now() });
      if (!ws || ws.readyState > 1) void connectWs();
    } catch (e) {
      const offline = (e as { offline?: boolean }).offline || (e as { code?: string }).code === 'network';
      setS({ state: offline ? 'offline' : 'error', error: e instanceof Error ? e.message : String(e) });
      scheduleRetry();
    } finally {
      await refreshPending();
      cycling = null;
      if (again && running) { again = false; void kick(true); }
    }
  })();
  return cycling;
}

function scheduleRetry() {
  if (!running) return;
  if (retryTimer) clearTimeout(retryTimer);
  const base = Math.min(60_000, 1000 * 2 ** attempt);
  const delay = base / 2 + Math.random() * base / 2; // "equal jitter"
  attempt = Math.min(attempt + 1, 10);
  retryTimer = setTimeout(() => { retryTimer = null; void kick(); }, delay);
}

// ── Spaces / membership ─────────────────────────────────────────────────────
async function refreshWorkspaces() {
  try {
    const res = await apiJson<{ workspaces: WorkspaceRecord[]; roles: Record<ID, WorkspaceRole> }>('/workspaces');
    const known = getStore().records;
    const fresh = await newlyAccessible('sync.workspaceAccess', res.workspaces.map((w) => w.id), known);
    setS({ wsRoles: res.roles });
    if (res.workspaces.length) await applyRemote(res.workspaces);
    for (const id of fresh) await pullSpace(`ws:${id}`).catch(() => {});
    // workspaces I lost access to: tombstone locally
    const ids = new Set(res.workspaces.map((w) => w.id));
    const gone = [...known.values()].filter((r) => r.type === 'workspace' && !r.deleted && !ids.has(r.id));
    if (gone.length) await applyRemote(gone.map((g) => ({ ...g, deleted: true })));
    await bridge.kv.set('sync.workspaceAccess', [...ids]);
  } catch (e) {
    if ((e as { status?: number }).status === 404) return; // server without workspaces
    throw e;
  }
  try { setS({ invites: await apiJson<WorkspaceInvite[]>('/me/invites') }); } catch { /* optional */ }
}

async function refreshSpaces() {
  await refreshWorkspaces();
  void fetchAiLastActive(selectActiveWorkspaceId(getStore()));
  const res = await apiJson<{ spaces: SpaceRecord[]; roles: Record<ID, Role> }>('/spaces');
  setS({ roles: res.roles });
  const ids = res.spaces.map((sp) => sp.id);
  const fresh = await newlyAccessible('sync.spaceAccess', ids, getStore().records);
  if (res.spaces.length) await applyRemote(res.spaces);
  // newly (re)joined spaces: full pull for that space
  for (const id of fresh) await pullSpace(id);
  await bridge.kv.set('sync.spaceAccess', ids);
}

/**
 * Scopes that need a full pull: ones we had no access to at the last successful refresh. Using "not in
 * the local store" missed spaces we lost and later regained: the stale local copy hid every change made
 * while we were out (their seqs are below the global cursor, so the normal pull never returns them).
 */
async function newlyAccessible(key: string, ids: ID[], known: Map<ID, AnyRecord>): Promise<ID[]> {
  const prev = await bridge.kv.get<ID[]>(key).catch(() => null);
  const had = prev ? new Set(prev) : null;
  return ids.filter((id) => (had ? !had.has(id) : !known.has(id)));
}

// ── Page moves & self-healing (move.ts) ─────────────────────────────────────
async function moveKit(flush = false) {
  const [{ createAppMoveHost }, m] = await Promise.all([import('./moveHost'), import('./move')]);
  return { h: await createAppMoveHost({ flush }), m };
}

/** Cross-space moves queued while offline: replay before pulling; refused ones are reverted locally. */
async function replayMoves() {
  const pending = await bridge.kv.get<unknown[]>('sync.pendingMoves').catch(() => null);
  if (!pending?.length) return;
  const { h, m } = await moveKit();
  const r = await m.replayPendingMoves(h);
  if (r.reverted.length) {
    const { toast } = await import('@/ui/Toast');
    const n = r.reverted.reduce((a, x) => a + x.op.prev.length, 0);
    toast.error(`A move you made offline was undone (${n} page${n === 1 ? '' : 's'}): ${r.reverted[0]!.error.message}`, { duration: 8000 });
  }
}

/** Records stuck on a wrong spaceId (older builds, rejected patches): server copy wins / full create re-queued. */
async function repairStuck(extraIds: ID[]) {
  try {
    const { h, m } = await moveKit();
    await m.repairStuckRecords(h, extraIds);
  } catch (e) {
    console.warn('[sync] repair skipped', e);
  }
}

/** Records moved into a space I can't read: tombstone locally (never the outbox), drop their Y state. */
async function applyRemovedIds(ids: ID[]) {
  if (!ids.length) return;
  const { h, m } = await moveKit();
  const gone = await m.applyRemovals(h, ids);
  for (const r of gone) await bridge.docs.remove(r.id).catch(() => {});
  const route = getStore().route;
  if (route.name === 'page' && gone.some((r) => r.id === route.id)) {
    const [{ navigate }, { toast }] = await Promise.all([import('@/store'), import('@/ui/Toast')]);
    navigate({ name: 'home' });
    toast('This page was moved to a space you don’t have access to');
  }
}

/** Server records → local store through the serialized, stale-filtered apply (move engine, MCP). */
export function applyServerRecords(records: AnyRecord[]): Promise<void> {
  return applyRemote(records);
}

// ── Remote apply (serialized, stale-filtered) ───────────────────────────────
let applyChain: Promise<unknown> = Promise.resolve();
/**
 * All server state goes through here, one batch at a time, in arrival order. WS messages used to be
 * applied concurrently with each other and with pulls; the core writes server state verbatim, so an
 * older version (e.g. a pull page fetched before a WS change) could land last and silently revert the
 * record, and a later message's cursor could be persisted before an earlier message's records.
 * Versions older than the local copy's seq are dropped. `after` runs inside the same slot.
 */
function applyRemote(records: AnyRecord[], after?: () => Promise<void>): Promise<void> {
  const run = applyChain.then(async () => {
    if (records.length) {
      const local = await bridge.db.query({ ids: [...new Set(records.map((r) => r.id))], includeDeleted: true });
      const seqOf = new Map(local.map((r) => [r.id, Number(r.seq) || 0]));
      const fresh = records.filter((r) => (Number(r.seq) || 0) >= (seqOf.get(r.id) ?? 0));
      if (fresh.length) await bridge.db.applyRemote(fresh);
      // asset records (new, or re-announced once their bytes reached the server): fetch the bytes now
      // instead of on the next sync cycle, so images/files work offline on every device
      const assets = fresh.filter((r) => r.type === 'asset' && !r.deleted);
      if (assets.length) { for (const a of assets) dlBackoff.delete(a.id); void downloadMissingAssets(); }
    }
    if (after) await after();
  });
  applyChain = run.catch(() => {});
  return run;
}

async function pullSpace(spaceId: ID) {
  let since = 0;
  for (;;) {
    const r = await apiJson<{ changes: Change[]; cursor: number; more: boolean }>(`/sync/pull?since=${since}&spaceId=${encodeURIComponent(spaceId)}&limit=1000`);
    if (r.changes.length) await applyRemote(r.changes.map((c) => c.record));
    since = r.cursor;
    if (!r.more || !r.changes.length) break;
  }
}

async function pullAll() {
  let cursor = (await bridge.kv.get<number>('sync.cursor')) ?? 0;
  const first = cursor === 0;
  let received = 0;
  if (first) setS({ initialPull: { received: 0 } });
  try {
    for (;;) {
      const r = await apiJson<{ changes: Change[]; cursor: number; more: boolean; removed?: ID[] }>(`/sync/pull?since=${cursor}&limit=1000`);
      if (r.removed?.length) await applyRemovedIds(r.removed);
      if (r.changes.length) await applyRemote(r.changes.map((c) => c.record));
      if (first) { received += r.changes.length; setS({ initialPull: { received } }); }
      if (r.cursor > cursor) { cursor = r.cursor; await bridge.kv.set('sync.cursor', cursor); }
      if (!r.more || !r.changes.length) break;
    }
  } finally { if (first) setS({ initialPull: null }); }
}

/** WS changes: records and then the cursor, in the same serialized slot (enqueued synchronously). */
function applyChanges(changes: Change[], cursor: number) {
  return applyRemote(changes.map((c) => c.record), async () => {
    const cur = (await bridge.kv.get<number>('sync.cursor')) ?? 0;
    if (cursor > cur) await bridge.kv.set('sync.cursor', cursor);
    setS({ lastSyncAt: Date.now() });
  });
}

// ── Push ────────────────────────────────────────────────────────────────────
async function flush() {
  for (let guard = 0; guard < 50; guard++) {
    const batch = await bridge.outbox.peek(BATCH);
    if (!batch.length) return;
    // Page bodies stream as Yjs updates while the socket is up: a Yjs snapshot of an existing page (yjs: true,
    // not a create) is derived data the server ignores anyway, so don't upload the whole document again.
    const live = collabOnline();
    const res = await authedFetch('/sync/push', {
      method: 'POST',
      // clientNow lets the server translate our wall-clock `ts` into its own time (clock-skew-safe LWW).
      body: JSON.stringify({ mutations: batch.map(({ attempts: _a, queuedAt: _q, ...m }) => (live ? slimSnapshot(m) : m)), clientNow: Date.now() }),
    });
    if (!res.ok) throw Object.assign(new Error(`push failed (${res.status})`), { status: res.status });
    const { results, cursor } = (await res.json()) as { results: MutationResult[]; cursor: number };
    const byMid = new Map(batch.map((b) => [b.mid, b]));
    const ok: ID[] = [];
    const failed: ID[] = [];
    const forbidden: ID[] = [];
    for (const r of results) {
      const entry = byMid.get(r.mid);
      if (!r.ok && r.error === 'forbidden' && entry && !repairTried.has(entry.id)) forbidden.push(entry.id);
      if (r.ok) ok.push(r.mid);
      // permanent rejections are dropped after enough attempts so one bad mutation can't wedge the queue
      else if (entry && entry.attempts + 1 >= MAX_ATTEMPTS) ok.push(r.mid);
      else failed.push(r.mid);
    }
    // Queue asset bytes durably BEFORE acking: once acked, the outbox entry is the only trace that the
    // bytes still have to go up. Previously a failed (or crashed) upload right after the ack was never
    // retried, and every other device looped on a 404 for that asset forever.
    await queueUploads(batch.filter((b) => b.type === 'asset' && results.some((r) => r.mid === b.mid && r.ok)).map((b) => b.id));
    if (ok.length) await bridge.outbox.ack(ok);
    if (failed.length) await bridge.outbox.fail(failed);
    await uploadPendingAssets();
    // Rejected for permission: maybe a record whose space differs between here and the server (stuck move).
    if (forbidden.length) { for (const id of forbidden) repairTried.add(id); await repairStuck(forbidden); }
    await refreshPending();
    // pull merged state (server may have merged concurrent edits)
    if (cursor) await pullAll();
    // Structured fields (props, database…) were merged 3-way on the server. Echoes that arrived while our patch
    // was still queued were rebased by overlaying the patch, which can hide what others changed meanwhile:
    // once nothing is queued for a record anymore, take the server's merged copy verbatim.
    const okMids = new Set(ok);
    const merged = [...new Set(batch.filter((b) => b.base && okMids.has(b.mid)).map((b) => b.id))];
    if (merged.length) await refreshMerged(merged);
    if (failed.length && !ok.length) throw new Error('Some changes were rejected by the server');
  }
}

async function refreshMerged(ids: ID[]) {
  try {
    const queued = new Set((await bridge.outbox.peek(5000)).map((e) => e.id));
    const settled = ids.filter((id) => !queued.has(id));
    if (!settled.length) return;
    const { records } = await apiJson<{ records: AnyRecord[] }>('/sync/lookup', { method: 'POST', body: JSON.stringify({ ids: settled.slice(0, 1000) }) });
    if (records.length) await applyRemote(records);
  } catch { /* the next change of these records brings the merged state anyway */ }
}

function slimSnapshot<M extends { type: string; patch: Record<string, unknown> }>(m: M): M {
  if (m.type !== 'page' || m.patch.yjs !== true || !('content' in m.patch) || 'createdAt' in m.patch) return m;
  const { content: _c, ...patch } = m.patch;
  return { ...m, patch };
}

const PENDING_UPLOADS = 'sync.pendingUploads';
async function queueUploads(ids: ID[]) {
  if (!ids.length) return;
  const cur = (await bridge.kv.get<ID[]>(PENDING_UPLOADS)) ?? [];
  await bridge.kv.set(PENDING_UPLOADS, [...new Set([...cur, ...ids])]);
}

let uploading = false;
/** Upload queued asset bytes; transient failures stay queued and are retried on the next cycle. */
async function uploadPendingAssets() {
  if (uploading) return;
  uploading = true;
  try {
    const queue = (await bridge.kv.get<ID[]>(PENDING_UPLOADS)) ?? [];
    const done = new Set<ID>();
    for (const id of queue) {
      const rec = getStore().records.get(id) ?? await bridge.db.get(id);
      const uploaded = (await bridge.kv.get<ID[]>('sync.uploadedAssets')) ?? [];
      if (!rec || rec.type !== 'asset' || rec.deleted || uploaded.includes(id)) { done.add(id); continue; }
      const bytes = await bridge.assets.read(id);
      if (!bytes) { done.add(id); continue; } // nothing to send from this device
      let res: Response;
      try {
        res = await authedFetch(`/assets/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': rec.mime || 'application/octet-stream', 'X-Space-Id': rec.spaceId, 'X-Asset-Name': encodeURIComponent(rec.name) },
          body: bytes as BodyInit,
        });
      } catch { break; } // offline: keep the rest queued
      if (res.ok) {
        await bridge.kv.set('sync.uploadedAssets', [...uploaded, id].slice(-5000));
        done.add(id);
      } else if (res.status === 400 || res.status === 403 || res.status === 413) {
        done.add(id); // permanent (no permission / too large): retrying can't help
      }
    }
    if (done.size) {
      const now = (await bridge.kv.get<ID[]>(PENDING_UPLOADS)) ?? [];
      await bridge.kv.set(PENDING_UPLOADS, now.filter((x) => !done.has(x)));
    }
  } finally { uploading = false; }
}

let downloading = false;
let downloadAgain = false;
/** Per-asset backoff: kick(true) runs ~150 ms after every local edit, so a permanently missing asset
 *  (bytes never uploaded, or no access) was re-requested on every keystroke burst. */
const dlBackoff = new Map<ID, { n: number; next: number }>();
async function downloadMissingAssets(): Promise<void> {
  if (downloading) { downloadAgain = true; return; }
  downloading = true;
  downloadAgain = false;
  const session = getStore().session;
  try {
    const ids = await bridge.assets.missing();
    for (const id of ids) {
      const b = dlBackoff.get(id);
      if (b && Date.now() < b.next) continue;
      const res = await authedFetch(`/assets/${id}`);
      if (!res.ok) {
        const n = (b?.n ?? 0) + 1;
        dlBackoff.set(id, { n, next: Date.now() + Math.min(3_600_000, 5_000 * 2 ** n) });
        continue;
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      const current = getStore().session;
      if (current?.user.id !== session?.user.id || current?.serverUrl !== session?.serverUrl) return;
      await bridge.assets.putBytes(id, bytes);
      dlBackoff.delete(id);
      announceAsset(id);
      window.dispatchEvent(new CustomEvent('mock-asset', { detail: id }));
    }
  } catch { /* retried next cycle */ } finally {
    downloading = false;
    if (downloadAgain) void downloadMissingAssets();
  }
}

// ── WebSocket ───────────────────────────────────────────────────────────────
function closeWs() {
  attachCollabTransport(null);
  if (pingTimer) clearInterval(pingTimer);
  pingTimer = null;
  if (ws) { ws.onclose = null; ws.onerror = null; ws.onmessage = null; try { ws.close(); } catch { /* ignore */ } }
  ws = null;
}

async function connectWs() {
  const s = getStore().session;
  if (!running || !s?.serverUrl) return;
  const token = await getAccessToken().catch(() => null);
  if (!token) return;
  closeWs();
  const url = `${s.serverUrl.replace(/^http/, 'ws')}/sync/ws?token=${encodeURIComponent(token)}`;
  let sock: WebSocket;
  try { sock = new WebSocket(url); } catch { scheduleRetry(); return; }
  ws = sock;
  sock.onopen = async () => {
    // before any await: the server's 'welcome' can arrive while we read the cursor
    attachCollabTransport({ send: (m) => (ws === sock ? sendWs(m) : false) });
    const cursor = (await bridge.kv.get<number>('sync.cursor')) ?? 0;
    sock.send(JSON.stringify({ t: 'hello', cursor, clientId: getStore().clientId }));
    sendPresence(currentPageId());
    pingTimer = setInterval(() => { if (sock.readyState === 1) sock.send(JSON.stringify({ t: 'ping' })); }, 25_000);
  };
  sock.onmessage = (ev) => {
    let msg: ServerWsMsg;
    try { msg = JSON.parse(String(ev.data)) as ServerWsMsg; } catch { return; }
    void onWsMessage(msg);
  };
  sock.onclose = (ev) => {
    if (ws !== sock) return;
    if (ev.code === 4401) {
      // The server also closes with 4401 when the access token is merely expired/rejected (clock skew,
      // sleep past expiry). Only a refresh that the server refuses means this device was signed out.
      closeWs();
      void (async () => {
        const api = await import('@/lib/api');
        try {
          if (await api.refreshSession() && running) scheduleRetry();
          return;
        } catch (e) {
          if ((e as { status?: number }).status !== 401) { if (running) scheduleRetry(); return; }
        }
        if (!running) return;
        await api.logout();
        void import('@/ui/Toast').then((m) => m.toast('This device was signed out from another device'));
      })();
      return;
    }
    closeWs();
    if (running) { setS({ state: navigator.onLine ? 'syncing' : 'offline' }); scheduleRetry(); }
  };
  sock.onerror = () => { /* onclose follows */ };
}

async function onWsMessage(msg: ServerWsMsg) {
  switch (msg.t) {
    case 'changes': await applyChanges(msg.changes, msg.cursor); break;
    case 'removed':
      await applyRemovedIds(Array.isArray(msg.ids) ? msg.ids : []);
      await applyChanges([], msg.cursor);
      break;
    case 'pushResult': break;
    case 'presence': setS({ presence: { ...useSyncStore.getState().presence, [msg.spaceId]: msg.users } }); break;
    case 'aiPresence':
      upsertAiSessions(msg.sessions, { replaceRemote: true });
      if (msg.lastActive) setAiLastActive(msg.lastActive);
      break;
    case 'aiPresenceUpdate':
      if (!useAiStore.getState().local[msg.session.id]) upsertAiSessions([msg.session]);
      break;
    case 'notification': pushNotification(msg.notification); break;
    case 'devices': setActivities(msg.activities as DeviceActivity[]); break;
    case 'membership': {
      const st = useSyncStore.getState();
      // Feature toggles: the workspace record itself arrives through normal sync; just let views re-evaluate.
      if (msg.event === 'featuresChanged') { setS({ membershipRev: st.membershipRev + 1 }); break; }
      const name = msg.spaceName ?? (getStore().records.get(msg.spaceId) as SpaceRecord | WorkspaceRecord | undefined)?.name ?? (msg.scope === 'workspace' ? 'a workspace' : 'a space');
      const text = {
        joined: `Someone joined ${name}`, removed: `Membership changed in ${name}`, requested: `New request to join ${name}`,
        approved: `You were approved to join ${name}`, roleChanged: `Your role changed in ${name}`,
      }[msg.event as Exclude<typeof msg.event, 'featuresChanged'>];
      setS({ membershipRev: st.membershipRev + 1, notifications: [{ id: `${Date.now()}-${Math.random()}`, spaceId: msg.spaceId, text, at: Date.now() }, ...st.notifications].slice(0, 50) });
      if (msg.event === 'removed') {
        await refreshSpaces().catch(() => {});
      } else {
        await refreshSpaces().catch(() => {});
        if (msg.event === 'joined' || msg.event === 'approved') await pullSpace(msg.scope === 'workspace' ? `ws:${msg.spaceId}` : msg.spaceId).catch(() => {});
        if (msg.scope === 'workspace') await pullAll().catch(() => {}); // spaces in the workspace become visible
      }
      break;
    }
    case 'profile': applyProfile(msg.user); break;
    case 'roblox': void import('@/integrations/roblox/store').then((m) => m.onRobloxPush(msg)); break;
    case 'welcome':
      onCollabWelcome(Array.isArray(msg.features) ? msg.features : []);
      void refreshProfiles();
      break;
    case 'ysync': case 'yupdate': case 'yack': case 'yerror': case 'yaware': onCollabMessage(msg); break;
    case 'pong': break;
  }
}

// ── Profiles (names / pictures) ─────────────────────────────────────────────
// Someone's profile changed: my own updates the session (another device changed my picture); everyone's goes to
// the people cache (database/people listens; an event avoids an import cycle), which every Avatar reads live.
function applyProfile(u: { id: ID; username: string; name: string; avatarAssetId: ID | null } | undefined) {
  if (!u?.id) return;
  const s = getStore().session;
  if (s && u.id === s.user.id && (s.user.name !== u.name || s.user.avatarAssetId !== u.avatarAssetId)) {
    void setSession({ ...s, user: { ...s.user, name: u.name, avatarAssetId: u.avatarAssetId } });
  }
  window.dispatchEvent(new CustomEvent('monolith:profile', { detail: u }));
}
/** After (re)connecting: profile events may have been missed while offline. */
let profilesAt = 0;
async function refreshProfiles() {
  const first = profilesAt === 0;
  profilesAt = Date.now();
  try { applyProfile(await apiJson<User>('/me')); } catch { /* offline / older server */ }
  if (!first) window.dispatchEvent(new CustomEvent('monolith:people-stale'));
}

function currentPageId(): ID | null {
  const r = getStore().route;
  return r.name === 'page' ? r.id : null;
}
function sendPresence(pageId: ID | null) {
  if (ws?.readyState === 1) ws.send(JSON.stringify({ t: 'presence', pageId }));
}
// broadcast which page I'm viewing
useStore.subscribe((s, prev) => { if (s.route !== prev.route) sendPresence(currentPageId()); });

// ── Spaces API helpers used by the UI ───────────────────────────────────────
/** Create a cloud space: server first (it assigns the invite code), then the local copy. */
export async function createCloudSpace(rec: SpaceRecord): Promise<SpaceRecord> {
  const saved = await apiJson<SpaceRecord>('/spaces', { method: 'POST', body: JSON.stringify({ record: rec }) });
  await bridge.db.applyRemote([saved as AnyRecord]);
  setS({ roles: { ...useSyncStore.getState().roles, [saved.id]: 'owner' } });
  return saved;
}

export async function joinSpace(inviteCode: string, message?: string) {
  const r = await apiJson<{ status: 'pending' | 'joined'; spaceId: ID }>('/spaces/join', {
    method: 'POST', body: JSON.stringify({ inviteCode: inviteCode.trim().toUpperCase(), message }),
  });
  if (r.status === 'joined') { await refreshSpaces(); await pullSpace(r.spaceId); }
  return r;
}

/** Upload every record of a local space as a new cloud space (convert local → cloud). */
export async function convertToCloud(space: SpaceRecord) {
  const saved = await createCloudSpace({ ...space, storage: 'cloud' });
  const recs = [...getStore().records.values()].filter((r) => r.spaceId === space.id && r.id !== space.id);
  const { mutateMany } = await import('@/store');
  // Local Yjs history can't be shared (another member would seed the same bodies independently): write the
  // final snapshots, then drop the local Y state so every device seeds the same deterministic doc from `content`.
  await flushAllDocs();
  for (const r of recs) if (r.type === 'page') await bridge.docs.remove(r.id).catch(() => {});
  resetAllDocs();
  // re-write every record so it lands in the outbox now that the space is cloud
  for (let i = 0; i < recs.length; i += BATCH) {
    await mutateMany(recs.slice(i, i + BATCH).map((r) => ({ type: r.type, id: r.id, spaceId: r.spaceId, patch: r })));
  }
  void forceSync();
  return saved;
}
