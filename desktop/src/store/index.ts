// Central client store. All components read records from here and write via `mutate`.
// The store mirrors the bridge DB in memory and listens to db://changes.
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type {
  AnyRecord, HomeConfig, ID, Mutation, PageRecord, SettingsRecord, Session, SpaceRecord, WorkspaceRecord,
} from '@monolith/shared';
import { applyOrder } from '@/ui/reorder';
import { defaultHome, defaultSettings, keyBetween, mergeBaseFor, newId, newPage } from '@monolith/shared';
import { bridge, isWeb } from '@/lib/bridge';
import { CAN } from '@/lib/platform';

// ── Routing (in-app history with back/forward like the reference titlebar) ──
export type Route =
  | { name: 'home' }
  | { name: 'page'; id: ID }
  | { name: 'inbox' }
  | { name: 'settings'; tab?: string }
  | { name: 'space'; id: ID; tab?: 'overview' | 'members' | 'requests' | 'settings' }
  | { name: 'workspace'; id: ID; tab?: WorkspaceTab }
  /** GitHub viewer; `path` is a github.com path ("owner/repo/pull/12/files"), '' = dashboard. */
  | { name: 'github'; path?: string }
  /** Discord panel (desktop): the native Discord webview; the sidebar switches into Discord mode. */
  | { name: 'discord' }
  | { name: 'gowild' }
  /** Roblox analytics; `insight` opens and scrolls to one insight. */
  | { name: 'roblox'; insight?: string };

export type WorkspaceTab = 'overview' | 'members' | 'requests' | 'invites' | 'spaces' | 'features' | 'settings';

interface State {
  ready: boolean;
  session: Session | null;
  clientId: ID;
  records: Map<ID, AnyRecord>;
  /** bumps on every change so selectors can cheaply detect updates */
  version: number;
  route: Route;
  back: Route[];
  forward: Route[];
  ui: UiState;
}

export interface UiState {
  sidebarOpen: boolean;
  searchOpen: boolean;
  settingsOpen: boolean;
  /** shell extensions */
  settingsTab: string;
  sidebarWidth: number;
  createSpaceOpen: boolean;
  joinSpaceOpen: boolean;
  homeEditing: boolean;
  /** palette mode: 'all' (Ctrl+Space) or 'pages' (Ctrl+P quick open) */
  paletteMode: 'all' | 'pages';
  focusMode: boolean;
  createWorkspaceOpen: boolean;
  joinWorkspaceOpen: boolean;
  browseSpacesOpen: boolean;
  /** Phone layout: the sidebar is a drawer over the page. Never persisted (sidebarOpen is the desktop choice). */
  drawerOpen: boolean;
}

function readPref<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v == null ? fallback : (JSON.parse(v) as T); } catch { return fallback; }
}

export const useStore = create<State>(() => ({
  ready: false,
  session: null,
  clientId: '',
  records: new Map(),
  version: 0,
  route: { name: 'home' },
  back: [],
  forward: [],
  ui: {
    sidebarOpen: readPref('mono.sidebarOpen', !isWeb || !matchMedia('(max-width: 760px)').matches), searchOpen: false, settingsOpen: false, settingsTab: 'account', sidebarWidth: readPref('mono.sidebarWidth', 264),
    createSpaceOpen: false, joinSpaceOpen: false, homeEditing: false, paletteMode: 'all', focusMode: false,
    createWorkspaceOpen: false, joinWorkspaceOpen: false, browseSpacesOpen: false, drawerOpen: false,
  },
}));

const set = useStore.setState;
const get = useStore.getState;

function ingest(recs: AnyRecord[]) {
  if (!recs.length) return;
  const prev = get().records;
  const m = new Map(prev);
  for (const r of recs) m.set(r.id, r);
  // derive the child index incrementally (a full rebuild re-sorts every page on each keystroke-save)
  const prevIdx = childIndexCache.get(prev);
  if (prevIdx) childIndexCache.set(m, patchChildIndex(prevIdx, prev, recs));
  set({ records: m, version: get().version + 1 });
}

/** Called once on boot (after intro starts). */
export async function initStore() {
  const session = await bridge.kv.get<Session>('session');
  let clientId = await bridge.kv.get<string>('clientId');
  if (!clientId) { clientId = newId(); await bridge.kv.set('clientId', clientId); }
  const recs = await bridge.db.query({ includeDeleted: false });
  set({ clientId, session, records: new Map(recs.map((r) => [r.id, r])), ready: true, version: 1 });
  if (isWeb) initWebNavigation();
  bridge.db.onChange((e) => {
    if (e.source === 'restore') void reloadAll();
    else ingest(e.records);
  });
  if (session) await ensureSettings();
}

/** Re-read every record from the bridge (after a backup restore / import). */
export async function reloadAll() {
  const recs = await bridge.db.query({ includeDeleted: false });
  set({ records: new Map(recs.map((r) => [r.id, r])), version: get().version + 1 });
}

export async function setSession(session: Session | null) {
  const previous = get().session;
  const changed = isWeb && (previous?.user.id !== session?.user.id || previous?.mode !== session?.mode || previous?.serverUrl !== session?.serverUrl);
  await bridge.kv.set('session', session);
  if (changed) {
    let clientId = await bridge.kv.get<string>('clientId');
    if (!clientId) { clientId = newId(); await bridge.kv.set('clientId', clientId); }
    const records = await bridge.db.query({ includeDeleted: false });
    set({ clientId, records: new Map(records.map((r) => [r.id, r])), version: get().version + 1 });
    await bridge.search.reindex();
  }
  set({ session });
  if (session) await ensureSettings();
}

async function ensureSettings() {
  const s = get().session!;
  const id = `settings:${s.user.id}`;
  if (!get().records.get(id)) {
    const rec = defaultSettings(s.user.id);
    await mutateMany([{ type: 'settings', id, spaceId: rec.spaceId, patch: rec }]);
  }
}

// ── Mutations ───────────────────────────────────────────────────────────────
export interface PatchInput { type: AnyRecord["type"]; id: ID; spaceId: string; patch: object }

/** Demo sandbox (onboarding tour, `@/onboarding`). While on, `bridge.db.mutate` is the sandbox firewall:
 * demo writes stay in memory, real writes (user data, seeding, sync) still persist and survive the restore. */
let demoMode = false;
export const isDemoMode = () => demoMode;
export function setDemoMode(on: boolean) { demoMode = on; }

export async function mutateMany(items: PatchInput[], source: 'local' | 'mcp' = 'local'): Promise<AnyRecord[]> {
  // Page bodies are Yjs documents: a new body for an existing page (not a full-record write) is applied to the
  // page's Y.Doc as a merge against the content the caller started from, never written over live typing.
  // The doc then refreshes `content` itself (with `yjs: true`, which passes straight through here).
  const bodies: Promise<void>[] = [];
  const rest: PatchInput[] = [];
  for (const i of items) {
    const p = i.patch as Record<string, unknown>;
    const cur = i.type === 'page' ? get().records.get(i.id) : undefined;
    if (cur?.type === 'page' && 'content' in p && p.yjs !== true && !('createdAt' in p)) {
      const { content, ...others } = p;
      const base = cur.content;
      bodies.push(import('@/lib/collab').then((c) => c.applyPageContent(i.id, content, base)));
      if (Object.keys(others).length) rest.push({ ...i, patch: others });
    } else rest.push(i);
  }
  if (bodies.length) {
    const [, out] = await Promise.all([Promise.all(bodies), rest.length ? writeMany(rest, source) : Promise.resolve([] as AnyRecord[])]);
    const byId = new Map(out.map((r) => [r.id, r]));
    for (const i of items) if (!byId.has(i.id)) { const r = get().records.get(i.id); if (r) byId.set(i.id, r); }
    return [...byId.values()];
  }
  return writeMany(rest, source);
}

/** Workspace feature pre-check (registered by `@/lib/features`): rejects writes the server would refuse. */
type WriteGuard = (items: PatchInput[]) => Error | null;
let writeGuard: WriteGuard | null = null;
export function setWriteGuard(g: WriteGuard) { writeGuard = g; }

function writeMany(items: PatchInput[], source: 'local' | 'mcp'): Promise<AnyRecord[]> {
  const refused = writeGuard?.(items);
  if (refused) return Promise.reject(refused);
  const { clientId, session } = get();
  const ts = Date.now();
  const by = session?.user.id ?? 'local';
  const muts: Mutation[] = items.map((i) => {
    // structured fields (row props, database schema, settings maps) carry the value we started from, so the
    // server merges only our change into what other people/devices wrote meanwhile (see shared merge.ts)
    const base = mergeBaseFor(i.type, get().records.get(i.id) as Record<string, unknown> | undefined, i.patch as Record<string, unknown>);
    return {
      mid: newId(), type: i.type, id: i.id, spaceId: i.spaceId, ts, clientId,
      patch: { ...i.patch, updatedBy: by, updatedAt: ts } as Mutation['patch'],
      ...(base ? { base } : {}),
    };
  });
  // optimistic: apply to memory immediately for zero-latency UI
  const optimistic: AnyRecord[] = [];
  for (const m of muts) {
    const prev = get().records.get(m.id);
    optimistic.push({ ...(prev ?? {}), ...m.patch, id: m.id, type: m.type, spaceId: m.spaceId } as AnyRecord);
  }
  ingest(optimistic);
  return bridge.db.mutate(muts, source);
}

export function mutate(type: AnyRecord['type'], id: ID, spaceId: string, patch: object) {
  return mutateMany([{ type, id, spaceId, patch }]);
}

/** Page patch. A `content` patch is merged into the page's Y.Doc (see mutateMany). */
export function updatePage(page: PageRecord, patch: Partial<PageRecord>): Promise<AnyRecord[]> {
  return mutate('page', page.id, page.spaceId, patch as Record<string, unknown>);
}

export function updateSpace(space: SpaceRecord, patch: Partial<SpaceRecord>) {
  return mutate('space', space.id, space.spaceId, patch as Record<string, unknown>);
}

export function updateSettings(patch: Partial<SettingsRecord>) {
  const s = selectSettings(get());
  if (!s) return;
  return mutate('settings', s.id, s.spaceId, patch as Record<string, unknown>);
}

export async function createPage(init: Partial<PageRecord> & { spaceId: string }): Promise<PageRecord> {
  const uid = get().session?.user.id ?? 'local';
  const siblings = selectChildren(get(), init.spaceId, init.parentId ?? null);
  const last = siblings[siblings.length - 1]?.sortKey ?? null;
  const page = newPage({ sortKey: keyBetween(last, null), ...init, userId: uid });
  await mutate('page', page.id, page.spaceId, page as unknown as Record<string, unknown>);
  return page;
}

export function softDelete(rec: AnyRecord) {
  return mutate(rec.type, rec.id, rec.spaceId, { deleted: true });
}

// ── Navigation ──────────────────────────────────────────────────────────────
export function navigate(route: Route) {
  const { route: cur, back } = get();
  if (!CAN.discord && route.name === 'discord') return;
  if (JSON.stringify(cur) === JSON.stringify(route)) return;
  if (isWeb && !demoMode) window.history.pushState({ monolith: webHistoryIndex + 1 }, '', webRouteUrl(route));
  if (isWeb && !demoMode) webHistoryIndex++;
  set({ route, back: [...back, cur].slice(-100), forward: [] });
  if (isWeb && matchMedia('(max-width: 760px)').matches && get().ui.sidebarOpen) setUi({ sidebarOpen: false });
  if (route.name === 'page') touchRecent(route.id);
}
export function goBack() {
  const { back, route, forward } = get();
  const prev = back[back.length - 1];
  if (!prev) return;
  if (isWeb && !demoMode) { window.history.back(); return; }
  set({ route: prev, back: back.slice(0, -1), forward: [route, ...forward] });
}
export function goForward() {
  const { back, route, forward } = get();
  const next = forward[0];
  if (!next) return;
  if (isWeb && !demoMode) { window.history.forward(); return; }
  set({ route: next, back: [...back, route], forward: forward.slice(1) });
}
function webRouteUrl(route: Route): string {
  const suffix = 'id' in route ? [route.id, 'tab' in route ? route.tab : undefined]
    : route.name === 'github' ? [route.path]
      : route.name === 'roblox' ? [route.insight]
        : route.name === 'settings' ? [route.tab] : [];
  return '#' + [route.name, ...suffix.filter((part): part is string => !!part)].map(encodeURIComponent).join('/');
}

function readWebRoute(): Route {
  try {
    const [name, value = '', tab] = location.hash.slice(1).split('/').map(decodeURIComponent);
    switch (name) {
      case 'page': if (value) return { name, id: value }; break;
      case 'space': if (value) return { name, id: value, tab: ['overview', 'members', 'requests', 'settings'].find((t) => t === tab) as Extract<Route, { name: 'space' }>['tab'] }; break;
      case 'workspace': if (value) return { name, id: value, tab: ['overview', 'members', 'requests', 'invites', 'spaces', 'features', 'settings'].find((t) => t === tab) as WorkspaceTab | undefined }; break;
      case 'inbox': case 'gowild': return { name };
      case 'github': return { name, path: value };
      case 'roblox': return { name, insight: value || undefined };
      case 'settings': return { name, tab: value || undefined };
    }
  } catch { /* Malformed address; show Home. */ }
  return { name: 'home' };
}

let webHistoryIndex = 0;
function initWebNavigation() {
  window.history.replaceState({ monolith: webHistoryIndex }, '');
  set({ route: readWebRoute() });
  window.addEventListener('popstate', (event) => {
    if (demoMode) return;
    const next = readWebRoute();
    const { route, back, forward } = get();
    const index = Number(event.state?.monolith ?? webHistoryIndex - 1);
    const delta = index - webHistoryIndex;
    webHistoryIndex = index;
    const prev = delta < 0 ? back.length + delta : -1;
    const after = delta > 0 && delta <= forward.length ? delta - 1 : -1;
    if (prev >= 0) set({ route: next, back: back.slice(0, prev), forward: [...back.slice(prev + 1), route, ...forward] });
    else if (after >= 0) set({ route: next, back: [...back, route, ...forward.slice(0, after)], forward: forward.slice(after + 1) });
    else if (webRouteUrl(route) !== webRouteUrl(next)) set({ route: next, back: [], forward: [] });
  });
}

export function setUi(patch: Partial<State['ui']>) {
  set({ ui: { ...get().ui, ...patch } });
  try {
    if ('sidebarOpen' in patch) localStorage.setItem('mono.sidebarOpen', JSON.stringify(patch.sidebarOpen));
    if ('sidebarWidth' in patch) localStorage.setItem('mono.sidebarWidth', JSON.stringify(patch.sidebarWidth));
  } catch { /* storage unavailable */ }
}

let recentTimer: ReturnType<typeof setTimeout> | null = null;
function touchRecent(id: ID) {
  if (recentTimer) clearTimeout(recentTimer);
  recentTimer = setTimeout(() => {
    const s = selectSettings(get());
    if (!s) return;
    const recent = [{ id, at: Date.now() }, ...s.recent.filter((r) => r.id !== id)].slice(0, 50);
    updateSettings({ recent });
  }, 600);
}

// ── Selectors (pure) ────────────────────────────────────────────────────────
export const selectSettings = (s: State) =>
  s.session ? (s.records.get(`settings:${s.session.user.id}`) as SettingsRecord | undefined) : undefined;

export const selectSpaces = (s: State) =>
  [...s.records.values()].filter((r): r is SpaceRecord => r.type === 'space' && !r.deleted).sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));

/** Parent → children index, rebuilt lazily once per records Map (records Map is replaced on every change). */
const EMPTY: PageRecord[] = [];
const childIndexCache = new WeakMap<Map<ID, AnyRecord>, Map<string, PageRecord[]>>();
export function childIndex(records: Map<ID, AnyRecord>): Map<string, PageRecord[]> {
  let idx = childIndexCache.get(records);
  if (idx) return idx;
  idx = new Map();
  for (const r of records.values()) {
    if (r.type !== 'page' || r.deleted || r.isTemplate) continue;
    const k = `${r.spaceId}/${r.parentId ?? ''}`;
    let arr = idx.get(k);
    if (!arr) idx.set(k, (arr = []));
    arr.push(r);
    if (r.parentId) {
      const k2 = `*/${r.parentId}`;
      let a2 = idx.get(k2);
      if (!a2) idx.set(k2, (a2 = []));
      a2.push(r);
    }
  }
  for (const arr of idx.values()) arr.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  childIndexCache.set(records, idx);
  return idx;
}

const indexKeys = (r: AnyRecord | undefined): string[] => {
  if (!r || r.type !== 'page' || r.deleted || r.isTemplate) return [];
  return r.parentId ? [`${r.spaceId}/${r.parentId}`, `*/${r.parentId}`] : [`${r.spaceId}/`];
};
/** Apply `changed` to an index built for `prevRecords`. Untouched buckets keep their array identity. */
function patchChildIndex(prevIdx: Map<string, PageRecord[]>, prevRecords: Map<ID, AnyRecord>, changed: AnyRecord[]): Map<string, PageRecord[]> {
  const idx = new Map(prevIdx);
  const copied = new Set<string>();
  const bucket = (k: string) => {
    let arr = idx.get(k);
    if (!copied.has(k)) { arr = arr ? arr.slice() : []; idx.set(k, arr); copied.add(k); }
    return arr!;
  };
  // last write wins when one batch touches the same id twice
  const latest = new Map<ID, AnyRecord>();
  for (const r of changed) latest.set(r.id, r);
  for (const [id, r] of latest) {
    const old = prevRecords.get(id);
    for (const k of indexKeys(old)) {
      const arr = bucket(k);
      const i = arr.findIndex((x) => x.id === id);
      if (i >= 0) arr.splice(i, 1);
    }
    if (r.type !== 'page') continue;
    for (const k of indexKeys(r)) {
      const arr = bucket(k);
      let lo = 0, hi = arr.length; // upper bound: after equal sortKeys (matches the stable full sort)
      while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid]!.sortKey > r.sortKey) hi = mid; else lo = mid + 1; }
      arr.splice(lo, 0, r);
    }
  }
  for (const k of copied) if (!idx.get(k)!.length) idx.delete(k);
  return idx;
}

export const selectChildren = (s: State, spaceId: string, parentId: ID | null): PageRecord[] =>
  childIndex(s.records).get(`${spaceId}/${parentId ?? ''}`) ?? EMPTY;

export const selectRows = (s: State, databaseId: ID): PageRecord[] =>
  childIndex(s.records).get(`*/${databaseId}`) ?? EMPTY;

// ── Hooks ───────────────────────────────────────────────────────────────────
export function useRecord<T extends AnyRecord = AnyRecord>(id: ID | null | undefined): T | undefined {
  return useStore((s) => (id ? (s.records.get(id) as T | undefined) : undefined));
}
export const usePage = (id: ID | null | undefined) => useRecord<PageRecord>(id);
export const useSettings = () => useStore(selectSettings);
export const useSession = () => useStore((s) => s.session);
export const useRoute = () => useStore((s) => s.route);
export const useSpaces = () => useStore(useShallow(selectSpaces));
export const useChildren = (spaceId: string, parentId: ID | null) => useStore(useShallow((s) => selectChildren(s, spaceId, parentId)));
export const useRows = (databaseId: ID) => useStore(useShallow((s) => selectRows(s, databaseId)));

// ── Shell extensions ────────────────────────────────────────────────────────
export const useUi = <T,>(sel: (ui: UiState) => T) => useStore((s) => sel(s.ui));
export function openSettings(tab?: string) { setUi({ settingsOpen: true, ...(tab ? { settingsTab: tab } : {}) }); }
export function toggleSidebar() { setUi({ sidebarOpen: !get().ui.sidebarOpen }); }
export const useSpace = (id: ID | null | undefined) => useRecord<SpaceRecord>(id);
/** Ancestors of a page (root first), not including the page itself. */
export function selectAncestors(s: State, id: ID): PageRecord[] {
  const out: PageRecord[] = [];
  let cur = s.records.get(id) as PageRecord | undefined;
  const seen = new Set<ID>();
  while (cur && cur.type === 'page' && cur.parentId && !seen.has(cur.parentId)) {
    seen.add(cur.parentId);
    const p = s.records.get(cur.parentId) as PageRecord | undefined;
    if (!p || p.type !== 'page') break;
    out.unshift(p);
    cur = p;
  }
  return out;
}
export const getState = get;

// ── Workspaces ──────────────────────────────────────────────────────────────
/** Workspaces in the user's order (`settings.workspaceOrder`, synced); ones it doesn't list follow, by name. */
export const selectWorkspaces = (s: State) => {
  const byName = [...s.records.values()].filter((r): r is WorkspaceRecord => r.type === 'workspace' && !r.deleted).sort((a, b) => a.name.localeCompare(b.name));
  return applyOrder(byName, selectSettings(s)?.workspaceOrder);
};
/** Save a new workspace order (ids of the visible workspaces, in order). */
export function setWorkspaceOrder(ids: ID[]) {
  const st = selectSettings(get());
  if (!st) return;
  // keep ids of workspaces not loaded right now (left, or not synced yet) after the visible ones
  const rest = (st.workspaceOrder ?? []).filter((id) => !ids.includes(id));
  const next = [...ids, ...rest];
  if ((st.workspaceOrder ?? []).join(',') === next.join(',')) return;
  return updateSettings({ workspaceOrder: next });
}
export const useWorkspaces = () => useStore(useShallow(selectWorkspaces));
export const selectActiveWorkspaceId = (s: State): ID | null => {
  const id = selectSettings(s)?.activeWorkspaceId ?? null;
  if (!id) return null;
  const w = s.records.get(id);
  return w && w.type === 'workspace' && !w.deleted ? id : null;
};
export const useActiveWorkspaceId = () => useStore(selectActiveWorkspaceId);
export const useActiveWorkspace = () => useStore((s) => { const id = selectActiveWorkspaceId(s); return id ? (s.records.get(id) as WorkspaceRecord) : undefined; });
/** Spaces shown for a workspace (null = Personal). The server only syncs spaces I can access. */
export const selectWorkspaceSpaces = (s: State, wsId: ID | null) => selectSpaces(s).filter((sp) => (sp.workspaceId ?? null) === wsId);
export const useWorkspaceSpaces = (wsId: ID | null) => useStore(useShallow((s) => selectWorkspaceSpaces(s, wsId)));

/** The shared default home (includes the AI activity widget). Kept as an alias for existing callers. */
export const defaultHomeWithAi = (): HomeConfig => defaultHome();

/** The home config for the active context (workspace override → workspace default → personal/default). */
let cachedDefault: HomeConfig | null = null;
const stableDefault = () => (cachedDefault ??= defaultHomeWithAi());
export function selectHome(s: State): HomeConfig {
  const st = selectSettings(s);
  const ws = selectActiveWorkspaceId(s);
  if (!ws) return st?.home ?? stableDefault();
  const w = s.records.get(ws) as WorkspaceRecord;
  return st?.workspaceHomes?.[ws] ?? w.defaultHome ?? stableDefault();
}
export const useHome = () => useStore(selectHome);
export function setHomeConfig(patch: Partial<HomeConfig>) {
  const s = get();
  const st = selectSettings(s);
  if (!st) return;
  const cur = selectHome(s);
  const ws = selectActiveWorkspaceId(s);
  if (!ws) return updateSettings({ home: { ...cur, ...patch } });
  return updateSettings({ workspaceHomes: { ...(st.workspaceHomes ?? {}), [ws]: { ...cur, ...patch } } });
}

/** Switch the sidebar/home context. Navigates home unless `silent`. */
export function switchWorkspace(id: ID | null, opts: { silent?: boolean } = {}) {
  const st = selectSettings(get());
  if (!st) return;
  if ((st.activeWorkspaceId ?? null) !== id) void updateSettings({ activeWorkspaceId: id });
  if (!opts.silent) navigate({ name: 'home' });
}
