// Local MCP host (shell agent): the Rust core runs the 127.0.0.1 HTTP endpoint and forwards
// tool calls here; we execute the shared tool implementations against the in-memory store.
// Every capability delegates to the same functions the UI uses, so MCP behaves like a user.
import type { AiSession, AnyRecord, AppNotification, ID, JoinRequest, Member, McpToolDef, PageRecord, RecordSource, Role, SpaceRecord, User, WorkspaceRecord } from '@monolith/shared';
import { endAiSession, inAiContext, isActive, loadLocalAiHistory, recordLocalAiSession, upsertAiSessions, useAiStore } from '@/store/ai';
import { agentLabelOf, localNotification, markRead, useNotifications } from '@/store/notifications';
import { bridge } from '@/lib/bridge';
import { getState, mutateMany, selectSpaces, softDelete } from '@/store';
import { applyPageContent } from '@/lib/collab';
import { featureAllowed, workspaceOfScope } from '@/lib/features';

/** Workspace feature "aiEdits" off: members' AI tools are read-only there (same check as the server's MCP). */
function aiEditGate(scope: string | null, wsId: ID | null = scope ? workspaceOfScope(scope) : null) {
  if (wsId && !featureAllowed('aiEdits', wsId)) throw new Error('feature_disabled: a workspace admin made AI tools read-only in this workspace');
}

type RunFn = (name: string, args: unknown, source: RecordSource) => Promise<unknown>;

// mcp-tools.ts is written by the editor agent; glob keeps the build green until it lands.
const mods = import.meta.glob('../../../packages/shared/src/mcp-tools.ts');
const googleMods = import.meta.glob('/src/integrations/google/index.{ts,tsx}');

type ToolsModule = { runMcpTool?: RunFn; MCP_TOOL_DEFS?: McpToolDef[] };
let toolsP: Promise<ToolsModule | null> | null = null;
function loadTools(): Promise<ToolsModule | null> {
  const load = Object.values(mods)[0];
  return (toolsP ??= load ? (load() as Promise<ToolsModule>).catch(() => null) : Promise.resolve(null));
}

/** Tool definitions exposed by this build (for Settings → MCP). */
export async function mcpToolDefs(): Promise<McpToolDef[]> {
  return (await loadTools())?.MCP_TOOL_DEFS ?? [];
}

const isCloud = () => getState().session?.mode === 'cloud';

// ── Activity toast (throttled) ──────────────────────────────────────────────
let pendingNames = new Set<string>();
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let lastToast = 0;
function noteActivity(records: AnyRecord[]) {
  const recs = getState().records;
  for (const r of records) {
    if (r.type === 'page') {
      const parent = r.parentId ? (recs.get(r.parentId) as PageRecord | undefined) : undefined;
      const target = parent?.kind === 'database' ? parent : r;
      pendingNames.add(target.title || 'Untitled');
    } else if (r.type === 'space') pendingNames.add(r.name);
    else if (r.type === 'settings') pendingNames.add('your settings');
  }
  if (toastTimer || !pendingNames.size) return;
  const wait = Math.max(600, 6000 - (Date.now() - lastToast));
  toastTimer = setTimeout(async () => {
    toastTimer = null;
    lastToast = Date.now();
    const names = [...pendingNames];
    pendingNames = new Set();
    const label = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names[0]} and ${names.length - 1} more`;
    const { toast } = await import('@/ui/Toast');
    toast(`An assistant updated ${label}`, { duration: 2600 });
  }, wait);
}

// ── RecordSource over the store ─────────────────────────────────────────────
async function api() { return import('@/lib/api'); }
async function sync() { return import('@/lib/sync'); }
async function ics() { return import('@/integrations/ics/sync'); }

export function storeSource(client: { name: string; version: string } | null = null): RecordSource {
  // Page bodies as this source returned them: the base of a later content write, merged 3-way into the
  // page's Y.Doc so an AI edit never overwrites what someone typed in between.
  const seen = new Map<ID, unknown>();
  const remember = <T extends AnyRecord | null>(r: T): T => { if (r && r.type === 'page') seen.set(r.id, r.content); return r; };
  const src: RecordSource = {
    get userId() { return getState().session?.user.id ?? 'local'; },
    async listSpaces(): Promise<SpaceRecord[]> { return selectSpaces(getState()); },
    async query(q) {
      const out: AnyRecord[] = [];
      for (const r of getState().records.values()) {
        if (r.deleted && !q.includeDeleted) continue;
        if (q.type && r.type !== q.type) continue;
        if (q.spaceId && r.spaceId !== q.spaceId) continue;
        if (q.parentId !== undefined && (r.type !== 'page' || r.parentId !== q.parentId)) continue;
        out.push(r);
      }
      if (q.includeDeleted) {
        // the in-memory store may not hold tombstones loaded before boot; ask the bridge too
        const extra = await bridge.db.query({ type: q.type, spaceId: q.spaceId, includeDeleted: true });
        const seen = new Set(out.map((r) => r.id));
        for (const r of extra) if (!seen.has(r.id) && r.deleted && (q.parentId === undefined || (r.type === 'page' && r.parentId === q.parentId))) out.push(r);
      }
      out.forEach(remember);
      return out;
    },
    async get(id) { return remember(getState().records.get(id) ?? (await bridge.db.get(id))); },
    async write(items) {
      const s = getState();
      const { roles, wsRoles } = (await sync()).useSyncStore.getState();
      for (const it of items) {
        aiEditGate(it.spaceId);
        const newSpaceWs = it.type === 'space' ? (it.patch as { workspaceId?: unknown }).workspaceId : null;
        if (typeof newSpaceWs === 'string' && newSpaceWs) aiEditGate(null, newSpaceWs);
        // Workspace record (settings, feature toggles): owners/admins only, as on the server.
        if (it.spaceId.startsWith('ws:')) {
          const r = wsRoles[it.spaceId.slice(3)];
          if (it.type !== 'workspace' || it.spaceId !== `ws:${it.id}` || (r !== 'owner' && r !== 'admin')) throw new Error('forbidden');
          continue;
        }
        if (it.spaceId.startsWith('user:')) { if (it.spaceId !== `user:${s.session?.user.id}`) throw new Error('forbidden'); continue; }
        const sp = s.records.get(it.spaceId) as SpaceRecord | undefined;
        const creatingSpace = it.type === 'space' && it.id === it.spaceId && !sp;
        if (!sp && !creatingSpace) throw new Error('forbidden');
        if (sp?.storage === 'cloud' && roles[sp.id] === 'viewer') throw new Error('forbidden');
        // The server only lets space admins edit the space record; an editor's local write would be
        // shown as done, then rejected and finally dropped from the outbox (silent divergence).
        if (sp?.storage === 'cloud' && it.type === 'space' && roles[sp.id] === 'editor') throw new Error('forbidden');
        if (sp?.deleted) throw new Error('forbidden');
      }
      const before = new Map(items.map((i) => [i.id, s.records.get(i.id)]));
      // Bodies of existing pages go through Yjs (merge with live typing); everything else is a field patch.
      const plain: typeof items = [];
      for (const it of items) {
        const cur = s.records.get(it.id);
        if (it.type === 'page' && 'content' in it.patch && cur?.type === 'page' && !it.patch.yjs) {
          const { content, ...rest } = it.patch as Record<string, unknown>;
          await applyPageContent(it.id, content, seen.has(it.id) ? seen.get(it.id) : cur.content);
          if (Object.keys(rest).length) plain.push({ ...it, patch: rest });
        } else plain.push(it);
      }
      const res = plain.length ? await mutateMany(plain.map((i) => ({ type: i.type, id: i.id, spaceId: i.spaceId, patch: i.patch })), 'mcp') : [];
      for (const it of items) if (!res.some((r) => r.id === it.id)) { const r = getState().records.get(it.id); if (r) res.push(r); }
      res.forEach(remember);
      noteActivity(res);
      notifyLocalAssignments(res, before, client);
      return res;
    },
    search(text, limit) { return bridge.db.search(text, limit); },

    // Same engine as drag-and-drop / "Move to": cloud→cloud keeps ids, local↔cloud copies + tombstones.
    pages: {
      async move(req) {
        const page = getState().records.get(req.rootId);
        if (!page || page.type !== 'page' || page.deleted) throw new Error('not_found');
        aiEditGate(page.spaceId);
        aiEditGate(req.toSpaceId);
        const [{ createAppMoveHost }, { movePageTree }] = await Promise.all([import('@/lib/moveHost'), import('@/lib/move')]);
        const res = await movePageTree(await createAppMoveHost(), page, req.toSpaceId, req.parentId, req.sortKey);
        noteActivity([getState().records.get(res.idMap[page.id] ?? page.id) ?? page]);
        return res;
      },
    },

    assets: {
      async upload(input) { aiEditGate(input.spaceId); return bridge.assets.put(input); },
    },

    profile: {
      async get(): Promise<User> {
        const s = getState().session;
        if (!s) throw new Error('not_signed_in');
        return s.user;
      },
      async update(patch) {
        await (await api()).updateProfile(patch); // cloud: PATCH /me; local: updates the local session
        pendingNames.add('your profile');
        noteActivity([]);
        return getState().session!.user;
      },
    },

    device: {
      backups: () => bridge.backup.list(),
      createBackup: () => bridge.backup.create('manual'),
      async restoreBackup(id) { return bridge.backup.restore(id); },
      async syncNow() { if (isCloud()) await (await sync()).forceSync(); },
      async googleSyncNow() {
        const load = Object.values(googleMods)[0];
        if (!load) throw new Error('Google Calendar integration is not available');
        const m = (await load()) as { syncGoogleNow?: () => Promise<unknown>; startGoogleSync?: () => unknown };
        if (m.syncGoogleNow) await m.syncGoogleNow();
        else await m.startGoogleSync?.();
      },
    },

    // Calendar URL subscriptions: fetched on this device (Rust ics_fetch), same engine as Settings.
    calendar: {
      async list() { return (await ics()).feedsOf(); },
      async subscribe(i) {
        const m = await ics();
        let mode = i.mode;
        let name = i.name;
        if (!mode || !name) {
          const pv = await m.preview(i.url);
          mode ??= pv.suggestedMode;
          name ??= pv.name;
        }
        const input = { url: i.url, name, mode, targetDatabaseId: i.databaseId ?? null, refreshMinutes: i.refreshMinutes };
        if (i.once) return { feed: null, result: await m.importOnce(input) };
        const r = await m.subscribe(input);
        pendingNames.add(name ?? 'a calendar');
        noteActivity([]);
        return { feed: r.feed, result: r.result ?? { feedId: r.feed.id, status: 'skipped', created: 0, updated: 0, removed: 0, restored: 0, total: 0, databaseId: r.feed.targetDatabaseId } };
      },
      async sync(feedId) {
        const m = await ics();
        return feedId ? [await m.syncNow(feedId)] : m.syncAllNow(true);
      },
      async remove(feedId, removeItems) { return (await ics()).unsubscribe(feedId, removeItems); },
    },

    // OneDrive / SharePoint: same guarded native commands and engine as the OneDrive browser.
    onedrive: {
      roots: () => bridge.onedrive.roots(),
      list: (path) => bridge.onedrive.list(path),
      async open(path, target) {
        const [m, st] = await Promise.all([import('@/integrations/onedrive/engine'), import('@/integrations/onedrive/state')]);
        const sep = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
        const parent = sep > 0 ? path.slice(0, sep) : path;
        const entry = (await bridge.onedrive.list(parent)).find((e) => !e.isDir && e.path.toLowerCase() === path.toLowerCase());
        if (!entry) throw new Error('No such file in OneDrive (pass a file path from list_onedrive).');
        const prev = st.useOneDrive.getState().target;
        st.useOneDrive.setState({ target: target.spaceId ? { spaceId: target.spaceId, parentId: target.parentId ?? null } : null });
        try {
          const page = await m.openEntry(entry, { navigate: false });
          if (!page) throw new Error('Couldn’t open that file');
          return { page: { id: page.id, title: page.title }, mode: page.external?.mode ?? 'import' };
        } finally { st.useOneDrive.setState({ target: prev }); }
      },
    },
  };

  src.presence = {
    client: () => client,
    async upsert(session) {
      const s = getState();
      const sp = session.spaceId ? s.records.get(session.spaceId) as SpaceRecord | undefined : undefined;
      // Same rules as the server: a page decides (its space's workspace); else the scope ('all' by default).
      const scope = session.spaceId ? 'workspace' : session.scope ?? 'all';
      const wsId = session.spaceId ? sp?.workspaceId ?? session.workspaceId ?? null : scope === 'workspace' ? session.workspaceId : null;
      const prev = useAiStore.getState().sessions[session.id];
      const next: AiSession = { ...session, scope, workspaceId: wsId, updatedAt: Date.now(), steps: (prev?.steps ?? 0) + (prev ? 1 : 0) };
      upsertAiSessions([next], { local: true });
      if (!next.spaceId) relayPageless(next);
      else (await sync()).relayAiPresence(next);
      if (!prev && sp?.storage === 'local') localAiNotice(next, 'ai.started');
      return next;
    },
    async end(id, outcome, summary) {
      const ended = endAiSession(id, outcome, summary);
      if (!ended) return null;
      if (!ended.spaceId) relayPageless(ended);
      else (await sync()).relayAiPresence(ended);
      const sp = ended.spaceId ? getState().records.get(ended.spaceId) as SpaceRecord | undefined : undefined;
      if (!sp || sp.storage === 'local') {
        // Hook-created background sessions (agent hooks, no page) end with every agent session: no popup.
        if (!(ended.externalId && !ended.pageId)) localAiNotice(ended, 'ai.finished');
        recordLocalAiSession(ended);
      }
      return ended;
    },
    async list(f) {
      const st = useAiStore.getState();
      const empty = !f.everyone && f.workspaceId === undefined && f.spaceId === undefined && f.pageId === undefined && f.userId === undefined;
      const me = getState().session?.user.id;
      const all = new Map<ID, AiSession>();
      for (const x of Object.values(st.sessions)) all.set(x.id, x);
      if (f.history) for (const x of st.localHistory) if (!all.has(x.id)) all.set(x.id, x);
      return [...all.values()].filter((x) =>
        (isActive(x) || (!!f.history && !!x.endedAt))
        && (!empty || x.userId === me)
        && (f.workspaceId === undefined || inAiContext(x, f.workspaceId, me))
        && (f.spaceId === undefined || x.spaceId === f.spaceId)
        && (f.pageId === undefined || x.pageId === f.pageId)
        && (f.userId === undefined || x.userId === f.userId))
        .sort((a, b) => Number(isActive(b)) - Number(isActive(a)) || b.startedAt - a.startedAt)
        .slice(0, f.limit ?? 100);
    },
    async lastActive(f) {
      return Object.values(useAiStore.getState().lastActive).filter((x) => f.workspaceId === undefined || inAiContext(x, f.workspaceId));
    },
  };

  src.notifications = {
    async list({ unreadOnly, limit = 50 }) {
      const st = useNotifications.getState();
      const items = st.items.filter((n) => !unreadOnly || !n.readAt).slice(0, limit);
      return { items, unread: st.unread };
    },
    async markRead(ids) { await markRead(ids); return useNotifications.getState().unread; },
    async send(n) {
      if (isCloud()) {
        try { return await (await api()).apiJson<AppNotification>('/notifications', { method: 'POST', body: JSON.stringify(n) }); } catch { /* fall through to local */ }
      }
      if (n.userId !== getState().session?.user.id) throw new Error('unavailable: notifying other people needs a cloud space');
      return localNotification({ kind: n.kind, title: n.title, body: n.body, icon: n.icon, actor: n.actor, target: n.target });
    },
  };

  if (isCloud()) {
    src.workspaces = {
      list: async () => (await api()).workspacesApi.list(),
      async create(record) {
        const w = await (await api()).workspacesApi.create(record);
        await bridge.db.applyRemote([w]);
        void (await sync()).forceSync();
        return w;
      },
      async delete(id) {
        await (await api()).workspacesApi.delete(id);
        const w = getState().records.get(id);
        if (w) await bridge.db.applyRemote([{ ...w, deleted: true } as AnyRecord]);
      },
      async transfer(id, userId) { await (await api()).workspacesApi.transfer(id, userId); void (await sync()).forceSync(); },
      async join(code, message) { const r = await (await api()).workspacesApi.join(code, message); void (await sync()).forceSync(); return r; },
      async leave(id) { await (await api()).workspacesApi.leave(id); void (await sync()).forceSync(); },
      members: async (id) => (await api()).workspacesApi.members(id),
      setRole: async (id, userId, role) => (await api()).workspacesApi.setRole(id, userId, role),
      async removeMember(id, userId) { await (await api()).workspacesApi.removeMember(id, userId); },
      requests: async (id) => (await api()).workspacesApi.requests(id),
      approve: async (id, userId, role) => (await api()).workspacesApi.approve(id, userId, role),
      async deny(id, userId) { await (await api()).workspacesApi.deny(id, userId); },
      invite: async (id, login, role) => (await api()).workspacesApi.invite(id, login, role),
      invites: async () => (await api()).workspacesApi.myInvites(),
      async respondInvite(inviteId, accept) { const r = await (await api()).workspacesApi.respondInvite(inviteId, accept); if (accept) void (await sync()).forceSync(); return { workspaceId: r.workspaceId }; },
      spaces: async (id) => (await api()).workspacesApi.spaces(id),
      async requestSpaceAccess(spaceId, message) { const r = await (await api()).workspacesApi.requestSpaceAccess(spaceId, message); if (r.status === 'joined') void (await sync()).forceSync(); return r; },
    };
    src.devices = {
      list: async () => (await api()).devicesApi.list(),
      activity: async () => (await api()).devicesApi.activity(),
    };
    src.spaces = {
      async create(record) { aiEditGate(null, record.workspaceId ?? null); return (await sync()).createCloudSpace(record); },
      async delete(spaceId) {
        await (await api()).apiJson(`/spaces/${spaceId}`, { method: 'DELETE' });
        const sp = getState().records.get(spaceId);
        if (sp) await softDelete(sp);
      },
      async join(code, message) { return (await sync()).joinSpace(code, message); },
      async leave(spaceId) {
        const me = getState().session!.user.id;
        await (await api()).apiJson(`/spaces/${spaceId}/members/${me}`, { method: 'DELETE' });
        void (await sync()).forceSync();
      },
      async members(spaceId) { return (await api()).apiJson<Member[]>(`/spaces/${spaceId}/members`); },
      async setRole(spaceId, userId, role: Role) {
        const m = await (await api()).apiJson<Member>(`/spaces/${spaceId}/members/${userId}`, { method: 'PATCH', body: JSON.stringify({ role }) });
        void refreshMembership(spaceId);
        return m;
      },
      async removeMember(spaceId, userId) {
        await (await api()).apiJson(`/spaces/${spaceId}/members/${userId}`, { method: 'DELETE' });
        void refreshMembership(spaceId);
      },
      async requests(spaceId) { return (await api()).apiJson<JoinRequest[]>(`/spaces/${spaceId}/requests`); },
      async approve(spaceId, userId, role) {
        const m = await (await api()).apiJson<Member>(`/spaces/${spaceId}/requests/${userId}/approve`, { method: 'POST', body: JSON.stringify(role ? { role } : {}) });
        void refreshMembership(spaceId);
        return m;
      },
      async deny(spaceId, userId) {
        await (await api()).apiJson(`/spaces/${spaceId}/requests/${userId}/deny`, { method: 'POST', body: '{}' });
        void refreshMembership(spaceId);
      },
      async rotateInvite(spaceId) {
        const r = await (await api()).apiJson<{ inviteCode: string }>(`/spaces/${spaceId}/invite/rotate`, { method: 'POST' });
        const cur = getState().records.get(spaceId);
        if (cur) await bridge.db.applyRemote([{ ...cur, inviteCode: r.inviteCode } as AnyRecord]);
        return r.inviteCode;
      },
    };
  }
  return src;
}

/**
 * Page-less local-MCP sessions (the WS relay only carries cloud-space ones) reach the owner's other devices and,
 * per scope, teammates through REST. Local profiles keep them on this device.
 */
function relayPageless(x: AiSession) {
  if (!isCloud()) return;
  void (async () => {
    try {
      const { apiJson } = await api();
      if (x.endedAt) await apiJson(`/ai/sessions/${encodeURIComponent(x.id)}/end`, { method: 'POST', body: JSON.stringify({ outcome: x.outcome, summary: x.summary }) });
      else await apiJson('/ai/sessions', { method: 'POST', body: JSON.stringify({ session: x }) });
    } catch { /* offline or older server: stays local */ }
  })();
}

/** Keep the UI's member/request caches in step with MCP-driven membership changes. */
async function refreshMembership(spaceId: ID) {
  const m = await import('@/app/members');
  await Promise.all([m.fetchMembers(spaceId), m.fetchRequests(spaceId)]);
}

let stop: (() => void) | null = null;

export function startMcpHost() {
  if (stop) return;
  void loadLocalAiHistory(bridge.kv);
  stop = bridge.mcp.onCall(async ({ callId, tool, args, client }) => {
    try {
      const run = (await loadTools())?.runMcpTool;
      if (!run) throw new Error('MCP tools are not available in this build');
      const value = await run(tool, args, storeSource(client ?? null));
      await bridge.mcp.reply(callId, { ok: true, value });
    } catch (e) {
      await bridge.mcp.reply(callId, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  });
}

export function stopMcpHost() { stop?.(); stop = null; }

/** Settings → "Test connection": round-trips a read-only tool through the shared runtime. */
export async function testMcp(): Promise<{ ok: boolean; message: string }> {
  const run = (await loadTools())?.runMcpTool;
  if (!run) return { ok: false, message: 'MCP tools are not available in this build' };
  try {
    const res = await run('list_spaces', {}, storeSource());
    const n = Array.isArray(res) ? res.length : Array.isArray((res as { spaces?: unknown[] })?.spaces) ? (res as { spaces: unknown[] }).spaces.length : null;
    return { ok: true, message: n === null ? 'Tools respond correctly' : `Tools respond correctly (${n} space${n === 1 ? '' : 's'} visible)` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

// ── Local notifications for local-only spaces (the server generates the cloud ones) ──
function actorFor(client: { name: string } | null, s: AiSession | null) {
  const me = getState().session?.user;
  const agent = s?.agent ?? (client?.name?.includes('claude') ? 'claude-code' : client?.name?.includes('codex') ? 'codex' : client?.name?.includes('cursor') ? 'cursor' : 'other');
  return { userId: me?.id ?? null, name: me?.name ?? 'You', avatarAssetId: me?.avatarAssetId ?? null, agent };
}

function localAiNotice(sess: AiSession, kind: 'ai.started' | 'ai.finished') {
  const first = (sess.userName || 'Your').split(' ')[0];
  const mins = Math.max(1, Math.round(((sess.endedAt ?? Date.now()) - sess.startedAt) / 60000));
  const outcome = sess.outcome ? ({ done: 'Done', implemented_untested: 'Implemented · untested', bugged: 'Bugged', blocked: 'Blocked', abandoned: 'Stopped' } as const)[sess.outcome] : '';
  localNotification({
    kind,
    title: kind === 'ai.started' ? `${first}’s ${sess.agentLabel || agentLabelOf(sess.agent)} started` : `${first}’s ${sess.agentLabel || agentLabelOf(sess.agent)} finished`,
    body: kind === 'ai.started' ? sess.task : `${sess.task} → ${outcome}${sess.summary ? ` · ${sess.summary}` : ''} · ${mins}m`,
    icon: null, actor: actorFor(null, sess), target: sess.pageId ? { pageId: sess.pageId, spaceId: sess.spaceId ?? undefined } : null,
  });
}

/** An AI assigned a row in a local space to me → local "task.assigned" notification. */
function notifyLocalAssignments(after: AnyRecord[], before: Map<ID, AnyRecord | undefined>, client: { name: string } | null) {
  const s = getState();
  const me = s.session?.user.id;
  if (!me) return;
  for (const r of after) {
    if (r.type !== 'page' || !r.parentId) continue;
    const sp = s.records.get(r.spaceId) as SpaceRecord | WorkspaceRecord | undefined;
    if (!sp || sp.type !== 'space' || sp.storage !== 'local') continue;
    const db = s.records.get(r.parentId) as PageRecord | undefined;
    const prop = db?.database?.properties.find((p) => p.role === 'assignee');
    if (!prop) continue;
    const has = (rec: AnyRecord | undefined) => { const v = rec?.type === 'page' ? rec.props[prop.id] : null; return Array.isArray(v) ? v.includes(me) : v === me; };
    if (has(r) && !has(before.get(r.id))) {
      localNotification({
        kind: 'task.assigned', title: 'Assigned to you', body: `${r.title || 'Untitled'} · ${db!.title || 'Untitled'}`,
        icon: null, actor: actorFor(client, null), target: { pageId: r.id, spaceId: r.spaceId },
      });
    }
  }
}
