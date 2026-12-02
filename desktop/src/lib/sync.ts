// JS sync engine (shell agent). See CONTRACT.md §Sync and protocol.ts.
// pull → applyRemote → push outbox (≤200/batch) → ack/fail; realtime over WebSocket;
// exponential backoff with jitter; asset upload after push, lazy download of missing bytes.
import { create } from 'zustand';
import type {
  AiSession, AnyRecord, Change, ClientWsMsg, DeviceActivity, ID, MutationResult, OutboxEntry, Role, ServerWsMsg, SpaceRecord, WorkspaceInvite, WorkspaceRecord, WorkspaceRole,
} from '@monolith/shared';
import { fetchAiLastActive, setAiLastActive, upsertAiSessions, useAiStore } from '@/store/ai';
import { pushNotification, loadNotifications } from '@/store/notifications';
import { setActivities, startActivityReporter } from '@/store/devices';
import { bridge } from '@/lib/bridge';
import { apiJson, authedFetch, getAccessToken } from '@/lib/api';
import { getState as getStore, selectActiveWorkspaceId, useStore } from '@/store';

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
    (e as CustomEvent<{ waitUntil?: (p: Promise<unknown>) => void }>).detail?.waitUntil?.(kick(true));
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

/** Run a full cycle now (Settings → "Sync now"). */
export function forceSync() {
  attempt = 0;
  return kick();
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
        await pullAll();
      }
      await flush();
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
    const fresh = res.workspaces.filter((w) => !known.has(w.id));
    setS({ wsRoles: res.roles });
    if (res.workspaces.length) await bridge.db.applyRemote(res.workspaces);
    for (const w of fresh) await pullSpace(`ws:${w.id}`).catch(() => {});
    // workspaces I lost access to: tombstone locally
    const ids = new Set(res.workspaces.map((w) => w.id));
    const gone = [...known.values()].filter((r) => r.type === 'workspace' && !r.deleted && !ids.has(r.id));
    if (gone.length) await bridge.db.applyRemote(gone.map((g) => ({ ...g, deleted: true })));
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
  const known = getStore().records;
  const fresh = res.spaces.filter((sp) => !known.has(sp.id));
  if (res.spaces.length) await bridge.db.applyRemote(res.spaces);
  // newly joined spaces: full pull for that space
  for (const sp of fresh) await pullSpace(sp.id);
}

async function pullSpace(spaceId: ID) {
  let since = 0;
  for (;;) {
    const r = await apiJson<{ changes: Change[]; cursor: number; more: boolean }>(`/sync/pull?since=${since}&spaceId=${encodeURIComponent(spaceId)}&limit=1000`);
    if (r.changes.length) await bridge.db.applyRemote(r.changes.map((c) => c.record));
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
      const r = await apiJson<{ changes: Change[]; cursor: number; more: boolean }>(`/sync/pull?since=${cursor}&limit=1000`);
      if (r.changes.length) await bridge.db.applyRemote(r.changes.map((c) => c.record));
      if (first) { received += r.changes.length; setS({ initialPull: { received } }); }
      if (r.cursor > cursor) { cursor = r.cursor; await bridge.kv.set('sync.cursor', cursor); }
      if (!r.more || !r.changes.length) break;
    }
  } finally { if (first) setS({ initialPull: null }); }
}

async function applyChanges(changes: Change[], cursor: number) {
  if (changes.length) await bridge.db.applyRemote(changes.map((c) => c.record));
  const cur = (await bridge.kv.get<number>('sync.cursor')) ?? 0;
  if (cursor > cur) await bridge.kv.set('sync.cursor', cursor);
  setS({ lastSyncAt: Date.now() });
}

// ── Push ────────────────────────────────────────────────────────────────────
async function flush() {
  for (let guard = 0; guard < 50; guard++) {
    const batch = await bridge.outbox.peek(BATCH);
    if (!batch.length) return;
    const res = await authedFetch('/sync/push', {
      method: 'POST',
      body: JSON.stringify({ mutations: batch.map(({ attempts: _a, queuedAt: _q, ...m }) => m) }),
    });
    if (!res.ok) throw Object.assign(new Error(`push failed (${res.status})`), { status: res.status });
    const { results, cursor } = (await res.json()) as { results: MutationResult[]; cursor: number };
    const byMid = new Map(batch.map((b) => [b.mid, b]));
    const ok: ID[] = [];
    const failed: ID[] = [];
    for (const r of results) {
      const entry = byMid.get(r.mid);
      if (r.ok) ok.push(r.mid);
      // permanent rejections are dropped after enough attempts so one bad mutation can't wedge the queue
      else if (entry && entry.attempts + 1 >= MAX_ATTEMPTS) ok.push(r.mid);
      else failed.push(r.mid);
    }
    if (ok.length) await bridge.outbox.ack(ok);
    if (failed.length) await bridge.outbox.fail(failed);
    await uploadAssets(batch.filter((b) => b.type === 'asset' && ok.includes(b.mid)));
    await refreshPending();
    // pull merged state (server may have merged concurrent edits)
    if (cursor) await pullAll();
    if (failed.length && !ok.length) throw new Error('Some changes were rejected by the server');
  }
}

async function uploadAssets(entries: OutboxEntry[]) {
  const seen = new Set<ID>();
  for (const e of entries) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    const rec = getStore().records.get(e.id);
    if (!rec || rec.type !== 'asset') continue;
    const uploaded = (await bridge.kv.get<ID[]>('sync.uploadedAssets')) ?? [];
    if (uploaded.includes(rec.id)) continue;
    const bytes = await bridge.assets.read(rec.id);
    if (!bytes) continue;
    const res = await authedFetch(`/assets/${rec.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': rec.mime, 'X-Space-Id': rec.spaceId, 'X-Asset-Name': encodeURIComponent(rec.name) },
      body: bytes as BodyInit,
    });
    if (res.ok) await bridge.kv.set('sync.uploadedAssets', [...uploaded, rec.id].slice(-5000));
  }
}

let downloading = false;
async function downloadMissingAssets() {
  if (downloading) return;
  downloading = true;
  try {
    const ids = await bridge.assets.missing();
    for (const id of ids) {
      const res = await authedFetch(`/assets/${id}`);
      if (!res.ok) continue;
      await bridge.assets.putBytes(id, new Uint8Array(await res.arrayBuffer()));
      window.dispatchEvent(new CustomEvent('mock-asset', { detail: id }));
    }
  } catch { /* retried next cycle */ } finally { downloading = false; }
}

// ── WebSocket ───────────────────────────────────────────────────────────────
function closeWs() {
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
    if (ev.code === 4401) { // this device was signed out from another device
      closeWs();
      void import('@/lib/api').then((m) => m.logout());
      void import('@/ui/Toast').then((m) => m.toast('This device was signed out from another device'));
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
      const name = msg.spaceName ?? (getStore().records.get(msg.spaceId) as SpaceRecord | WorkspaceRecord | undefined)?.name ?? (msg.scope === 'workspace' ? 'a workspace' : 'a space');
      const text = {
        joined: `Someone joined ${name}`, removed: `Membership changed in ${name}`, requested: `New request to join ${name}`,
        approved: `You were approved to join ${name}`, roleChanged: `Your role changed in ${name}`,
      }[msg.event];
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
    case 'pong': break;
  }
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
  // re-write every record so it lands in the outbox now that the space is cloud
  for (let i = 0; i < recs.length; i += BATCH) {
    await mutateMany(recs.slice(i, i + BATCH).map((r) => ({ type: r.type, id: r.id, spaceId: r.spaceId, patch: r })));
  }
  void forceSync();
  return saved;
}
