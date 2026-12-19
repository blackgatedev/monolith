// ─────────────────────────────────────────────────────────────────────────────
// Client ⇄ Server sync + REST protocol. Server listens on PORT (default 8787).
// All JSON. Auth: `Authorization: Bearer <accessToken>` (JWT, 15 min) — refresh
// with refresh token (opaque, 60 days, rotating).
// ─────────────────────────────────────────────────────────────────────────────
import type { RbxPush } from './roblox';
import type { AnyRecord, ID, JoinRequest, Member, Role, User, Millis, WorkspaceMember, WorkspaceInvite, WorkspaceRole, WorkspaceRecord, AiSession, AiLastActive, AppNotification, DeviceActivity, DeviceInfo } from './types';

// ── Auth ────────────────────────────────────────────────────────────────────
export interface RegisterReq { username: string; email: string; name: string; password: string }
export interface LoginReq { login: string /* username or email */; password: string }
export interface AuthRes { user: User; accessToken: string; refreshToken: string; expiresAt: Millis }
export interface RefreshReq { refreshToken: string }
// POST /auth/register  RegisterReq → AuthRes   (409 { error:'username_taken'|'email_taken' })
// POST /auth/login     LoginReq    → AuthRes   (401 { error:'invalid_credentials' })
// POST /auth/refresh   RefreshReq  → AuthRes
// POST /auth/logout    RefreshReq  → { ok:true }
// GET  /me → User ;  PATCH /me Partial<Pick<User,'name'|'avatarAssetId'|'email'>> → User
// POST /me/password { current, next } → { ok:true }
// GET  /users/search?q= → Pick<User,'id'|'username'|'name'|'avatarAssetId'>[]  (only users sharing a space)

// ── Spaces & membership (server-authoritative, not generic sync) ────────────
// POST   /spaces                       { record: SpaceRecord } → SpaceRecord (creator becomes owner)
// GET    /spaces                       → { spaces: SpaceRecord[]; roles: Record<ID, Role> }
// POST   /spaces/join                  { inviteCode, message? } → { status:'pending'|'joined'; spaceId }
// GET    /spaces/:id/members           → Member[]
// PATCH  /spaces/:id/members/:userId   { role } → Member      (admin+; only owner can grant admin)
// DELETE /spaces/:id/members/:userId   → { ok }               (admin+, or self = leave)
// GET    /spaces/:id/requests          → JoinRequest[]        (admin+)
// POST   /spaces/:id/requests/:userId/approve { role?: Role } → Member
// POST   /spaces/:id/requests/:userId/deny    → { ok }
// POST   /spaces/:id/invite/rotate     → { inviteCode }      (admin+)
// DELETE /spaces/:id                   → { ok }              (owner)
export type { Member, JoinRequest, Role };

// ── Workspaces (server-authoritative membership) ────────────────────────────
// POST   /workspaces                          { record: WorkspaceRecord } → WorkspaceRecord (creator = owner, inviteCode generated)
// GET    /workspaces                          → { workspaces: WorkspaceRecord[]; roles: Record<ID, WorkspaceRole> }
//        (workspace record edits go through /sync/push; admin+ only; inviteCode/ownerId server-controlled)
// DELETE /workspaces/:id                      → { ok }   (owner; tombstones workspace + its spaces)
// POST   /workspaces/:id/transfer             { userId } → { ok }   (owner → another admin/member)
// POST   /workspaces/join                     { inviteCode, message? } → { status:'pending'|'joined'; workspaceId }
// POST   /workspaces/:id/leave                → { ok }   (owner must transfer first)
// GET    /workspaces/:id/members              → WorkspaceMember[]
// PATCH  /workspaces/:id/members/:userId      { role } → WorkspaceMember  (admin+; only owner grants/revokes admin)
// DELETE /workspaces/:id/members/:userId      → { ok }   (removes from all workspace spaces too)
// GET    /workspaces/:id/requests             → (JoinRequest & { workspaceId })[]   (admin+)
// POST   /workspaces/:id/requests/:userId/approve { role? } → WorkspaceMember
// POST   /workspaces/:id/requests/:userId/deny  → { ok }
// POST   /workspaces/:id/invite/rotate        → { inviteCode }
// POST   /workspaces/:id/invites              { login /* username or email */, role } → WorkspaceInvite
// GET    /me/invites                          → WorkspaceInvite[]
// POST   /me/invites/:id/accept | /decline    → { ok; workspaceId }
// GET    /workspaces/:id/spaces               → { spaces: SpaceRecord[]; memberOf: ID[] }  (open + restricted + my private; admins see all)
// POST   /spaces/:id/request-access           { message? } → { status:'pending'|'joined' }  (restricted spaces; open spaces join instantly)
// Effective space role = max(explicit space role, implicit role): workspace owner/admin → 'admin' on every space in it;
// workspace member → workspace.openSpaceRole on 'open' spaces; guests → explicit only.
// Sync pull includes `ws:<id>` scopes for workspaces I belong to and every space I can access (incl. implicit).
export type { WorkspaceMember, WorkspaceInvite, WorkspaceRole };

// ── AI presence & notifications ─────────────────────────────────────────────
// GET  /ai/sessions?workspaceId=&spaceId=&pageId=&userId=&before=&limit=  -> AiSession[] newest first
//      (history, persisted; active ones first when no `before`). Visibility follows AiSession.scope:
//      page → readers of its space; 'workspace' → members of workspaceId; 'all' → anyone sharing a workspace
//      with the owner; 'owner' → only the owner. `workspaceId=<id>` = sessions shown in that workspace
//      (its own + 'all' sessions of its members); `workspaceId=null` = Personal (no workspace, minus teammates' 'all').
// GET  /ai/last-active?workspaceId=         -> AiLastActive[] (one per user+agent visible to me; same workspace filter)
// POST /ai/sessions                         { session: AiSession } -> AiSession  (desktop relays page-less local-MCP sessions)
// POST /ai/sessions/:id/end                 { outcome, summary } -> AiSession | null
// GET  /ai/page/:pageId                     -> { active: AiSession[]; history: AiSession[] } (who worked on this row/page)
// Retention: keep 90 days of ended sessions (configurable AI_HISTORY_DAYS).
// GET  /notifications?before=&limit=        -> { items: AppNotification[]; unread: number }
// POST /notifications/read                  { ids?: ID[]; all?: boolean } -> { unread }
// POST /notifications                       { userId, kind, title, body, target? } -> AppNotification  (recipient must share a space/workspace)
// Server generates notifications for: task.assigned (assignee-role prop changed to you), task.statusChanged
// (rows you're assigned), ai.started / ai.finished (per recipient NotificationPrefs.aiActivity),
// join requests (admins), approvals/invites (requester), mentions (page-mention of a user in content).

// ── Devices & handoff ───────────────────────────────────────────────────────
// Login/register accept optional { device: { name, platform, appVersion } } → stored on the session.
// GET    /me/devices              → DeviceInfo[]
// PATCH  /me/devices/:id          { name } → DeviceInfo
// DELETE /me/devices/:id          → { ok }   (revokes that device's refresh family; its WS is closed with code 4401)
// GET    /me/activity             → DeviceActivity[]  (latest per device, last 24 h)
// Clients MUST flush the outbox immediately on window blur / visibility hidden / suspend so handoff sees fresh content.

// ── Generic record sync ─────────────────────────────────────────────────────
/**
 * A mutation is a field-level patch. Server merges per field using `fieldTs`
 * (last-writer-wins per top-level field, ties broken by clientId). This keeps
 * concurrent edits to *different* fields (title vs props vs content) safe.
 */
export interface Mutation {
  mid: ID; // client-generated mutation id (idempotency)
  type: AnyRecord['type'];
  id: ID;
  spaceId: string;
  /** Top-level fields to set. On first write must include full record. */
  patch: Record<string, any>;
  /** Client wall-clock ms when the edit happened; used for LWW. */
  ts: Millis;
  clientId: ID;
  /**
   * For structured fields of an existing record (object/array values such as a row's `props` or a database's
   * `database`): the value the writer started from. The server then merges 3-way (merge.ts): only what this
   * writer changed is applied, so concurrent edits of other cells, properties or views aren't overwritten.
   * Without it the field is plain LWW (older clients).
   */
  base?: Record<string, unknown>;
}

export interface MutationResult {
  mid: ID;
  ok: boolean;
  seq?: number;
  error?: 'forbidden' | 'not_found' | 'invalid' | 'conflict';
}

/** Server → client: the full current record after merge. */
export interface Change {
  record: AnyRecord;
  seq: number;
}

// POST /sync/push { mutations: Mutation[]; clientNow?: Millis /* client wall clock at send, for skew correction */ } → { results: MutationResult[]; cursor: number }
// GET  /sync/pull?since=<seq>&limit=1000 → { changes: Change[]; cursor: number; more: boolean }
//   Returns changes in every space the user is a member of + their `user:<id>` scope.
//   On newly-joined spaces client should pull with since=0 for that space:
// GET  /sync/pull?since=0&spaceId=<id>
// GET  /sync/snapshot/:spaceId → gzip(JSON { records: AnyRecord[]; cursor }) — fast initial load
// POST /sync/lookup { ids: ID[] (≤1000) } → { records: AnyRecord[] }  current server copy of each id the caller can
//   read (unknown/unreadable ids are omitted). Used by clients to self-heal records stuck on a wrong spaceId.
//
// Global pulls also return `removed?: ID[]`: records the caller could read that were MOVED (POST /pages/move)
// into a space they can't read, with the move's seq in (since, cursor]. Clients tombstone them locally
// (db.applyRemote, never the outbox). The same reaches online clients as WS { t:'removed', ids, cursor }.

// ── Page moves between spaces ───────────────────────────────────────────────
// POST /pages/move MovePagesReq → MovePagesRes & { records: AnyRecord[]; cursor: number }
//   Cloud → cloud true move that KEEPS ids (links, mentions, pins, AI history and Y history survive): the root and
//   every descendant (sub-pages, databases and their rows, trashed ones too) change `spaceId` in one transaction;
//   the root gets `parentId`/`sortKey`. Needs editor+ in BOTH spaces (403 'forbidden'); 404 unknown root/parent;
//   400 'same_space'. Asset records of the old space referenced by moved content (body images/files incl. Y state,
//   image icons/banners, `files` props) are copied into the new space (new ids, same sha256: no byte upload) and
//   the references rewritten (`assetMap` old → new) — asset reads stay gated by the asset's own space.
//   `records` = moved pages + new asset records. Fan-out: readers of the new space get normal `changes`;
//   readers of the old space who can't read the new one get { t:'removed' } (and `removed` on later pulls).
//   Patches still addressed to the old space (offline edits from another device) are applied to the moved record
//   when the author can edit its current space.
// Local ↔ cloud and local → local moves never reach this endpoint: local → local just patches `spaceId`; the
// others copy the subtree with new ids (full records + bodies + asset bytes), then tombstone the originals.
export interface MovePagesReq { rootId: ID; toSpaceId: string; parentId: ID | null; sortKey: string }
export interface MovePagesRes {
  /** 'move' = ids kept; 'copy' = new ids (see idMap), originals tombstoned; 'local' = local-only patch. */
  mode: 'move' | 'copy' | 'local';
  rootId: ID;
  /** old → new page ids (empty for 'move'/'local'). */
  idMap: Record<ID, ID>;
  /** old → new asset ids copied into the target space. */
  assetMap: Record<ID, ID>;
  /** pages moved or copied, root included */
  count: number;
}

// ── WebSocket /sync/ws?token=<accessToken> ──────────────────────────────────
export type ClientWsMsg =
  | { t: 'hello'; cursor: number; clientId: ID }
  | { t: 'push'; mutations: Mutation[] }
  | { t: 'presence'; pageId: ID | null } // which page I'm viewing
  | { t: 'aiPresence'; op: 'upsert'; session: AiSession } // desktop relays local-MCP presence for cloud spaces
  | { t: 'aiPresence'; op: 'end'; sessionId: ID; outcome: AiSession['outcome']; summary: string | null }
  | { t: 'activity'; activity: DeviceActivity } // throttled: on route change, focus change, every 15 s while focused, scroll idle 1 s
  | YClientMsg
  | { t: 'ping' };

// ── Real-time page bodies (Yjs) over the same socket ────────────────────────
// Every page body is a Y.Doc (XmlFragment "default", y-prosemirror encoding; see collab.ts).
// Payloads are base64 Yjs v1 updates / state vectors / y-protocols awareness updates.
//
//  client → { t:'ysub', pageId, sv }            subscribe (page opened). sv = my state vector ('' = I have no state).
//  server → { t:'ysync', pageId, update, sv, role, pending? }
//           update = everything I lack (sync step 2), sv = server state vector (sync step 1),
//           role = my effective role ('viewer' = read-only: updates will be rejected).
//           If the server held no state it seeds the body from `content` (deterministic seed, see
//           collab.ts) before answering, unless the record says another client already owns Y state
//           (`yjs: true`, recently written): then `pending: true` and the state streams in later.
//  client → { t:'yupdate', pageId, update, ref } my missing parts (diff against server sv) and then every
//           local change, incrementally. Allowed without a subscription (offline edits pushed on reconnect).
//  server → { t:'yack', pageId, ref }           persisted (append log + periodic compaction) and fanned out
//  server → { t:'yerror', pageId, ref?, error }  'forbidden' (viewer / no access) | 'not_found' | 'invalid'
//  server → { t:'yupdate', pageId, update }      someone else's change (only to subscribers, never echoed)
//  both   → { t:'yaware', pageId, update }       awareness (cursor, selection, user {id,name,color}). The
//           server relays to the page's other subscribers, sends current states on subscribe and
//           removes a socket's states when it unsubscribes or disconnects.
//  client → { t:'yunsub', pageId }              page closed
// Clients learn the server speaks this via { t:'welcome', features:['yjs'] } right after connecting.
// The server derives `PageRecord.content` from the Y state (debounced) and broadcasts it as a normal change.
export type YClientMsg =
  | { t: 'ysub'; pageId: ID; sv: string }
  | { t: 'yunsub'; pageId: ID }
  | { t: 'yupdate'; pageId: ID; update: string; ref: number }
  | { t: 'yaware'; pageId: ID; update: string };

export type YServerMsg =
  | { t: 'ysync'; pageId: ID; update: string; sv: string; role: Role; pending?: boolean }
  | { t: 'yupdate'; pageId: ID; update: string }
  | { t: 'yack'; pageId: ID; ref: number }
  | { t: 'yerror'; pageId: ID; ref?: number; error: 'forbidden' | 'not_found' | 'invalid' }
  | { t: 'yaware'; pageId: ID; update: string };

export type ServerWsMsg =
  | { t: 'changes'; changes: Change[]; cursor: number }
  | { t: 'pushResult'; results: MutationResult[]; cursor: number }
  | { t: 'presence'; spaceId: ID; users: { userId: ID; name: string; pageId: ID | null; color: string }[] }
  | { t: 'membership'; scope?: 'space' | 'workspace'; spaceId: ID; spaceName?: string; event: 'joined' | 'removed' | 'requested' | 'approved' | 'roleChanged' | 'featuresChanged' }
  | { t: 'aiPresence'; sessions: AiSession[]; lastActive: AiLastActive[] } // snapshot on connect (active sessions + last-active per AI)
  | { t: 'aiPresenceUpdate'; session: AiSession } // endedAt set when finished
  | { t: 'notification'; notification: AppNotification }
  | { t: 'devices'; activities: DeviceActivity[] } // snapshot on connect + whenever another device of mine updates
  | { t: 'welcome'; features: string[] } // right after connect; 'yjs' = real-time page bodies (see below)
  | { t: 'removed'; ids: ID[]; cursor: number } // records moved out of my reach (POST /pages/move): tombstone locally
  // A user's public profile changed (name / picture): sent to the user's own devices and everyone sharing a space or workspace.
  | { t: 'profile'; user: Pick<User, 'id' | 'username' | 'name' | 'avatarAssetId'> }
  | YServerMsg
  | RbxPush // Roblox analytics: sync progress / insights changed for a game you can read
  | { t: 'pong' };

// ── Assets ──────────────────────────────────────────────────────────────────
// PUT  /assets/:id  (raw body, Content-Type = mime, header X-Space-Id, X-Asset-Name) → AssetRecord
// GET  /assets/:id  → bytes (auth required; must be member of asset's space). Cache-Control immutable.
// Assets are content-addressed by sha256 on disk; record id is a nanoid.

// ── MCP (Model Context Protocol) ────────────────────────────────────────────
// POST /mcp  Streamable HTTP transport. Auth: Bearer <personal access token>.
// POST /me/tokens { name } → { id, token }  ;  GET /me/tokens ; DELETE /me/tokens/:id
// The desktop app ALSO exposes a local MCP endpoint (127.0.0.1) for local spaces.
// Both servers expose exactly TWO tools (MCP_TOOL_NAMES): `monolith_read` and `monolith_write`,
// each taking `{ op, args? }`. MCP_OPS are the operations (legacy tool names, still accepted
// directly by runMcpTool for back-compat). `monolith_read {op:"help"}` documents them.
export const MCP_OPS = [
  // ── spaces & sharing ──
  'list_spaces', 'get_space', 'create_space', 'update_space', 'delete_space', 'join_space', 'leave_space',
  'list_members', 'set_member_role', 'remove_member', 'list_join_requests', 'approve_join_request',
  'deny_join_request', 'rotate_invite_code',
  // ── pages ──
  'search_pages', 'list_pages', 'get_page', 'create_page', 'update_page', 'move_page', 'duplicate_page',
  'delete_page', 'restore_page', 'list_trash', 'pin_page', 'unpin_page', 'list_recent', 'export_page_markdown',
  // ── databases: schema & views ──
  'create_database', 'get_database_schema', 'add_property', 'update_property', 'delete_property',
  'create_view', 'update_view', 'delete_view', 'set_active_view', 'add_row_template', 'delete_row_template',
  // ── databases: rows ──
  'query_database', 'create_database_row', 'update_database_row', 'bulk_update_rows', 'delete_database_row',
  // ── tasks ──
  'list_tasks', 'create_task', 'complete_task',
  // ── assets, icons, banners ──
  'upload_asset', 'set_icon', 'set_banner',
  // ── home, settings, profile ──
  'get_settings', 'update_home', 'update_theme', 'set_inbox_database', 'get_profile', 'update_profile',
  // ── device-only (desktop local endpoint) ──
  'list_backups', 'create_backup', 'restore_backup', 'sync_now', 'google_calendar_sync_now',
  // ── calendar URL subscriptions (desktop: fetches happen on the user's device) ──
  'list_calendar_feeds', 'subscribe_calendar_url', 'sync_calendar_feed', 'remove_calendar_feed',
  // ── OneDrive / SharePoint (desktop: the OneDrive app's local sync folders) ──
  'list_onedrive', 'open_onedrive_file',
  // ── workspaces (organizations) ──
  'list_workspaces', 'get_workspace', 'create_workspace', 'update_workspace', 'delete_workspace',
  'join_workspace', 'leave_workspace', 'list_workspace_members', 'set_workspace_role', 'remove_workspace_member',
  'list_workspace_requests', 'approve_workspace_request', 'deny_workspace_request', 'invite_to_workspace',
  'list_invites', 'accept_invite', 'decline_invite', 'transfer_workspace', 'browse_workspace_spaces',
  'request_space_access', 'switch_workspace',
  // ── AI presence & task workflow ──
  'whoami', 'presence_start', 'presence_update', 'presence_end', 'list_ai_activity',
  'claim_task', 'finish_task', 'add_task_note', 'find_work',
  // ── notifications ──
  'list_notifications', 'mark_notifications_read', 'notify_user',
  // ── devices & handoff ──
  'list_devices', 'get_last_activity',
  // ── templates ──
  'list_templates', 'create_from_template', 'save_as_template',
] as const;
export type McpOpName = (typeof MCP_OPS)[number];
/** @deprecated use MCP_OPS (kept as an alias). */
export const MCP_TOOLS = MCP_OPS;
export const MCP_TOOL_NAMES = ['monolith_read', 'monolith_write'] as const;
export type McpToolName = McpOpName | (typeof MCP_TOOL_NAMES)[number];

export const DEFAULT_SERVER_PORT = 8787;

// ── MCP tool runtime abstraction ────────────────────────────────────────────
// Implemented by: server (over SQLite, per-user permissions) and desktop UI
// (over the local store, for the 127.0.0.1 MCP endpoint). Tools in mcp-tools.ts
// are written ONLY against this interface.
import type { RecordType as _RT, SpaceRecord as _SR, AssetRecord as _AR } from './types';
import type { BackupInfo } from './bridge';
export interface RecordSource {
  userId: ID;
  listSpaces(): Promise<_SR[]>;
  query(q: { type?: _RT; spaceId?: string; parentId?: ID | null; includeDeleted?: boolean }): Promise<AnyRecord[]>;
  get(id: ID): Promise<AnyRecord | null>;
  /** Field patches; full record required on create. Returns merged records. Throws 'forbidden'. */
  write(items: { type: _RT; id: ID; spaceId: string; patch: Record<string, unknown> }[]): Promise<AnyRecord[]>;
  search(text: string, limit?: number): Promise<{ id: ID; title: string; snippet: string; spaceId: string }[]>;

  // Optional capabilities. A tool whose capability is absent returns
  // { error: 'unavailable', reason } (e.g. membership tools on a local-only profile).
  /** Server-authoritative space/membership operations (cloud). Local spaces are created via write(). */
  spaces?: {
    create(record: _SR): Promise<_SR>; // cloud spaces (server assigns invite code)
    delete(spaceId: ID): Promise<void>;
    join(inviteCode: string, message?: string): Promise<{ status: 'pending' | 'joined'; spaceId: ID }>;
    leave(spaceId: ID): Promise<void>;
    members(spaceId: ID): Promise<Member[]>;
    setRole(spaceId: ID, userId: ID, role: Role): Promise<Member>;
    removeMember(spaceId: ID, userId: ID): Promise<void>;
    requests(spaceId: ID): Promise<JoinRequest[]>;
    approve(spaceId: ID, userId: ID, role?: Role): Promise<Member>;
    deny(spaceId: ID, userId: ID): Promise<void>;
    rotateInvite(spaceId: ID): Promise<string>;
  };
  /** Cross-space page move (root + all descendants) with the app's semantics: cloud→cloud keeps ids,
   *  local↔cloud copies with new ids and tombstones the originals (see "Page moves"). */
  pages?: {
    move(req: MovePagesReq): Promise<MovePagesRes>;
  };
  assets?: {
    /** Store bytes and create the asset record in `spaceId` (use `user:<id>` for avatars). */
    upload(input: { spaceId: string; name: string; mime: string; bytes: Uint8Array }): Promise<_AR>;
  };
  profile?: {
    get(): Promise<User>;
    update(patch: Partial<Pick<User, 'name' | 'email' | 'avatarAssetId'>>): Promise<User>;
  };
  workspaces?: {
    list(): Promise<{ workspaces: WorkspaceRecord[]; roles: Record<ID, WorkspaceRole> }>;
    create(record: WorkspaceRecord): Promise<WorkspaceRecord>;
    delete(id: ID): Promise<void>;
    transfer(id: ID, userId: ID): Promise<void>;
    join(inviteCode: string, message?: string): Promise<{ status: 'pending' | 'joined'; workspaceId: ID }>;
    leave(id: ID): Promise<void>;
    members(id: ID): Promise<WorkspaceMember[]>;
    setRole(id: ID, userId: ID, role: WorkspaceRole): Promise<WorkspaceMember>;
    removeMember(id: ID, userId: ID): Promise<void>;
    requests(id: ID): Promise<(JoinRequest & { workspaceId: ID })[]>;
    approve(id: ID, userId: ID, role?: WorkspaceRole): Promise<WorkspaceMember>;
    deny(id: ID, userId: ID): Promise<void>;
    invite(id: ID, login: string, role: WorkspaceRole): Promise<WorkspaceInvite>;
    invites(): Promise<WorkspaceInvite[]>;
    respondInvite(inviteId: ID, accept: boolean): Promise<{ workspaceId: ID }>;
    spaces(id: ID): Promise<{ spaces: _SR[]; memberOf: ID[] }>;
    requestSpaceAccess(spaceId: ID, message?: string): Promise<{ status: 'pending' | 'joined' }>;
  };
  /** AI presence. client() returns MCP initialize clientInfo when available. */
  presence?: {
    client(): { name: string; version: string } | null;
    upsert(session: AiSession): Promise<AiSession>;
    end(sessionId: ID, outcome: AiSession['outcome'], summary: string | null): Promise<AiSession | null>;
    /** Empty filter = the caller's own active sessions (`everyone: true` = every visible one). `history: true` includes ended sessions.
     *  `workspaceId` = sessions shown in that workspace (null = Personal), same rules as GET /ai/sessions. */
    list(filter: { workspaceId?: ID | null; spaceId?: string; pageId?: ID; userId?: ID; history?: boolean; limit?: number; everyone?: boolean }): Promise<AiSession[]>;
    lastActive(filter: { workspaceId?: ID | null }): Promise<AiLastActive[]>;
  };
  notifications?: {
    list(opts: { unreadOnly?: boolean; limit?: number }): Promise<{ items: AppNotification[]; unread: number }>;
    markRead(ids: ID[] | 'all'): Promise<number>;
    /** Notify another member (e.g. "needs your input"). Server validates a shared space. */
    send(n: Omit<AppNotification, 'id' | 'createdAt' | 'readAt'>): Promise<AppNotification>;
  };
  devices?: {
    list(): Promise<DeviceInfo[]>;
    activity(): Promise<DeviceActivity[]>;
  };
  /** Desktop app only. */
  device?: {
    backups(): Promise<BackupInfo[]>;
    createBackup(): Promise<BackupInfo>;
    restoreBackup(id: string): Promise<{ records: number; assets: number }>;
    syncNow(): Promise<void>;
    googleSyncNow(): Promise<void>;
  };
  /** ICS/webcal subscriptions (desktop only: the server never fetches feed URLs on the user's behalf). */
  calendar?: {
    list(): Promise<import('./types').CalendarFeed[]>;
    subscribe(input: { url: string; name?: string; mode?: 'events' | 'tasks'; databaseId?: ID | null; refreshMinutes?: number; once?: boolean }): Promise<{ feed: import('./types').CalendarFeed | null; result: CalendarSyncResult }>;
    sync(feedId?: ID): Promise<CalendarSyncResult[]>;
    remove(feedId: ID, removeItems: boolean): Promise<{ removed: number }>;
  };
  /** OneDrive / SharePoint folders synced by the OneDrive desktop app (desktop only). */
  onedrive?: {
    roots(): Promise<import('./bridge').OneDriveRoot[]>;
    list(path: string): Promise<import('./bridge').OneDriveEntry[]>;
    /** md/txt → page linked two-way; docx → imported page; other files → attachment page. */
    open(path: string, target: { spaceId?: ID; parentId?: ID | null }): Promise<{ page: { id: ID; title: string }; mode: 'sync' | 'import' }>;
  };
}
export interface CalendarSyncResult { feedId: ID; status: 'ok' | 'unchanged' | 'skipped' | 'error'; created: number; updated: number; removed: number; restored: number; total: number; databaseId: ID | null; error?: string }
export interface McpToolDef { name: McpToolName; description: string; inputSchema: Record<string, unknown> /* JSON Schema */ }

/** GET /me/tokens item. */
export interface PersonalAccessTokenInfo { id: ID; name: string; prefix: string; createdAt: Millis; lastUsedAt: Millis | null }
