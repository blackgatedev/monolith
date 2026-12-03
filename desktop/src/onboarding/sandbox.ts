// Demo sandbox for the onboarding tour.
//
// enterSandbox() snapshots every client store, flips the store's demo flag and installs a firewall in
// front of the bridge, the network and the background services:
//   - bridge.db.mutate                → demo writes (demo-* ids/spaces, settings) apply in memory only;
//                                       REAL writes (seeding, user data) still persist and are kept on exit
//   - bridge.db.applyRemote           → applied to the in-memory store only
//   - bridge.db.query / get           → answered from memory (no full-table reads over IPC)
//   - bridge.notify.show / focusState → suppressed / answered locally
//   - bridge.outbox.*                 → empty / no-op (nothing is ever flushed)
//   - bridge.kv.set / secrets         → in-memory overlay / no-op
//   - bridge.notify.show              → suppressed (the tour shows in-app toasts only)
//   - bridge.search.query, db.search  → answered from memory (so demo records are searchable)
//   - sync engine + local MCP host    → stopped, restarted on exit
//   - window.fetch                    → non-GET requests rejected; demo member lookups answered locally
// exitSandbox() restores the snapshot (records Map, route, history, ui, session, AI sessions,
// notifications, devices, sync status, tree state, localStorage) and removes every patch. Records that
// changed in the real DB during the tour (db://changes from native) are merged over the snapshot, so a
// restore never discards a real write.
import type { AnyRecord, ID, Mutation, PageRecord, SearchHit } from '@monolith/shared';
import { fold, matchText, words } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { devicesApi, workspacesApi } from '@/lib/api';
import { getState, setDemoMode, useStore } from '@/store';
import { useAiStore } from '@/store/ai';
import { useNotifications } from '@/store/notifications';
import { useDevices } from '@/store/devices';

type AnyFn = (...a: never[]) => unknown;
type Obj = Record<string, unknown>;

interface Snapshot {
  store: Pick<ReturnType<typeof getState>, 'session' | 'records' | 'version' | 'route' | 'back' | 'forward' | 'ui'>;
  ai: ReturnType<typeof useAiStore.getState>;
  notifications: ReturnType<typeof useNotifications.getState>;
  devices: ReturnType<typeof useDevices.getState>;
  sync: Obj | null;
  tree: Obj | null;
  syncWasRunning: boolean;
}

let snap: Snapshot | null = null;
/** Real (native) record changes seen while sandboxed; merged over the snapshot on exit. */
const realChanges = new Map<ID, AnyRecord>();
let realRestore = false;
let unsubReal: (() => void) | null = null;
let lsSnap: Map<string, string> | null = null;
const patches: { obj: Obj; key: string; orig: unknown }[] = [];
const kvOverlay = new Map<string, unknown>();
let origFetch: typeof fetch | null = null;
let lastNavAt = 0;
let unsubNav: (() => void) | null = null;
let syncMod: typeof import('@/lib/sync') | null = null;
let mcpMod: typeof import('@/lib/mcp-host') | null = null;
let treeMod: typeof import('@/app/treeState') | null = null;
/** Attempts that hit the firewall (informational; the store guard should keep these at zero). */
export const firewallHits: Record<string, number> = {};

export const inSandbox = () => snap !== null;

/** The real desktop-popup function, kept so the tour can show ONE genuine Monolith popup for its own demo
 *  notice. Everything else stays blocked. The notice carries no target (demo pages vanish after the tour). */
let realNotifyShow: ((n: import('@monolith/shared').DesktopNotice, o: { respectFocus: boolean }) => Promise<{ shown: boolean; reason?: string }>) | null = null;
export async function showTourDesktopNotice(n: Omit<import('@monolith/shared').DesktopNotice, 'id' | 'target'>): Promise<boolean> {
  if (!realNotifyShow || bridge.kind !== 'tauri') return false;
  try {
    // respectFocus:false — the user is watching the app, so show the real popup even though Monolith is focused.
    const r = await realNotifyShow({ ...n, id: `tour-demo-${Date.now()}`, target: null }, { respectFocus: false });
    return r.shown;
  } catch { return false; }
}

/** Demo people, answered for `/spaces/demo-…/members` lookups (cloud sessions). */
let demoMembers: { userId: ID; name: string; username: string }[] = [];
/** The tour maps the real Create-workspace modal's record onto its demo workspace. */
let createWorkspaceHook: ((rec: AnyRecord) => AnyRecord) | null = null;
export function setCreateWorkspaceHook(fn: ((rec: AnyRecord) => AnyRecord) | null) { createWorkspaceHook = fn; }
export function setDemoMembers(list: { userId: ID; name: string; username: string }[]) { demoMembers = list; }

function patch(obj: unknown, key: string, fn: unknown) {
  const o = obj as Obj;
  patches.push({ obj: o, key, orig: o[key] });
  try { o[key] = fn; } catch { Object.defineProperty(o, key, { value: fn, configurable: true, writable: true }); }
}
const hit = (k: string) => { firewallHits[k] = (firewallHits[k] ?? 0) + 1; };

/** Merge records into the in-memory store (no persistence, no events). */
export function ingestMemory(recs: AnyRecord[]) {
  if (!recs.length) return;
  const m = new Map(getState().records);
  for (const r of recs) m.set(r.id, r);
  useStore.setState({ records: m, version: getState().version + 1 });
}
/** Remove records from the in-memory store. */
export function dropMemory(ids: ID[]) {
  const m = new Map(getState().records);
  let changed = false;
  for (const id of ids) changed = m.delete(id) || changed;
  if (changed) useStore.setState({ records: m, version: getState().version + 1 });
}

// ── In-memory search (typo tolerant) ───────────────────────────────────────
function plain(node: unknown, out: string[] = []): string[] {
  if (!node || typeof node !== 'object') return out;
  const n = node as { text?: string; content?: unknown[] };
  if (typeof n.text === 'string') out.push(n.text);
  if (Array.isArray(n.content)) for (const c of n.content) plain(c, out);
  return out;
}
function memorySearch(text: string, limit = 50): SearchHit[] {
  const terms = words(fold(text)).map((w) => w.w);
  if (!terms.length) return [];
  const recs = getState().records;
  const hits: SearchHit[] = [];
  for (const r of recs.values()) {
    if (r.deleted || r.type !== 'page' || r.isTemplate) continue;
    const title = r.title || 'Untitled';
    const tm = matchText(title, terms);
    const body = tm ? null : matchText(plain(r.content).join(' ').slice(0, 4000), terms, { fuzzy: false });
    if (!tm && !body) continue;
    const parent = r.parentId ? recs.get(r.parentId) : undefined;
    const kind: SearchHit['kind'] = r.kind === 'database' ? 'database' : parent?.type === 'page' && parent.kind === 'database' ? 'row' : 'page';
    hits.push({
      id: r.id, kind, title, spaceId: r.spaceId, parentId: r.parentId, score: (tm?.score ?? (body!.score - 30)) + (r.id.startsWith('demo-') ? 5 : 0),
      matches: [tm ? { field: 'title', text: title, ranges: tm.ranges } : { field: 'body', text: plain(r.content).join(' ').slice(0, 160), ranges: [] }],
      updatedAt: r.updatedAt, updatedBy: r.updatedBy,
    });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Writes the tour itself causes: demo records, demo spaces/workspace, and the settings record
 * (recent pages, active workspace, pins) that navigating the demo touches. Everything else is real. */
function isDemoWrite(m: Mutation): boolean {
  if (m.type === 'settings' || m.id.startsWith('demo-') || m.spaceId.startsWith('demo-')) return true;
  const ws = (m.patch as { workspaceId?: unknown }).workspaceId ?? (getState().records.get(m.id) as { workspaceId?: unknown } | undefined)?.workspaceId;
  return typeof ws === 'string' && ws.startsWith('demo-');
}

// ── Enter / exit ────────────────────────────────────────────────────────────
export async function enterSandbox(): Promise<void> {
  if (snap) return;
  [syncMod, mcpMod, treeMod] = await Promise.all([
    import('@/lib/sync').catch(() => null), import('@/lib/mcp-host').catch(() => null), import('@/app/treeState').catch(() => null),
  ]);
  // capture real DB changes (native events only: sandboxed writes never reach the bridge)
  realChanges.clear(); realRestore = false;
  unsubReal = bridge.db.onChange((e) => {
    if (e.source === 'restore') { realRestore = true; return; }
    for (const r of e.records) realChanges.set(r.id, r);
  });
  try { lsSnap = new Map(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k) ?? ''])); } catch { lsSnap = null; }
  const s = getState();
  const syncState = syncMod?.useSyncStore.getState() as Obj | undefined;
  snap = {
    store: { session: s.session, records: s.records, version: s.version, route: s.route, back: s.back, forward: s.forward, ui: s.ui },
    ai: { ...useAiStore.getState() },
    notifications: { ...useNotifications.getState() },
    devices: { ...useDevices.getState() },
    sync: syncState ? { ...syncState } : null,
    tree: treeMod ? { ...(treeMod.useTree.getState() as unknown as Obj) } : null,
    syncWasRunning: s.session?.mode === 'cloud',
  };
  setDemoMode(true);
  document.documentElement.dataset.demo = 'true';

  // background services off
  try { syncMod?.stopSync(); } catch { /* ignore */ }
  try { mcpMod?.stopMcpHost(); } catch { /* ignore */ }

  // bridge firewall
  const b = bridge as unknown as Record<string, Obj>;
  const realMutate = (b.db!.mutate as (m: Mutation[], src?: string) => Promise<AnyRecord[]>).bind(b.db);
  patch(b.db, 'mutate', async (muts: Mutation[], source?: string) => {
    const demo = muts.filter(isDemoWrite);
    const real = muts.filter((m) => !isDemoWrite(m));
    const out: AnyRecord[] = [];
    if (demo.length) {
      hit('db.mutate');
      for (const m of demo) out.push({ ...(getState().records.get(m.id) ?? {}), ...m.patch, id: m.id, type: m.type, spaceId: m.spaceId } as AnyRecord);
      ingestMemory(out);
    }
    if (real.length) {
      const saved = await realMutate(real, source);
      for (const r of saved) realChanges.set(r.id, r);
      out.push(...saved);
    }
    return out;
  });
  patch(b.db, 'applyRemote', async (recs: AnyRecord[]) => { hit('db.applyRemote'); ingestMemory(recs); });
  patch(b.db, 'get', async (id: ID) => getState().records.get(id) ?? null);
  patch(b.db, 'query', async (dq: { type?: string; spaceId?: string; ids?: ID[]; includeDeleted?: boolean }) => {
    const ids = dq.ids ? new Set(dq.ids) : null;
    return [...getState().records.values()].filter((r) => (dq.includeDeleted || !r.deleted) && (!dq.type || r.type === dq.type)
      && (!dq.spaceId || r.spaceId === dq.spaceId) && (!ids || ids.has(r.id)));
  });
  patch(b.db, 'search', async (text: string, limit?: number) => memorySearch(text, limit ?? 20).map((h) => ({
    id: h.id, title: h.title, snippet: h.matches[0]?.text ?? h.title, spaceId: h.spaceId,
  })));
  patch(b.search, 'query', async (req: { text: string; limit?: number }) => memorySearch(req.text, req.limit ?? 50));
  patch(b.search, 'reindex', async () => ({ records: 0, ms: 0 }));
  patch(b.outbox, 'peek', async () => { hit('outbox.peek'); return []; });
  patch(b.outbox, 'ack', async () => { hit('outbox.ack'); });
  patch(b.outbox, 'fail', async () => { hit('outbox.fail'); });
  patch(b.outbox, 'count', async () => 0);
  // Yjs bodies of demo pages are memory-only (lib/collab.ts never persists them); belt and braces here.
  const demoPage = (id: string) => id.startsWith('demo-') || (getState().records.get(id)?.spaceId ?? '').startsWith('demo-');
  for (const k of ['append', 'compact', 'markClean', 'remove']) {
    const orig = (b.docs![k] as (...a: unknown[]) => Promise<unknown>).bind(b.docs);
    patch(b.docs, k, async (pageId: string, ...rest: unknown[]) => (demoPage(pageId) ? (hit(`docs.${k}`), k === 'append' ? 0 : undefined) : orig(pageId, ...rest)));
  }
  const kvGet = (b.kv!.get as (k: string) => Promise<unknown>).bind(b.kv);
  patch(b.kv, 'get', async (k: string) => (kvOverlay.has(k) ? kvOverlay.get(k) : kvGet(k)));
  patch(b.kv, 'set', async (k: string, v: unknown) => { hit('kv.set'); kvOverlay.set(k, v); });
  patch(b.secrets, 'set', async () => { hit('secrets.set'); });
  patch(b.secrets, 'delete', async () => { hit('secrets.delete'); });
  realNotifyShow = (b.notify!.show as typeof realNotifyShow)?.bind(b.notify) ?? null;
  patch(b.notify, 'show', async () => { hit('notify.show'); return { shown: false, reason: 'disabled' }; });
  patch(b.notify, 'dismissAll', async () => {});
  patch(b.notify, 'focusState', async () => ({ focusAssist: 'unknown', fullscreen: false, presentation: false, appFocused: document.hasFocus() }));
  patch(b.assets, 'putBytes', async () => { hit('assets.putBytes'); });
  for (const k of ['install', 'uninstall', 'hooksSet']) patch(b.aiTools, k, async () => { hit(`aiTools.${k}`); throw new Error('Not available during the tour'); });
  for (const k of ['create', 'restore', 'importFile', 'delete']) patch(b.backup, k, async () => { hit(`backup.${k}`); throw new Error('Not available during the tour'); });
  patch(b.assets, 'put', async () => { hit('assets.put'); throw new Error('Not available during the tour'); });
  patch(b.mcp, 'setEnabled', async () => { hit('mcp.setEnabled'); throw new Error('Not available during the tour'); });

  // api objects the tour drives (workspace creation, members, devices)
  const now = Date.now();
  patch(workspacesApi, 'create', async (rec: AnyRecord) => (createWorkspaceHook ? createWorkspaceHook(rec) : rec));
  patch(workspacesApi, 'members', async (id: string) => demoMembers.map((m, i) => ({
    workspaceId: id, userId: m.userId, role: i === 0 ? 'owner' : 'member', joinedAt: now - (40 - i) * 86_400_000,
    user: { id: m.userId, name: m.name, username: m.username, avatarAssetId: null, email: `${m.username}@example.com` },
  })));
  patch(workspacesApi, 'requests', async () => []);
  patch(workspacesApi, 'spaces', async () => ({ spaces: [], memberOf: [] }));
  patch(workspacesApi, 'myInvites', async () => []);
  patch(devicesApi, 'list', async () => []);
  patch(devicesApi, 'activity', async () => []);

  // network firewall
  origFetch = window.fetch;
  const real = origFetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
    const sameOrigin = url.startsWith('/') || url.startsWith(location.origin);
    const m = url.match(/\/spaces\/(demo-[^/?]+)\/members/);
    if (m) {
      return new Response(JSON.stringify(demoMembers.map((p) => ({ spaceId: m[1], userId: p.userId, role: 'editor', joinedAt: now, user: { id: p.userId, username: p.username, name: p.name, avatarAssetId: null } }))), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (/\/(spaces|workspaces|ai\/page)\/demo-/.test(url)) return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (method !== 'GET' && method !== 'HEAD' && !sameOrigin) { hit('fetch.write'); throw new TypeError('Blocked by the tour sandbox'); }
    return real(input, init);
  }) as typeof fetch;

  // remember navigation times so exit can let the "recent pages" debounce drain inside the sandbox
  unsubNav = useStore.subscribe((a, p) => { if (a.route !== p.route) lastNavAt = Date.now(); });
}

/** Restore everything exactly as it was. Safe to call twice. */
export async function exitSandbox(): Promise<void> {
  if (!snap) return;
  const s = snap;
  // The store's recent-pages debounce (600 ms after a navigation) must fire while still sandboxed.
  const since = Date.now() - lastNavAt;
  if (since < 700) await new Promise((r) => setTimeout(r, 700 - since));
  unsubNav?.(); unsubNav = null;

  // merge real DB changes made during the tour over the snapshot, so the restore never discards them
  let records = s.store.records;
  if (realChanges.size) { records = new Map(records); for (const r of realChanges.values()) records.set(r.id, r); }
  useStore.setState({ ...s.store, records, version: Math.max(getState().version, s.store.version) + 1 });
  useAiStore.setState(s.ai, true);
  useNotifications.setState(s.notifications, true);
  useDevices.setState(s.devices, true);
  if (s.sync && syncMod) syncMod.useSyncStore.setState(s.sync as never, true);
  if (s.tree && treeMod) treeMod.useTree.setState(s.tree as never, true);

  for (const p of patches.splice(0).reverse()) {
    try { p.obj[p.key] = p.orig; } catch { Object.defineProperty(p.obj, p.key, { value: p.orig, configurable: true, writable: true }); }
  }
  if (origFetch) { window.fetch = origFetch; origFetch = null; }
  kvOverlay.clear();
  unsubReal?.(); unsubReal = null;
  realChanges.clear();
  // localStorage keys the tour touched (tree expansion, recent icons…) back to their pre-tour values
  if (lsSnap) {
    try {
      for (const k of Object.keys(localStorage)) if (!lsSnap.has(k) && k !== 'monolithTraceIpc') localStorage.removeItem(k);
      for (const [k, v] of lsSnap) if (localStorage.getItem(k) !== v) localStorage.setItem(k, v);
    } catch { /* storage unavailable */ }
    lsSnap = null;
  }
  setDemoMode(false);
  delete document.documentElement.dataset.demo;
  snap = null;

  if (realRestore) { realRestore = false; try { const { reloadAll } = await import('@/store'); await reloadAll(); } catch (e) { console.error(e); } }
  try { mcpMod?.startMcpHost(); } catch (e) { console.error(e); }
  if (s.syncWasRunning && getState().session?.mode === 'cloud') { try { syncMod?.startSync(); } catch (e) { console.error(e); } }
}

/** Snapshot of the user's real state, for verification (records serialized deterministically). */
export function realStateFingerprint(): string {
  const s = getState();
  const recs = [...s.records.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  return JSON.stringify({
    recs, route: s.route, back: s.back, forward: s.forward, ui: s.ui, session: s.session,
    ai: Object.keys(useAiStore.getState().sessions).sort(), notifications: useNotifications.getState().items.map((n) => n.id),
    devices: useDevices.getState().activities.map((a) => a.deviceId + a.at), offer: useDevices.getState().offer?.at ?? null,
  });
}

export type { PageRecord };
