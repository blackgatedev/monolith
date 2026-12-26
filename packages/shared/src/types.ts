// ─────────────────────────────────────────────────────────────────────────────
// Monolith shared domain model. Used by server, desktop main, and renderer.
// Every synced entity is a "record" with a common envelope.
// ─────────────────────────────────────────────────────────────────────────────

export type ID = string; // nanoid(21)
export type Millis = number; // epoch ms

// ── Icons & banners ─────────────────────────────────────────────────────────
export type Icon =
  | { type: 'emoji'; value: string }
  | { type: 'lucide'; name: string; color?: string } // name = lucide-react export name, e.g. "Rocket"
  | { type: 'image'; assetId: ID }
  | null;

/**
 * Procedurally rendered banners (no asset needed). Renderer owns the art.
 * Single source of truth, in picker order (newest first). Append-only: synced records reference these names,
 * and every renderer must tolerate a name it doesn't know (fall back to 'dune').
 */
export const BANNER_PRESET_NAMES = [
  'chrome', 'borealis', 'silk', 'synthwave', 'warp', 'ocean', 'lava', 'galaxy', 'rain', 'caustics', 'fireflies', 'tunnel',
  'ink', 'flow', 'planet', 'sunset', 'plasma', 'smoke', 'cascade', 'contour', 'crystal', 'eclipse', 'opal', 'orbit',
  'dune', 'aurora', 'monolith', 'nebula', 'tide', 'ember', 'mist', 'grid',
] as const;
export type BannerPreset = (typeof BANNER_PRESET_NAMES)[number];
export const isBannerPreset = (s: unknown): s is BannerPreset => typeof s === 'string' && (BANNER_PRESET_NAMES as readonly string[]).includes(s);

export type Banner =
  | { type: 'image'; assetId: ID; offsetY: number /* 0..100 focal point */ }
  | { type: 'preset'; name: BannerPreset }
  | { type: 'gradient'; css: string }
  | null;

// ── Users ───────────────────────────────────────────────────────────────────
export interface User {
  id: ID;
  username: string; // unique, [a-z0-9_.]{3,32}
  email: string;
  name: string;
  avatarAssetId: ID | null; // asset lives in the user's "profile" scope (spaceId = `user:${id}`)
  createdAt: Millis;
}

export type Role = 'owner' | 'admin' | 'editor' | 'viewer';

export interface Member {
  spaceId: ID;
  userId: ID;
  role: Role;
  joinedAt: Millis;
  user?: Pick<User, 'id' | 'username' | 'name' | 'avatarAssetId'>;
  /** GET /spaces/:id/members lists EFFECTIVE members: 'space' = explicit membership (role may be raised by the
   *  workspace), 'workspace' = implicit access (workspace owner/admin on any space, members on open spaces). */
  via?: 'space' | 'workspace';
}

export interface JoinRequest {
  spaceId: ID;
  userId: ID;
  message: string;
  createdAt: Millis;
  user?: Pick<User, 'id' | 'username' | 'name' | 'avatarAssetId'>;
}

// ── Records (synced) ────────────────────────────────────────────────────────
export type RecordType = 'workspace' | 'space' | 'page' | 'asset' | 'settings';

export interface RecordBase {
  id: ID;
  type: RecordType;
  /** Owning space. For 'space' records spaceId === id. For per-user settings: `user:${userId}`. */
  spaceId: string;
  createdAt: Millis;
  updatedAt: Millis;
  createdBy: ID;
  updatedBy: ID;
  deleted: boolean; // tombstone; kept for sync
  /** Server sequence number of last applied change (0 = never synced / local-only). */
  seq: number;
}

// ── Workspaces (organizations, e.g. "Blackgate") ────────────────────────────
// A workspace groups spaces + people under one company. Always cloud.
// The user's Personal area is NOT a record: spaces with workspaceId === null.
// Workspace records use spaceId = `ws:<workspaceId>` (readable by all workspace members).
export type WorkspaceRole = 'owner' | 'admin' | 'member' | 'guest';

export interface WorkspaceRecord extends RecordBase {
  type: 'workspace';
  name: string;
  description: string;
  icon: Icon; // company logo
  banner: Banner;
  ownerId: ID;
  /** Server-controlled. Share link/code; joiners create a request unless auto-approved. */
  inviteCode: string | null;
  requireApproval: boolean;
  /** Role given to people who join via invite code. */
  defaultRole: 'member' | 'guest';
  /** Seeded into new members' home for this workspace. */
  defaultHome: HomeConfig | null;
  /** Role that workspace members get implicitly in 'open' spaces. */
  openSpaceRole: Exclude<Role, 'owner'>;
  /** Feature toggles set by owners/admins. A missing key means the default in WORKSPACE_FEATURES. */
  features?: WorkspaceFeatures;
}

/**
 * Per-workspace feature toggles (owner/admin only). `admins: true` = owners and admins are exempt
 * (the switch governs members and guests). Append-only: records reference these ids.
 */
export const WORKSPACE_FEATURES = [
  { id: 'aiPresence', default: true, admins: false },     // AI agents' live activity is shown to the workspace (server: ai.ts)
  { id: 'aiEdits', default: true, admins: true },         // members' AI tools (MCP) may write; off = read-only (server: mcp.ts, desktop: mcp-host)
  { id: 'liveCursors', default: true, admins: false },    // collaborators' carets and "who's here" in page bodies (server: ydocs.ts)
  { id: 'inviteCode', default: true, admins: false },     // joining with the workspace invite code (server: workspaces.join)
  { id: 'memberInvites', default: false, admins: true },  // members may invite people (server: workspaces.invite)
  { id: 'memberSpaces', default: true, admins: true },    // members may create spaces (server: createSpace)
  { id: 'memberDatabases', default: true, admins: true }, // members may create/delete databases in workspace spaces (server: records)
  { id: 'memberTemplates', default: true, admins: true }, // members may save workspace templates (server: records)
  { id: 'export', default: true, admins: true },          // Markdown/Word/PDF export of workspace pages (desktop)
  { id: 'github', default: true, admins: false },         // GitHub panel while this workspace is active (desktop)
  { id: 'onedrive', default: true, admins: false },       // OneDrive / SharePoint browser (desktop)
  { id: 'discord', default: true, admins: false },        // Discord panel (desktop)
  { id: 'calendarFeeds', default: true, admins: false },  // Google Calendar / ICS feeds syncing into workspace databases (desktop)
  { id: 'roblox', default: true, admins: false },         // Roblox analytics for games shared with this workspace (server: roblox, desktop)
] as const;
export type WorkspaceFeature = (typeof WORKSPACE_FEATURES)[number]['id'];
export type WorkspaceFeatures = Partial<Record<WorkspaceFeature, boolean>>;
export const WORKSPACE_FEATURE_IDS: readonly WorkspaceFeature[] = WORKSPACE_FEATURES.map((f) => f.id);

/** Effective value of a feature (missing record/key = default). */
export function workspaceFeatureOn(ws: { features?: WorkspaceFeatures | null } | null | undefined, f: WorkspaceFeature): boolean {
  const v = ws?.features?.[f];
  return typeof v === 'boolean' ? v : WORKSPACE_FEATURES.find((x) => x.id === f)!.default;
}

/** Whether `role` may use `f` in this workspace (owners/admins bypass member-scoped switches). */
export function workspaceAllows(ws: { features?: WorkspaceFeatures | null } | null | undefined, f: WorkspaceFeature, role: WorkspaceRole | null | undefined): boolean {
  if (workspaceFeatureOn(ws, f)) return true;
  const def = WORKSPACE_FEATURES.find((x) => x.id === f)!;
  return def.admins && (role === 'owner' || role === 'admin');
}

/** Keep only known feature ids with boolean values (null when nothing valid). */
export function sanitizeWorkspaceFeatures(v: unknown): WorkspaceFeatures | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: WorkspaceFeatures = {};
  for (const id of WORKSPACE_FEATURE_IDS) {
    const x = (v as Record<string, unknown>)[id];
    if (typeof x === 'boolean') out[id] = x;
  }
  return Object.keys(out).length ? out : null;
}

export interface WorkspaceMember {
  workspaceId: ID;
  userId: ID;
  role: WorkspaceRole;
  joinedAt: Millis;
  user?: Pick<User, 'id' | 'username' | 'name' | 'avatarAssetId' | 'email'>;
}

export interface WorkspaceInvite {
  id: ID;
  workspaceId: ID;
  workspaceName: string;
  workspaceIcon: Icon;
  invitedBy: Pick<User, 'id' | 'username' | 'name'>;
  role: WorkspaceRole;
  createdAt: Millis;
}

/**
 * Space visibility inside a workspace:
 *  - open:       every workspace member (not guests) can see + use it with `openSpaceRole`
 *  - restricted: listed in "Browse spaces"; joining needs space-admin approval
 *  - private:    invisible unless explicitly a member (workspace owner/admins can still manage it)
 * Personal spaces (workspaceId null) are always effectively private.
 */
export type SpaceVisibility = 'open' | 'restricted' | 'private';

export type StorageMode = 'local' | 'cloud';

export interface SpaceRecord extends RecordBase {
  type: 'space';
  /** null = Personal. Spaces in a workspace are always storage 'cloud'. */
  workspaceId?: ID | null;
  visibility?: SpaceVisibility; // default 'private'
  name: string;
  description: string;
  icon: Icon;
  banner: Banner;
  storage: StorageMode;
  ownerId: ID;
  /** Cloud only. Share this code; joiners create a JoinRequest that admins approve. */
  inviteCode: string | null;
  /** If false, joining via code is instant as 'editor' (no approval). Default true. */
  requireApproval: boolean;
  sortKey: string;
}

export type PageKind = 'page' | 'database';

export interface PageRecord extends RecordBase {
  type: 'page';
  /** Parent page (tree). null = top level in space. Database rows have parentId = database page id. */
  parentId: ID | null;
  kind: PageKind;
  title: string;
  icon: Icon;
  banner: Banner;
  /** TipTap/ProseMirror JSON document. Rows and pages both have a body.
   *  When `yjs` is set this is a derived snapshot: the body's source of truth is the page's Y.Doc (see collab.ts). */
  content: unknown | null;
  /** The body lives in a Yjs document (set by Yjs-aware clients and by the server once it holds Y state).
   *  A page patch carrying `yjs: true` marks its `content` as a derived snapshot: a server that holds the Y state
   *  ignores that content; content patches without it are applied to the Y.Doc as a merge. */
  yjs?: boolean;
  /** Only for kind==='database'. */
  database: DatabaseSchema | null;
  /** Only for rows (parent is a database): values keyed by PropertyDef.id.
   *  Keys starting with `sys.` (e.g. `sys.gcal.id`) are system values, not schema properties:
   *  preserve them verbatim and never display them. */
  props: Record<ID, PropertyValue>;
  /** Fractional index for ordering siblings. */
  sortKey: string;
  fullWidth: boolean;
  font: 'sans' | 'serif' | 'mono';
  /** Template the page was created from, for analytics/UI only. */
  template: string | null;
  /** True if this page/database is a saved template (shown in the New gallery, hidden from normal trees/search).
   *  Personal-space templates = "Your templates"; templates in a workspace space = "Workspace templates". */
  isTemplate?: boolean;
  /** Linked external file (e.g. a OneDrive markdown file opened in Monolith). Optional, synced verbatim. */
  external?: PageExternalLink | null;
}

/** A page opened from a file in a cloud-synced folder. Only the device that linked it (`clientId`) reads and
 *  writes the file; other devices just show the chip. `mode: 'sync'` = two-way markdown, 'import' = one-way copy. */
export interface PageExternalLink {
  provider: 'onedrive';
  /** Absolute path on the linking device. */
  path: string;
  /** File name, for display on other devices. */
  name: string;
  mode: 'sync' | 'import';
  clientId: ID;
  /** Device label of the linking device, for display. */
  device?: string;
  linkedAt: Millis;
  /** Last successful sync (read or write) on the linking device. */
  syncedAt: Millis;
}

export interface AssetRecord extends RecordBase {
  type: 'asset';
  name: string;
  mime: string;
  size: number;
  sha256: string;
  width?: number;
  height?: number;
}

/** One per user (spaceId = `user:${userId}`, id = `settings:${userId}`). Synced if cloud account. */
export interface SettingsRecord extends RecordBase {
  type: 'settings';
  home: HomeConfig; // Personal home
  /** Per-workspace home overrides, keyed by workspaceId. */
  workspaceHomes?: Record<ID, HomeConfig>;
  /** null = Personal. */
  activeWorkspaceId?: ID | null;
  pinned: ID[]; // page ids, in sidebar order
  /**
   * First-run starter content (the "Getting started" page, Tasks, default pins) was created once for this user.
   * Synced, so starter pins are never re-added on another device or after the user unpins them.
   */
  seeded?: boolean;
  /** The user's order of workspaces in the switcher (ids). Missing ids fall back to the default (by name). */
  workspaceOrder?: ID[];
  recent: { id: ID; at: Millis }[]; // max 50
  theme: { accent: string; density: 'compact' | 'comfortable'; reduceMotion: boolean; introEnabled: boolean };
  /** Database row-creation target for Quick Capture. */
  inboxDatabaseId: ID | null;
  google: { calendarDatabaseId: ID | null; calendarIds: string[] } ;
  /** Google Calendar setup for each workspace (`google` is Personal's). */
  workspaceGoogle?: Record<ID, { calendarDatabaseId: ID | null; calendarIds: string[] }>;
  notifications?: NotificationPrefs;
  /** ICS/iCal/webcal subscriptions. Synced with the settings record so every device shares them. */
  calendarFeeds?: CalendarFeed[];
}

/** A calendar URL subscription (ICS). `url` is a secret (often carries a private token): never log or show it in full. */
export interface CalendarFeed {
  id: ID;
  url: string;
  name: string;
  color: Color;
  /** Database rows are written to; null = auto-create one on first sync. */
  targetDatabaseId: ID | null;
  /** events = calendar rows; tasks = todo rows (due role, status never overwritten after first import). */
  mode: 'events' | 'tasks';
  refreshMinutes: number; // default 30
  enabled: boolean;
  lastSyncAt: Millis | null;
  lastError: string | null;
  etag: string | null;
  lastModified: string | null;
  /** What happens to rows whose event left the feed: archive (soft delete, default) or mark "Removed from feed". */
  onRemove?: 'archive' | 'mark';
  /** Space used when the target database is auto-created. */
  spaceId?: string | null;
  /** Last time the body was actually parsed (a 304 doesn't count); forces a full fetch daily so recurrences roll forward. */
  lastParsedAt?: Millis | null;
  lastCount?: number;
}

export type AnyRecord =WorkspaceRecord | SpaceRecord | PageRecord | AssetRecord | SettingsRecord;

// ── Home customization ──────────────────────────────────────────────────────
export type WidgetType = 'pinned' | 'recent' | 'today' | 'quickCapture' | 'upcoming' | 'spaces' | 'clock' | 'stats' | 'aiActivity' | 'roblox';

export interface HomeWidget {
  id: ID;
  type: WidgetType;
  column: 'main' | 'side';
  collapsed?: boolean;
}

export interface HomeConfig {
  banner: Banner; // default { type:'preset', name:'dune' }
  eyebrow: string; // default "GOOD {timeOfDay}, {firstName}" — tokens interpolated
  title: string; // default "Your workspace."
  quickActions: QuickAction[];
  widgets: HomeWidget[];
}

export type QuickAction = 'blank' | 'database' | 'calendar' | 'board' | 'todo' | 'bugs' | 'journal' | 'import';

// ── Databases ───────────────────────────────────────────────────────────────
export type PropertyType =
  | 'title' // the row's PageRecord.title (exactly one per schema, id 'title')
  | 'text'
  | 'number'
  | 'select'
  | 'multiSelect'
  | 'status'
  | 'date'
  | 'person'
  | 'checkbox'
  | 'url'
  | 'email'
  | 'phone'
  | 'createdTime'
  | 'createdBy'
  | 'updatedTime'
  | 'updatedBy'
  | 'relation'
  | 'files';

export type Color = 'gray' | 'brown' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'pink' | 'red' | 'default';

export interface SelectOption {
  id: ID;
  name: string;
  color: Color;
  /** status only */
  group?: 'todo' | 'inProgress' | 'complete';
}

/** Semantic hints so cross-database features (Today widget, calendar sync) work. */
export type PropertyRole = 'due' | 'done' | 'status' | 'assignee' | 'priority' | 'labels';

export interface PropertyDef {
  id: ID;
  name: string;
  type: PropertyType;
  icon?: Icon;
  role?: PropertyRole;
  options?: SelectOption[]; // select | multiSelect | status
  numberFormat?: 'number' | 'percent' | 'dollar' | 'euro';
  dateFormat?: 'relative' | 'short' | 'long' | 'iso';
  includeTime?: boolean;
  relationDatabaseId?: ID;
  /** System/internal property: never shown in views or property panels. */
  hidden?: boolean;
}

export type PropertyValue =
  | string // text, url, email, phone, select (option id), status (option id)
  | number
  | boolean
  | string[] // multiSelect option ids, person user ids, relation page ids, files asset ids
  | DateValue
  | null;

export interface DateValue {
  start: Millis;
  end?: Millis | null;
  allDay: boolean;
}

export type ViewType = 'table' | 'board' | 'calendar' | 'list' | 'gallery' | 'timeline';

export interface FilterRule {
  propertyId: ID;
  op: 'is' | 'isNot' | 'contains' | 'notContains' | 'isEmpty' | 'isNotEmpty' | 'before' | 'after' | 'onOrBefore' | 'onOrAfter' | 'gt' | 'lt' | 'checked' | 'unchecked';
  value?: unknown;
}

export interface SortRule {
  propertyId: ID;
  dir: 'asc' | 'desc';
}

export interface ViewDef {
  id: ID;
  name: string;
  type: ViewType;
  filters: FilterRule[];
  filterMode: 'and' | 'or';
  sorts: SortRule[];
  /** board: group by select/status/person. */
  groupBy?: ID | null;
  /** calendar/timeline: date property. */
  dateProperty?: ID | null;
  /** table column widths & visibility, ordered. */
  columns?: { propertyId: ID; width: number; hidden?: boolean }[];
  /** gallery: cover source. */
  cover?: 'banner' | 'content' | 'none';
  cardProperties?: ID[];
  /** Table footer calculations per property. */
  calcs?: Record<ID, string>; // values: CalcFn from query.ts
}

export interface DatabaseSchema {
  properties: PropertyDef[];
  views: ViewDef[];
  activeViewId: ID;
  /** Row templates for "New" dropdown. */
  rowTemplates?: { id: ID; name: string; icon: Icon; props: Record<ID, PropertyValue>; content: unknown | null }[];
}

// ── AI presence (persisted server-side; not a synced record) ────────────────
// An AI agent (Claude Code, Codex, Cursor...) acting for a user announces what it is doing
// via MCP presence tools. The server PERSISTS sessions in SQLite (survive restarts, kept as
// history) and broadcasts them to everyone who can see the target space/workspace.
// A session with no heartbeat for 120 s is ended with outcome 'abandoned'.
export type AiAgentKind = 'claude-code' | 'codex' | 'cursor' | 'gemini-cli' | 'claude-desktop' | 'other';

/**
 * Who sees a session (the owner always does, on every device and in every workspace/Personal context):
 * - 'workspace': readers of its page's space when it has a page, else members of `workspaceId`.
 * - 'all': no page; members of every workspace the owner belongs to (the default for page-less sessions).
 * - 'owner': no page; private to the owner (MCP `workspace: "personal"`).
 * A page always implies 'workspace' (its space decides). Rows saved before this field default to
 * 'workspace' when they have a space/workspace, else 'owner'.
 */
export type AiSessionScope = 'owner' | 'workspace' | 'all';

export interface AiSession {
  id: ID;
  userId: ID; // the human the AI works for
  userName: string;
  userAvatarAssetId: ID | null;
  agent: AiAgentKind;
  agentLabel: string; // display, e.g. "Claude Code"
  model: string; // e.g. "claude-opus-5-5", "gpt-5.5-codex"
  /** Short present-tense line, <= 80 chars: "Writing tests for the auth refresh flow". */
  status: string;
  /** Overall job, <= 120 chars: "Fix: login loops on expired token (BUG-12)". */
  task: string;
  /**
   * Fuller task text for the details view, <= 800 chars, line breaks kept. Redacted like `task`
   * (hooks send it only in "summary" share mode). Optional for back-compat.
   */
  detail?: string | null;
  /** Page/row being worked on (the indicator shows on it). */
  pageId: ID | null;
  spaceId: string | null;
  workspaceId: ID | null;
  /** Visibility (see AiSessionScope). Optional only for back-compat with older clients/rows. */
  scope?: AiSessionScope;
  /** Server-filled per viewer for a teammate's 'all' session: the workspaces the viewer shares with its owner. */
  workspaceIds?: ID[];
  /** Optional context: repo/project name, branch. Never full paths. */
  project: string | null;
  branch: string | null;
  /**
   * Set on sessions created by agent hooks (`Monolith hook …`): a hash of (agent, agent session id).
   * Makes hook calls idempotent and lets an expired session be revived. Never the raw session id.
   */
  externalId?: string | null;
  phase: 'starting' | 'working' | 'testing' | 'waiting' | 'idle' | 'finishing'; // idle = turn finished, nothing pending; waiting = needs the user
  progress: number | null; // 0..1 if known
  steps: number; // count of presence_update calls
  startedAt: Millis;
  updatedAt: Millis;
  endedAt: Millis | null;
  outcome: 'done' | 'implemented_untested' | 'bugged' | 'blocked' | 'abandoned' | null;
  summary: string | null; // final one-liner on end
}

// ── Notifications ───────────────────────────────────────────────────────────
export type NotificationKind =
  | 'ai.started' // an AI started work on a task you own / are assigned / watch
  | 'ai.finished'
  | 'ai.needsInput'
  | 'task.assigned'
  | 'task.statusChanged'
  | 'task.dueSoon'
  | 'mention'
  | 'space.joinRequest'
  | 'space.approved'
  | 'workspace.joinRequest'
  | 'workspace.invite'
  | 'workspace.approved'
  | 'roblox.insight'   // a new high-priority Roblox analytics insight
  | 'roblox.digest'    // daily Roblox game digest
  | 'roblox.sales'     // hourly realtime revenue above the game's threshold
  | 'roblox.milestone'; // a Roblox game hit a record or milestone

export interface AppNotification {
  id: ID;
  userId: ID; // recipient
  kind: NotificationKind;
  title: string; // "John's Claude Code finished"
  body: string; // "Fix login loop -> Implemented - untested · 14m"
  icon: Icon;
  actor: { userId: ID | null; name: string; avatarAssetId: ID | null; agent?: AiAgentKind } | null;
  target: { pageId?: ID; spaceId?: string; workspaceId?: ID; robloxGameId?: ID; robloxInsightId?: ID } | null;
  createdAt: Millis;
  readAt: Millis | null;
}

export interface NotificationPrefs {
  desktop: boolean; // custom Monolith desktop popups (never OS toasts)
  inApp: boolean;
  sound: boolean;
  respectFocusAssist: boolean; // suppress desktop popups during Windows Focus/DND, fullscreen, presenting
  quietHours: { enabled: boolean; start: string; end: string }; // "22:00" .. "08:00" local
  kinds: Partial<Record<NotificationKind, boolean>>; // default all true
  aiActivity: 'mine' | 'assignedToMe' | 'everyone' | 'off'; // which AI start/finish events notify
}

// ── Devices & handoff ───────────────────────────────────────────────────────
// Each signed-in device (one per refresh-token session) reports what the user has open.
// Other devices of the SAME user offer "Continue from <device>". Only sent to the same user.
export interface DeviceInfo {
  id: ID; // server session id (stable per device login)
  name: string; // user-editable, default = hostname, e.g. "John's Laptop"
  platform: 'windows' | 'macos' | 'linux' | 'ios' | 'web';
  appVersion: string;
  createdAt: Millis;
  lastSeenAt: Millis;
  online: boolean;
  current: boolean; // the device making the request
}

export interface DeviceActivity {
  deviceId: ID;
  deviceName: string;
  platform: DeviceInfo['platform'];
  /** What's open. null route = app in background/home. */
  route: { name: 'home' } | { name: 'page'; id: ID } | { name: 'space'; id: ID } | { name: 'inbox' } | { name: 'workspace'; id: ID } | null;
  pageTitle: string | null;
  pageIcon: Icon;
  workspaceId: ID | null;
  /** 0..1 scroll position of the main scroller, plus editor selection (ProseMirror positions). */
  scrollRatio: number;
  selection: { from: number; to: number } | null;
  /** Database view context when on a database page. */
  viewId: ID | null;
  editing: boolean; // typed within last 30 s
  focused: boolean; // app window focused
  at: Millis;
}

/** Latest session per (user, agent): powers "last active · on what". One entry per AI identity. */
export interface AiLastActive {
  userId: ID;
  userName: string;
  userAvatarAssetId: ID | null;
  agent: AiAgentKind;
  agentLabel: string;
  model: string;
  active: boolean; // a session is live right now
  sessionId: ID;
  lastActiveAt: Millis; // updatedAt of the latest session (live heartbeat or end time)
  task: string;
  status: string;
  pageId: ID | null;
  pageTitle: string | null; // resolved server-side if the viewer can read the page
  spaceId: string | null;
  workspaceId: ID | null;
  /** Same meaning as on AiSession (UI scoping: own entries show everywhere). */
  scope?: AiSessionScope;
  workspaceIds?: ID[];
  outcome: AiSession['outcome'];
  summary: string | null;
  /** Details-view extras (optional: older servers omit them; blank/null when the session isn't visible). */
  detail?: string | null;
  project?: string | null;
  branch?: string | null;
  phase?: AiSession['phase'];
  progress?: number | null;
  steps?: number;
  startedAt?: Millis;
  endedAt?: Millis | null;
}
