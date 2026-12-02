// Runs EVERY MCP tool against an in-memory RecordSource with all capabilities.
// Run: npx tsx packages/shared/test/mcp.smoke.ts
import { runMcpTool, MCP_TOOL_DEFS, mcpInstructions } from '../src/mcp-tools.ts';
import { MCP_TOOLS } from '../src/protocol.ts';
import type { AnyRecord, AssetRecord, Member, JoinRequest, PageRecord, RecordSource, SpaceRecord, User } from '../src/index.ts';
import type { BackupInfo } from '../src/bridge.ts';
import type { AiLastActive, AiSession, AppNotification, WorkspaceRecord, WorkspaceMember, WorkspaceInvite, DeviceActivity, DeviceInfo } from '../src/index.ts';
import { newSpace } from '../src/util.ts';

const UID = 'u-me';
const recs = new Map<string, AnyRecord>();
let user: User = { id: UID, username: 'me', email: 'me@example.com', name: 'Me Myself', avatarAssetId: null, createdAt: Date.now() };
const members = new Map<string, Member[]>();
const requests = new Map<string, JoinRequest[]>();
const now = () => Date.now();

const src: RecordSource = {
  userId: UID,
  async listSpaces() { return [...recs.values()].filter((r): r is SpaceRecord => r.type === 'space'); },
  async query(q) {
    return [...recs.values()].filter((r) => (!q.type || r.type === q.type) && (!q.spaceId || r.spaceId === q.spaceId)
      && (q.parentId === undefined || (r as PageRecord).parentId === q.parentId) && (q.includeDeleted || !r.deleted));
  },
  async get(id) { return recs.get(id) ?? null; },
  async write(items) {
    return items.map((i) => {
      const prev = recs.get(i.id);
      const n = { ...(prev ?? {}), ...i.patch, id: i.id, type: i.type, spaceId: prev?.spaceId ?? i.spaceId, updatedAt: now() } as AnyRecord;
      recs.set(i.id, n);
      return n;
    });
  },
  async search(t) {
    return [...recs.values()].filter((r): r is PageRecord => r.type === 'page' && !r.deleted && r.title.toLowerCase().includes(t.toLowerCase()))
      .map((r) => ({ id: r.id, title: r.title, snippet: '', spaceId: r.spaceId }));
  },
  spaces: {
    async create(r) { const sp = { ...r, inviteCode: 'ABCD-EFGH' }; recs.set(sp.id, sp); members.set(sp.id, [{ spaceId: sp.id, userId: UID, role: 'owner', joinedAt: now(), user: { id: UID, username: 'me', name: 'Me Myself', avatarAssetId: null } }]); requests.set(sp.id, [{ spaceId: sp.id, userId: 'u-bob', message: 'hi', createdAt: now(), user: { id: 'u-bob', username: 'bob', name: 'Bob', avatarAssetId: null } }]); return sp; },
    async delete(id) { const r = recs.get(id); if (r) recs.set(id, { ...r, deleted: true }); },
    async join(code) { return { status: code === 'OPEN-0000' ? 'joined' : 'pending', spaceId: 'sp-remote' }; },
    async leave(id) { members.set(id, (members.get(id) ?? []).filter((m) => m.userId !== UID)); },
    async members(id) { return members.get(id) ?? []; },
    async setRole(id, uid, role) { const m = (members.get(id) ?? []).find((x) => x.userId === uid)!; m.role = role; return m; },
    async removeMember(id, uid) { members.set(id, (members.get(id) ?? []).filter((m) => m.userId !== uid)); },
    async requests(id) { return requests.get(id) ?? []; },
    async approve(id, uid, role) { const r = (requests.get(id) ?? []).find((x) => x.userId === uid)!; requests.set(id, []); const m: Member = { spaceId: id, userId: uid, role: role ?? 'editor', joinedAt: now(), user: r.user }; members.get(id)!.push(m); return m; },
    async deny(id) { requests.set(id, []); },
    async rotateInvite() { return 'NEWC-ODE1'; },
  },
  assets: {
    async upload({ spaceId, name, mime, bytes }) {
      const a: AssetRecord = { id: `as-${recs.size}`, type: 'asset', spaceId, name, mime, size: bytes.byteLength, sha256: 'x', createdAt: now(), updatedAt: now(), createdBy: UID, updatedBy: UID, deleted: false, seq: 0 };
      recs.set(a.id, a); return a;
    },
  },
  profile: { async get() { return user; }, async update(p) { user = { ...user, ...p }; return user; } },
  device: {
    async backups(): Promise<BackupInfo[]> { return [{ id: 'b1', createdAt: now(), bytes: 2_000_000, spaceIds: [], records: 10, assets: 1, kind: 'auto' }]; },
    async createBackup() { return { id: 'b2', createdAt: now(), bytes: 1, spaceIds: [], records: 10, assets: 1, kind: 'manual' }; },
    async restoreBackup() { return { records: 10, assets: 1 }; },
    async syncNow() {}, async googleSyncNow() {},
  },
};

const called = new Set<string>();
let failures = 0;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
async function run(name: string, args: Record<string, unknown> = {}, opts: { expectError?: boolean; quiet?: boolean } = {}): Promise<any> {
  called.add(name);
  try {
    const r = await runMcpTool(name, args, src);
    const out = JSON.stringify(r);
    if (opts.expectError) { failures++; console.log(`✗ ${name} should have failed: ${out.slice(0, 200)}`); }
    else if (!opts.quiet) console.log(`✓ ${name.padEnd(24)} ${out.length > 260 ? out.slice(0, 260) + '…' : out}`);
    return r;
  } catch (e) {
    if (opts.expectError) { console.log(`✓ ${name.padEnd(24)} (expected error) ${(e as Error).message}`); return null; }
    failures++; console.log(`✗ ${name}: ${(e as Error).stack}`); return null;
  }
}
const check = (cond: unknown, msg: string) => { if (!cond) { failures++; console.log(`✗ CHECK: ${msg}`); } };

// ── spaces ──
const local = await run('create_space', { name: 'Personal', icon: '🏠' });
const cloud = await run('create_space', { name: 'Team', storage: 'cloud', description: 'Shared' });
const SP = local.created.id, TEAM = cloud.created.id;
await run('list_spaces');
await run('update_space', { space_id: SP, description: 'My stuff', banner: 'aurora', require_approval: false });
await run('get_space', { space_id: TEAM });
await run('list_members', { space_id: TEAM });
await run('list_join_requests', { space_id: TEAM });
await run('approve_join_request', { space_id: TEAM, user: 'bob', role: 'viewer' });
await run('set_member_role', { space_id: TEAM, user: 'Bob', role: 'editor' });
await run('remove_member', { space_id: TEAM, user: 'u-bob' });
await run('deny_join_request', { space_id: TEAM, user: 'nobody' }, { expectError: true });
await run('rotate_invite_code', { space_id: TEAM });
await run('join_space', { invite_code: 'abcd-wxyz' });
await run('leave_space', { space_id: TEAM });

// ── pages ──
const home = await run('create_page', { space_id: SP, title: 'Projects', icon: 'FolderKanban', markdown: '# Overview\n\nIntro\n\n## Goals\n\n- one\n\n## Notes\n\nold notes' });
const P = home.created.id;
const child = await run('create_page', { parent_id: P, title: 'Alpha', markdown: 'See [[Projects]]' });
await run('create_page', { parent_id: child.created.id, title: 'Alpha spec' });
await run('update_page', { page_id: P, markdown: '- two', mode: 'insert_after_heading', heading: 'Goals' });
await run('update_page', { page_id: P, markdown: 'new notes', mode: 'replace_section', heading: 'notes', full_width: true, font: 'serif', banner: 'linear-gradient(90deg,#000,#333)' });
await run('update_page', { page_id: P, markdown: 'Top line', mode: 'prepend' });
const got = await run('get_page', { page_id: P });
check(got.markdown.startsWith('Top line') && got.markdown.includes('- two') && got.markdown.includes('new notes') && !got.markdown.includes('old notes'), 'section edits');
const beta = await run('create_page', { space_id: SP, title: 'Beta' });
await run('move_page', { page_id: beta.created.id, parent_id: P, before_id: child.created.id });
await run('move_page', { page_id: P, parent_id: child.created.id }, { expectError: true });
await run('list_pages', { space_id: SP, depth: 3 });
const dup = await run('duplicate_page', { page_id: P });
check(dup.duplicated.pages_copied === 4, 'duplicate copies subtree (4 pages)');
const moved = await run('move_page', { page_id: dup.duplicated.id, space_id: TEAM });
check(moved.moved.pages_moved === 4, 'cross-space move moves descendants');
await run('delete_page', { page_id: beta.created.id });
await run('list_trash', { space_id: SP });
await run('restore_page', { page_id: beta.created.id });
await run('pin_page', { page_id: P });
await run('list_recent');
await run('unpin_page', { page_id: P });
await run('search_pages', { query: 'alpha' });
await run('export_page_markdown', { page_id: P, recursive: true });

// ── databases ──
const todo = await run('create_database', { space_id: SP, template: 'todo', title: 'Tasks', include_starter_rows: false });
const DB = todo.created.id;
const custom = await run('create_database', { parent_id: P, title: 'Reading', properties: [{ name: 'Author', type: 'text' }, { name: 'Genre', type: 'select', options: ['Sci-fi', 'Essay'] }, { name: 'Read on', type: 'date', role: 'due' }, { name: 'Rating', type: 'number' }] });
const RD = custom.created.id;
await run('get_database_schema', { database_id: DB });
await run('add_property', { database_id: RD, name: 'Owner', type: 'person' });
await run('add_property', { database_id: RD, name: 'Stage', type: 'status', options: ['Queued', 'Reading', 'Finished'] });
await run('create_database_row', { database_id: RD, title: 'Dune', properties: { Author: 'Herbert', Genre: 'Sci-fi', 'Read on': 'tomorrow 3pm', Rating: '5', Owner: 'me', Stage: 'Reading' } });
await run('create_database_row', { database_id: RD, title: 'Essays', properties: { Genre: 'Essay', Rating: 3, 'Read on': 'next friday', Stage: 'Queued' } });
await run('update_property', { database_id: RD, property: 'Genre', name: 'Category', options: { add: ['Poetry'], rename: [{ from: 'Essay', to: 'Essays' }], recolor: [{ name: 'Sci-fi', color: 'blue' }], reorder: ['Poetry'] } });
await run('update_property', { database_id: RD, property: 'Rating', type: 'text' });
await run('update_property', { database_id: RD, property: 'Stage', options: { set_group: [{ name: 'Finished', group: 'complete' }] }, role: 'status' });
await run('create_view', { database_id: RD, name: 'By stage', type: 'board', group_by: 'Stage', filters: [{ property: 'Category', op: 'equals', value: 'Sci-fi' }], sorts: [{ property: 'Read on', direction: 'desc' }], card_properties: ['Author'] });
await run('update_view', { database_id: RD, view: 'By stage', name: 'Stage board', filters: [] });
await run('create_view', { database_id: RD, name: 'Cal', type: 'calendar', date_property: 'Read on', set_active: false });
await run('set_active_view', { database_id: RD, view: 'Cal' });
await run('delete_view', { database_id: RD, view: 'Cal' });
await run('add_row_template', { database_id: RD, name: 'Book', properties: { Stage: 'Queued' }, markdown: '## Summary\n\n## Quotes' });
await run('create_database_row', { database_id: RD, title: 'From template', template: 'Book' });
await run('delete_row_template', { database_id: RD, template: 'book' });
const q = await run('query_database', { database_id: RD, filters: [{ property: 'Category', op: 'equals', value: 'Sci-fi' }], sorts: [{ property: 'title' }] });
check(q.total === 1 && q.rows[0].properties.Owner?.[0] === 'Me Myself', 'query by option name + person resolved');
await run('query_database', { database_id: RD, view: 'Stage board', include_content: true });
const bulk = await run('bulk_update_rows', { database_id: RD, filters: [{ property: 'Stage', op: 'equals', value: 'Queued' }], properties: { Stage: 'Reading' } });
check(bulk.updated === 2, 'bulk updated 2 rows');
await run('update_database_row', { row_id: q.rows[0].id, properties: { Stage: 'complete', Category: 'Poetry' }, markdown: 'Great', mode: 'append' });
await run('delete_property', { database_id: RD, property: 'Author' });
await run('delete_database_row', { row_id: q.rows[0].id });

// ── tasks ──
await run('set_inbox_database', { database_id: DB });
const t1 = await run('create_task', { title: 'Ship MCP', due: 'today', priority: 'High' });
await run('create_task', { title: 'Later thing', due: 'in 3 days' });
await run('list_tasks', { filter: 'today' });
await run('list_tasks', { filter: 'upcoming' });
await run('complete_task', { task_id: t1.created.id });
const open = await run('list_tasks', { filter: 'open' });
check(!open.tasks.some((t: any) => t.id === t1.created.id), 'completed task not open');

// ── assets, icons, banners ──
const up = await run('upload_asset', { space_id: SP, base64: PNG, name: 'dot.png', mime: 'image/png' });
await run('set_icon', { target_id: P, icon: 'Rocket', color: '#8bb8ff' });
await run('set_icon', { target_id: SP, asset_id: up.asset_id });
await run('set_icon', { target_id: P, remove: true });
await run('set_banner', { target_id: P, preset: 'nebula' });
await run('set_banner', { target_id: 'home', asset_id: up.asset_id, offset_y: 30 });
await run('set_banner', { target_id: SP, remove: true });

// ── settings & profile ──
await run('update_home', { eyebrow: 'Hello {firstName}', title: 'Ship it.', quick_actions: ['blank', 'todo'], widgets: { add: [{ type: 'clock', column: 'side' }], remove: ['recent'], move: [{ widget: 'today', column: 'main' }], order: ['clock'], collapse: [{ widget: 'pinned', collapsed: true }] } });
await run('update_theme', { density: 'compact', reduce_motion: true, accent: '#ffcc00' });
await run('get_settings');
await run('get_profile');
await run('update_profile', { name: 'New Name', avatar_asset_id: up.asset_id });

// ── device ──
await run('list_backups');
await run('create_backup');
const refused = await run('restore_backup', { backup_id: 'b1' });
check(refused.refused === true, 'restore refuses without confirm');
await run('restore_backup', { backup_id: 'b1', confirm: true });
await run('sync_now');
await run('google_calendar_sync_now');
await run('delete_space', { space_id: TEAM, confirm: true });


// ── wave 2 fakes: workspaces, presence, notifications, devices ──
const wsRecs = new Map<string, WorkspaceRecord>();
const wsMembers = new Map<string, WorkspaceMember[]>();
const wsReqs = new Map<string, (JoinRequest & { workspaceId: string })[]>();
const invites: WorkspaceInvite[] = [];
const aiSessions = new Map<string, AiSession>();
const notes: AppNotification[] = [];
const alice = { id: 'u-alice', username: 'alice', name: 'Alice', avatarAssetId: null, email: 'alice@example.com' };
Object.assign(src, {
  workspaces: {
    async list() { return { workspaces: [...wsRecs.values()], roles: Object.fromEntries([...wsRecs.keys()].map((k) => [k, 'owner'])) }; },
    async create(r: WorkspaceRecord) { const w = { ...r, inviteCode: 'WS-1234' }; wsRecs.set(w.id, w); recs.set(w.id, w); wsMembers.set(w.id, [{ workspaceId: w.id, userId: UID, role: 'owner', joinedAt: now(), user: { id: UID, username: 'me', name: 'Me Myself', avatarAssetId: null, email: 'me@example.com' } }, { workspaceId: w.id, userId: alice.id, role: 'member', joinedAt: now(), user: alice }]); wsReqs.set(w.id, [{ workspaceId: w.id, spaceId: '', userId: 'u-carl', message: 'pls', createdAt: now(), user: { id: 'u-carl', username: 'carl', name: 'Carl', avatarAssetId: null } }]); invites.push({ id: 'inv-1', workspaceId: 'ws-other', workspaceName: 'Acme', workspaceIcon: null, invitedBy: { id: 'u-x', username: 'x', name: 'X' }, role: 'member', createdAt: now() }); return w; },
    async delete(id: string) { wsRecs.delete(id); },
    async transfer() {},
    async join() { return { status: 'pending', workspaceId: 'ws-other' }; },
    async leave() {},
    async members(id: string) { return wsMembers.get(id) ?? []; },
    async setRole(id: string, uid: string, role: WorkspaceMember['role']) { const m = wsMembers.get(id)!.find((x) => x.userId === uid)!; m.role = role; return m; },
    async removeMember(id: string, uid: string) { wsMembers.set(id, wsMembers.get(id)!.filter((x) => x.userId !== uid)); },
    async requests(id: string) { return wsReqs.get(id) ?? []; },
    async approve(id: string, uid: string, role?: WorkspaceMember['role']) { wsReqs.set(id, []); const m: WorkspaceMember = { workspaceId: id, userId: uid, role: role ?? 'member', joinedAt: now() }; wsMembers.get(id)!.push(m); return m; },
    async deny(id: string) { wsReqs.set(id, []); },
    async invite(id: string, _login: string, role: WorkspaceMember['role']) { return { id: 'inv-x', workspaceId: id, workspaceName: wsRecs.get(id)!.name, workspaceIcon: null, invitedBy: { id: UID, username: 'me', name: 'Me' }, role, createdAt: now() }; },
    async invites() { return invites; },
    async respondInvite(inviteId: string) { return { workspaceId: invites.find((i) => i.id === inviteId)!.workspaceId }; },
    async spaces(id: string) { const sp = [...recs.values()].filter((r): r is SpaceRecord => r.type === 'space' && r.workspaceId === id); return { spaces: sp, memberOf: sp.slice(0, 1).map((x) => x.id) }; },
    async requestSpaceAccess() { return { status: 'pending' }; },
  },
  presence: {
    client: () => ({ name: 'claude-code', version: '2.1.0' }),
    async upsert(x: AiSession) { aiSessions.set(x.id, x); return x; },
    async end(id: string, outcome: AiSession['outcome'], summary: string | null) { const x = aiSessions.get(id); if (!x) return null; const e = { ...x, endedAt: now(), outcome, summary }; aiSessions.set(id, e); return e; },
    async list(f: { workspaceId?: string | null; spaceId?: string; pageId?: string; userId?: string; history?: boolean; limit?: number }) {
      return [...aiSessions.values()].filter((x) => (f.history || !x.endedAt) && (f.pageId === undefined || x.pageId === f.pageId) && (f.spaceId === undefined || x.spaceId === f.spaceId) && (f.userId === undefined || x.userId === f.userId))
        .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, f.limit ?? 1000);
    },
    async lastActive(): Promise<AiLastActive[]> {
      const latest = new Map<string, AiSession>();
      for (const x of aiSessions.values()) { const k = `${x.userId}/${x.agent}`; const p = latest.get(k); if (!p || p.updatedAt < x.updatedAt) latest.set(k, x); }
      return [...latest.values()].map((x) => ({ userId: x.userId, userName: x.userName, userAvatarAssetId: null, agent: x.agent, agentLabel: x.agentLabel, model: x.model, active: !x.endedAt, sessionId: x.id, lastActiveAt: x.endedAt ?? x.updatedAt, task: x.task, status: x.status, pageId: x.pageId, pageTitle: null, spaceId: x.spaceId, workspaceId: x.workspaceId, outcome: x.outcome, summary: x.summary }));
    },
  },
  notifications: {
    async list() { return { items: notes, unread: notes.filter((n) => !n.readAt).length }; },
    async markRead(ids: string[] | 'all') { let c = 0; for (const n of notes) if (ids === 'all' || ids.includes(n.id)) { n.readAt = now(); c++; } return c; },
    async send(n: Omit<AppNotification, 'id' | 'createdAt' | 'readAt'>) { const full = { ...n, id: `n-${notes.length}`, createdAt: now(), readAt: null }; notes.push(full); return full; },
  },
  devices: {
    async list(): Promise<DeviceInfo[]> { return [{ id: 'd1', name: "Me's Laptop", platform: 'windows', appVersion: '0.1.0', createdAt: now(), lastSeenAt: now() - 3_600_000, online: false, current: false }, { id: 'd2', name: 'Desk PC', platform: 'windows', appVersion: '0.1.0', createdAt: now(), lastSeenAt: now(), online: true, current: true }]; },
    async activity(): Promise<DeviceActivity[]> {
      const page = [...recs.values()].find((r): r is PageRecord => r.type === 'page' && !r.deleted && r.kind === 'page')!;
      return [
        { deviceId: 'd1', deviceName: "Me's Laptop", platform: 'windows', route: { name: 'page', id: page.id }, pageTitle: page.title, pageIcon: null, workspaceId: null, scrollRatio: 0.4, selection: null, viewId: null, editing: false, focused: false, at: now() - 3_600_000 },
        { deviceId: 'd2', deviceName: 'Desk PC', platform: 'windows', route: { name: 'home' }, pageTitle: null, pageIcon: null, workspaceId: null, scrollRatio: 0, selection: null, viewId: null, editing: false, focused: true, at: now() },
      ];
    },
  },
});

// workspaces
const W = (await run('create_workspace', { name: 'Blackgate' })).created.id;
const golfSpace = newSpace({ name: 'Golf app', storage: 'cloud', userId: UID });
await src.write([{ type: 'space', id: golfSpace.id, spaceId: golfSpace.id, patch: { ...golfSpace, workspaceId: W, visibility: 'open' } }]);
await run('list_workspaces');
await run('get_workspace', { workspace: 'black' });
await run('update_workspace', { workspace: 'Blackgate', description: 'Studio', open_space_role: 'viewer' });
await run('list_spaces', { workspace: 'blackgate' });
await run('list_workspace_members', { workspace: W });
await run('set_workspace_role', { workspace: W, user: 'alice', role: 'admin' });
await run('list_workspace_requests', { workspace: W });
await run('approve_workspace_request', { workspace: W, user: 'carl' });
await run('deny_workspace_request', { workspace: W, user: 'carl' }, { expectError: true });
await run('invite_to_workspace', { workspace: W, login: 'dave@example.com' });
await run('list_invites');
await run('accept_invite', { invite: 'acme' });
await run('decline_invite', { invite: 'inv-1' });
await run('browse_workspace_spaces', { workspace: W });
await run('request_space_access', { space_id: golfSpace.id });
await run('switch_workspace', { workspace: 'Blackgate' });
await run('join_workspace', { invite_code: 'WS-9999' });
const tref = await run('transfer_workspace', { workspace: W, user: 'alice' });
check(tref.refused, 'transfer needs confirm');
await run('transfer_workspace', { workspace: W, user: 'alice', confirm: true });

// golf bug tracker with template statuses
const bugsDb = (await run('create_database', { space_id: golfSpace.id, template: 'bugs', title: 'Golf bugs' })).created.id;
await run('create_database_row', { database_id: bugsDb, title: 'Scorecard crashes on save', properties: { Status: 'Open', Severity: 'S1 · Critical' } });
await run('create_database_row', { database_id: bugsDb, title: 'Handicap rounding is off', properties: { Status: 'Triage', Severity: 'S3 · Minor' } });
const golfTodo = (await run('create_database', { space_id: golfSpace.id, template: 'todo', title: 'Golf tasks' })).created.id;
await run('create_database_row', { database_id: golfTodo, title: 'Design course map', properties: { Status: 'Not started', Priority: 'High', Due: 'tomorrow' } });

// AI workflow
const who = await run('whoami');
check(who.client?.agent === 'claude-code', 'agent detected from clientInfo');
const sess = (await run('presence_start', { task: 'Fix scorecard crash', status: 'Reading C:\\Users\\me\\code\\golf\\src\\score.ts', model: 'claude-opus-5-5', project: 'golf' })).session_id;
check(!JSON.stringify([...aiSessions.values()]).includes('Users\\\\me'), 'paths stripped from status');
const work = await run('find_work', { query: 'do bugs on golf' });
check(work.kind === 'bugs' && work.total === 2 && work.groups[0].tasks[0].title.startsWith('Scorecard'), 'find_work: bugs on golf, priority sorted');
await run('find_work', { query: "what's the todo" });
const claim = await run('claim_task', { task: 'scorecard crash', session_id: sess });
check(claim.claimed.status === 'In progress' && claim.claimed.properties.Assignee?.length, 'claim sets status + assignee');
await run('presence_update', { session_id: sess, status: 'Running tests', phase: 'testing', progress: 0.7 });
await run('list_ai_activity', { space: 'golf' });
const other = await run('presence_start', { task: 'Other agent', status: 'x', model: 'gpt-5.5-codex', agent: 'codex' });
const blocked = await run('claim_task', { task: 'scorecard crash', session_id: other.session_id });
check(blocked.error === 'claimed', 'second AI cannot claim');
await run('presence_end', { session_id: other.session_id, outcome: 'abandoned', summary: 'not needed' });
const work2 = await run('find_work', { space: 'golf', kind: 'bugs', status: 'inProgress' });
check(work2.groups[0]?.tasks[0]?.ai_working, 'find_work shows ai_working');
await run('add_task_note', { task: 'scorecard crash', markdown: '- found null deref in `save()`', session_id: sess });
const fin = await run('finish_task', { task: 'scorecard crash', outcome: 'implemented_untested', summary: 'Guarded null; needs device test', session_id: sess });
check(fin.finished.status === 'Fix implemented – untested', 'untested status picked (bugs template)');
// teammate history: Maya's Codex finished earlier on the handicap bug
aiSessions.set('s-maya', { id: 's-maya', userId: 'u-maya', userName: 'Maya', userAvatarAssetId: null, agent: 'codex', agentLabel: 'Codex', model: 'gpt-5.5-codex', status: 'Done', task: 'Migrate billing webhooks', pageId: null, spaceId: golfSpace.id, workspaceId: W, project: null, branch: null, phase: 'finishing', progress: 1, steps: 9, startedAt: now() - 3 * 3_600_000, updatedAt: now() - 2 * 3_600_000, endedAt: now() - 2 * 3_600_000, outcome: 'implemented_untested', summary: 'Webhooks migrated; needs staging test' });
const act = await run('list_ai_activity', {});
check(Array.isArray(act.active) && act.lastActive.some((x: any) => x.line === "Maya's Codex: last active 2h ago on 'Migrate billing webhooks' → implemented_untested"), 'lastActive line for teammate');
const hist = await run('list_ai_activity', { history: true, user: 'maya' });
check(hist.history?.length === 1 && hist.history[0].outcome === 'implemented_untested', 'history filtered by user');
const work3 = await run('find_work', { space: 'golf', kind: 'bugs', status: 'inProgress' });
check(work3.groups.flatMap((g: any) => g.tasks).some((t: any) => t.last_ai?.agent === 'Claude Code' && t.last_ai.outcome === 'implemented_untested'), 'find_work shows last_ai when no active session');
const fin2 = await run('finish_task', { task: 'Handicap rounding', outcome: 'bugged', summary: 'Still off by one' });
check(fin2.finished.status === 'Fix bugged / Reopened', 'bugged status picked');
const fin3 = await run('finish_task', { task: 'Design course map', outcome: 'blocked', summary: 'Need assets' });
check(fin3.finished.status === 'Blocked', 'blocked status (todo template)');
const fin4 = await run('finish_task', { task: 'Design course map', outcome: 'done', summary: 'Map done' });
check(fin4.finished.status === 'Done', 'done status only when done');
const rowBody = (await run('get_page', { page_id: claim.claimed.id }, { quiet: true })).markdown as string;
check(rowBody.includes('[!NOTE]') && rowBody.includes('Claude Code (claude-opus-5-5) started'), 'claim note appended as callout');

// notifications
await run('notify_user', { user: 'alice', title: 'Need a decision', body: 'Which rounding rule?', page: claim.claimed.id });
await run('list_notifications', { unread_only: true });
await run('mark_notifications_read', { all: true });

// devices
await run('list_devices');
const last = await run('get_last_activity', { device: 'laptop' });
check(last.latest?.device === "Me's Laptop" && last.latest.page, 'last activity on laptop');
await run('get_last_activity');
await run('remove_workspace_member', { workspace: 'Blackgate', user: 'u-carl' });
await run('leave_workspace', { workspace: 'Blackgate' });
await run('delete_workspace', { workspace: 'Blackgate', confirm: true });

// templates
const tl = await run('list_templates', { category: 'career' });
check(tl.templates.some((t: any) => t.id === 'job-tracker') && tl.templates.every((t: any) => t.category === 'career' || t.category === 'basic'), 'list_templates by category');
const tq = await run('list_templates', { query: 'bom' });
check(tq.templates[0]?.id === 'engineering-plan', 'list_templates query finds BOM plan');
const eng = await run('create_from_template', { template: 'Engineering project plan', space_id: SP, title: 'Baja 2027' });
check(eng.created.title === 'Baja 2027' && eng.databases?.length === 2 && eng.databases.some((d: any) => d.rows === 6), 'engineering plan with milestones + BOM');
const jobs = await run('create_from_template', { template: 'internship', parent_id: P, with_samples: false });
check(jobs.created.kind === 'database' && jobs.databases[0].rows === 0, 'internship tracker without samples');
const hub = await run('create_from_template', { template: 'semester-hub', space_id: SP });
const hubRecs = [...recs.values()].filter((r): r is PageRecord => r.type === 'page' && !r.deleted);
const assignDb = hubRecs.find((r) => r.parentId === hub.created.id && r.title === 'Assignments')!;
const coursesDb = hubRecs.find((r) => r.parentId === hub.created.id && r.title === 'Courses')!;
check(assignDb.database!.properties.find((p) => p.id === 'course')!.relationDatabaseId === coursesDb.id, 'semester hub relation points at courses');
const saved = await run('save_as_template', { page_id: eng.created.id, name: 'Our project plan', description: 'Team default', category: 'projects' });
check(saved.saved.records === eng.records && saved.saved.scope === 'personal', 'save_as_template copies subtree');
const savedRecs = [...recs.values()].filter((r): r is PageRecord => r.type === 'page' && (r as PageRecord).isTemplate === true);
check(savedRecs.length === eng.records, 'every saved record is marked isTemplate');
const savedRoot = savedRecs.find((r) => r.parentId === null)!;
const savedDbs = savedRecs.filter((r) => r.kind === 'database');
check(savedDbs.every((d) => d.parentId === savedRoot.id) && JSON.stringify(savedRoot.content).includes(savedDbs[0]!.id), 'embeds remapped to template copies');
const mine = await run('list_templates', { category: 'your' });
check(mine.templates.length === 1 && mine.templates[0].name === 'Our project plan', 'saved template listed under your');
const fromSaved = await run('create_from_template', { template: 'Our project plan', space_id: SP });
const copy = recs.get(fromSaved.created.id) as PageRecord;
check(!copy.isTemplate && fromSaved.records === eng.records && !Object.keys(copy.props).some((k) => k.startsWith('sys.template')), 'instantiate saved template');
await run('save_as_template', { page_id: P, scope: 'workspace' }, { expectError: true });
await run('create_from_template', { template: 'zzzz-nope-qqq' }, { expectError: true });

// unavailable capability path
const bare: RecordSource = { ...src, spaces: undefined, device: undefined, profile: undefined, assets: undefined, workspaces: undefined, presence: undefined, notifications: undefined, devices: undefined };
const un = await runMcpTool('list_members', { space_id: SP }, bare) as { error?: string };
check(un.error === 'unavailable', 'unavailable error shape');
console.log('instructions:', mcpInstructions(bare));

const missing = MCP_TOOLS.filter((t) => !called.has(t));
const undef = MCP_TOOLS.filter((t) => !MCP_TOOL_DEFS.some((d) => d.name === t));
if (missing.length) { failures++; console.log('✗ tools not exercised:', missing.join(', ')); }
if (undef.length) { failures++; console.log('✗ tools without defs:', undef.join(', ')); }
console.log(`\n${called.size}/${MCP_TOOLS.length} tools exercised, ${MCP_TOOL_DEFS.length} defs, ${failures} failures`);
if (failures) throw new Error('mcp tool failures');
