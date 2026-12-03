// Runs EVERY MCP op through the two dispatchers (monolith_read / monolith_write) against an
// in-memory RecordSource with all capabilities. Run: npx tsx packages/shared/test/mcp.smoke.ts
import { runMcpTool, mcpDispatch, MCP_TOOL_DEFS, MCP_OP_DEFS, mcpInstructions, opKind, resolveOp, helpOverview, opHelp, __agePresenceSession } from '../src/mcp-tools.ts';
import { MCP_OPS as MCP_TOOLS, MCP_TOOLS as LEGACY_ALIAS } from '../src/protocol.ts';
import type { AnyRecord, AssetRecord, Member, JoinRequest, PageRecord, RecordSource, SpaceRecord, User } from '../src/index.ts';
import type { BackupInfo } from '../src/bridge.ts';
import type { AiLastActive, AiSession, AppNotification, WorkspaceRecord, WorkspaceMember, WorkspaceInvite, DeviceActivity, DeviceInfo } from '../src/index.ts';
import { newSpace } from '../src/util.ts';
import type { CalendarFeed } from '../src/types.ts';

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
  calendar: (() => {
    let feeds: CalendarFeed[] = [];
    const res = (feedId: string) => ({ feedId, status: 'ok' as const, created: 3, updated: 0, removed: 0, restored: 0, total: 3, databaseId: 'db-cal' });
    return {
      async list() { return feeds; },
      async subscribe(i: { url: string; name?: string; mode?: 'events' | 'tasks' }) {
        const f: CalendarFeed = { id: `cf-${feeds.length}`, url: i.url, name: i.name ?? 'Canvas', color: 'blue', targetDatabaseId: 'db-cal', mode: i.mode ?? 'tasks', refreshMinutes: 30, enabled: true, lastSyncAt: now(), lastError: null, etag: null, lastModified: null, lastCount: 3 };
        feeds.push(f); return { feed: f, result: res(f.id) };
      },
      async sync(id?: string) { return (id ? feeds.filter((f) => f.id === id) : feeds).map((f) => res(f.id)); },
      async remove(id: string, items: boolean) { feeds = feeds.filter((f) => f.id !== id); return { removed: items ? 3 : 0 }; },
    };
  })(),  onedrive: {
    async roots() { return [{ id: 'personal', label: 'Personal', kind: 'personal' as const, path: 'C:/Users/John/OneDrive' }, { id: 'sp', label: 'Team - Documents', kind: 'sharepoint' as const, path: 'C:/Users/John/Example Co/Team - Documents', group: 'Example Co' }]; },
    async list(path: string) {
      return [
        { name: 'Notes', path: `${path}/Notes`, isDir: true, size: 0, mtime: now(), ext: '', cloudOnly: false },
        { name: 'plan.md', path: `${path}/plan.md`, isDir: false, size: 12, mtime: now(), ext: 'md', cloudOnly: false },
      ];
    },
    async open(path: string) {
      if (!path.endsWith('.md')) throw new Error('No such file in OneDrive');
      return { page: { id: 'od-page', title: 'plan' }, mode: 'sync' as const };
    },
  },
};

const called = new Set<string>();
let failures = 0;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const texts = new Map<string, string>();
const toolFor = (name: string) => (opKind(resolveOp(name)!) === 'r' ? 'monolith_read' : 'monolith_write');
/** Calls an op through its dispatcher; returns the RAW result (for checks) and records the compact text. */
async function run(name: string, args: Record<string, unknown> = {}, opts: { expectError?: boolean; quiet?: boolean } = {}): Promise<any> {
  called.add(name);
  try {
    let r: unknown;
    const out = await mcpDispatch(toolFor(name), { op: name, args }, src, { raw: (_op, raw) => { r = raw; } });
    texts.set(name, out);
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
// ── calendar URL subscriptions (feed URLs are secrets → always redacted) ──
const FEED_URL = 'webcal://canvas.example.edu/feeds/calendars/user_SMOKETOKEN1234567890abcdef.ics';
const sub = await run('subscribe_calendar_url', { url: FEED_URL, mode: 'tasks' });
check(sub?.sync?.created === 3 && !JSON.stringify(sub).includes('SMOKETOKEN'), 'subscribe returns redacted feed + sync counts');
await run('subscribe_calendar_url', { url: 'file:///etc/passwd' }, { expectError: true });
const lf = await run('list_calendar_feeds');
check(lf?.feeds?.[0]?.url === 'canvas.example.edu/feeds/…/user_****.ics' && !(texts.get('list_calendar_feeds') ?? '').includes('SMOKETOKEN'), 'list_calendar_feeds redacts URLs');
await run('sync_calendar_feed', { feed: 'canvas' });
await run('remove_calendar_feed', { feed: 'Canvas', remove_items: true });
await run('remove_calendar_feed', { feed: 'nope' }, { expectError: true });
{
  const { calendar: _c, ...noCal } = src;
  const out = await mcpDispatch('monolith_read', { op: 'list_calendar_feeds' }, noCal as RecordSource);
  check(/unavailable/.test(out), 'server (no calendar capability) → unavailable');
}
// ── OneDrive / SharePoint (desktop only) ──
const odr = await run('list_onedrive');
check(odr?.roots?.length === 2 && odr.roots[1].label === 'SharePoint · Example Co · Team - Documents', 'list_onedrive lists roots with SharePoint labels');
const odl = await run('list_onedrive', { path: 'C:/Users/John/OneDrive', filter: 'plan' });
check(odl?.items?.length === 1 && odl.items[0].name === 'plan.md', 'list_onedrive filters a folder');
const odo = await run('open_onedrive_file', { path: 'C:/Users/John/OneDrive/plan.md' });
check(odo?.page_id === 'od-page' && odo.mode === 'sync', 'open_onedrive_file returns the page');
await run('open_onedrive_file', { path: 'C:/Users/John/OneDrive/missing.bin' }, { expectError: true });
{
  const { onedrive: _o, ...noOd } = src;
  const out = await mcpDispatch('monolith_read', { op: 'list_onedrive' }, noOd as RecordSource);
  check(/unavailable|desktop/i.test(out), 'server (no onedrive capability) → desktop only');
}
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
{
  // per-user workspace switcher order (settings.workspaceOrder), reflected by list_workspaces
  const W2 = (await run('create_workspace', { name: 'Acme Studio' }, { quiet: true })).created.id;
  const byName = (await run('list_workspaces', {}, { quiet: true })).workspaces.map((w: { id: string }) => w.id);
  if (byName[0] !== W2) throw new Error('default workspace order should be by name');
  const r = await run('update_home', { workspace_order: ['Blackgate'] });
  if (r.workspace_order?.[0] !== W) throw new Error('update_home workspace_order not saved');
  const ordered = (await run('list_workspaces', {}, { quiet: true })).workspaces.map((w: { id: string }) => w.id);
  if (ordered[0] !== W || ordered[1] !== W2) throw new Error(`list_workspaces ignores workspace_order: ${ordered.join(',')}`);
}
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

// ── two-tool surface: defs, help, aliases, forgiving args, short ids ──
const say = async (tool: 'monolith_read' | 'monolith_write', input: unknown) => mcpDispatch(tool, input, src);
const fails = async (tool: 'monolith_read' | 'monolith_write', input: unknown, re: RegExp, msg: string) => {
  try { const out = await say(tool, input); failures++; console.log(`✗ ${msg}: expected error, got ${out.slice(0, 120)}`); }
  catch (e) { check(re.test((e as Error).message), `${msg} (got: ${(e as Error).message})`); }
};
check(MCP_TOOL_DEFS.length === 2 && MCP_TOOL_DEFS.map((d) => d.name).join() === 'monolith_read,monolith_write', 'exactly two tools');
check(LEGACY_ALIAS === MCP_TOOLS && MCP_OP_DEFS.length === MCP_TOOLS.length, 'MCP_TOOLS alias + one def per op');
const overview = await say('monolith_read', { op: 'help' });
const overviewNames = new Set(overview.split('\n').slice(1).flatMap((l) => l.slice(l.indexOf(':') + 1).split(/[,;] /).map((x) => x.trim().split(/[*( ]/)[0]!)));
for (const op of MCP_TOOLS) {
  const h = opHelp(op);
  check(h.includes('(') && h.includes('e.g. {'), `help for ${op}`);
  check(overviewNames.has(h.split('(')[0]!), `overview lists ${op}`);
}
check(helpOverview(true).length > overview.length, 'help all is verbose');
const hf = await say('monolith_read', { op: 'help', args: { op: 'find_work' } });
check(hf.startsWith('find_work(query?') && hf.includes('kind?: todo|bugs|any') && hf.includes('e.g.'), 'help {op} signature');
check((await say('monolith_read', { op: 'help', args: { op: 'search_pages' } })).startsWith('search('), 'help resolves legacy name to short alias');
check((await say('monolith_read', { op: 'search', args: { query: 'Projects' } })).includes('Projects'), 'short alias op');
check((await say('monolith_read', { op: 'search_pages', args: { query: 'Projects' } })).includes('Projects'), 'legacy op name via dispatcher');
check(Array.isArray(((await runMcpTool('search', { query: 'Projects' }, src)) as any).results), 'legacy direct call (alias) returns raw JSON');
check(Array.isArray(((await runMcpTool('list_spaces', {}, src)) as any).spaces), 'legacy direct call returns raw JSON');
await fails('monolith_read', { op: 'create_page', args: { title: 'x' } }, /monolith_write/, 'read tool refuses write ops');
await fails('monolith_read', { op: 'find_wrk' }, /did you mean 'find_work'/, 'unknown op suggests');
await fails('monolith_read', { op: 'list_pages', args: { space_id: 'golff' } }, /no space matching 'golff' — did you mean 'Golf app'\?/, 'fuzzy space error');
await fails('monolith_read', { op: 'find_work', args: { kind: 'zzz' } }, /kind must be todo\|bugs\|any/, 'enum error');
await fails('monolith_read', { op: 'get_page', args: { nope: 1, page_id: P } }, /unknown arg 'nope'.*get_page\(/, 'unknown arg error with usage');
await fails('monolith_write', { op: 'create_space', args: {} }, /create_space needs name/, 'missing required arg');
check((await say('monolith_read', { op: 'find_work', args: { space: 'golf', kind: 'bug', status: 'all' } })).includes('bugs'), 'enum fuzzy (bug → bugs) + fuzzy space');
check((await say('monolith_read', { op: 'list_pages', args: { space: 'Personal' } })).includes('Projects'), 'space name instead of id');
check((await say('monolith_read', { op: 'get_page', args: { page: 'Projects' } })).includes('"title":"Projects"'), 'page title instead of id');
// short ids round-trip
const lp = await say('monolith_read', { op: 'list_pages', args: { space_id: SP } });
const sid = /"id":"(#[A-Za-z0-9_-]+)"/.exec(lp)?.[1];
check(sid && sid.length <= 9 && !lp.includes(P), 'outputs carry short ids');
check(sid && (await say('monolith_read', { op: 'get_page', args: { id: sid } })).includes('"title"'), 'short id resolves on input (+ id alias)');
check(!/\bnull\b|\n {2}/.test(lp), 'minimal JSON (no nulls, no pretty-printing)');
// long bodies truncate unless full:true
await say('monolith_write', { op: 'update_page', args: { page_id: P, markdown: 'x'.repeat(5000), mode: 'append' } });
const shortBody = await say('monolith_read', { op: 'get_page', args: { page_id: P } });
const longBody = await say('monolith_read', { op: 'get_page', args: { page_id: P, full: true } });
check(shortBody.includes('pass full:true') && longBody.length > shortBody.length + 2000, 'body truncation + full');
const fl = await say('monolith_read', { op: 'list_spaces', args: { fields: 'name' } });
check(!fl.includes('storage') && fl.includes('"name"'), 'fields arg');

// find_work output budget: 12 tasks → 10 shown, ≤ 350 tokens
const budgetDb = (await run('create_database', { space_id: golfSpace.id, template: 'todo', title: 'Golf launch', include_starter_rows: false }, { quiet: true })).created.id;
for (let i = 0; i < 12; i++) await run('create_database_row', { database_id: budgetDb, title: `Launch checklist item number ${i + 1}`, properties: { Priority: i % 2 ? 'High' : 'Medium', Due: `2027-01-${String(10 + i).padStart(2, '0')}`, Assignee: 'me' } }, { quiet: true });
const fw = await say('monolith_read', { op: 'find_work', args: { database: 'Golf launch' } });
const fwTokens = Math.ceil(fw.length / 3.7);
console.log(`find_work (10 of 12 tasks): ${fwTokens} tokens\n${fw}`);
check(fw.split('\n').filter((l) => l.startsWith('#')).length === 10 && fw.includes('more: 2'), 'find_work caps at 10 with more');
check(fwTokens <= 350, `find_work 10 tasks ≤ 350 tokens (got ${fwTokens})`);

// auto presence: claim (no session) → any write refreshes → finish ends. 3 calls total.
const flowRow = /^(#[A-Za-z0-9_-]+) Launch checklist item number 2\b/m.exec(fw)?.[1] ?? 'Launch checklist item number 2';
const before = new Set(aiSessions.keys());
const cl = await say('monolith_write', { op: 'claim_task', args: { task: flowRow } });
const auto = [...aiSessions.values()].find((x) => !before.has(x.id));
check(cl.includes('In progress') && auto && !auto.endedAt && auto.agent === 'claude-code' && auto.task.startsWith('Launch checklist'), 'claim_task auto-starts a presence session');
aiSessions.set(auto!.id, { ...aiSessions.get(auto!.id)!, updatedAt: now() - 60_000 });
__agePresenceSession(auto!.id, 60_000);
await say('monolith_write', { op: 'note', args: { task: flowRow, markdown: 'progress' } });
check(now() - aiSessions.get(auto!.id)!.updatedAt < 5_000, 'any write refreshes the auto session');
await say('monolith_write', { op: 'finish_task', args: { task: flowRow, outcome: 'done', summary: 'Verified' } });
check(!!aiSessions.get(auto!.id)!.endedAt && aiSessions.get(auto!.id)!.outcome === 'done', 'finish_task ends the auto session');
await fails('monolith_write', { op: 'presence_update', args: { status: 'x' } }, /No live session/, 'presence_update without a session');
// claim race: an older rival session lands on the row between the check and our hold → we back off
const realUpsert = src.presence!.upsert;
let injected = false;
let rivalPage: string | null = null;
src.presence!.upsert = async (x) => {
  if (!injected && x.pageId) { injected = true; rivalPage = x.pageId; aiSessions.set('s-rival', { ...x, id: 's-rival', userId: 'u-maya', userName: 'Maya', agent: 'codex', agentLabel: 'Codex', startedAt: x.startedAt - 1000, endedAt: null }); }
  return realUpsert(x);
};
const raced = (await runMcpTool('claim_task', { task: 'Launch checklist item number 3' }, src)) as any;
src.presence!.upsert = realUpsert;
check(raced.error === 'claimed' && /Maya's Codex/.test(raced.message), 'claim race: younger claimant backs off');
check(rivalPage && [...aiSessions.values()].filter((x) => x.id !== 's-rival' && x.pageId === rivalPage && !x.endedAt).length === 0, 'claim race: our hold is released');
aiSessions.delete('s-rival');

// ── agent hooks (monolith_hook): one row per agent session, idle on stop, merge with the model's calls, revive ──
{
  const hook = (a: Record<string, unknown>) => runMcpTool('monolith_hook', { agent: 'claude-code', external_id: 'hk_test1', ...a }, src) as Promise<any>;
  await hook({ event: 'start', model: 'claude-opus-5-5' });
  const h1 = await hook({ event: 'prompt', task: 'Fix the login loop', project: 'golf-app', branch: 'main' });
  let hs = aiSessions.get(h1.session_id)!;
  check(hs && hs.externalId === 'hk_test1' && hs.task === 'Fix the login loop' && hs.model === 'claude-opus-5-5' && hs.project === 'golf-app' && hs.phase === 'working' && hs.scope === 'all', 'hook prompt starts a session (model from SessionStart)');
  await hook({ event: 'prompt', task: 'Fix the login loop', detail: 'Fix the login loop\r\n\r\n\r\nsee /home/john/app/auth.ts   for   the refresh\n' + 'x'.repeat(900) });
  hs = aiSessions.get(h1.session_id)!;
  check(hs.detail?.startsWith('Fix the login loop\n\nsee auth.ts for the refresh\nxxx') === true && hs.detail.length <= 800 && hs.detail.endsWith('…'), 'hook detail keeps line breaks, drops paths, is clipped');
  const h2 = await hook({ event: 'prompt', task: 'Now add tests' });
  check(h2.session_id === h1.session_id && aiSessions.get(h1.session_id)!.task === 'Now add tests', 'next prompt updates the same row');
  check(aiSessions.get(h1.session_id)!.detail == null, 'a new task without detail clears the old detail');
  await hook({ event: 'prompt', task: 'Now add tests', detail: 'Now add tests\nfor the refresh race' });
  await hook({ event: 'stop' });
  hs = aiSessions.get(h1.session_id)!;
  check(hs.phase === 'idle' && hs.status === 'Idle' && !hs.endedAt, 'stop = idle, not ended');
  check(hs.detail === 'Now add tests\nfor the refresh race', 'stop keeps the detail');
  await hook({ event: 'prompt', task: 'Now add tests' });
  await hook({ event: 'stop', asks: true });
  hs = aiSessions.get(h1.session_id)!;
  check(hs.phase === 'waiting' && hs.status === 'Needs your input', 'stop that asks the user = needs input');
  await hook({ event: 'beat' });
  await hook({ event: 'attention', kind: 'other' });
  check(aiSessions.get(h1.session_id)!.phase === 'working', 'idle reminders change nothing');
  await hook({ event: 'attention', kind: 'permission' });
  hs = aiSessions.get(h1.session_id)!;
  check(hs.phase === 'waiting' && hs.status === 'Needs your approval', 'permission prompt = needs approval');
  await hook({ event: 'beat' });
  check(aiSessions.get(h1.session_id)!.phase === 'working', 'heartbeat marks it working again');
  // The model claims a task: merges into the hook row instead of a second one.
  const n0 = aiSessions.size;
  const claimed = (await runMcpTool('claim_task', { task: 'Launch checklist item number 4' }, src)) as any;
  check(claimed.session_id === h1.session_id && aiSessions.size === n0 && !!aiSessions.get(h1.session_id)!.pageId, 'claim_task merges into the hook session');
  await hook({ event: 'prompt', task: 'something else' });
  check(aiSessions.get(h1.session_id)!.task.startsWith('Launch checklist'), 'a claimed task keeps its title on later prompts');
  await runMcpTool('finish_task', { task: 'Launch checklist item number 4', outcome: 'implemented_untested', summary: 'x' }, src);
  const h3 = await hook({ event: 'prompt', task: 'Next job' });
  check(h3.session_id !== h1.session_id, 'after finish_task the next prompt starts a new row');
  // Expired while idle (server sweep: no outcome) → the next event revives the same row.
  aiSessions.set(h3.session_id, { ...aiSessions.get(h3.session_id)!, phase: 'waiting', endedAt: now() - 1000, outcome: null, updatedAt: now() - 20 * 60_000 });
  __agePresenceSession(h3.session_id, 20 * 60_000);
  const h4 = await hook({ event: 'beat' });
  hs = aiSessions.get(h4.session_id)!;
  check(h4.session_id === h3.session_id && !hs.endedAt && hs.phase === 'working' && hs.task === 'Next job', 'an expired session is revived, not duplicated');
  await hook({ event: 'end' });
  check(!!aiSessions.get(h3.session_id)!.endedAt, 'SessionEnd ends it');
  check((await hook({ event: 'stop' })).session_id === undefined, 'stop without a live session does nothing');
  check(await hook({ event: 'prompt', external_id: '' }).then(() => false, () => true), 'hook without external_id is rejected');
  check(!MCP_TOOL_DEFS.some((t) => t.name === 'monolith_hook'), 'monolith_hook is not listed (zero tokens)');
}

// ── workspace-generic: presence scope + reads spanning Personal and every workspace ──
const W2 = (await run('create_workspace', { name: 'Northwind' }, { quiet: true })).created.id;
const nwGolf = newSpace({ name: 'Golf range', storage: 'cloud', userId: UID });
await src.write([{ type: 'space', id: nwGolf.id, spaceId: nwGolf.id, patch: { ...nwGolf, workspaceId: W2, visibility: 'open' } }]);
const myGolf = (await run('create_space', { name: 'Golf notes' }, { quiet: true })).created.id;
const nwDb = (await run('create_database', { space_id: nwGolf.id, template: 'todo', title: 'Tasks' }, { quiet: true })).created.id;
const nwRow = (await run('create_database_row', { database_id: nwDb, title: 'Book the range', properties: { Status: 'Not started' } }, { quiet: true })).created.id;
const myDb = (await run('create_database', { space_id: myGolf, template: 'todo', title: 'Swing drills' }, { quiet: true })).created.id;
await run('create_database_row', { database_id: myDb, title: 'Practice putting', properties: { Status: 'Not started' } }, { quiet: true });
// presence: no page and no workspace → visible across all workspaces; "personal" → owner only; a workspace narrows; a page wins
const pAll = (await run('presence_start', { task: 'Refactor the repo' })).session_id;
check(aiSessions.get(pAll)?.scope === 'all' && aiSessions.get(pAll)?.workspaceId === null && aiSessions.get(pAll)?.spaceId === null, 'page-less presence defaults to scope all');
check(/"scope":"all"/.test(texts.get('presence_start') ?? ''), 'presence_start reports its scope');
const pPriv = (await run('presence_start', { task: 'Private chore', workspace: 'personal' })).session_id;
check(aiSessions.get(pPriv)?.scope === 'owner', 'workspace "personal" → owner-only scope');
const pWs = (await run('presence_start', { task: 'Northwind job', workspace: 'north' })).session_id;
check(aiSessions.get(pWs)?.scope === 'workspace' && aiSessions.get(pWs)?.workspaceId === W2, 'workspace name → workspace scope (fuzzy)');
await run('presence_update', { session_id: pAll, status: 'Going private', workspace: 'personal' });
check(aiSessions.get(pAll)?.scope === 'owner', 'presence_update can change the scope');
const pPage = (await run('presence_start', { task: 'On a row', page_id: nwRow, workspace: 'personal' })).session_id;
check(aiSessions.get(pPage)?.scope === 'workspace' && aiSessions.get(pPage)?.workspaceId === W2 && aiSessions.get(pPage)?.spaceId === nwGolf.id, 'a page overrides the workspace arg');
await run('presence_start', { task: 'x', workspace: 'zzqq-no-such' }, { expectError: true });
for (const id of [pAll, pPriv, pWs, pPage]) await src.presence!.end(id, 'abandoned', null);
// find_work: ambiguous names list candidates; no filter spans everything with labels; workspace narrows
const amb = await run('find_work', { query: 'golf' });
check(amb?.ambiguous === 'golf' && amb.candidates.includes('[Personal › Golf notes]') && amb.candidates.includes('[Northwind › Golf range]'), 'find_work "golf" ambiguous → candidates');
check(/matches: .*\[Personal › Golf notes\]/.test(texts.get('find_work') ?? ''), 'ambiguity rendered tersely');
const fwPers = await run('find_work', { query: 'golf', workspace: 'personal' });
const pTasks = fwPers.groups.flatMap((g: any) => g.tasks);
check(pTasks.length === 1 && pTasks[0].where === '[Personal › Golf notes]', 'find_work workspace:"personal" narrows');
const fwAll = await run('find_work', { limit: 300 });
const allWhere = new Set(fwAll.groups.flatMap((g: any) => g.tasks.map((t: any) => t.where)));
check(allWhere.has('[Personal › Golf notes]') && allWhere.has('[Northwind › Golf range]'), 'find_work without filter spans Personal + workspaces');
check((texts.get('find_work') ?? '').includes('Tasks [Northwind › Golf range]'), 'find_work lines carry location labels');
const fwNw = await run('find_work', { workspace: 'Northwind' });
check(fwNw.groups.flatMap((g: any) => g.tasks).every((t: any) => t.where === '[Northwind › Golf range]') && fwNw.total === 1, 'find_work workspace filter');
await fails('monolith_read', { op: 'find_work', args: { space: 'golf' } }, /matches several spaces: .*\[Northwind › Golf range\]/, 'space name ambiguity lists candidates');
check((await say('monolith_read', { op: 'find_work', args: { space: 'golf', workspace: 'personal' } })).includes('Practice putting'), 'workspace narrows a space name');
// list_tasks / search / list_pages / query_db
const ltNw = await run('list_tasks', { workspace: 'northwind' });
check(ltNw.tasks.length === 1 && ltNw.tasks[0].where === '[Northwind › Golf range]', 'list_tasks workspace filter + label');
const ltAll = await run('list_tasks', { filter: 'open', limit: 200 });
check(new Set(ltAll.tasks.map((t: any) => t.where)).size > 1, 'list_tasks spans every workspace');
const sr = await run('search_pages', { query: 'range', workspace: 'all' });
check(sr.results.some((r: any) => r.where === '[Northwind › Golf range]'), 'search labels results');
const lpAll = await run('list_pages', {});
check(lpAll.spaces.length >= 3 && lpAll.spaces.some((x: any) => x.where === '[Northwind › Golf range]') && lpAll.spaces.some((x: any) => x.where === '[Personal › Golf notes]'), 'list_pages without space covers every space');
await fails('monolith_read', { op: 'query_db', args: { database: 'Tasks' } }, /matches several databases: .*\[Northwind › Golf range\]/, 'query_db ambiguous name lists located candidates');
check((await say('monolith_read', { op: 'query_db', args: { database: 'Tasks', workspace: 'Northwind' } })).includes('Book the range'), 'query_db workspace narrows the database name');
const actAll = await run('list_ai_activity', { workspace: 'all', history: true });
check(actAll.history?.length > 0, 'activity workspace:"all"');

const missing = MCP_TOOLS.filter((t) => !called.has(t));
const undef = MCP_TOOLS.filter((t) => !MCP_OP_DEFS.some((d) => d.name === t));
if (missing.length) { failures++; console.log('✗ tools not exercised:', missing.join(', ')); }
if (undef.length) { failures++; console.log('✗ tools without defs:', undef.join(', ')); }
console.log(`\n${called.size}/${MCP_TOOLS.length} ops exercised via monolith_read/monolith_write, ${MCP_TOOL_DEFS.length} tools, ${failures} failures`);
if (failures) throw new Error('mcp tool failures');
