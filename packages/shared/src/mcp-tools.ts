// ─────────────────────────────────────────────────────────────────────────────
// MCP tool implementations, written ONLY against RecordSource (protocol.ts).
// Consumed by the server (/mcp) and the desktop local MCP host. The MCP can do
// everything a user can; permissions are enforced by the RecordSource.
// Results are concise, LLM-friendly JSON: properties/options/views by NAME.
// ─────────────────────────────────────────────────────────────────────────────
import type {
  AiAgentKind, AiLastActive, AiSession, AiSessionScope, AppNotification, WorkspaceRecord, WorkspaceRole,
  AnyRecord, Banner, BannerPreset, Color, DatabaseSchema, DateValue, FilterRule, HomeWidget, ID, Icon, Member, PageRecord,
  PropertyDef, PropertyType, PropertyValue, QuickAction, Role, SelectOption, SettingsRecord, SortRule, SpaceRecord, ViewDef,
  ViewType, WidgetType,
} from './types';
import { BANNER_PRESET_NAMES, sanitizeWorkspaceFeatures, WORKSPACE_FEATURE_IDS, workspaceFeatureOn } from './types';
import type { McpOpName, McpToolDef, RecordSource } from './protocol';
import { defaultSettings, keyBetween, newId, newPage, newSpace } from './util';
import { markdownToPm, pmToMarkdown, pmToPlainText, walkPm, type PMDoc, type PMNode } from './markdown';
import { redactFeedUrl } from './ics';
import { buildDatabaseTemplate, defaultViewFor, newView, TITLE_PROPERTY, type DatabaseTemplateId } from './templates';
import { applyView, convertValue } from './query';
import { createFromTemplate, findTemplate, listTemplates, saveAsTemplate, searchTemplates, type TemplateCategory, type TemplateEntry } from './page-templates';
import { remapPinsRecent } from './page-moves';

export class McpToolError extends Error {
  constructor(message: string, public code: 'not_found' | 'invalid' | 'forbidden' = 'invalid') { super(message); }
}
class Unavailable extends Error {}

type Args = Record<string, unknown>;
type Writes = Parameters<RecordSource['write']>[0];

// ═════════════════════════════════════════════════════════════════════════════
// JSON Schemas
// ═════════════════════════════════════════════════════════════════════════════
const S = (description: string) => ({ type: 'string', description });
const B = (description: string, dflt?: boolean) => ({ type: 'boolean', description, ...(dflt !== undefined ? { default: dflt } : {}) });
const I = (description: string, min?: number, max?: number, dflt?: number) => ({ type: 'integer', description, ...(min !== undefined ? { minimum: min } : {}), ...(max !== undefined ? { maximum: max } : {}), ...(dflt !== undefined ? { default: dflt } : {}) });
const E = (values: readonly string[], description: string, dflt?: string) => ({ type: 'string', enum: values, description, ...(dflt ? { default: dflt } : {}) });
const obj = (properties: Record<string, unknown>, required: string[] = [], description?: string) => ({ type: 'object', properties, ...(required.length ? { required } : {}), ...(description ? { description } : {}) });
const arr = (items: unknown, description: string) => ({ type: 'array', items, description });

const PROPERTY_TYPES: PropertyType[] = ['text', 'number', 'select', 'multiSelect', 'status', 'date', 'person', 'checkbox', 'url', 'email', 'phone', 'createdTime', 'createdBy', 'updatedTime', 'updatedBy', 'relation', 'files'];
const VIEW_TYPES: ViewType[] = ['table', 'board', 'calendar', 'list', 'gallery', 'timeline'];
const ROLES = ['due', 'done', 'status', 'assignee', 'priority', 'labels'] as const;
const COLORS: Color[] = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red', 'default'];
const PRESETS: readonly BannerPreset[] = BANNER_PRESET_NAMES;
const TEMPLATES: DatabaseTemplateId[] = ['blank', 'todo', 'bugs', 'board', 'calendar', 'journal'];
const WIDGETS: WidgetType[] = ['pinned', 'recent', 'today', 'quickCapture', 'upcoming', 'spaces', 'clock', 'stats'];
const QUICK: QuickAction[] = ['blank', 'database', 'calendar', 'board', 'todo', 'bugs', 'journal', 'import'];
const FILTER_OPS = ['equals', 'not_equals', 'contains', 'not_contains', 'is_empty', 'is_not_empty', 'gt', 'gte', 'lt', 'lte', 'before', 'after', 'on_or_before', 'on_or_after', 'checked', 'unchecked'];

const propsArg = {
  type: 'object', additionalProperties: true,
  description: 'Property values keyed by property NAME (case-insensitive). select/status: option name (created if missing; status also accepts a group like "complete"). multiSelect: array of names or "a, b". date: "2026-12-31", ISO datetime, natural language ("today", "tomorrow 3pm", "next friday", "in 3 days"), or {start, end}. person: usernames, names or user ids ("me" = you). checkbox: true/false. relation: page ids. null clears.',
};
const filtersArg = arr(obj({ property: S('Property name (or "title")'), op: E(FILTER_OPS, 'Comparison'), value: { description: 'Value: option name, number, date (ISO or "today"/"tomorrow"/"oneWeekFromNow"…), text, or user' } }, ['property', 'op']), 'Filters by property name');
const sortsArg = arr(obj({ property: S('Property name'), direction: E(['asc', 'desc'], 'Direction', 'asc') }, ['property']), 'Sorts, first is primary');
const markdownArg = S('Markdown body. Supports GFM tables/task lists, $math$, $$blocks$$, > [!NOTE] callouts, <details><summary> toggles, [[Page Title]] links, ```code```.');
const wsFilterArg = S('Workspace name, "personal" or "all" (default all)');
const scopeArg = S('Who sees it without a page: "all" (default: your workspaces), "personal" (only you) or a workspace name');
const iconArg = S('Emoji ("🚀"), lucide icon name ("Rocket"), "lucide:Rocket", or an image URL');
const viewShape = {
  name: S('View name'), type: E(VIEW_TYPES, 'Layout'), filters: filtersArg, filter_mode: E(['and', 'or'], 'How filters combine', 'and'),
  sorts: sortsArg, group_by: S('Property name to group by (board), or "" to clear'), date_property: S('Date property name (calendar/timeline)'),
  columns: arr(obj({ property: S('Property name'), width: I('Width px', 60, 1200), hidden: B('Hide column') }, ['property']), 'Table columns in display order'),
  card_properties: arr(S('Property name'), 'Properties shown on board/gallery/calendar cards'),
  cover: E(['banner', 'content', 'none'], 'Gallery card cover'),
};
const optionsOps = obj({
  add: arr({ anyOf: [S('Option name'), obj({ name: S('Name'), color: E(COLORS, 'Color'), group: E(['todo', 'inProgress', 'complete'], 'Status group') }, ['name'])] }, 'Options to add'),
  rename: arr(obj({ from: S('Current name'), to: S('New name') }, ['from', 'to']), 'Renames'),
  recolor: arr(obj({ name: S('Option'), color: E(COLORS, 'Color') }, ['name', 'color']), 'Color changes'),
  set_group: arr(obj({ name: S('Option'), group: E(['todo', 'inProgress', 'complete'], 'Group') }, ['name', 'group']), 'Status groups'),
  reorder: arr(S('Option name'), 'Full or partial order; listed options move to the front in this order'),
  delete: arr(S('Option name'), 'Options to delete (values using them are cleared)'),
}, [], 'Option edits for select / multiSelect / status');

const D = (name: McpOpName, description: string, properties: Record<string, unknown> = {}, required: string[] = []): McpToolDef =>
  ({ name, description, inputSchema: { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false } });

const DEFS_CORE: McpToolDef[] = [
  // ── spaces ──
  D('list_spaces', 'List the spaces (workspaces) you can access, plus which optional capabilities this endpoint supports. Start here: other tools take space_id.'),
  D('get_space', 'Details of a space: description, storage, invite code, page/database counts and (cloud) members.', { space_id: S('Space id') }, ['space_id']),
  D('create_space', 'Create a space. storage "local" stays on this device; "cloud" syncs and can be shared (requires a cloud account).', { name: S('Name'), storage: E(['local', 'cloud'], 'Storage', 'local'), description: S('Description'), icon: iconArg }, ['name']),
  D('update_space', 'Rename a space or change its description, icon, banner or whether joining needs approval.', { space_id: S('Space id'), name: S('Name'), description: S('Description'), icon: iconArg, banner: S(`Banner: preset name (${BANNER_PRESET_NAMES.join(', ')}), CSS gradient, image URL, or "" to remove`), require_approval: B('Join requests need admin approval') }, ['space_id']),
  D('delete_space', 'Delete a space and everything in it. Requires confirm: true.', { space_id: S('Space id'), confirm: B('Must be true') }, ['space_id', 'confirm']),
  D('join_space', 'Join a cloud space with an invite code (may need admin approval).', { invite_code: S('Invite code like ABCD-EFGH'), message: S('Optional note to the admins') }, ['invite_code']),
  D('leave_space', 'Leave a shared space.', { space_id: S('Space id') }, ['space_id']),
  D('list_members', 'Effective members of a cloud space with roles (incl. workspace access).', { space_id: S('Space id') }, ['space_id']),
  D('set_member_role', 'Change a member\'s role (admin+; only the owner can grant admin).', { space_id: S('Space id'), user: S('User id, username or name'), role: E(['admin', 'editor', 'viewer'], 'New role') }, ['space_id', 'user', 'role']),
  D('remove_member', 'Remove a member from a space.', { space_id: S('Space id'), user: S('User id, username or name') }, ['space_id', 'user']),
  D('list_join_requests', 'Pending join requests for a space (admin+).', { space_id: S('Space id') }, ['space_id']),
  D('approve_join_request', 'Approve a join request.', { space_id: S('Space id'), user: S('User id, username or name of the requester'), role: E(['admin', 'editor', 'viewer'], 'Role to grant', 'editor') }, ['space_id', 'user']),
  D('deny_join_request', 'Deny a join request.', { space_id: S('Space id'), user: S('User id, username or name of the requester') }, ['space_id', 'user']),
  D('rotate_invite_code', 'Generate a new invite code (the old one stops working).', { space_id: S('Space id') }, ['space_id']),
  // ── pages ──
  D('search_pages', 'Full-text search over titles and content in Personal and all workspaces. Empty query returns recently edited pages.', { query: S('Search text'), space_id: S('Restrict to a space'), workspace: wsFilterArg, limit: I('Max results', 1, 50, 10), include_templates: B('Also include template pages (hidden by default)', false) }, ['query']),
  D('list_pages', 'The page tree of a space (or below a parent), with ids, kinds and nesting; without one, every space (depth 1). Database rows are summarized as counts.', { space_id: S('Space id (default: all spaces)'), workspace: wsFilterArg, parent_id: S('List below this page'), depth: I('Levels to expand', 1, 10, 3), include_templates: B('Also include template pages (hidden by default)', false) }),
  D('get_page', 'Read a page as Markdown with metadata, row properties (by name) and children. For a database: schema summary and row count.', { page_id: S('Page id') }, ['page_id']),
  D('create_page', 'Create a page from Markdown. parent_id nests it; database_id (or a database parent) creates a row with properties by name.', { title: S('Title'), markdown: markdownArg, space_id: S('Space (default: parent\'s space or first space)'), parent_id: S('Parent page id'), database_id: S('Create as a row of this database'), icon: iconArg, properties: propsArg }, ['title']),
  D('update_page', 'Edit a page: title, icon, banner, width, font, and body Markdown with a mode (replace, append, prepend, insert_after_heading, replace_section).', {
    page_id: S('Page id'), title: S('New title'), icon: iconArg, banner: S('Preset name, CSS gradient, image URL, or "" to remove'),
    full_width: B('Full-width layout'), font: E(['sans', 'serif', 'mono'], 'Font'), markdown: markdownArg,
    mode: E(['replace', 'append', 'prepend', 'insert_after_heading', 'replace_section'], 'How markdown is applied', 'replace'),
    heading: S('Heading text for insert_after_heading / replace_section (case-insensitive)'),
  }, ['page_id']),
  D('move_page', 'Move a page: new parent and/or space, positioned before/after a sibling or at an index. Cross-space moves take descendants along (ids kept between cloud spaces; new ids to/from a local space).', { page_id: S('Page id'), parent_id: S('New parent id, or "root" for top level'), space_id: S('Target space'), before_id: S('Place before this sibling'), after_id: S('Place after this sibling'), index: I('0-based position among siblings', 0) }, ['page_id']),
  D('duplicate_page', 'Deep-copy a page with all sub-pages and database rows.', { page_id: S('Page id'), title: S('Title for the copy (default "<title> (copy)")') }, ['page_id']),
  D('delete_page', 'Move a page (or row) to the trash. Restorable with restore_page.', { page_id: S('Page id') }, ['page_id']),
  D('restore_page', 'Restore a page from the trash.', { page_id: S('Page id') }, ['page_id']),
  D('list_trash', 'Pages in the trash, newest first.', { space_id: S('Restrict to a space'), limit: I('Max', 1, 200, 50), include_templates: B('Also include template pages (hidden by default)', false) }),
  D('pin_page', 'Pin a page to Home.', { page_id: S('Page id') }, ['page_id']),
  D('unpin_page', 'Unpin a page.', { page_id: S('Page id') }, ['page_id']),
  D('list_recent', 'Recently visited pages and pinned pages.', { limit: I('Max', 1, 50, 15) }),
  D('export_page_markdown', 'Export a page as one Markdown document, optionally including sub-pages and database rows.', { page_id: S('Page id'), recursive: B('Include descendants', false), max_pages: I('Safety cap', 1, 500, 100) }, ['page_id']),
  // ── databases: schema & views ──
  D('create_database', 'Create a database from a template (todo, bugs, board, calendar, journal, blank) or a custom property list.', {
    title: S('Title'), template: E(TEMPLATES, 'Template', 'blank'), space_id: S('Space'), parent_id: S('Parent page (inline under it)'),
    properties: arr(obj({ name: S('Name'), type: E(PROPERTY_TYPES, 'Type'), role: E(ROLES, 'Semantic role'), options: arr(S('Option'), 'Initial options') }, ['name', 'type']), 'Custom properties (instead of a template)'),
    include_starter_rows: B('Keep template sample rows', false), icon: iconArg,
  }),
  D('get_database_schema', 'Properties (types, roles, options with colors/groups), views (filters/sorts by name), row templates and row count.', { database_id: S('Database id') }, ['database_id']),
  D('add_property', 'Add a property (column) to a database.', { database_id: S('Database id'), name: S('Name'), type: E(PROPERTY_TYPES, 'Type'), role: E(ROLES, 'Role used by tasks/calendar'), options: arr(S('Option name'), 'Options for select/multiSelect/status'), number_format: E(['number', 'percent', 'dollar', 'euro'], 'Number format'), date_format: E(['relative', 'short', 'long', 'iso'], 'Date format'), include_time: B('Dates include time'), relation_database_id: S('For relation: target database id') }, ['database_id', 'name', 'type']),
  D('update_property', 'Rename a property, change its type (values are converted), role, formats, or edit its options.', { database_id: S('Database id'), property: S('Property name'), name: S('New name'), type: E(PROPERTY_TYPES, 'New type'), role: { anyOf: [E(ROLES, 'Role'), { type: 'null' }], description: 'Role, or null to clear' }, icon: iconArg, number_format: E(['number', 'percent', 'dollar', 'euro'], 'Number format'), date_format: E(['relative', 'short', 'long', 'iso'], 'Date format'), include_time: B('Dates include time'), options: optionsOps }, ['database_id', 'property']),
  D('delete_property', 'Delete a property and remove it from views.', { database_id: S('Database id'), property: S('Property name') }, ['database_id', 'property']),
  D('create_view', 'Add a view (table, board, calendar, list, gallery, timeline) with filters/sorts/grouping by property name.', { database_id: S('Database id'), ...viewShape, set_active: B('Make it the active view', true) }, ['database_id', 'name', 'type']),
  D('update_view', 'Change a view: rename, layout, filters, sorts, grouping, columns, card properties.', { database_id: S('Database id'), view: S('View name or id'), ...viewShape }, ['database_id', 'view']),
  D('delete_view', 'Delete a view (a database keeps at least one).', { database_id: S('Database id'), view: S('View name or id') }, ['database_id', 'view']),
  D('set_active_view', 'Choose which view opens by default.', { database_id: S('Database id'), view: S('View name or id') }, ['database_id', 'view']),
  D('add_row_template', 'Add a template for new rows ("New ▾" menu).', { database_id: S('Database id'), name: S('Template name'), icon: iconArg, properties: propsArg, markdown: markdownArg }, ['database_id', 'name']),
  D('delete_row_template', 'Delete a row template.', { database_id: S('Database id'), template: S('Template name or id') }, ['database_id', 'template']),
  // ── rows ──
  D('query_database', 'Query rows. Filters/sorts by property name; optionally start from a saved view. Values are human-readable.', { database_id: S('Database id'), workspace: S('Narrow a database name: workspace or "personal"'), view: S('Saved view name to apply first'), filters: filtersArg, match: E(['all', 'any'], 'Combine filters', 'all'), sorts: sortsArg, limit: I('Max rows', 1, 500, 50), include_content: B('Include each row body as Markdown', false), include_templates: B('Also include template pages (hidden by default)', false) }, ['database_id']),
  D('create_database_row', 'Add a row. Properties by name; options matched by name (created when missing); people by username/name.', { database_id: S('Database id'), title: S('Row title'), properties: propsArg, markdown: markdownArg, template: S('Row template name to start from') }, ['database_id', 'title']),
  D('update_database_row', 'Update a row: title, properties by name, body.', { row_id: S('Row id'), title: S('New title'), properties: propsArg, markdown: markdownArg, mode: E(['replace', 'append', 'prepend'], 'Body mode', 'replace') }, ['row_id']),
  D('bulk_update_rows', 'Set properties on every row matching the filters (e.g. move all "Todo" items to "Doing").', { database_id: S('Database id'), filters: filtersArg, match: E(['all', 'any'], 'Combine filters', 'all'), properties: propsArg, limit: I('Safety cap', 1, 2000, 500) }, ['database_id', 'properties']),
  D('delete_database_row', 'Move a row to the trash.', { row_id: S('Row id') }, ['row_id']),
  // ── tasks ──
  D('list_tasks', 'Tasks across all databases (Personal and all workspaces) with due/done/status properties.', { filter: E(['overdue', 'today', 'upcoming', 'open', 'done', 'all'], 'Which tasks', 'open'), days: I('Window for upcoming', 1, 365, 7), space_id: S('Restrict to a space'), workspace: wsFilterArg, limit: I('Max', 1, 200, 50) }),
  D('create_task', 'Create a task in the Inbox database (Settings) or a given database.', { title: S('Task title'), database_id: S('Target database (default: inbox)'), due: S('Due date (ISO or natural language)'), priority: S('Priority option name'), status: S('Status option name'), assignee: S('User'), markdown: markdownArg, properties: propsArg }, ['title']),
  D('complete_task', 'Mark a task done (or undone).', { task_id: S('Row id'), done: B('Done', true) }, ['task_id']),
  // ── assets, icons, banners ──
  D('upload_asset', 'Upload a file (base64 or http(s) URL) into a space; returns asset_id for images, icons, banners and avatars.', { space_id: S('Space id (default first space). Use "profile" for your avatar scope.'), url: S('http(s) URL to fetch'), base64: S('File bytes as base64'), name: S('File name'), mime: S('MIME type') }),
  D('set_icon', 'Set or clear the icon of a page or space.', { target_id: S('Page or space id'), icon: iconArg, color: S('Color for lucide icons (CSS color)'), asset_id: S('Uploaded image asset id'), remove: B('Remove the icon') }, ['target_id']),
  D('set_banner', 'Set or clear the banner of a page, space, or Home (target_id "home").', { target_id: S('Page id, space id, or "home"'), preset: E(PRESETS, 'Procedural banner'), gradient: S('CSS gradient'), asset_id: S('Image asset id'), image_url: S('Image URL (uploaded automatically)'), offset_y: I('Focal point 0-100 for images', 0, 100, 50), remove: B('Remove the banner') }, ['target_id']),
  // ── settings & profile ──
  D('get_settings', 'Your settings: pinned/recent pages, theme, Home layout, inbox database.'),
  D('update_home', 'Customize Home: banner, eyebrow, title, quick actions, widgets; also your workspace switcher order.', {
    banner: S('Preset name, CSS gradient, image URL or asset id'), eyebrow: S('Small line above the title. Tokens: {timeOfDay}, {firstName}'), title: S('Big title'),
    quick_actions: arr(E(QUICK, 'Action'), 'Quick action buttons in order'),
    widgets: obj({
      add: arr(obj({ type: E(WIDGETS, 'Widget'), column: E(['main', 'side'], 'Column', 'main') }, ['type']), 'Widgets to add'),
      remove: arr(S('Widget id or type'), 'Widgets to remove'),
      order: arr(S('Widget id or type'), 'New order (listed first)'),
      move: arr(obj({ widget: S('Widget id or type'), column: E(['main', 'side'], 'Column') }, ['widget', 'column']), 'Move between columns'),
      collapse: arr(obj({ widget: S('Widget id or type'), collapsed: B('Collapsed') }, ['widget', 'collapsed']), 'Collapse/expand'),
    }, [], 'Widget edits'),
    workspace_order: arr(S('Workspace id or name'), 'Workspaces in switcher order (listed first)'),
  }),
  D('update_theme', 'Change appearance settings.', { accent: S('Accent color (CSS)'), density: E(['compact', 'comfortable'], 'Density'), reduce_motion: B('Reduce motion'), intro_enabled: B('Play intro on launch') }),
  D('set_inbox_database', 'Choose the database Quick Capture and create_task write to (null clears).', { database_id: { anyOf: [S('Database id'), { type: 'null' }], description: 'Database id or null' } }, ['database_id']),
  D('get_profile', 'Your account profile.'),
  D('update_profile', 'Update your name, email or avatar.', { name: S('Display name'), email: S('Email'), avatar_asset_id: S('Asset id (uploaded to "profile")'), avatar_url: S('Image URL for the avatar') }),
  // ── device ──
  D('list_backups', 'Local backups on this device (desktop only).'),
  D('create_backup', 'Create a manual backup now (desktop only).'),
  D('restore_backup', 'Restore a backup, replacing local data (a pre-restore backup is made first). Requires confirm: true.', { backup_id: S('Backup id from list_backups'), confirm: B('Must be true') }, ['backup_id', 'confirm']),
  D('sync_now', 'Sync with the cloud now (desktop only).'),
  D('google_calendar_sync_now', 'Run Google Calendar sync now (desktop only).'),
  // ── calendar URL subscriptions (desktop only) ──
  D('list_calendar_feeds', 'ICS/webcal calendar subscriptions (URLs redacted) with sync status.'),
  D('subscribe_calendar_url', 'Subscribe to an ICS/iCal/webcal URL (e.g. a Canvas feed) and import it now. mode tasks = todo rows (Canvas suggested), events = calendar rows.', { url: S('Feed URL (https:// or webcal://)'), name: S("Display name (default: the feed's)"), mode: E(['events', 'tasks'], 'Import as (default: auto)'), database_id: S('Target database (default: new)'), refresh_minutes: I('Refresh interval', 5, 1440, 30), once: B('One-time import, no subscription', false) }, ['url']),
  D('sync_calendar_feed', 'Refresh a calendar subscription now (all when feed omitted).', { feed: S('Feed id or name') }),
  D('remove_calendar_feed', 'Unsubscribe from a calendar feed.', { feed: S('Feed id or name'), remove_items: B('Also move its imported rows to the trash', false) }, ['feed']),
  // ── OneDrive / SharePoint (desktop only) ──
  D('list_onedrive', 'OneDrive/SharePoint folders (no path), or a folder listing.', { path: S('Folder path'), filter: S('Name filter') }),
  D('open_onedrive_file', 'Open a OneDrive file as a page: md/txt two-way synced, docx imported, others attached.', { path: S('File path'), space_id: S('Space (default: current)'), parent_id: S('Parent page') }, ['path']),
];

// ── calendar feed helpers (feed URLs are secrets: always redacted) ───────────
const OD_UNAVAILABLE = "OneDrive runs in the desktop app (it reads the OneDrive folders on the user's PC).";
const CAL_UNAVAILABLE = "Calendar subscriptions run in the desktop app, which fetches feeds on the user's device.";
function feedOut(f: import('./types').CalendarFeed) {
  return {
    id: f.id, name: f.name, url: redactFeedUrl(f.url), mode: f.mode, enabled: f.enabled, database_id: f.targetDatabaseId ?? undefined,
    refresh_minutes: f.refreshMinutes, last_sync: f.lastSyncAt ? iso(f.lastSyncAt) : undefined, items: f.lastCount ?? undefined, error: f.lastError ?? undefined,
  };
}
function syncOut(r: import('./protocol').CalendarSyncResult) {
  return { feed_id: r.feedId, status: r.status, created: r.created, updated: r.updated, removed: r.removed, restored: r.restored || undefined, total: r.total, database_id: r.databaseId ?? undefined, error: r.error };
}
function findFeed(feeds: import('./types').CalendarFeed[], ref: string) {
  const q = ref.trim().toLowerCase();
  const f = feeds.find((x) => x.id === ref) ?? feeds.find((x) => x.name.toLowerCase() === q) ?? feeds.find((x) => x.name.toLowerCase().includes(q));
  if (!f) throw new McpToolError(`No calendar subscription matches "${ref}". Feeds: ${feeds.map((x) => x.name).join(', ') || 'none'}`, 'not_found');
  return f;
}

// ═════════════════════════════════════════════════════════════════════════════
// Runner
// ═════════════════════════════════════════════════════════════════════════════
export function mcpCapabilities(s: RecordSource) {
  return { spaces_and_sharing: !!s.spaces, assets: !!s.assets, profile: !!s.profile, device: !!s.device, workspaces: !!s.workspaces, presence: !!s.presence, notifications: !!s.notifications, devices: !!s.devices, calendar: !!s.calendar, onedrive: !!s.onedrive };
}

/** Text for the MCP `initialize` instructions. */
export function mcpInstructions(_s?: RecordSource): string {
  return 'Monolith notes/tasks. Use only when the user asks about their Monolith content. monolith_read {op:"help"} lists ops.';
}

/**
 * Entry point for both MCP servers. `monolith_read` / `monolith_write` take `{ op, args? }` and
 * return compact text (see mcpDispatch). A legacy tool name (any op or alias) is still accepted
 * directly for back-compat and returns that op's raw JSON result.
 */
export async function runMcpTool(name: string, args: unknown, source: RecordSource): Promise<unknown> {
  if (name === 'monolith_read' || name === 'monolith_write') return mcpDispatch(name, args, source);
  // Agent hooks (`Monolith hook …`): not listed in tools/list, so it costs the model no tokens.
  if (name === HOOK_TOOL) return presenceHook((args && typeof args === 'object' ? args : {}) as Args, source);
  const op = resolveOp(name);
  if (!op) throw new McpToolError(`Unknown tool: ${name}. Use monolith_read {op:"help"}.`, 'not_found');
  const out = await runOpRaw(op, (args && typeof args === 'object' ? args : {}) as Args, source);
  if (opKind(op) === 'w' && !PRESENCE_OPS.has(op)) await touchAuto(source);
  return out;
}

async function runOpRaw(op: McpOpName, a: Args, source: RecordSource): Promise<unknown> {
  try {
    return await TOOLS[op](a, source);
  } catch (e) {
    if (e instanceof Unavailable) return { error: 'unavailable', reason: e.message };
    throw e;
  }
}

function need<T>(cap: T | undefined, reason: string): T {
  if (!cap) throw new Unavailable(reason);
  return cap;
}

type ToolFn = (a: Args, s: RecordSource) => Promise<unknown>;
const TOOLS_CORE = {
  // ── spaces ──────────────────────────────────────────────────────────────────
  async list_spaces(_a, s) {
    const spaces = await liveSpaces(s);
    return {
      spaces: spaces.map((sp) => ({ id: sp.id, name: sp.name, storage: sp.storage, icon: iconOut(sp.icon), description: sp.description || undefined, owner: sp.ownerId === s.userId ? 'you' : undefined })),
      capabilities: mcpCapabilities(s),
    };
  },

  async get_space(a, s) {
    const sp = await mustSpace(s, reqStr(a.space_id, 'space_id'));
    const pages = (await s.query({ type: 'page', spaceId: sp.id })).filter(isLivePage);
    const dbIds = new Set(pages.filter((p) => p.kind === 'database').map((p) => p.id));
    const out: Record<string, unknown> = {
      id: sp.id, name: sp.name, description: sp.description, storage: sp.storage, icon: iconOut(sp.icon), banner: bannerOut(sp.banner),
      invite_code: sp.inviteCode ?? undefined, require_approval: sp.requireApproval, you_own: sp.ownerId === s.userId,
      pages: pages.filter((p) => p.kind === 'page' && !dbIds.has(p.parentId ?? '')).length, databases: dbIds.size,
      rows: pages.filter((p) => dbIds.has(p.parentId ?? '')).length,
    };
    if (sp.storage === 'cloud' && s.spaces) {
      try { out.members = (await s.spaces.members(sp.id)).map(memberOut); } catch { /* not permitted */ }
    }
    return out;
  },

  async create_space(a, s) {
    const name = reqStr(a.name, 'name');
    const storage = a.storage === 'cloud' ? 'cloud' : 'local';
    const spaces = await liveSpaces(s);
    const sp = newSpace({ name, storage, userId: s.userId, sortKey: keyBetween(spaces[spaces.length - 1]?.sortKey ?? null, null) });
    sp.description = optStr(a.description) ?? '';
    sp.icon = await resolveIcon(s, a.icon, sp.id);
    let rec: SpaceRecord;
    if (storage === 'cloud') rec = await need(s.spaces, 'Cloud spaces need a signed-in cloud account.').create(sp);
    else rec = ((await s.write([{ type: 'space', id: sp.id, spaceId: sp.id, patch: sp as unknown as Record<string, unknown> }]))[0] as SpaceRecord) ?? sp;
    return { created: { id: rec.id, name: rec.name, storage: rec.storage, invite_code: rec.inviteCode ?? undefined } };
  },

  async update_space(a, s) {
    const sp = await mustSpace(s, reqStr(a.space_id, 'space_id'));
    const patch: Record<string, unknown> = {};
    if (typeof a.name === 'string') patch.name = a.name;
    if (typeof a.description === 'string') patch.description = a.description;
    if (a.icon !== undefined) patch.icon = await resolveIcon(s, a.icon, sp.id);
    if (a.banner !== undefined) patch.banner = await resolveBanner(s, { spec: a.banner }, sp.id);
    if (typeof a.require_approval === 'boolean') patch.requireApproval = a.require_approval;
    if (!Object.keys(patch).length) throw new McpToolError('Nothing to update.');
    await s.write([{ type: 'space', id: sp.id, spaceId: sp.id, patch }]);
    return { updated: { id: sp.id, changed: Object.keys(patch) } };
  },

  async delete_space(a, s) {
    const sp = await mustSpace(s, reqStr(a.space_id, 'space_id'));
    if (a.confirm !== true) return { refused: true, reason: `Deleting "${sp.name}" removes all its pages. Call again with confirm: true if the user really wants this.` };
    if (sp.storage === 'cloud') await need(s.spaces, 'Deleting cloud spaces needs the cloud endpoint.').delete(sp.id);
    else await s.write([{ type: 'space', id: sp.id, spaceId: sp.id, patch: { deleted: true } }]);
    return { deleted: { id: sp.id, name: sp.name } };
  },

  async join_space(a, s) {
    const r = await need(s.spaces, 'Joining spaces needs a cloud account.').join(reqStr(a.invite_code, 'invite_code').trim().toUpperCase(), optStr(a.message));
    return { status: r.status, space_id: r.spaceId, note: r.status === 'pending' ? 'An admin must approve your request.' : undefined };
  },
  async leave_space(a, s) {
    const id = reqStr(a.space_id, 'space_id');
    await need(s.spaces, 'Membership needs a cloud account.').leave(id);
    return { left: id };
  },
  async list_members(a, s) {
    const cap = need(s.spaces, 'Members exist only for cloud spaces on a cloud account.');
    return { members: (await cap.members(reqStr(a.space_id, 'space_id'))).map(memberOut) };
  },
  async set_member_role(a, s) {
    const cap = need(s.spaces, 'Membership needs a cloud account.');
    const spaceId = reqStr(a.space_id, 'space_id');
    const uid = await resolveMember(cap.members.bind(cap), spaceId, reqStr(a.user, 'user'));
    const role = reqStr(a.role, 'role') as Role;
    if (!['admin', 'editor', 'viewer'].includes(role)) throw new McpToolError('role must be admin, editor or viewer.');
    return { member: memberOut(await cap.setRole(spaceId, uid, role)) };
  },
  async remove_member(a, s) {
    const cap = need(s.spaces, 'Membership needs a cloud account.');
    const spaceId = reqStr(a.space_id, 'space_id');
    const uid = await resolveMember(cap.members.bind(cap), spaceId, reqStr(a.user, 'user'));
    await cap.removeMember(spaceId, uid);
    return { removed: uid };
  },
  async list_join_requests(a, s) {
    const cap = need(s.spaces, 'Join requests need a cloud account.');
    const reqs = await cap.requests(reqStr(a.space_id, 'space_id'));
    return { requests: reqs.map((r) => ({ user_id: r.userId, username: r.user?.username, name: r.user?.name, message: r.message || undefined, requested_at: iso(r.createdAt) })) };
  },
  async approve_join_request(a, s) {
    const cap = need(s.spaces, 'Join requests need a cloud account.');
    const spaceId = reqStr(a.space_id, 'space_id');
    const uid = await resolveRequester(cap, spaceId, reqStr(a.user, 'user'));
    return { member: memberOut(await cap.approve(spaceId, uid, (optStr(a.role) as Role | undefined) ?? undefined)) };
  },
  async deny_join_request(a, s) {
    const cap = need(s.spaces, 'Join requests need a cloud account.');
    const spaceId = reqStr(a.space_id, 'space_id');
    const uid = await resolveRequester(cap, spaceId, reqStr(a.user, 'user'));
    await cap.deny(spaceId, uid);
    return { denied: uid };
  },
  async rotate_invite_code(a, s) {
    const code = await need(s.spaces, 'Invite codes exist only for cloud spaces.').rotateInvite(reqStr(a.space_id, 'space_id'));
    return { invite_code: code };
  },

  // ── pages ───────────────────────────────────────────────────────────────────
  async search_pages(a, s) {
    const q = optStr(a.query) ?? '';
    const limit = clampInt(a.limit, 1, 50, 10);
    const spaceId = optStr(a.space_id);
    const wf = await wsFilterSpaces(s, a.workspace);
    const inScope = (sid: string) => (!spaceId || sid === spaceId) && (!wf.spaceIds || wf.spaceIds.has(sid));
    const loc = await locator(s);
    if (!q.trim()) {
      const live = (await s.query({ type: 'page', spaceId })).filter((p): p is PageRecord => isLivePage(p) && inScope(p.spaceId));
      const pages = (wantTemplates(a) ? live : withoutTemplates(live)).sort((x, y) => y.updatedAt - x.updatedAt).slice(0, limit);
      return { results: pages.map((p) => ({ ...brief(p), where: loc(p.spaceId), snippet: snippet(p) })) };
    }
    let hits = (await s.search(q, limit * 3)).filter((h) => inScope(h.spaceId));
    if (!wantTemplates(a)) {
      const spaceIds = [...new Set(hits.map((h) => h.spaceId))];
      const hidden = new Set<string>();
      for (const sid of spaceIds) {
        const all = (await s.query({ type: 'page', spaceId: sid })).filter(isLivePage);
        if (!all.some((p) => p.isTemplate)) continue;
        const byId = new Map(all.map((p) => [p.id, p]));
        for (const p of all) if (inTemplate(p, byId)) hidden.add(p.id);
      }
      hits = hits.filter((h) => !hidden.has(h.id));
    }
    hits = hits.slice(0, limit);
    const recs = await Promise.all(hits.map((h) => s.get(h.id)));
    return {
      results: hits.map((h, i) => {
        const r = recs[i];
        return { id: h.id, title: h.title || 'Untitled', kind: r && r.type === 'page' ? r.kind : undefined, space_id: h.spaceId, where: loc(h.spaceId), parent_id: r && r.type === 'page' ? r.parentId : undefined, snippet: h.snippet };
      }),
    };
  },

  async list_pages(a, s) {
    const parentId = optStr(a.parent_id);
    const parent = parentId ? await mustPage(s, parentId) : null;
    const spaceId = parent?.spaceId ?? optStr(a.space_id);
    if (!spaceId) {
      // No space: every space in Personal and all workspaces (or the `workspace` filter), shallow by default.
      const wf = await wsFilterSpaces(s, a.workspace);
      const spaces = (await liveSpaces(s)).filter((x) => !wf.spaceIds || wf.spaceIds.has(x.id));
      if (!spaces.length) throw new McpToolError('No spaces yet. Create one with create_space.');
      const loc = await locator(s);
      const d = a.depth === undefined ? 1 : clampInt(a.depth, 1, 10, 1);
      const out: unknown[] = [];
      for (const sp of spaces) out.push({ where: loc(sp.id), space_id: sp.id, pages: ((await TOOLS.list_pages({ ...a, space_id: sp.id, depth: d }, s)) as { pages: unknown[] }).pages });
      return { spaces: out };
    }
    const depth = clampInt(a.depth, 1, 10, 3);
    const ctx = await spaceContext(s, spaceId);
    const visible = wantTemplates(a) ? ctx.pages : withoutTemplates(ctx.pages);
    const kids = new Map<string | null, PageRecord[]>();
    for (const p of visible) { const k = p.parentId; (kids.get(k) ?? kids.set(k, []).get(k)!).push(p); }
    let count = 0;
    const build = (pid: string | null, d: number): unknown[] => (kids.get(pid) ?? []).sort(bySort).slice(0, 200).map((p) => {
      count++;
      const node: Record<string, unknown> = { id: p.id, title: p.title || 'Untitled', kind: p.kind };
      const icon = iconOut(p.icon); if (icon) node.icon = icon;
      if (p.kind === 'database') { node.rows = (kids.get(p.id) ?? []).length; return node; }
      const c = kids.get(p.id) ?? [];
      if (c.length) node.children = d < depth && count < 1000 ? build(p.id, d + 1) : `${c.length} more (raise depth or use parent_id)`;
      return node;
    });
    return { space_id: spaceId, parent_id: parent?.id ?? null, pages: build(parent?.id ?? null, 1) };
  },

  async get_page(a, s) {
    const page = await mustPage(s, reqStr(a.page_id, 'page_id'));
    const ctx = await spaceContext(s, page.spaceId);
    const out: Record<string, unknown> = {
      ...brief(page), banner: bannerOut(page.banner), full_width: page.fullWidth || undefined, font: page.font !== 'sans' ? page.font : undefined,
      created_at: iso(page.createdAt), updated_at: iso(page.updatedAt),
      markdown: pmToMarkdown(page.content, { resolveTitle: (id) => ctx.byId.get(id)?.title }).trim(),
    };
    const parent = page.parentId ? ctx.byId.get(page.parentId) : undefined;
    if (parent) out.parent = { id: parent.id, title: parent.title || 'Untitled', kind: parent.kind };
    if (parent?.kind === 'database' && parent.database) {
      out.properties = await humanProps(s, page, parent.database);
      out.database_id = parent.id;
    }
    if (page.kind === 'database' && page.database) {
      out.schema = schemaBrief(page.database);
      out.views = page.database.views.map((v) => `${v.name} (${v.type})`);
      out.row_count = ctx.pages.filter((p) => p.parentId === page.id).length;
    } else {
      const kids = ctx.pages.filter((p) => p.parentId === page.id).sort(bySort);
      if (kids.length) out.children = kids.slice(0, 100).map((k) => ({ id: k.id, title: k.title || 'Untitled', kind: k.kind }));
    }
    return out;
  },

  async create_page(a, s) {
    const title = optStr(a.title) ?? '';
    const dbId = optStr(a.database_id);
    if (dbId) return createRow(s, dbId, title, a.properties, optStr(a.markdown), a.icon);
    let parent: PageRecord | null = null;
    const parentId = optStr(a.parent_id);
    if (parentId) parent = await mustPage(s, parentId);
    if (parent?.kind === 'database') return createRow(s, parent.id, title, a.properties, optStr(a.markdown), a.icon);
    const spaceId = parent?.spaceId ?? optStr(a.space_id) ?? (await defaultSpace(s)).id;
    const ctx = await spaceContext(s, spaceId);
    const siblings = ctx.pages.filter((p) => p.parentId === (parent?.id ?? null)).sort(bySort);
    const md = optStr(a.markdown);
    const page = newPage({
      spaceId, userId: s.userId, parentId: parent?.id ?? null, title,
      icon: await resolveIcon(s, a.icon, spaceId), sortKey: keyBetween(siblings[siblings.length - 1]?.sortKey ?? null, null),
      content: md ? resolveMentions(markdownToPm(md), ctx.pages) : null,
    });
    const [rec] = await s.write([{ type: 'page', id: page.id, spaceId, patch: page as unknown as Record<string, unknown> }]);
    return { created: brief((rec as PageRecord) ?? page) };
  },

  async update_page(a, s) {
    const page = await mustPage(s, reqStr(a.page_id, 'page_id'));
    const patch: Record<string, unknown> = {};
    if (typeof a.title === 'string') patch.title = a.title;
    if (a.icon !== undefined) patch.icon = await resolveIcon(s, a.icon, page.spaceId);
    if (a.banner !== undefined) patch.banner = await resolveBanner(s, { spec: a.banner }, page.spaceId);
    if (typeof a.full_width === 'boolean') patch.fullWidth = a.full_width;
    if (a.font === 'sans' || a.font === 'serif' || a.font === 'mono') patch.font = a.font;
    if (typeof a.markdown === 'string') patch.content = await bodyPatch(s, page, a.markdown, a.mode, optStr(a.heading));
    if (!Object.keys(patch).length) throw new McpToolError('Nothing to update: pass title, icon, banner, full_width, font or markdown.');
    const [rec] = await s.write([{ type: 'page', id: page.id, spaceId: page.spaceId, patch }]);
    return { updated: brief((rec as PageRecord) ?? { ...page, ...patch }), changed: Object.keys(patch) };
  },

  async move_page(a, s) {
    const page = await mustPage(s, reqStr(a.page_id, 'page_id'));
    let parentId: string | null | undefined = a.parent_id === 'root' || a.parent_id === null ? null : optStr(a.parent_id);
    let parent: PageRecord | null = null;
    if (parentId) {
      parent = await mustPage(s, parentId);
      if (parent.id === page.id) throw new McpToolError('A page cannot be its own parent.');
    }
    const targetSpace = parent?.spaceId ?? optStr(a.space_id) ?? page.spaceId;
    if (parentId === undefined) parentId = targetSpace === page.spaceId ? page.parentId : null;
    if (parent && parent.spaceId !== targetSpace) throw new McpToolError('parent_id is in a different space than space_id.');
    const ctx = await spaceContext(s, targetSpace);
    if (parentId && targetSpace === page.spaceId) {
      // cycle guard
      let cur: PageRecord | undefined = ctx.byId.get(parentId);
      while (cur) { if (cur.id === page.id) throw new McpToolError('Cannot move a page inside its own descendant.'); cur = cur.parentId ? ctx.byId.get(cur.parentId) : undefined; }
    }
    const siblings = ctx.pages.filter((p) => p.parentId === parentId && p.id !== page.id).sort(bySort);
    let idx = siblings.length;
    if (optStr(a.before_id)) { const i = siblings.findIndex((p) => p.id === a.before_id); if (i < 0) throw new McpToolError('before_id is not a sibling at the destination.'); idx = i; }
    else if (optStr(a.after_id)) { const i = siblings.findIndex((p) => p.id === a.after_id); if (i < 0) throw new McpToolError('after_id is not a sibling at the destination.'); idx = i + 1; }
    else if (typeof a.index === 'number') idx = Math.max(0, Math.min(siblings.length, Math.round(a.index)));
    const sortKey = keyBetween(siblings[idx - 1]?.sortKey ?? null, siblings[idx]?.sortKey ?? null);
    if (targetSpace === page.spaceId) {
      await s.write([{ type: 'page', id: page.id, spaceId: page.spaceId, patch: { parentId, sortKey } }]);
      return { moved: { id: page.id, parent_id: parentId, space_id: targetSpace, position: idx } };
    }
    // Cross-space: the host's move (cloud→cloud keeps ids; local↔cloud copies with new ids, originals tombstoned).
    if (s.pages) {
      let r: Awaited<ReturnType<NonNullable<RecordSource['pages']>['move']>>;
      try { r = await s.pages.move({ rootId: page.id, toSpaceId: targetSpace, parentId, sortKey }); } catch (e) { throw new McpToolError(`Move failed: ${e instanceof Error ? e.message : String(e)}`, 'forbidden'); }
      const newId_ = r.idMap[page.id] ?? page.id;
      return { moved: { id: newId_, ...(newId_ !== page.id ? { old_id: page.id } : {}), space_id: targetSpace, parent_id: parentId, pages_moved: r.count, ids_kept: r.mode !== 'copy' } };
    }
    // Host without a move capability: copy with new ids, then tombstone the originals.
    const src = await spaceContext(s, page.spaceId);
    const { writes, idMap } = copySubtree(page, src.pages, s.userId, targetSpace, parentId, sortKey, page.title);
    for (let k = 0; k < writes.length; k += 200) await s.write(writes.slice(k, k + 200));
    const trash = [page, ...descendants(page.id, src.pages)].map((p) => ({ type: 'page' as const, id: p.id, spaceId: p.spaceId, patch: { deleted: true } }));
    for (let k = 0; k < trash.length; k += 200) await s.write(trash.slice(k, k + 200));
    const st = await settings(s);
    const pins = remapPinsRecent(st, idMap);
    if (pins) await writeSettings(s, st, pins);
    return { moved: { id: idMap.get(page.id), old_id: page.id, space_id: targetSpace, parent_id: parentId, pages_moved: idMap.size, ids_kept: false } };
  },

  async duplicate_page(a, s) {
    const page = await mustPage(s, reqStr(a.page_id, 'page_id'));
    const ctx = await spaceContext(s, page.spaceId);
    const siblings = ctx.pages.filter((p) => p.parentId === page.parentId).sort(bySort);
    const i = siblings.findIndex((p) => p.id === page.id);
    const sortKey = keyBetween(page.sortKey, siblings[i + 1]?.sortKey ?? null);
    const { writes, idMap } = copySubtree(page, ctx.pages, s.userId, page.spaceId, page.parentId, sortKey, optStr(a.title) ?? `${page.title || 'Untitled'} (copy)`);
    for (let k = 0; k < writes.length; k += 200) await s.write(writes.slice(k, k + 200));
    return { duplicated: { id: idMap.get(page.id), title: optStr(a.title) ?? `${page.title || 'Untitled'} (copy)`, pages_copied: idMap.size } };
  },

  async delete_page(a, s) {
    const page = await mustPage(s, reqStr(a.page_id, 'page_id'));
    await s.write([{ type: 'page', id: page.id, spaceId: page.spaceId, patch: { deleted: true } }]);
    return { deleted: { id: page.id, title: page.title || 'Untitled' }, hint: 'restore_page can undo this.' };
  },

  async restore_page(a, s) {
    const id = reqStr(a.page_id, 'page_id');
    const r = await s.get(id);
    if (!r || r.type !== 'page') throw new McpToolError(`Page not found: ${id}`, 'not_found');
    const patch: Record<string, unknown> = { deleted: false };
    if (r.parentId) {
      const par = await s.get(r.parentId);
      if (!par || par.deleted) patch.parentId = null; // parent gone: restore to top level
    }
    await s.write([{ type: 'page', id, spaceId: r.spaceId, patch }]);
    return { restored: { id, title: r.title || 'Untitled', parent_id: patch.parentId === null ? null : r.parentId } };
  },

  async list_trash(a, s) {
    const spaceFilter = optStr(a.space_id);
    const spaces = (await liveSpaces(s)).filter((x) => !spaceFilter || x.id === spaceFilter);
    const out: PageRecord[] = [];
    for (const sp of spaces) for (const r of await s.query({ type: 'page', spaceId: sp.id, includeDeleted: true })) if (r.type === 'page' && r.deleted) out.push(r);
    out.sort((x, y) => y.updatedAt - x.updatedAt);
    return { trash: out.slice(0, clampInt(a.limit, 1, 200, 50)).map((p) => ({ id: p.id, title: p.title || 'Untitled', kind: p.kind, space_id: p.spaceId, deleted_at: iso(p.updatedAt) })) };
  },

  async pin_page(a, s) {
    const page = await mustPage(s, reqStr(a.page_id, 'page_id'));
    const st = await settings(s);
    if (!st.pinned.includes(page.id)) await writeSettings(s, st, { pinned: [...st.pinned, page.id] });
    return { pinned: { id: page.id, title: page.title || 'Untitled' } };
  },
  async unpin_page(a, s) {
    const id = reqStr(a.page_id, 'page_id');
    const st = await settings(s);
    await writeSettings(s, st, { pinned: st.pinned.filter((x) => x !== id) });
    return { unpinned: id };
  },
  async list_recent(a, s) {
    const st = await settings(s);
    const limit = clampInt(a.limit, 1, 50, 15);
    const recent = await Promise.all(st.recent.slice(0, limit).map(async (r) => { const p = await s.get(r.id); return p && p.type === 'page' && !p.deleted ? { id: p.id, title: p.title || 'Untitled', kind: p.kind, visited_at: iso(r.at) } : null; }));
    const pinned = await Promise.all(st.pinned.map(async (id) => { const p = await s.get(id); return p && p.type === 'page' && !p.deleted ? { id: p.id, title: p.title || 'Untitled' } : null; }));
    return { recent: recent.filter(Boolean), pinned: pinned.filter(Boolean) };
  },

  async export_page_markdown(a, s) {
    const page = await mustPage(s, reqStr(a.page_id, 'page_id'));
    const ctx = await spaceContext(s, page.spaceId);
    const recursive = a.recursive === true;
    const cap = clampInt(a.max_pages, 1, 500, 100);
    let n = 0;
    const render = (p: PageRecord, level: number): string => {
      n++;
      const h = '#'.repeat(Math.min(6, level));
      const parts = [`${h} ${iconOut(p.icon) && p.icon?.type === 'emoji' ? p.icon.value + ' ' : ''}${p.title || 'Untitled'}`];
      const body = pmToMarkdown(p.content, { resolveTitle: (id) => ctx.byId.get(id)?.title }).trim();
      if (body) parts.push(body);
      const kids = ctx.pages.filter((c) => c.parentId === p.id).sort(bySort);
      if (p.kind === 'database' && p.database) {
        parts.push(rowsTable(kids, p.database));
        if (recursive) for (const r of kids) { if (n >= cap) break; if (r.content) parts.push(render(r, level + 1)); }
      } else if (recursive) for (const c of kids) { if (n >= cap) break; parts.push(render(c, level + 1)); }
      return parts.join('\n\n');
    };
    const markdown = render(page, 1);
    return { title: page.title || 'Untitled', pages: n, truncated: n >= cap || undefined, markdown };
  },

  // ── databases: schema & views ─────────────────────────────────────────────
  async create_database(a, s) {
    const parentId = optStr(a.parent_id);
    const parent = parentId ? await mustPage(s, parentId) : null;
    const spaceId = parent?.spaceId ?? optStr(a.space_id) ?? (await defaultSpace(s)).id;
    const ctx = await spaceContext(s, spaceId);
    const siblings = ctx.pages.filter((p) => p.parentId === (parent?.id ?? null)).sort(bySort);
    const sortKey = keyBetween(siblings[siblings.length - 1]?.sortKey ?? null, null);
    const title = optStr(a.title);
    let db: PageRecord;
    let rows: PageRecord[] = [];
    if (Array.isArray(a.properties) && a.properties.length) {
      const props: PropertyDef[] = [{ ...TITLE_PROPERTY }];
      for (const raw of a.properties as Args[]) props.push(buildProperty(raw, props));
      const schema: DatabaseSchema = { properties: props, views: [], activeViewId: '' };
      const view = newView('table', 'Table');
      schema.views = [view];
      schema.activeViewId = view.id;
      if (props.some((p) => p.type === 'status' || p.type === 'select')) schema.views.push(defaultViewFor(schema, 'board', 'Board'));
      if (props.some((p) => p.type === 'date')) schema.views.push(defaultViewFor(schema, 'calendar', 'Calendar'));
      db = newPage({ spaceId, userId: s.userId, parentId: parent?.id ?? null, kind: 'database', title: title ?? 'Untitled database', database: schema, sortKey, template: 'custom' });
    } else {
      const tpl = (TEMPLATES as string[]).includes(String(a.template)) ? (a.template as DatabaseTemplateId) : 'blank';
      const r = buildDatabaseTemplate(tpl, { spaceId, userId: s.userId, parentId: parent?.id ?? null, sortKey, title });
      db = r.database;
      if (a.include_starter_rows === true) rows = r.rows;
    }
    if (a.icon !== undefined) db.icon = await resolveIcon(s, a.icon, spaceId);
    const writes: Writes = [db, ...rows].map((p) => ({ type: 'page' as const, id: p.id, spaceId, patch: p as unknown as Record<string, unknown> }));
    await s.write(writes);
    return { created: { id: db.id, title: db.title, rows: rows.length, schema: schemaBrief(db.database!), views: db.database!.views.map((v) => `${v.name} (${v.type})`) } };
  },

  async get_database_schema(a, s) {
    const db = await mustDatabase(s, reqStr(a.database_id, 'database_id'));
    const schema = db.database!;
    const rows = (await s.query({ type: 'page', spaceId: db.spaceId, parentId: db.id })).filter((r) => isLivePage(r) && r.parentId === db.id);
    const active = schema.views.find((v) => v.id === schema.activeViewId);
    return {
      id: db.id, title: db.title || 'Untitled', row_count: rows.length,
      properties: schema.properties.map((p) => propertyOut(p, schema)),
      views: schema.views.map((v) => viewOut(v, schema)),
      active_view: active?.name,
      row_templates: (schema.rowTemplates ?? []).map((t) => ({ id: t.id, name: t.name })),
    };
  },

  async add_property(a, s) {
    const db = await mustDatabase(s, reqStr(a.database_id, 'database_id'));
    const schema = clone(db.database!);
    const name = reqStr(a.name, 'name');
    if (findProp(schema, name)) throw new McpToolError(`A property named "${name}" already exists.`);
    const p = buildProperty(a, schema.properties);
    schema.properties.push(p);
    await writeSchema(s, db, schema);
    return { added: propertyOut(p, schema) };
  },

  async update_property(a, s) {
    const db = await mustDatabase(s, reqStr(a.database_id, 'database_id'));
    const schema = clone(db.database!);
    const prop = mustProp(schema, reqStr(a.property, 'property'));
    const before = clone(prop);
    const writes: Writes = [];
    const notes: string[] = [];
    if (typeof a.name === 'string' && a.name.trim()) {
      const clash = findProp(schema, a.name);
      if (clash && clash.id !== prop.id) throw new McpToolError(`A property named "${a.name}" already exists.`);
      prop.name = a.name.trim();
    }
    if (a.role === null) delete prop.role;
    else if (typeof a.role === 'string') {
      if (!(ROLES as readonly string[]).includes(a.role)) throw new McpToolError(`role must be one of ${ROLES.join(', ')}`);
      for (const other of schema.properties) if (other.role === a.role && other.id !== prop.id) delete other.role;
      prop.role = a.role as PropertyDef['role'];
    }
    if (a.icon !== undefined) prop.icon = (await resolveIcon(s, a.icon, db.spaceId)) ?? undefined;
    if (typeof a.number_format === 'string') prop.numberFormat = a.number_format as PropertyDef['numberFormat'];
    if (typeof a.date_format === 'string') prop.dateFormat = a.date_format as PropertyDef['dateFormat'];
    if (typeof a.include_time === 'boolean') prop.includeTime = a.include_time;
    const rows = (await s.query({ type: 'page', spaceId: db.spaceId, parentId: db.id })).filter((r): r is PageRecord => isLivePage(r) && r.parentId === db.id);
    // option edits
    let deletedOptionIds: string[] = [];
    if (a.options && typeof a.options === 'object') {
      if (!['select', 'multiSelect', 'status'].includes(prop.type)) throw new McpToolError(`"${prop.name}" has no options (type ${prop.type}).`);
      deletedOptionIds = editOptions(prop, a.options as Args);
    }
    // type change (values converted)
    if (typeof a.type === 'string' && a.type !== prop.type) {
      if (prop.type === 'title') throw new McpToolError('The title property cannot change type.');
      if (!PROPERTY_TYPES.includes(a.type as PropertyType)) throw new McpToolError(`Unknown type "${a.type}".`);
      prop.type = a.type as PropertyType;
      if (['select', 'multiSelect', 'status'].includes(prop.type)) prop.options = prop.options ?? [];
      if (prop.type === 'status') prop.options = (prop.options ?? []).map((o) => ({ ...o, group: o.group ?? 'todo' }));
      let converted = 0;
      for (const r of rows) {
        const v = r.props?.[prop.id];
        if (v === undefined) continue;
        const nv = convertValue(v, before, prop, {}, () => newId(8));
        writes.push({ type: 'page', id: r.id, spaceId: r.spaceId, patch: { props: { ...r.props, [prop.id]: nv } } });
        converted++;
      }
      notes.push(`converted ${converted} values from ${before.type} to ${prop.type}`);
    } else if (deletedOptionIds.length) {
      for (const r of rows) {
        const v = r.props?.[prop.id];
        let nv: PropertyValue | undefined;
        if (typeof v === 'string' && deletedOptionIds.includes(v)) nv = null;
        else if (Array.isArray(v) && v.some((x) => deletedOptionIds.includes(x))) nv = v.filter((x) => !deletedOptionIds.includes(x));
        if (nv !== undefined) writes.push({ type: 'page', id: r.id, spaceId: r.spaceId, patch: { props: { ...r.props, [prop.id]: nv } } });
      }
    }
    await writeSchema(s, db, schema);
    for (let k = 0; k < writes.length; k += 200) await s.write(writes.slice(k, k + 200));
    return { updated: propertyOut(prop, schema), notes: notes.length ? notes : undefined };
  },

  async delete_property(a, s) {
    const db = await mustDatabase(s, reqStr(a.database_id, 'database_id'));
    const schema = clone(db.database!);
    const prop = mustProp(schema, reqStr(a.property, 'property'));
    if (prop.type === 'title') throw new McpToolError('The title property cannot be deleted.');
    schema.properties = schema.properties.filter((p) => p.id !== prop.id);
    for (const v of schema.views) {
      v.filters = v.filters.filter((f) => f.propertyId !== prop.id);
      v.sorts = v.sorts.filter((x) => x.propertyId !== prop.id);
      if (v.groupBy === prop.id) v.groupBy = null;
      if (v.dateProperty === prop.id) v.dateProperty = null;
      if (v.columns) v.columns = v.columns.filter((c) => c.propertyId !== prop.id);
      if (v.cardProperties) v.cardProperties = v.cardProperties.filter((c) => c !== prop.id);
    }
    await writeSchema(s, db, schema);
    return { deleted: prop.name };
  },

  async create_view(a, s) {
    const db = await mustDatabase(s, reqStr(a.database_id, 'database_id'));
    const schema = clone(db.database!);
    const type = reqStr(a.type, 'type') as ViewType;
    if (!VIEW_TYPES.includes(type)) throw new McpToolError(`type must be one of ${VIEW_TYPES.join(', ')}`);
    const view = defaultViewFor(schema, type, reqStr(a.name, 'name'));
    applyViewArgs(view, a, schema);
    schema.views.push(view);
    if (a.set_active !== false) schema.activeViewId = view.id;
    await writeSchema(s, db, schema);
    return { created: viewOut(view, schema) };
  },
  async update_view(a, s) {
    const db = await mustDatabase(s, reqStr(a.database_id, 'database_id'));
    const schema = clone(db.database!);
    const view = mustView(schema, reqStr(a.view, 'view'));
    if (typeof a.type === 'string') {
      if (!VIEW_TYPES.includes(a.type as ViewType)) throw new McpToolError(`type must be one of ${VIEW_TYPES.join(', ')}`);
      const d = defaultViewFor(schema, a.type as ViewType, view.name);
      view.type = d.type;
      if (view.type === 'board' && !view.groupBy) view.groupBy = d.groupBy;
      if ((view.type === 'calendar' || view.type === 'timeline') && !view.dateProperty) view.dateProperty = d.dateProperty;
    }
    applyViewArgs(view, a, schema);
    await writeSchema(s, db, schema);
    return { updated: viewOut(view, schema) };
  },
  async delete_view(a, s) {
    const db = await mustDatabase(s, reqStr(a.database_id, 'database_id'));
    const schema = clone(db.database!);
    const view = mustView(schema, reqStr(a.view, 'view'));
    if (schema.views.length <= 1) throw new McpToolError('A database needs at least one view.');
    schema.views = schema.views.filter((v) => v.id !== view.id);
    if (schema.activeViewId === view.id) schema.activeViewId = schema.views[0]!.id;
    await writeSchema(s, db, schema);
    return { deleted: view.name };
  },
  async set_active_view(a, s) {
    const db = await mustDatabase(s, reqStr(a.database_id, 'database_id'));
    const schema = clone(db.database!);
    const view = mustView(schema, reqStr(a.view, 'view'));
    schema.activeViewId = view.id;
    await writeSchema(s, db, schema);
    return { active_view: view.name };
  },
  async add_row_template(a, s) {
    const db = await mustDatabase(s, reqStr(a.database_id, 'database_id'));
    let schema = clone(db.database!);
    const r = await applyProps(s, db, schema, (a.properties as Args) ?? {}, {});
    schema = r.schema;
    const md = optStr(a.markdown);
    const tpl = { id: newId(10), name: reqStr(a.name, 'name'), icon: await resolveIcon(s, a.icon, db.spaceId), props: r.props, content: md ? markdownToPm(md) : null };
    schema.rowTemplates = [...(schema.rowTemplates ?? []), tpl];
    await writeSchema(s, db, schema);
    return { added: { id: tpl.id, name: tpl.name } };
  },
  async delete_row_template(a, s) {
    const db = await mustDatabase(s, reqStr(a.database_id, 'database_id'));
    const schema = clone(db.database!);
    const key = reqStr(a.template, 'template').toLowerCase();
    const t = (schema.rowTemplates ?? []).find((x) => x.id === a.template || x.name.toLowerCase() === key);
    if (!t) throw new McpToolError(`No row template "${a.template}".`, 'not_found');
    schema.rowTemplates = (schema.rowTemplates ?? []).filter((x) => x.id !== t.id);
    await writeSchema(s, db, schema);
    return { deleted: t.name };
  },

  // ── rows ────────────────────────────────────────────────────────────────────
  async query_database(a, s) {
    const db = await mustDatabase(s, reqStr(a.database_id, 'database_id'));
    if (!wantTemplates(a)) {
      const ctxT = await spaceContext(s, db.spaceId);
      if (inTemplate(db, ctxT.byId)) throw new McpToolError('That database is part of a template. Pass include_templates: true to read it.', 'invalid');
    }
    const schema = db.database!;
    let rows = await dbRows(s, db);
    if (optStr(a.view)) rows = applyView(rows, schema, mustView(schema, String(a.view)), { userId: s.userId }).rows;
    rows = filterByArgs(rows, schema, a, s.userId);
    if (Array.isArray(a.sorts) && a.sorts.length) rows = sortByArgs(rows, schema, a.sorts as Args[]);
    else if (!optStr(a.view)) rows.sort(bySort);
    const total = rows.length;
    const limit = clampInt(a.limit, 1, 500, 50);
    const withContent = a.include_content === true;
    const people = await peopleNames(s, db.spaceId);
    const out = await Promise.all(rows.slice(0, limit).map(async (r) => {
      const o: Record<string, unknown> = { id: r.id, title: r.title || 'Untitled', properties: await humanProps(s, r, schema, people) };
      if (withContent) o.markdown = pmToMarkdown(r.content).trim();
      return o;
    }));
    return { database: { id: db.id, title: db.title || 'Untitled' }, total, returned: out.length, rows: out };
  },

  async create_database_row(a, s) {
    return createRow(s, reqStr(a.database_id, 'database_id'), optStr(a.title) ?? '', a.properties, optStr(a.markdown), undefined, optStr(a.template));
  },

  async update_database_row(a, s) {
    const row = await mustPage(s, reqStr(a.row_id, 'row_id'));
    const db = await parentDatabase(s, row);
    const patch: Record<string, unknown> = {};
    let schema = db.database!;
    if (typeof a.title === 'string') patch.title = a.title;
    if (a.properties && typeof a.properties === 'object') {
      const r = await applyProps(s, db, schema, a.properties as Args, row.props ?? {});
      if (r.title !== undefined) patch.title = r.title;
      patch.props = r.props;
      if (r.schemaChanged) { schema = r.schema; await writeSchema(s, db, schema); }
    }
    if (typeof a.markdown === 'string') patch.content = await bodyPatch(s, row, a.markdown, a.mode);
    if (!Object.keys(patch).length) throw new McpToolError('Nothing to update: pass title, properties or markdown.');
    const recs = await s.write([{ type: 'page', id: row.id, spaceId: row.spaceId, patch }]);
    const updated = (recs.find((r) => r.id === row.id) as PageRecord | undefined) ?? ({ ...row, ...patch } as PageRecord);
    return { updated: { id: updated.id, title: updated.title || 'Untitled', properties: await humanProps(s, updated, schema) } };
  },

  async bulk_update_rows(a, s) {
    const db = await mustDatabase(s, reqStr(a.database_id, 'database_id'));
    let schema = db.database!;
    const rows = filterByArgs(await dbRows(s, db), schema, a, s.userId).slice(0, clampInt(a.limit, 1, 2000, 500));
    if (!a.properties || typeof a.properties !== 'object') throw new McpToolError('properties is required.');
    const writes: Writes = [];
    for (const r of rows) {
      const res = await applyProps(s, db, schema, a.properties as Args, r.props ?? {});
      if (res.schemaChanged) { schema = res.schema; await writeSchema(s, db, schema); db.database = schema; }
      const patch: Record<string, unknown> = { props: res.props };
      if (res.title !== undefined) patch.title = res.title;
      writes.push({ type: 'page', id: r.id, spaceId: r.spaceId, patch });
    }
    for (let k = 0; k < writes.length; k += 200) await s.write(writes.slice(k, k + 200));
    return { updated: writes.length, rows: rows.slice(0, 20).map((r) => ({ id: r.id, title: r.title || 'Untitled' })) };
  },

  async delete_database_row(a, s) {
    const row = await mustPage(s, reqStr(a.row_id, 'row_id'));
    await parentDatabase(s, row);
    await s.write([{ type: 'page', id: row.id, spaceId: row.spaceId, patch: { deleted: true } }]);
    return { deleted: { id: row.id, title: row.title || 'Untitled' } };
  },

  // ── tasks ───────────────────────────────────────────────────────────────────
  async list_tasks(a, s) {
    const filter = (optStr(a.filter) ?? 'open') as 'overdue' | 'today' | 'upcoming' | 'open' | 'done' | 'all';
    const days = clampInt(a.days, 1, 365, 7);
    const limit = clampInt(a.limit, 1, 200, 50);
    const spaceFilter = optStr(a.space_id);
    const wf = await wsFilterSpaces(s, a.workspace);
    const loc = await locator(s);
    const spaces = (await liveSpaces(s)).filter((x) => (!spaceFilter || x.id === spaceFilter) && (!wf.spaceIds || wf.spaceIds.has(x.id)));
    const now = new Date();
    const sod = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const eod = sod + 86_400_000;
    const horizon = sod + (days + 1) * 86_400_000;
    const tasks: { t: Record<string, unknown>; due: number | null }[] = [];
    for (const sp of spaces) {
      const livePages = (await s.query({ type: 'page', spaceId: sp.id })).filter(isLivePage);
      const pages = wantTemplates(a) ? livePages : withoutTemplates(livePages);
      for (const db of pages) {
        if (db.kind !== 'database' || !db.database) continue;
        const roles = taskRoles(db.database);
        if (!roles.due && !roles.done && !roles.status) continue;
        for (const row of pages) {
          if (row.parentId !== db.id) continue;
          const done = isDone(row, roles);
          const dv = roles.due ? asDate(row.props[roles.due.id]) : null;
          const due = dv?.start ?? null;
          const keep =
            filter === 'all' ? true : filter === 'done' ? done : done ? false : filter === 'open' ? true : due === null ? false :
            filter === 'overdue' ? due < sod : filter === 'today' ? due >= sod && due < eod : due >= eod && due < horizon;
          if (!keep) continue;
          const t: Record<string, unknown> = { id: row.id, title: row.title || 'Untitled', database: db.title || 'Untitled', database_id: db.id, space: sp.name, where: loc(sp.id), done };
          if (dv) t.due = dateOut(dv, roles.due);
          if (roles.status) t.status = humanValue(roles.status, row.props[roles.status.id], row);
          if (roles.priority) { const v = humanValue(roles.priority, row.props[roles.priority.id], row); if (v != null) t.priority = v; }
          if (roles.assignee) { const v = humanValue(roles.assignee, row.props[roles.assignee.id], row); if (v != null && !(Array.isArray(v) && !v.length)) t.assignee = v; }
          if (!done && due !== null && due < sod) t.overdue = true;
          tasks.push({ t, due });
        }
      }
    }
    tasks.sort((x, y) => (x.due ?? Infinity) - (y.due ?? Infinity));
    return { filter, today: isoDate(sod), total: tasks.length, tasks: tasks.slice(0, limit).map((x) => x.t) };
  },

  async create_task(a, s) {
    let dbId = optStr(a.database_id);
    if (!dbId) dbId = (await settings(s)).inboxDatabaseId ?? undefined;
    if (!dbId) {
      // fall back to the first database that looks like a task list
      for (const sp of await liveSpaces(s)) {
        const hit = (await s.query({ type: 'page', spaceId: sp.id })).find((p): p is PageRecord => isLivePage(p) && p.kind === 'database' && !!p.database && !!(taskRoles(p.database).due || taskRoles(p.database).done));
        if (hit) { dbId = hit.id; break; }
      }
    }
    if (!dbId) throw new McpToolError('No inbox database is set and no task database exists. Create one with create_database (template "todo") or set_inbox_database.');
    const db = await mustDatabase(s, dbId);
    const roles = taskRoles(db.database!);
    const props: Args = { ...((a.properties as Args) ?? {}) };
    if (a.due !== undefined && roles.due) props[roles.due.name] = a.due;
    if (a.priority !== undefined && roles.priority) props[roles.priority.name] = a.priority;
    if (a.status !== undefined && roles.status) props[roles.status.name] = a.status;
    if (a.assignee !== undefined && roles.assignee) props[roles.assignee.name] = a.assignee;
    return createRow(s, db.id, reqStr(a.title, 'title'), props, optStr(a.markdown));
  },

  async complete_task(a, s) {
    const row = await mustPage(s, reqStr(a.task_id, 'task_id'));
    const db = await parentDatabase(s, row);
    const roles = taskRoles(db.database!);
    const done = a.done !== false;
    const props = { ...(row.props ?? {}) };
    let how = '';
    if (roles.done) { props[roles.done.id] = done; how = `${roles.done.name} = ${done}`; }
    if (roles.status?.options?.length) {
      const opts = roles.status.options;
      const target = done
        ? opts.find((o) => o.group === 'complete') ?? opts.find((o) => /done|complete|finished|closed/i.test(o.name))
        : opts.find((o) => o.group === 'todo') ?? opts[0];
      if (target) { props[roles.status.id] = target.id; how = (how ? how + ', ' : '') + `${roles.status.name} = ${target.name}`; }
    }
    if (!how) throw new McpToolError('This database has no done checkbox or status property.');
    await s.write([{ type: 'page', id: row.id, spaceId: row.spaceId, patch: { props } }]);
    return { completed: { id: row.id, title: row.title || 'Untitled', done }, set: how };
  },

  // ── assets, icons, banners ─────────────────────────────────────────────────
  async upload_asset(a, s) {
    const spaceArg = optStr(a.space_id);
    const spaceId = spaceArg === 'profile' ? `user:${s.userId}` : spaceArg ?? (await defaultSpace(s)).id;
    const asset = await uploadFrom(s, spaceId, { url: optStr(a.url), base64: optStr(a.base64), name: optStr(a.name), mime: optStr(a.mime) });
    return { asset_id: asset.id, name: asset.name, mime: asset.mime, size: asset.size, space_id: spaceId };
  },

  async set_icon(a, s) {
    const id = reqStr(a.target_id, 'target_id');
    const r = await s.get(id);
    if (!r || r.deleted || (r.type !== 'page' && r.type !== 'space')) throw new McpToolError(`No page or space with id ${id}.`, 'not_found');
    let icon: Icon = null;
    if (a.remove !== true) {
      if (optStr(a.asset_id)) icon = { type: 'image', assetId: String(a.asset_id) };
      else icon = await resolveIcon(s, a.icon, r.spaceId, optStr(a.color));
      if (!icon) throw new McpToolError('Pass icon (emoji, lucide name or image URL), asset_id, or remove: true.');
    }
    await s.write([{ type: r.type, id: r.id, spaceId: r.spaceId, patch: { icon } }]);
    return { icon: iconOut(icon) ?? null, target: r.type === 'page' ? r.title || 'Untitled' : (r as SpaceRecord).name };
  },

  async set_banner(a, s) {
    const id = reqStr(a.target_id, 'target_id');
    if (id === 'home') {
      const st = await settings(s);
      const banner = a.remove === true ? null : await resolveBanner(s, a, `user:${s.userId}`);
      await writeSettings(s, st, { home: { ...st.home, banner } });
      return { banner: bannerOut(banner) ?? null, target: 'home' };
    }
    const r = await s.get(id);
    if (!r || r.deleted || (r.type !== 'page' && r.type !== 'space')) throw new McpToolError(`No page or space with id ${id}.`, 'not_found');
    const banner = a.remove === true ? null : await resolveBanner(s, a, r.spaceId);
    await s.write([{ type: r.type, id: r.id, spaceId: r.spaceId, patch: { banner } }]);
    return { banner: bannerOut(banner) ?? null };
  },

  // ── settings & profile ──────────────────────────────────────────────────────
  async get_settings(_a, s) {
    const st = await settings(s);
    const title = async (id: ID | null) => { if (!id) return null; const p = await s.get(id); return p && p.type === 'page' && !p.deleted ? { id, title: p.title || 'Untitled' } : null; };
    return {
      theme: { accent: st.theme.accent, density: st.theme.density, reduce_motion: st.theme.reduceMotion, intro_enabled: st.theme.introEnabled },
      home: { banner: bannerOut(st.home.banner), eyebrow: st.home.eyebrow, title: st.home.title, quick_actions: st.home.quickActions, widgets: st.home.widgets.map((w) => ({ id: w.id, type: w.type, column: w.column, collapsed: w.collapsed || undefined })) },
      inbox_database: await title(st.inboxDatabaseId),
      pinned: (await Promise.all(st.pinned.map(title))).filter(Boolean),
      recent: (await Promise.all(st.recent.slice(0, 10).map((r) => title(r.id)))).filter(Boolean),
      google_calendar: { database: await title(st.google.calendarDatabaseId), calendars: st.google.calendarIds },
    };
  },

  async update_home(a, s) {
    const st = await settings(s);
    const home = clone(st.home);
    if (a.banner !== undefined) home.banner = await resolveBanner(s, { spec: a.banner }, `user:${s.userId}`);
    if (typeof a.eyebrow === 'string') home.eyebrow = a.eyebrow;
    if (typeof a.title === 'string') home.title = a.title;
    if (Array.isArray(a.quick_actions)) home.quickActions = (a.quick_actions as string[]).filter((q): q is QuickAction => QUICK.includes(q as QuickAction));
    const w = a.widgets as Args | undefined;
    if (w && typeof w === 'object') {
      const find = (key: string) => home.widgets.find((x) => x.id === key) ?? home.widgets.find((x) => x.type === key);
      for (const add of (w.add as Args[] | undefined) ?? []) {
        if (!WIDGETS.includes(add.type as WidgetType)) throw new McpToolError(`Unknown widget "${add.type}". Use: ${WIDGETS.join(', ')}`);
        home.widgets.push({ id: `w-${newId(6)}`, type: add.type as WidgetType, column: add.column === 'side' ? 'side' : 'main' });
      }
      for (const rm of (w.remove as string[] | undefined) ?? []) { const x = find(rm); if (x) home.widgets = home.widgets.filter((y) => y !== x); }
      for (const mv of (w.move as Args[] | undefined) ?? []) { const x = find(String(mv.widget)); if (x) x.column = mv.column === 'side' ? 'side' : 'main'; }
      for (const c of (w.collapse as Args[] | undefined) ?? []) { const x = find(String(c.widget)); if (x) x.collapsed = c.collapsed === true; }
      if (Array.isArray(w.order)) {
        const first = (w.order as string[]).map(find).filter((x): x is HomeWidget => !!x);
        home.widgets = [...new Set([...first, ...home.widgets])];
      }
    }
    const patch: Partial<SettingsRecord> = { home };
    if (Array.isArray(a.workspace_order)) {
      // Per-user order (synced settings): named workspaces first, then any previously ordered ones.
      const ids: ID[] = [];
      for (const key of a.workspace_order as unknown[]) { const { ws } = await resolveWorkspace(s, String(key)); if (!ids.includes(ws.id)) ids.push(ws.id); }
      patch.workspaceOrder = [...ids, ...(st.workspaceOrder ?? []).filter((x) => !ids.includes(x))];
    }
    await writeSettings(s, st, patch);
    return {
      home: { banner: bannerOut(home.banner), eyebrow: home.eyebrow, title: home.title, quick_actions: home.quickActions, widgets: home.widgets.map((x) => `${x.type}@${x.column}${x.collapsed ? ' (collapsed)' : ''}`) },
      ...(patch.workspaceOrder ? { workspace_order: patch.workspaceOrder } : {}),
    };
  },

  async update_theme(a, s) {
    const st = await settings(s);
    const theme = { ...st.theme };
    if (typeof a.accent === 'string') theme.accent = a.accent;
    if (a.density === 'compact' || a.density === 'comfortable') theme.density = a.density;
    if (typeof a.reduce_motion === 'boolean') theme.reduceMotion = a.reduce_motion;
    if (typeof a.intro_enabled === 'boolean') theme.introEnabled = a.intro_enabled;
    await writeSettings(s, st, { theme });
    return { theme: { accent: theme.accent, density: theme.density, reduce_motion: theme.reduceMotion, intro_enabled: theme.introEnabled } };
  },

  async set_inbox_database(a, s) {
    const st = await settings(s);
    let id: string | null = null;
    if (a.database_id) id = (await mustDatabase(s, String(a.database_id))).id;
    await writeSettings(s, st, { inboxDatabaseId: id });
    return { inbox_database_id: id };
  },

  async get_profile(_a, s) {
    const u = await need(s.profile, 'Profile is not available on this endpoint.').get();
    return { id: u.id, username: u.username, name: u.name, email: u.email, avatar_asset_id: u.avatarAssetId, member_since: iso(u.createdAt) };
  },

  async update_profile(a, s) {
    const prof = need(s.profile, 'Profile is not available on this endpoint.');
    const patch: Partial<{ name: string; email: string; avatarAssetId: string | null }> = {};
    if (typeof a.name === 'string') patch.name = a.name;
    if (typeof a.email === 'string') patch.email = a.email;
    if (optStr(a.avatar_asset_id)) patch.avatarAssetId = String(a.avatar_asset_id);
    else if (optStr(a.avatar_url)) patch.avatarAssetId = (await uploadFrom(s, `user:${s.userId}`, { url: String(a.avatar_url) })).id;
    if (!Object.keys(patch).length) throw new McpToolError('Nothing to update.');
    const u = await prof.update(patch);
    return { profile: { id: u.id, username: u.username, name: u.name, email: u.email, avatar_asset_id: u.avatarAssetId } };
  },

  // ── device ──────────────────────────────────────────────────────────────────
  async list_backups(_a, s) {
    const list = await need(s.device, 'Backups are only available on the desktop app\'s local endpoint.').backups();
    return { backups: list.map((b) => ({ id: b.id, kind: b.kind, created_at: iso(b.createdAt), size_mb: Math.round((b.bytes / 1048576) * 10) / 10, records: b.records, assets: b.assets })) };
  },
  async create_backup(_a, s) {
    const b = await need(s.device, 'Backups are only available on the desktop app\'s local endpoint.').createBackup();
    return { created: { id: b.id, created_at: iso(b.createdAt), records: b.records, assets: b.assets } };
  },
  async restore_backup(a, s) {
    const dev = need(s.device, 'Backups are only available on the desktop app\'s local endpoint.');
    const id = reqStr(a.backup_id, 'backup_id');
    if (a.confirm !== true) return { refused: true, reason: 'Restoring replaces all local data with the backup (a pre-restore backup is made first). Ask the user, then call again with confirm: true.' };
    const r = await dev.restoreBackup(id);
    return { restored: id, records: r.records, assets: r.assets };
  },
  async sync_now(_a, s) {
    await need(s.device, 'Manual sync is only available on the desktop app.').syncNow();
    return { ok: true };
  },
  async google_calendar_sync_now(_a, s) {
    await need(s.device, 'Google Calendar sync runs in the desktop app.').googleSyncNow();
    return { ok: true };
  },

  // ── calendar URL subscriptions ──────────────────────────────────────────────
  async list_calendar_feeds(_a, s) {
    const feeds = await need(s.calendar, CAL_UNAVAILABLE).list();
    return { feeds: feeds.map(feedOut), hint: feeds.length ? undefined : 'subscribe_calendar_url {url} adds one.' };
  },
  async subscribe_calendar_url(a, s) {
    const cal = need(s.calendar, CAL_UNAVAILABLE);
    const url = reqStr(a.url, 'url').trim();
    if (!/^(https?|webcals?):\/\//i.test(url)) throw new McpToolError('url must start with https://, http:// or webcal://');
    const r = await cal.subscribe({
      url, name: optStr(a.name), mode: a.mode === 'tasks' || a.mode === 'events' ? a.mode : undefined, databaseId: optStr(a.database_id) ?? null,
      refreshMinutes: typeof a.refresh_minutes === 'number' ? a.refresh_minutes : undefined, once: a.once === true,
    });
    return { feed: r.feed ? feedOut(r.feed) : undefined, sync: syncOut(r.result) };
  },
  async sync_calendar_feed(a, s) {
    const cal = need(s.calendar, CAL_UNAVAILABLE);
    const ref = optStr(a.feed);
    const feed = ref ? findFeed(await cal.list(), ref) : undefined;
    return { results: (await cal.sync(feed?.id)).map(syncOut) };
  },
  async remove_calendar_feed(a, s) {
    const cal = need(s.calendar, CAL_UNAVAILABLE);
    const feed = findFeed(await cal.list(), reqStr(a.feed, 'feed'));
    const r = await cal.remove(feed.id, a.remove_items === true);
    return { removed: feed.name, items_trashed: r.removed };
  },

  // ── OneDrive / SharePoint ───────────────────────────────────────────────────
  async list_onedrive(a, s) {
    const od = need(s.onedrive, OD_UNAVAILABLE);
    const path = optStr(a.path);
    if (!path) {
      const roots = await od.roots();
      return { roots: roots.map((r) => ({ label: r.group ? `SharePoint · ${r.group} · ${r.label}` : r.label, kind: r.kind, path: r.path })), hint: roots.length ? undefined : 'No OneDrive folder on this device (the OneDrive app is not set up).' };
    }
    const q = optStr(a.filter)?.toLowerCase();
    const items = (await od.list(path)).filter((e) => !q || e.name.toLowerCase().includes(q));
    return { items: items.slice(0, 200).map((e) => (e.isDir ? { name: e.name, path: e.path, dir: true } : { name: e.name, path: e.path, size: e.size, modified: new Date(e.mtime).toISOString(), ...(e.cloudOnly ? { online_only: true } : {}) })), ...(items.length > 200 ? { truncated: items.length } : {}) };
  },
  async open_onedrive_file(a, s) {
    const od = need(s.onedrive, OD_UNAVAILABLE);
    const r = await od.open(reqStr(a.path, 'path'), { spaceId: optStr(a.space_id), parentId: optStr(a.parent_id) ?? null });
    return { page_id: r.page.id, title: r.page.title, mode: r.mode };
  },
} satisfies Partial<Record<McpOpName, ToolFn>>;

// ═════════════════════════════════════════════════════════════════════════════
// Rows & properties
// ═════════════════════════════════════════════════════════════════════════════
async function createRow(s: RecordSource, dbId: ID, title: string, properties: unknown, md: string | undefined, icon?: unknown, templateName?: string) {
  const db = await mustDatabase(s, dbId);
  let schema = db.database!;
  let baseProps: Record<ID, PropertyValue> = {};
  let content: unknown = null;
  let tplIcon: Icon = null;
  if (templateName) {
    const t = (schema.rowTemplates ?? []).find((x) => x.id === templateName || x.name.toLowerCase() === templateName.toLowerCase());
    if (!t) throw new McpToolError(`No row template "${templateName}". Available: ${(schema.rowTemplates ?? []).map((x) => x.name).join(', ') || 'none'}`);
    baseProps = { ...t.props }; content = t.content; tplIcon = t.icon;
  }
  const r = await applyProps(s, db, schema, properties && typeof properties === 'object' ? (properties as Args) : {}, baseProps);
  schema = r.schema;
  const rows = await dbRows(s, db);
  rows.sort(bySort);
  const row = newPage({
    spaceId: db.spaceId, userId: s.userId, parentId: db.id, title: r.title ?? title, props: r.props,
    sortKey: keyBetween(rows[rows.length - 1]?.sortKey ?? null, null),
    content: md ? markdownToPm(md) : content, icon: icon !== undefined ? await resolveIcon(s, icon, db.spaceId) : tplIcon,
  });
  if (r.schemaChanged) await writeSchema(s, db, schema);
  await s.write([{ type: 'page', id: row.id, spaceId: row.spaceId, patch: row as unknown as Record<string, unknown> }]);
  return { created: { id: row.id, title: row.title || 'Untitled', database: db.title || 'Untitled', properties: await humanProps(s, row, schema) } };
}

async function applyProps(s: RecordSource, db: PageRecord, schema0: DatabaseSchema, input: Args, existing: Record<ID, PropertyValue>) {
  let schema = schema0;
  let schemaChanged = false;
  const props: Record<ID, PropertyValue> = { ...existing };
  let title: string | undefined;
  let people: { id: string; names: string[] }[] | null = null;
  for (const [key, raw] of Object.entries(input)) {
    let def = findProp(schema, key);
    if (!def) {
      if (/^(title|name)$/i.test(key)) { title = raw == null ? '' : String(raw); continue; }
      throw new McpToolError(`Unknown property "${key}". Available: ${schema.properties.map((p) => p.name).join(', ')}`);
    }
    if (def.type === 'title') { title = raw == null ? '' : String(raw); continue; }
    if (['createdTime', 'createdBy', 'updatedTime', 'updatedBy'].includes(def.type)) continue;
    if (raw === null || raw === undefined || raw === '') { props[def.id] = null; continue; }
    const ensure = (name: string) => {
      const r = ensureOption(schema, def!, name);
      if (r.schema !== schema) { schema = r.schema; schemaChanged = true; def = findProp(schema, def!.id)!; }
      return r.id;
    };
    switch (def.type) {
      case 'number': {
        const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[,$€%\s]/g, ''));
        if (!Number.isFinite(n)) throw new McpToolError(`"${def.name}" expects a number.`);
        props[def.id] = def.numberFormat === 'percent' && typeof raw === 'string' && raw.includes('%') ? n / 100 : n; break;
      }
      case 'checkbox': props[def.id] = raw === true || /^(true|yes|y|1|x|done|checked)$/i.test(String(raw)); break;
      case 'date': props[def.id] = parseDateInput(raw, def.name); break;
      case 'select': props[def.id] = ensure(String(Array.isArray(raw) ? raw[0] : raw)); break;
      case 'status': {
        const v = String(Array.isArray(raw) ? raw[0] : raw);
        const g = ['todo', 'inprogress', 'in progress', 'complete', 'done'].includes(v.toLowerCase())
          ? def.options?.find((o) => o.group && o.group.toLowerCase() === v.toLowerCase().replace(' ', '').replace('done', 'complete') && !def!.options!.some((x) => x.name.toLowerCase() === v.toLowerCase()))
          : undefined;
        props[def.id] = g ? g.id : ensure(v); break;
      }
      case 'multiSelect': {
        const names = (Array.isArray(raw) ? raw : String(raw).split(',')).map((x) => String(x).trim()).filter(Boolean);
        props[def.id] = names.map(ensure); break;
      }
      case 'person': {
        people ??= await peopleIndex(s, db.spaceId);
        const vals = (Array.isArray(raw) ? raw : String(raw).split(',')).map((x) => String(x).trim()).filter(Boolean);
        props[def.id] = vals.map((v) => {
          if (v === 'me') return s.userId;
          const lv = v.toLowerCase().replace(/^@/, '');
          return people!.find((p) => p.id === v || p.names.includes(lv))?.id ?? v;
        });
        break;
      }
      case 'relation':
      case 'files':
        props[def.id] = (Array.isArray(raw) ? raw : String(raw).split(',')).map((x) => String(x).trim()).filter(Boolean); break;
      default: props[def.id] = String(raw);
    }
  }
  return { props, title, schema, schemaChanged };
}

function ensureOption(schema: DatabaseSchema, def: PropertyDef, name: string): { id: ID; schema: DatabaseSchema } {
  const opts = def.options ?? [];
  const n = name.trim();
  const hit = opts.find((o) => o.name.toLowerCase() === n.toLowerCase()) ?? opts.find((o) => o.id === n)
    ?? opts.find((o) => loose(o.name) === loose(n)) ?? (def.type === 'status' ? nearest(n, opts, (o) => o.name) : undefined);
  if (hit) return { id: hit.id, schema };
  const opt = makeOption(n, opts.length, def.type === 'status');
  const properties = schema.properties.map((p) => (p.id === def.id ? { ...p, options: [...opts, opt] } : p));
  return { id: opt.id, schema: { ...schema, properties } };
}

function makeOption(name: string, i: number, status: boolean, color?: unknown, group?: unknown): SelectOption {
  const opt: SelectOption = { id: newId(8), name, color: COLORS.includes(color as Color) ? (color as Color) : COLORS[i % 9]! };
  if (status) opt.group = (['todo', 'inProgress', 'complete'] as const).includes(group as 'todo') ? (group as SelectOption['group']) : /done|complete|finished|closed|shipped/i.test(name) ? 'complete' : /progress|doing|review|started|active/i.test(name) ? 'inProgress' : 'todo';
  return opt;
}

function buildProperty(raw: Args, existing: PropertyDef[]): PropertyDef {
  const name = reqStr(raw.name, 'name').trim();
  const type = reqStr(raw.type, 'type') as PropertyType;
  if (!PROPERTY_TYPES.includes(type)) throw new McpToolError(`Unknown type "${type}". Use: ${PROPERTY_TYPES.join(', ')}`);
  const p: PropertyDef = { id: newId(8), name, type };
  if (typeof raw.role === 'string' && (ROLES as readonly string[]).includes(raw.role)) {
    for (const o of existing) if (o.role === raw.role) delete o.role;
    p.role = raw.role as PropertyDef['role'];
  }
  if (['select', 'multiSelect', 'status'].includes(type)) {
    const names = Array.isArray(raw.options) ? (raw.options as unknown[]).map((o) => (typeof o === 'string' ? o : String((o as Args).name ?? ''))).filter(Boolean) : [];
    if (type === 'status' && !names.length) names.push('Not started', 'In progress', 'Done');
    p.options = names.map((n, i) => makeOption(n, i, type === 'status'));
  }
  if (typeof raw.number_format === 'string') p.numberFormat = raw.number_format as PropertyDef['numberFormat'];
  if (typeof raw.date_format === 'string') p.dateFormat = raw.date_format as PropertyDef['dateFormat'];
  if (typeof raw.include_time === 'boolean') p.includeTime = raw.include_time;
  if (typeof raw.relation_database_id === 'string') p.relationDatabaseId = raw.relation_database_id;
  return p;
}

function editOptions(prop: PropertyDef, ops: Args): string[] {
  const opts = (prop.options = [...(prop.options ?? [])].map((o) => ({ ...o })));
  const find = (n: unknown) => { const k = String(n).toLowerCase(); const o = opts.find((x) => x.name.toLowerCase() === k || x.id === n); if (!o) throw new McpToolError(`"${prop.name}" has no option "${n}". Options: ${opts.map((x) => x.name).join(', ')}`); return o; };
  for (const add of (ops.add as unknown[] | undefined) ?? []) {
    const spec = typeof add === 'string' ? { name: add } : (add as Args);
    const name = String(spec.name ?? '').trim();
    if (!name || opts.some((o) => o.name.toLowerCase() === name.toLowerCase())) continue;
    opts.push(makeOption(name, opts.length, prop.type === 'status', spec.color, spec.group));
  }
  for (const r of (ops.rename as Args[] | undefined) ?? []) find(r.from).name = String(r.to);
  for (const r of (ops.recolor as Args[] | undefined) ?? []) { if (!COLORS.includes(r.color as Color)) throw new McpToolError(`Color must be one of ${COLORS.join(', ')}`); find(r.name).color = r.color as Color; }
  for (const r of (ops.set_group as Args[] | undefined) ?? []) find(r.name).group = r.group as SelectOption['group'];
  if (Array.isArray(ops.reorder)) {
    const first = (ops.reorder as unknown[]).map(find);
    prop.options = [...new Set([...first, ...opts])];
  }
  const deleted: string[] = [];
  for (const d of (ops.delete as unknown[] | undefined) ?? []) { const o = find(d); deleted.push(o.id); }
  if (deleted.length) prop.options = (prop.options ?? opts).filter((o) => !deleted.includes(o.id));
  return deleted;
}

function findProp(schema: DatabaseSchema, key: string): PropertyDef | undefined {
  const k = key.trim().toLowerCase();
  return schema.properties.find((p) => p.id === key) ?? schema.properties.find((p) => p.name.toLowerCase() === k)
    ?? (/^(title|name)$/.test(k) ? schema.properties.find((p) => p.type === 'title') : undefined)
    ?? schema.properties.find((p) => loose(p.name) === loose(key));
}
function mustProp(schema: DatabaseSchema, key: string): PropertyDef {
  const p = findProp(schema, key);
  if (!p) throw new McpToolError(`Unknown property "${key}". Available: ${schema.properties.map((x) => x.name).join(', ')}`);
  return p;
}
function mustView(schema: DatabaseSchema, key: string): ViewDef {
  const v = schema.views.find((x) => x.id === key) ?? schema.views.find((x) => x.name.toLowerCase() === key.toLowerCase());
  if (!v) throw new McpToolError(`No view "${key}". Views: ${schema.views.map((x) => x.name).join(', ')}`);
  return v;
}

// ── views ───────────────────────────────────────────────────────────────────
const OP_TO_RULE: Record<string, FilterRule['op']> = {
  equals: 'is', not_equals: 'isNot', contains: 'contains', not_contains: 'notContains', is_empty: 'isEmpty', is_not_empty: 'isNotEmpty',
  gt: 'gt', lt: 'lt', gte: 'onOrAfter', lte: 'onOrBefore', before: 'before', after: 'after', on_or_before: 'onOrBefore', on_or_after: 'onOrAfter',
  checked: 'checked', unchecked: 'unchecked',
  is: 'is', isNot: 'isNot', notContains: 'notContains', isEmpty: 'isEmpty', isNotEmpty: 'isNotEmpty', onOrBefore: 'onOrBefore', onOrAfter: 'onOrAfter',
};
const RULE_TO_OP: Record<string, string> = { is: 'equals', isNot: 'not_equals', contains: 'contains', notContains: 'not_contains', isEmpty: 'is_empty', isNotEmpty: 'is_not_empty', gt: 'gt', lt: 'lt', before: 'before', after: 'after', onOrBefore: 'on_or_before', onOrAfter: 'on_or_after', checked: 'checked', unchecked: 'unchecked' };

function toRule(schema: DatabaseSchema, f: Args): FilterRule {
  const prop = mustProp(schema, String(f.property ?? ''));
  const op = OP_TO_RULE[String(f.op ?? 'equals')];
  if (!op) throw new McpToolError(`Unknown op "${f.op}". Use: ${FILTER_OPS.join(', ')}`);
  let value = f.value;
  if (['select', 'status', 'multiSelect'].includes(prop.type) && value != null) {
    const one = (v: unknown) => {
      const str = String(v);
      if (str.startsWith('group:')) return str;
      const o = prop.options?.find((x) => x.name.toLowerCase() === str.toLowerCase() || x.id === str);
      if (!o) throw new McpToolError(`"${prop.name}" has no option "${str}". Options: ${(prop.options ?? []).map((x) => x.name).join(', ')}`);
      return o.id;
    };
    value = Array.isArray(value) ? value.map(one) : one(value);
  }
  return { propertyId: prop.id, op, value };
}

function applyViewArgs(view: ViewDef, a: Args, schema: DatabaseSchema) {
  if (typeof a.name === 'string' && a.name.trim()) view.name = a.name.trim();
  if (Array.isArray(a.filters)) view.filters = (a.filters as Args[]).map((f) => toRule(schema, f));
  if (a.filter_mode === 'and' || a.filter_mode === 'or') view.filterMode = a.filter_mode;
  if (Array.isArray(a.sorts)) view.sorts = (a.sorts as Args[]).map((x): SortRule => ({ propertyId: mustProp(schema, String(x.property)).id, dir: x.direction === 'desc' ? 'desc' : 'asc' }));
  if (typeof a.group_by === 'string') view.groupBy = a.group_by ? mustProp(schema, a.group_by).id : null;
  if (typeof a.date_property === 'string') {
    const p = mustProp(schema, a.date_property);
    if (p.type !== 'date' && p.type !== 'createdTime' && p.type !== 'updatedTime') throw new McpToolError(`"${p.name}" is not a date property.`);
    view.dateProperty = p.id;
  }
  if (Array.isArray(a.columns)) {
    const listed = (a.columns as Args[]).map((c) => ({ propertyId: mustProp(schema, String(c.property)).id, width: typeof c.width === 'number' ? c.width : 180, ...(c.hidden === true ? { hidden: true } : {}) }));
    const rest = (view.columns ?? schema.properties.map((p) => ({ propertyId: p.id, width: 180 }))).filter((c) => !listed.some((l) => l.propertyId === c.propertyId));
    view.columns = [...listed, ...rest];
  }
  if (Array.isArray(a.card_properties)) view.cardProperties = (a.card_properties as string[]).map((n) => mustProp(schema, n).id);
  if (a.cover === 'banner' || a.cover === 'content' || a.cover === 'none') view.cover = a.cover;
}

function viewOut(v: ViewDef, schema: DatabaseSchema) {
  const name = (id: ID | null | undefined) => (id ? schema.properties.find((p) => p.id === id)?.name ?? id : undefined);
  const val = (r: FilterRule) => {
    const p = schema.properties.find((x) => x.id === r.propertyId);
    const map = (x: unknown) => (typeof x === 'string' && p?.options ? p.options.find((o) => o.id === x)?.name ?? x : x);
    return Array.isArray(r.value) ? r.value.map(map) : map(r.value);
  };
  return {
    id: v.id, name: v.name, type: v.type, active: schema.activeViewId === v.id || undefined,
    filters: v.filters.length ? v.filters.map((r) => ({ property: name(r.propertyId), op: RULE_TO_OP[r.op] ?? r.op, value: val(r) })) : undefined,
    filter_mode: v.filters.length > 1 ? v.filterMode : undefined,
    sorts: v.sorts.length ? v.sorts.map((x) => ({ property: name(x.propertyId), direction: x.dir })) : undefined,
    group_by: name(v.groupBy), date_property: name(v.dateProperty),
    hidden_columns: v.columns?.filter((c) => c.hidden).map((c) => name(c.propertyId)),
    card_properties: v.cardProperties?.length ? v.cardProperties.map(name) : undefined,
  };
}

function propertyOut(p: PropertyDef, _schema: DatabaseSchema) {
  const o: Record<string, unknown> = { name: p.name, type: p.type };
  if (p.role) o.role = p.role;
  if (p.options) o.options = p.options.map((x) => ({ name: x.name, color: x.color, ...(x.group ? { group: x.group } : {}) }));
  if (p.numberFormat) o.number_format = p.numberFormat;
  if (p.dateFormat) o.date_format = p.dateFormat;
  if (p.includeTime) o.include_time = true;
  if (p.relationDatabaseId) o.relation_database_id = p.relationDatabaseId;
  return o;
}
function schemaBrief(db: DatabaseSchema) {
  return db.properties.map((p) => {
    const o: Record<string, unknown> = { name: p.name, type: p.type };
    if (p.role) o.role = p.role;
    if (p.options?.length) o.options = p.options.map((x) => (p.type === 'status' && x.group ? `${x.name} (${x.group})` : x.name));
    return o;
  });
}

async function writeSchema(s: RecordSource, db: PageRecord, schema: DatabaseSchema) {
  await s.write([{ type: 'page', id: db.id, spaceId: db.spaceId, patch: { database: schema } }]);
  db.database = schema;
}

// ── row filtering / sorting by name ─────────────────────────────────────────
function filterByArgs(rows: PageRecord[], schema: DatabaseSchema, a: Args, userId: ID): PageRecord[] {
  const filters = Array.isArray(a.filters) ? (a.filters as Args[]) : [];
  if (!filters.length) return rows;
  const preds = filters.map((f) => makePredicate(schema, f, userId));
  const any = a.match === 'any';
  return rows.filter((r) => (any ? preds.some((p) => p(r)) : preds.every((p) => p(r))));
}

function sortByArgs(rows: PageRecord[], schema: DatabaseSchema, sorts: Args[]): PageRecord[] {
  const keys = sorts.map((x) => ({ prop: mustProp(schema, String(x.property)), dir: x.direction === 'desc' ? -1 : 1 }));
  return [...rows].sort((a, b) => {
    for (const k of keys) { const c = compareSortable(sortable(k.prop, a), sortable(k.prop, b)); if (c) return c * k.dir; }
    return bySort(a, b);
  });
}

function sortable(def: PropertyDef, row: PageRecord): string | number | boolean | null {
  if (def.type === 'title') return row.title.toLowerCase();
  if (def.type === 'date') return asDate(row.props[def.id])?.start ?? null;
  if (def.type === 'createdTime') return row.createdAt;
  if (def.type === 'updatedTime') return row.updatedAt;
  if (def.type === 'select' || def.type === 'status') {
    const idx = def.options?.findIndex((o) => o.id === row.props[def.id]) ?? -1;
    return idx >= 0 ? idx : null;
  }
  const v = humanValue(def, row.props[def.id], row);
  if (Array.isArray(v)) return v.join(', ').toLowerCase() || null;
  if (typeof v === 'string') return v.toLowerCase() || null;
  return (v as number | boolean | null) ?? null;
}
function compareSortable(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  return (a as number) < (b as number) ? -1 : 1;
}

function makePredicate(schema: DatabaseSchema, f: Args, userId: ID): (r: PageRecord) => boolean {
  const def = mustProp(schema, String(f.property ?? ''));
  const opRaw = String(f.op ?? 'equals');
  const op = RULE_TO_OP[opRaw] ?? opRaw;
  if (!FILTER_OPS.includes(op)) throw new McpToolError(`Unknown op "${opRaw}". Use: ${FILTER_OPS.join(', ')}`);
  const val = f.value;
  return (r) => {
    const raw = def.type === 'title' ? r.title : def.type === 'createdTime' ? r.createdAt : def.type === 'updatedTime' ? r.updatedAt : r.props?.[def.id];
    const hv = humanValue(def, raw as PropertyValue, r);
    const empty = hv === null || hv === undefined || hv === '' || (Array.isArray(hv) && !hv.length) || (def.type === 'checkbox' && hv === false);
    if (op === 'is_empty') return empty;
    if (op === 'is_not_empty') return !empty;
    if (op === 'checked') return hv === true;
    if (op === 'unchecked') return hv !== true;
    if (def.type === 'date' || def.type === 'createdTime' || def.type === 'updatedTime') {
      const start = def.type === 'date' ? asDate(r.props?.[def.id])?.start : (raw as number);
      if (start == null || val == null) return false;
      const target = parseDateInput(val, def.name).start;
      const dayOf = (t: number) => { const x = new Date(t); return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); };
      const a = dayOf(start), b = dayOf(target);
      switch (op) {
        case 'equals': return a === b;
        case 'not_equals': return a !== b;
        case 'before': case 'lt': return a < b;
        case 'after': case 'gt': return a > b;
        case 'on_or_before': case 'lte': return a <= b;
        case 'on_or_after': case 'gte': return a >= b;
        default: return false;
      }
    }
    if (def.type === 'number') {
      const n = typeof hv === 'number' ? hv : NaN, t = Number(val);
      switch (op) {
        case 'equals': return n === t;
        case 'not_equals': return n !== t;
        case 'gt': case 'after': return n > t;
        case 'gte': case 'on_or_after': return n >= t;
        case 'lt': case 'before': return n < t;
        case 'lte': case 'on_or_before': return n <= t;
      }
    }
    if (def.type === 'checkbox') {
      const want = val === true || /^(true|yes|1|checked)$/i.test(String(val));
      return op === 'not_equals' ? hv !== want : hv === want;
    }
    if (def.type === 'status' && typeof val === 'string' && /^(group:)?(todo|inprogress|complete)$/i.test(val)) {
      const g = val.replace(/^group:/, '').toLowerCase();
      const opt = def.options?.find((o) => o.id === raw);
      const hit = (opt?.group ?? '').toLowerCase() === g;
      if (op === 'equals') return hit;
      if (op === 'not_equals') return !hit;
    }
    const norm = (x: unknown) => String(x ?? '').toLowerCase();
    const vals = Array.isArray(hv) ? hv.map(norm) : [norm(hv)];
    if (def.type === 'person' && Array.isArray(raw)) vals.push(...raw.map(norm));
    const needle = val === 'me' ? userId.toLowerCase() : norm(val);
    switch (op) {
      case 'equals': return vals.includes(needle);
      case 'not_equals': return !vals.includes(needle);
      case 'contains': return vals.some((x) => x.includes(needle));
      case 'not_contains': return !vals.some((x) => x.includes(needle));
      default: return false;
    }
  };
}

// ── values ──────────────────────────────────────────────────────────────────
async function humanProps(s: RecordSource, row: PageRecord, schema: DatabaseSchema, people?: Map<string, string>): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const def of schema.properties) {
    if (def.type === 'title') continue;
    let v = humanValue(def, row.props?.[def.id], row);
    if (def.type === 'relation' && Array.isArray(v) && v.length) {
      const recs = await Promise.all((v as string[]).slice(0, 25).map((id) => s.get(id)));
      v = recs.map((r, i) => (r && r.type === 'page' ? { id: r.id, title: r.title || 'Untitled' } : { id: (v as string[])[i] }));
    }
    if ((def.type === 'person' || def.type === 'createdBy' || def.type === 'updatedBy') && v != null) {
      const map = people ?? await peopleNames(s, row.spaceId);
      v = Array.isArray(v) ? v.map((id) => map.get(String(id)) ?? id) : map.get(String(v)) ?? v;
    }
    if (v === null || v === undefined || (Array.isArray(v) && !v.length) || v === '') continue;
    out[def.name] = v;
  }
  return out;
}

function humanValue(def: PropertyDef, v: PropertyValue | undefined, row: PageRecord): unknown {
  switch (def.type) {
    case 'title': return row.title;
    case 'createdTime': return iso(row.createdAt);
    case 'updatedTime': return iso(row.updatedAt);
    case 'createdBy': return row.createdBy;
    case 'updatedBy': return row.updatedBy;
    case 'select':
    case 'status': return typeof v === 'string' ? def.options?.find((o) => o.id === v)?.name ?? null : null;
    case 'multiSelect': return Array.isArray(v) ? v.map((id) => def.options?.find((o) => o.id === id)?.name).filter(Boolean) : [];
    case 'date': { const d = asDate(v); return d ? dateOut(d, def) : null; }
    case 'checkbox': return v === true;
    case 'number': return typeof v === 'number' ? v : null;
    default: return v ?? null;
  }
}

function asDate(v: PropertyValue | undefined): DateValue | null {
  if (v && typeof v === 'object' && !Array.isArray(v) && typeof (v as DateValue).start === 'number') return v as DateValue;
  if (typeof v === 'number') return { start: v, allDay: false };
  return null;
}
function dateOut(d: DateValue, def?: PropertyDef): string | { start: string; end: string } {
  const one = (t: number) => (d.allDay && !def?.includeTime ? isoDate(t) : iso(t));
  return d.end ? { start: one(d.start), end: one(d.end) } : one(d.start);
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** "2026-12-31", ISO, "today", "tomorrow 3pm", "next friday", "in 3 days", "friday at 14:30", {start,end}. */
export function parseDateInput(raw: unknown, name = 'date', now = new Date()): DateValue {
  if (typeof raw === 'object' && raw && 'start' in raw) {
    const o = raw as { start: unknown; end?: unknown };
    const st = parseDateInput(o.start, name, now);
    const en = o.end != null && o.end !== '' ? parseDateInput(o.end, name, now) : null;
    return { start: st.start, end: en?.start ?? null, allDay: st.allDay && (en?.allDay ?? true) };
  }
  if (typeof raw === 'number') return { start: raw, end: null, allDay: false };
  let s = String(raw).trim().toLowerCase().replace(/\s+/g, ' ');
  // trailing time: "3pm", "3:30 pm", "15:00", "at 9"
  let time: [number, number] | null = null;
  const tm = /(?:^|\s)(?:at\s)?(\d{1,2})(?::(\d{2}))?\s?(am|pm)?$/.exec(s);
  if (tm && (tm[3] || tm[2] || /\bat\s\d/.test(s)) && !/^\d{4}-/.test(s)) {
    let h = Number(tm[1]);
    if (tm[3] === 'pm' && h < 12) h += 12;
    if (tm[3] === 'am' && h === 12) h = 0;
    time = [h, Number(tm[2] ?? 0)];
    s = s.slice(0, tm.index).trim();
  }
  if (s === 'noon') { s = 'today'; time = [12, 0]; }
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const at = (d: Date): DateValue => {
    if (time) { d.setHours(time[0], time[1], 0, 0); return { start: d.getTime(), end: null, allDay: false }; }
    return { start: d.getTime(), end: null, allDay: true };
  };
  const plus = (n: number) => { const d = new Date(base); d.setDate(d.getDate() + n); return d; };
  if (!s || s === 'today' || s === 'tonight') return at(plus(0));
  if (s === 'tomorrow' || s === 'tmrw') return at(plus(1));
  if (s === 'yesterday') return at(plus(-1));
  if (s === 'next week') return at(plus(7));
  if (s === 'next month') { const d = new Date(base); d.setMonth(d.getMonth() + 1); return at(d); }
  if (s === 'end of week') return at(plus((5 - base.getDay() + 7) % 7));
  if (s === 'end of month') return at(new Date(base.getFullYear(), base.getMonth() + 1, 0));
  let m = /^in (\d+) (day|week|month)s?$/.exec(s);
  if (m) { const n = Number(m[1]); if (m[2] === 'month') { const d = new Date(base); d.setMonth(d.getMonth() + n); return at(d); } return at(plus(n * (m[2] === 'week' ? 7 : 1))); }
  m = /^(next |this )?([a-z]+)$/.exec(s);
  if (m) {
    const idx = WEEKDAYS.findIndex((w) => w.startsWith(m![2]!) && m![2]!.length >= 3);
    if (idx >= 0) {
      let diff = (idx - base.getDay() + 7) % 7;
      if (diff === 0) diff = m[1] === 'this ' ? 0 : 7;
      return at(plus(diff));
    }
  }
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (dm) return at(new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3])));
  const t = Date.parse(String(raw));
  if (!Number.isNaN(t)) return { start: t, end: null, allDay: /^\d{4}-\d{2}-\d{2}$/.test(String(raw).trim()) };
  const t2 = Date.parse(`${s} ${now.getFullYear()}`);
  if (!Number.isNaN(t2)) return at(new Date(t2));
  throw new McpToolError(`"${name}": could not understand date "${raw}". Use YYYY-MM-DD, ISO datetime, or phrases like "tomorrow 3pm".`);
}

interface TaskRoles { due?: PropertyDef; done?: PropertyDef; status?: PropertyDef; priority?: PropertyDef; assignee?: PropertyDef }
export function taskRoles(schema: DatabaseSchema): TaskRoles {
  const P = schema.properties;
  const role = (r: string) => P.find((p) => p.role === r);
  return {
    due: role('due') ?? P.find((p) => p.type === 'date' && /due|deadline|when|date/i.test(p.name)),
    done: role('done') ?? P.find((p) => p.type === 'checkbox' && /done|complete|finished/i.test(p.name)),
    status: role('status') ?? P.find((p) => p.type === 'status'),
    priority: role('priority') ?? P.find((p) => p.type === 'select' && /priority/i.test(p.name)),
    assignee: role('assignee') ?? P.find((p) => p.type === 'person'),
  };
}
function isDone(row: PageRecord, r: TaskRoles): boolean {
  if (r.done && row.props[r.done.id] === true) return true;
  if (r.status) {
    const opt = r.status.options?.find((o) => o.id === row.props[r.status!.id]);
    if (opt && (opt.group === 'complete' || (!opt.group && /done|complete|finished|closed/i.test(opt.name)))) return true;
  }
  return false;
}

function rowsTable(rows: PageRecord[], schema: DatabaseSchema): string {
  if (!rows.length) return '_No rows._';
  const props = schema.properties.slice(0, 8);
  const cell = (v: unknown) => String(Array.isArray(v) ? v.join(', ') : typeof v === 'object' && v ? JSON.stringify(v) : v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const lines = ['| ' + props.map((p) => p.name).join(' | ') + ' |', '| ' + props.map(() => '---').join(' | ') + ' |'];
  for (const r of [...rows].sort(bySort)) lines.push('| ' + props.map((p) => cell(p.type === 'title' ? r.title : humanValue(p, r.props?.[p.id], r))).join(' | ') + ' |');
  return lines.join('\n');
}

// ── people ──────────────────────────────────────────────────────────────────
async function peopleIndex(s: RecordSource, spaceId: string): Promise<{ id: string; names: string[] }[]> {
  const out: { id: string; names: string[] }[] = [];
  if (s.spaces) { try { for (const m of await s.spaces.members(spaceId)) out.push({ id: m.userId, names: [m.user?.username, m.user?.name].filter(Boolean).map((x) => String(x).toLowerCase()) }); } catch { /* local space */ } }
  if (s.profile && !out.some((p) => p.id === s.userId)) { try { const u = await s.profile.get(); out.push({ id: u.id, names: [u.username.toLowerCase(), u.name.toLowerCase()] }); } catch { /* none */ } }
  return out;
}
async function peopleNames(s: RecordSource, spaceId: string): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  if (s.spaces) { try { for (const x of await s.spaces.members(spaceId)) if (x.user) m.set(x.userId, x.user.name || x.user.username); } catch { /* local */ } }
  if (s.profile && !m.has(s.userId)) { try { const u = await s.profile.get(); m.set(u.id, u.name || u.username); } catch { /* none */ } }
  return m;
}
async function resolveMember(members: (spaceId: ID) => Promise<Member[]>, spaceId: ID, who: string): Promise<ID> {
  const list = await members(spaceId);
  const k = who.toLowerCase().replace(/^@/, '');
  const hit = list.find((m) => m.userId === who || m.user?.username.toLowerCase() === k || m.user?.name.toLowerCase() === k);
  if (!hit) throw new McpToolError(`No member "${who}". Members: ${list.map((m) => m.user?.username ?? m.userId).join(', ')}`, 'not_found');
  return hit.userId;
}
async function resolveRequester(cap: NonNullable<RecordSource['spaces']>, spaceId: ID, who: string): Promise<ID> {
  const list = await cap.requests(spaceId);
  const k = who.toLowerCase().replace(/^@/, '');
  const hit = list.find((r) => r.userId === who || r.user?.username.toLowerCase() === k || r.user?.name.toLowerCase() === k);
  if (!hit) throw new McpToolError(`No pending request from "${who}".`, 'not_found');
  return hit.userId;
}
/** Effective members: implicit (workspace) access is marked `via: "workspace"` instead of a join date. */
function memberOut(m: Member) {
  const ws = m.via === 'workspace';
  return { user_id: m.userId, username: m.user?.username, name: m.user?.name, role: m.role, via: ws ? 'workspace' : undefined, joined_at: ws ? undefined : iso(m.joinedAt) };
}

// ═════════════════════════════════════════════════════════════════════════════
// Body editing, copying, settings, icons/banners, assets
// ═════════════════════════════════════════════════════════════════════════════
async function bodyPatch(s: RecordSource, page: PageRecord, md: string, mode: unknown, heading?: string): Promise<PMDoc> {
  const ctx = await spaceContext(s, page.spaceId);
  const add = resolveMentions(markdownToPm(md), ctx.pages).content;
  const cur = page.content as PMDoc | null;
  const prev = cur && Array.isArray(cur.content) ? cur.content.filter((n) => !(n.type === 'paragraph' && !n.content?.length)) : [];
  switch (mode) {
    case undefined: case null: case 'replace': return { type: 'doc', content: add };
    case 'append': return { type: 'doc', content: [...prev, ...add] };
    case 'prepend': return { type: 'doc', content: [...add, ...prev] };
    case 'insert_after_heading':
    case 'replace_section': {
      if (!heading) throw new McpToolError(`mode "${mode}" needs the heading text in "heading".`);
      const want = heading.trim().replace(/^#+\s*/, '').toLowerCase();
      const all = cur?.content ?? [];
      const hi = all.findIndex((n) => n.type === 'heading' && pmToPlainText(n).trim().toLowerCase() === want);
      if (hi < 0) {
        const hs = all.filter((n) => n.type === 'heading').map((n) => pmToPlainText(n).trim());
        throw new McpToolError(`No heading "${heading}". Headings: ${hs.join(' | ') || 'none'}`, 'not_found');
      }
      const level = Number(all[hi]!.attrs?.level ?? 1);
      let end = hi + 1;
      while (end < all.length && !(all[end]!.type === 'heading' && Number(all[end]!.attrs?.level ?? 1) <= level)) end++;
      const body = mode === 'insert_after_heading' ? [...add, ...all.slice(hi + 1, end)] : add;
      return { type: 'doc', content: [...all.slice(0, hi + 1), ...body, ...all.slice(end)] };
    }
    default: throw new McpToolError(`Unknown mode "${mode}". Use replace, append, prepend, insert_after_heading or replace_section.`);
  }
}

/** Fill in ids for `[[Title]]` mentions written without a link. */
function resolveMentions(doc: PMDoc, pages: PageRecord[]): PMDoc {
  const byTitle = new Map<string, PageRecord>();
  for (const p of pages) if (p.title && !byTitle.has(p.title.toLowerCase())) byTitle.set(p.title.toLowerCase(), p);
  walkPm(doc, (n: PMNode) => {
    if (n.type === 'pageMention' && !n.attrs?.id) {
      const hit = byTitle.get(String(n.attrs?.title ?? '').toLowerCase());
      if (hit) n.attrs = { ...n.attrs, id: hit.id, title: hit.title };
    }
  });
  return doc;
}

function descendants(id: ID, pages: PageRecord[]): PageRecord[] {
  const out: PageRecord[] = [];
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const p of pages) if (p.parentId === cur) { out.push(p); stack.push(p.id); }
  }
  return out;
}

/** Deep copy with new ids; remaps parentIds, intra-copy mentions, embeds and relations. */
function copySubtree(root: PageRecord, pages: PageRecord[], userId: ID, spaceId: string, parentId: ID | null, sortKey: string, title: string) {
  const all = [root, ...descendants(root.id, pages)];
  const idMap = new Map(all.map((p) => [p.id, newId()]));
  const remap = (content: unknown) => {
    if (!content) return content;
    const c = JSON.parse(JSON.stringify(content)) as PMNode;
    walkPm(c, (n) => {
      if (n.type === 'pageMention' && n.attrs?.id && idMap.has(String(n.attrs.id))) n.attrs.id = idMap.get(String(n.attrs.id));
      if (n.type === 'databaseEmbed' && n.attrs?.pageId && idMap.has(String(n.attrs.pageId))) n.attrs.pageId = idMap.get(String(n.attrs.pageId));
    });
    return c;
  };
  const now = Date.now();
  const writes: Writes = all.map((p) => {
    const copy: PageRecord = {
      ...JSON.parse(JSON.stringify(p)) as PageRecord,
      id: idMap.get(p.id)!, spaceId, createdAt: now, updatedAt: now, createdBy: userId, updatedBy: userId, seq: 0, deleted: false,
      parentId: p.id === root.id ? parentId : idMap.get(p.parentId!) ?? parentId,
      sortKey: p.id === root.id ? sortKey : p.sortKey,
      title: p.id === root.id ? title : p.title,
      content: remap(p.content),
    };
    // A copy has no Y state yet: `yjs` would make the first opener wait for state nobody holds.
    delete copy.yjs;
    if (copy.props) for (const [k, v] of Object.entries(copy.props)) if (Array.isArray(v) && v.some((x) => idMap.has(String(x)))) copy.props[k] = v.map((x) => idMap.get(String(x)) ?? x);
    return { type: 'page' as const, id: copy.id, spaceId, patch: copy as unknown as Record<string, unknown> };
  });
  return { writes, idMap };
}

async function settings(s: RecordSource): Promise<SettingsRecord> {
  const id = `settings:${s.userId}`;
  const r = await s.get(id);
  if (r && r.type === 'settings') return r;
  const fresh = defaultSettings(s.userId);
  await s.write([{ type: 'settings', id, spaceId: fresh.spaceId, patch: fresh as unknown as Record<string, unknown> }]);
  return fresh;
}
async function writeSettings(s: RecordSource, st: SettingsRecord, patch: Partial<SettingsRecord>) {
  await s.write([{ type: 'settings', id: st.id, spaceId: st.spaceId, patch: patch as Record<string, unknown> }]);
}

async function resolveIcon(s: RecordSource, v: unknown, spaceId: string, color?: string): Promise<Icon> {
  if (v === null || v === undefined) return null;
  if (typeof v === 'object') return v as Icon; // already an Icon
  const str = String(v).trim();
  if (!str) return null;
  if (/^https?:\/\//i.test(str)) {
    const asset = await uploadFrom(s, spaceId, { url: str });
    return { type: 'image', assetId: asset.id };
  }
  const name = str.replace(/^lucide:/i, '');
  if (/^[A-Z][A-Za-z0-9]+$/.test(name) || /^lucide:/i.test(str)) return { type: 'lucide', name: name[0]!.toUpperCase() + name.slice(1), ...(color ? { color } : {}) };
  return { type: 'emoji', value: [...str].slice(0, 8).join('') };
}

async function resolveBanner(s: RecordSource, a: Args, spaceId: string): Promise<Banner> {
  const offsetY = typeof a.offset_y === 'number' ? Math.max(0, Math.min(100, a.offset_y)) : 50;
  const spec = typeof a.spec === 'string' ? a.spec.trim() : undefined;
  const preset = optStr(a.preset) ?? (spec && PRESETS.includes(spec as BannerPreset) ? spec : undefined);
  if (preset) {
    if (!PRESETS.includes(preset as BannerPreset)) throw new McpToolError(`Unknown preset "${preset}". Use: ${PRESETS.join(', ')}`);
    return { type: 'preset', name: preset as BannerPreset };
  }
  const gradient = optStr(a.gradient) ?? (spec && /gradient\(/i.test(spec) ? spec : undefined);
  if (gradient) return { type: 'gradient', css: gradient };
  const assetId = optStr(a.asset_id) ?? (spec && /^[A-Za-z0-9_-]{10,}$/.test(spec) ? spec : undefined);
  if (assetId) return { type: 'image', assetId, offsetY };
  const url = optStr(a.image_url) ?? (spec && /^https?:\/\//i.test(spec) ? spec : undefined);
  if (url) return { type: 'image', assetId: (await uploadFrom(s, spaceId, { url })).id, offsetY };
  if (spec === '' || spec === undefined) return null;
  throw new McpToolError(`Could not understand banner "${spec}". Use a preset (${PRESETS.join(', ')}), a CSS gradient, an image URL or an asset id.`);
}

async function uploadFrom(s: RecordSource, spaceId: string, src: { url?: string; base64?: string; name?: string; mime?: string }) {
  const cap = need(s.assets, 'File uploads are not available on this endpoint.');
  let bytes: Uint8Array;
  let mime = src.mime;
  let name = src.name;
  if (src.base64) {
    const b64 = src.base64.replace(/^data:([^;]+);base64,/, (_m, t: string) => { mime ??= t; return ''; });
    const bin = atob(b64.replace(/\s/g, ''));
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else if (src.url) {
    if (!/^https?:\/\//i.test(src.url)) throw new McpToolError('url must be http(s).');
    const res = await fetch(src.url);
    if (!res.ok) throw new McpToolError(`Download failed: HTTP ${res.status}`);
    bytes = new Uint8Array(await res.arrayBuffer());
    mime ??= res.headers.get('content-type')?.split(';')[0] ?? undefined;
    name ??= decodeURIComponent(new URL(src.url).pathname.split('/').pop() || 'file');
  } else throw new McpToolError('Pass url or base64.');
  if (bytes.byteLength > 50 * 1024 * 1024) throw new McpToolError('File too large (max 50 MB).');
  return cap.upload({ spaceId, name: name || 'file', mime: mime || 'application/octet-stream', bytes });
}

// ── small helpers ───────────────────────────────────────────────────────────
function isLivePage(r: AnyRecord): r is PageRecord { return r.type === 'page' && !r.deleted; }
/** Templates (and everything inside one) are hidden from normal listings unless asked for. */
const wantTemplates = (a: Args) => a.include_templates === true || a.includeTemplates === true;
function inTemplate(p: PageRecord, byId: Map<string, PageRecord>): boolean {
  let cur: PageRecord | undefined = p;
  for (let i = 0; cur && i < 64; i++) {
    if (cur.isTemplate) return true;
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return false;
}
function withoutTemplates(pages: PageRecord[]): PageRecord[] {
  if (!pages.some((p) => p.isTemplate)) return pages;
  const byId = new Map(pages.map((p) => [p.id, p]));
  return pages.filter((p) => !inTemplate(p, byId));
}
const bySort = (a: PageRecord, b: PageRecord) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0);
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

async function liveSpaces(s: RecordSource) {
  return (await s.listSpaces()).filter((x) => !x.deleted).sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
}
async function mustSpace(s: RecordSource, id: ID): Promise<SpaceRecord> {
  const sp = (await liveSpaces(s)).find((x) => x.id === id);
  if (!sp) throw new McpToolError(`Space not found: ${id}`, 'not_found');
  return sp;
}
async function mustPage(s: RecordSource, id: ID): Promise<PageRecord> {
  const r = await s.get(id);
  if (!r || r.type !== 'page' || r.deleted) throw new McpToolError(`Page not found: ${id}`, 'not_found');
  return r;
}
async function mustDatabase(s: RecordSource, id: ID): Promise<PageRecord> {
  const p = await mustPage(s, id);
  if (p.kind !== 'database' || !p.database) throw new McpToolError(`"${p.title || id}" is not a database.`);
  return p;
}
async function parentDatabase(s: RecordSource, row: PageRecord): Promise<PageRecord> {
  const db = row.parentId ? await s.get(row.parentId) : null;
  if (!db || db.type !== 'page' || db.kind !== 'database' || !db.database) throw new McpToolError('That page is not a database row.');
  return db;
}
async function dbRows(s: RecordSource, db: PageRecord): Promise<PageRecord[]> {
  return (await s.query({ type: 'page', spaceId: db.spaceId, parentId: db.id })).filter((r): r is PageRecord => isLivePage(r) && r.parentId === db.id);
}
async function defaultSpace(s: RecordSource): Promise<SpaceRecord> {
  const spaces = await liveSpaces(s);
  if (!spaces[0]) throw new McpToolError('No spaces yet. Create one with create_space.');
  return spaces[0];
}
async function spaceContext(s: RecordSource, spaceId: string) {
  const pages = (await s.query({ type: 'page', spaceId })).filter(isLivePage);
  return { pages, byId: new Map(pages.map((p) => [p.id, p])) };
}

function brief(p: PageRecord) {
  return { id: p.id, title: p.title || 'Untitled', kind: p.kind, icon: iconOut(p.icon), space_id: p.spaceId, parent_id: p.parentId };
}
function snippet(p: PageRecord) {
  const t = pmToPlainText(p.content).replace(/\s+/g, ' ');
  return t.length > 160 ? t.slice(0, 157) + '…' : t;
}
function iconOut(i: Icon | undefined): string | undefined {
  if (!i) return undefined;
  return i.type === 'emoji' ? i.value : i.type === 'lucide' ? `lucide:${i.name}${i.color ? ` (${i.color})` : ''}` : `image:${i.assetId}`;
}
function bannerOut(b: Banner | undefined): string | undefined {
  if (!b) return undefined;
  return b.type === 'preset' ? `preset:${b.name}` : b.type === 'gradient' ? b.css : `image:${b.assetId}`;
}
function iso(t: number) { return new Date(t).toISOString(); }
function isoDate(t: number) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function optStr(v: unknown): string | undefined { return typeof v === 'string' && v.length ? v : undefined; }
function reqStr(v: unknown, name: string): string {
  if (typeof v !== 'string' || !v) throw new McpToolError(`Missing required argument: ${name}`);
  return v;
}
function clampInt(v: unknown, min: number, max: number, def: number) {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : def;
}

// ═════════════════════════════════════════════════════════════════════════════
// Wave 2: workspaces, AI presence & task workflow, notifications, devices
// ═════════════════════════════════════════════════════════════════════════════
const WS_ROLES: WorkspaceRole[] = ['admin', 'member', 'guest'];
const OUTCOMES = ['done', 'implemented_untested', 'bugged', 'blocked'] as const;
type Outcome = (typeof OUTCOMES)[number];
const wsArg = S('Workspace id or name (fuzzy)');
const taskArg = S('Task row id, or words from its title (searched in task databases)');

const DEFS_WAVE2: McpToolDef[] = [
  D('list_spaces', 'List the spaces you can access (with workspace and visibility), plus which optional capabilities this endpoint supports. Start here.', { workspace: S('Filter: workspace id/name, or "personal"') }),
  // workspaces
  D('list_workspaces', 'Workspaces (organizations like "Blackgate") you belong to, your role in each, and which one is active.'),
  D('get_workspace', 'Workspace details: settings, member count, spaces you can see.', { workspace: wsArg }, ['workspace']),
  D('create_workspace', 'Create a workspace (organization). You become owner.', { name: S('Name'), description: S('Description'), icon: iconArg, require_approval: B('Joining needs admin approval', true), default_role: E(['member', 'guest'], 'Role for new joiners', 'member') }, ['name']),
  D('update_workspace', 'Change workspace name, description, logo, banner, join rules or feature toggles (admin+).', { workspace: wsArg, name: S('Name'), description: S('Description'), icon: iconArg, banner: S('Preset, gradient, image URL or ""'), require_approval: B('Joining needs approval'), default_role: E(['member', 'guest'], 'Role for joiners'), open_space_role: E(['admin', 'editor', 'viewer'], 'Role members get in open spaces'), features: obj(Object.fromEntries(WORKSPACE_FEATURE_IDS.map((f) => [f, { type: 'boolean' }])), [], 'Feature toggles to change (see get_workspace)') }, ['workspace']),
  D('delete_workspace', 'Delete a workspace and all its spaces (owner). Requires confirm: true.', { workspace: wsArg, confirm: B('Must be true') }, ['workspace', 'confirm']),
  D('join_workspace', 'Join a workspace with an invite code.', { invite_code: S('Invite code'), message: S('Note to admins') }, ['invite_code']),
  D('leave_workspace', 'Leave a workspace.', { workspace: wsArg }, ['workspace']),
  D('list_workspace_members', 'Members of a workspace with roles.', { workspace: wsArg }, ['workspace']),
  D('set_workspace_role', 'Change a member\'s workspace role (admin+).', { workspace: wsArg, user: S('User id, username, name or email'), role: E(WS_ROLES, 'Role') }, ['workspace', 'user', 'role']),
  D('remove_workspace_member', 'Remove someone from a workspace (admin+).', { workspace: wsArg, user: S('User') }, ['workspace', 'user']),
  D('list_workspace_requests', 'Pending requests to join a workspace (admin+).', { workspace: wsArg }, ['workspace']),
  D('approve_workspace_request', 'Approve a workspace join request.', { workspace: wsArg, user: S('Requester'), role: E(WS_ROLES, 'Role', 'member') }, ['workspace', 'user']),
  D('deny_workspace_request', 'Deny a workspace join request.', { workspace: wsArg, user: S('Requester') }, ['workspace', 'user']),
  D('invite_to_workspace', 'Invite a person (username or email) to a workspace.', { workspace: wsArg, login: S('Username or email'), role: E(WS_ROLES, 'Role', 'member') }, ['workspace', 'login']),
  D('list_invites', 'Workspace invites waiting for you.'),
  D('accept_invite', 'Accept a workspace invite.', { invite: S('Invite id or workspace name') }, ['invite']),
  D('decline_invite', 'Decline a workspace invite.', { invite: S('Invite id or workspace name') }, ['invite']),
  D('transfer_workspace', 'Transfer workspace ownership to another member. Requires confirm: true.', { workspace: wsArg, user: S('New owner'), confirm: B('Must be true') }, ['workspace', 'user', 'confirm']),
  D('browse_workspace_spaces', 'Spaces in a workspace you can see or request (open/restricted), and which you are in.', { workspace: wsArg }, ['workspace']),
  D('request_space_access', 'Join an open space or request access to a restricted one.', { space_id: S('Space id'), message: S('Note to the space admins') }, ['space_id']),
  D('switch_workspace', 'Switch the app\'s active workspace (or "personal").', { workspace: S('Workspace id/name, or "personal"') }, ['workspace']),
  // AI presence & tasks
  D('whoami', 'Who you act for, their workspaces, the detected AI client, and endpoint capabilities. Call once at the start.'),
  D('presence_start', 'Optional: show a live AI session without claiming a task (claim_task starts one itself). Returns session_id.', { task: S('The overall job, <=120 chars, e.g. "Fix: login loops on expired token"'), detail: S('Optional longer task text'), status: S('What you are doing right now, present tense, <=80 chars'), page_id: S('Page/row being worked on'), agent: E(['claude-code', 'codex', 'cursor', 'gemini-cli', 'claude-desktop', 'other'], 'Your agent kind (auto-detected when omitted)'), model: S('Your model id, e.g. claude-opus-5-5'), project: S('Repo/project name (never a full path)'), branch: S('Git branch'), workspace: scopeArg }, ['task']),
  D('presence_update', 'Optional: change your live status at a meaningful step. Any write keeps the session alive (10 min TTL).', { session_id: S('Default: your current session'), status: S('Present tense, <=80 chars'), detail: S('Optional longer task text'), phase: E(['starting', 'working', 'testing', 'waiting', 'finishing'], 'Phase'), progress: { type: 'number', minimum: 0, maximum: 1, description: '0..1 if known' }, page_id: S('Switch to another page/row'), workspace: scopeArg }, ['status']),
  D('presence_end', 'End your session (finish_task does this for you).', { session_id: S('Default: your current session'), outcome: E(['done', 'implemented_untested', 'bugged', 'blocked', 'abandoned'], 'Outcome'), summary: S('One-line result') }, ['outcome']),
  D('list_ai_activity', 'AI agents working now (yours and teammates\') plus each person+agent\'s last activity ("Maya\'s Codex: last active 2h ago on …"). history: true adds past sessions (filter by page or user).', { workspace: wsFilterArg, space: S('Space id or name'), page: S('Page id'), user: S('Person (username, name, id or "me")'), history: B('Include ended sessions, newest first', false), limit: I('Max history sessions', 1, 200, 30) }),
  D('claim_task', 'Start working on a task: assigns it to the user you work for, sets status to In progress, adds a note, and links your presence session. Refuses if another AI is on it (unless force).', { task: taskArg, space: S('Space id/name to search in'), database: S('Database id/name to search in'), model: S('Your model id (shown on the live indicator)'), session_id: S('Presence session (default: started automatically)'), force: B('Claim even if another AI is working on it', false) }, ['task']),
  D('finish_task', 'Finish a task: picks the status matching the outcome (Done/Fixed ONLY when outcome is done; implemented_untested → "Implemented – untested"/In review; bugged → "Implemented – bugged"/"Reopened"; blocked → Blocked), appends a summary note, ends the presence session.', { task: taskArg, outcome: E(OUTCOMES, 'Honest outcome. Use done ONLY if tests pass and the user\'s criteria are met.'), summary: S('What was done / what is wrong'), session_id: S('Presence session (default: yours)'), space: S('Space to search in'), database: S('Database to search in') }, ['task', 'outcome', 'summary']),
  D('add_task_note', 'Append a timestamped note to a task\'s body.', { task: taskArg, markdown: markdownArg, session_id: S('Your presence session (for the label)'), space: S('Space to search in'), database: S('Database to search in') }, ['task', 'markdown']),
  D('find_work', 'Smart entry point for "what\'s the todo", "do bugs on golf": fuzzy-matches spaces/workspaces/databases across Personal and all workspaces, returns open tasks grouped by status with priority, due, assignee and whether an AI is on each, sorted by priority then due.', { query: S('Free text, e.g. "golf" or "bugs on golf"'), space: S('Space id/name'), workspace: wsFilterArg, database: S('Database id/name'), kind: E(['todo', 'bugs', 'any'], 'Task lists or bug trackers', 'any'), mine_only: B('Only tasks assigned to the user', false), status: E(['open', 'inProgress', 'all'], 'Which tasks', 'open'), limit: I('Max rows', 1, 300, 60), include_templates: B('Also include template pages (hidden by default)', false) }),
  // notifications
  D('list_notifications', 'Your notifications (newest first).', { unread_only: B('Only unread', false), limit: I('Max', 1, 100, 20) }),
  D('mark_notifications_read', 'Mark notifications read.', { ids: arr(S('Notification id'), 'Ids; omit with all=true'), all: B('Mark everything read') }),
  D('notify_user', 'Notify a teammate (or the user) that you need input or are blocked. Use sparingly.', { user: S('Username, name, email or id'), title: S('Short title'), body: S('One or two lines'), page: S('Related page id') }, ['user', 'title', 'body']),
  // devices
  D('list_devices', 'The user\'s signed-in devices (laptop, desktop, web): name, platform, online, last seen.'),
  D('get_last_activity', 'What the user was working on, per device: the latest open page with title and how long ago. Answers "what was I working on (on my laptop)?".', { device: S('Device name or id (fuzzy), e.g. "laptop"') }),
];

// ── helpers ─────────────────────────────────────────────────────────────────
// Presence session cache. Bounded: entries older than 15 min are dropped and at most 500 are
// kept (LRU), so a long-running server process does not grow without limit.
const SESSION_CACHE_MAX = 500;
const SESSION_CACHE_AGE_MS = 15 * 60_000;
/** Sessions count as live this long after their last write/update (server + desktop use the same 10 min). */
export const PRESENCE_TTL_MS = 10 * 60_000;
const sessionCache = new Map<string, { x: AiSession; at: number }>();
const sessions = {
  get(id: string): AiSession | undefined {
    const e = sessionCache.get(id);
    if (!e) return undefined;
    sessionCache.delete(id);
    if (Date.now() - e.at > SESSION_CACHE_AGE_MS) return undefined;
    sessionCache.set(id, e);
    return e.x;
  },
  set(id: string, x: AiSession) {
    const t = Date.now();
    sessionCache.delete(id);
    sessionCache.set(id, { x, at: t });
    if (sessionCache.size > SESSION_CACHE_MAX) {
      for (const [k, v] of sessionCache) if (t - v.at > SESSION_CACHE_AGE_MS) sessionCache.delete(k);
      for (const k of sessionCache.keys()) { if (sessionCache.size <= SESSION_CACHE_MAX) break; sessionCache.delete(k); }
    }
  },
  delete(id: string) { sessionCache.delete(id); },
};
/** The current auto-presence session per (user, MCP client): claim_task starts it, writes refresh it, finish_task ends it. */
const autoSessions = new Map<string, string>();
function clientKey(s: RecordSource) { return `${s.userId}|${s.presence?.client()?.name ?? ''}`; }
function dropAuto(s: RecordSource, id: string) { if (autoSessions.get(clientKey(s)) === id) autoSessions.delete(clientKey(s)); }
/**
 * A live hook-created session (agent hooks: `monolith_hook`) the model's own presence calls should merge into:
 * same user, same agent kind, updated within the TTL; a matching project wins, else the most recent.
 */
async function mergeableHook(s: RecordSource, project?: string | null): Promise<AiSession | undefined> {
  if (!s.presence) return undefined;
  const agent = detectAgent(s.presence.client()?.name);
  if (agent === 'other') return undefined;
  let list: AiSession[] = [];
  try { list = await s.presence.list({}); } catch { return undefined; }
  const now = Date.now();
  const cands = list.filter((x) => x.externalId && x.userId === s.userId && x.agent === agent && !x.endedAt && now - x.updatedAt < PRESENCE_TTL_MS)
    .sort((x, y) => y.updatedAt - x.updatedAt);
  const p = project ? clean(project, 60).toLowerCase() : '';
  return (p ? cands.find((x) => (x.project ?? '').toLowerCase() === p) : undefined) ?? cands[0];
}
async function liveAuto(s: RecordSource, project?: string | null): Promise<AiSession | undefined> {
  if (!s.presence) return undefined;
  const key = clientKey(s);
  const id = autoSessions.get(key);
  if (id) {
    const x = await sessionGet(s, id);
    if (x && !x.endedAt && Date.now() - x.updatedAt <= PRESENCE_TTL_MS) {
      autoSessions.delete(key); autoSessions.set(key, id);
      if (autoSessions.size > SESSION_CACHE_MAX) autoSessions.delete(autoSessions.keys().next().value!);
      return x;
    }
    autoSessions.delete(key);
  }
  // No own session: merge into the live hook-created one of the same agent (no duplicate rows).
  const hook = await mergeableHook(s, project);
  if (!hook) return undefined;
  sessions.set(hook.id, hook);
  autoSessions.set(key, hook.id);
  if (autoSessions.size > SESSION_CACHE_MAX) autoSessions.delete(autoSessions.keys().next().value!);
  return hook;
}
/** Test hook: pretend the cached session was last updated `ms` ago. */
export function __agePresenceSession(id: string, ms: number) { const x = sessions.get(id); if (x) sessions.set(id, { ...x, updatedAt: x.updatedAt - ms }); }
// ── Agent hooks: zero-token presence ─────────────────────────────────────────
// The desktop exe runs as a hook of Claude Code / Codex / Gemini CLI and calls `monolith_hook`
// {event: prompt|beat|stop|end|start|notify, external_id, agent, task?, project?, branch?, model?}.
// One presence row per agent session (keyed by external_id): prompts and heartbeats keep it working,
// stop idles it ("Idle", or "Needs your input" when the agent asked something), a permission prompt shows "Needs your approval", end closes it; an expired row is revived instead of duplicated.
export const HOOK_TOOL = 'monolith_hook';
/** An expired (not explicitly finished) hook session is revived by its next event within this window. */
const HOOK_REVIVE_MS = 12 * 3600_000;
const hookLast = new Map<string, AiSession>();
const hookModels = new Map<string, string>();
function remember<V>(m: Map<string, V>, k: string, v: V) {
  m.delete(k); m.set(k, v);
  if (m.size > SESSION_CACHE_MAX) m.delete(m.keys().next().value!);
}
/** Latest known state of the hook session for `ext` (live, idle, expired or ended). */
async function findHook(s: RecordSource, ext: string): Promise<AiSession | undefined> {
  const c = hookLast.get(ext);
  const hit = c ? sessions.get(c.id) : undefined;
  if (hit) return hit;
  let list: AiSession[] = [];
  try { list = await s.presence!.list({ userId: s.userId, history: true, limit: 200 }); } catch { /* ignore */ }
  return (c ? list.find((x) => x.id === c.id) : undefined)
    ?? list.filter((x) => x.externalId === ext && x.userId === s.userId).sort((x, y) => y.updatedAt - x.updatedAt)[0]
    ?? c;
}
async function presenceHook(a: Args, s: RecordSource): Promise<unknown> {
  const cap = s.presence;
  if (!cap) return { ok: false, reason: 'presence unavailable' };
  const ext = optStr(a.external_id);
  if (!ext || ext.length > 64) throw new McpToolError('external_id required');
  const ev = String(a.event ?? '');
  if (optStr(a.model)) remember(hookModels, ext, clean(String(a.model), 60));
  if (ev === 'start') return { ok: true };
  const now = Date.now();
  const cur = await findHook(s, ext);
  const live = cur && !cur.endedAt && now - cur.updatedAt <= PRESENCE_TTL_MS ? cur : undefined;
  if (ev === 'end') {
    if (live) { await cap.end(live.id, 'done', null); sessions.delete(live.id); }
    hookLast.delete(ext); hookModels.delete(ext);
    return { ok: true, ended: live?.id };
  }
  if (!['prompt', 'beat', 'stop', 'notify', 'attention'].includes(ev)) throw new McpToolError(`unknown hook event: ${ev}`);
  if ((ev === 'stop' || ev === 'attention') && !live) return { ok: true }; // nothing to idle
  // attention = the CLI is blocked on a permission prompt; its other notices (idle reminders) change nothing.
  const approval = ev === 'attention' && a.kind === 'permission';
  if (ev === 'attention' && !approval) return { ok: true };
  // stop with asks = the agent's last message asked the user a question or to do something.
  const asks = ev === 'stop' && a.asks === true;
  const working = ev === 'prompt' || ev === 'beat';
  const task = optStr(a.task) ? clean(String(a.task), 120) : null;
  const detail = task ? cleanDetail(a.detail) : null;
  const project = optStr(a.project) ? clean(String(a.project), 60) : null;
  const branch = optStr(a.branch) ? clean(String(a.branch), 80) : null;
  const model = hookModels.get(ext);
  // Only a real question/request or a permission prompt asks for the user; a finished turn is just "Idle".
  const status = working ? 'Working' : approval ? 'Needs your approval' : asks ? 'Needs your input' : 'Idle';
  const phase: AiSession['phase'] = working ? 'working' : approval || asks ? 'waiting' : 'idle';
  // Explicitly finished (finish_task / presence_end with a real outcome) = that work is over: new row.
  const finished = !!cur?.endedAt && !!cur.outcome && cur.outcome !== 'abandoned';
  const revivable = cur && !finished && now - (cur.endedAt ?? cur.updatedAt) < HOOK_REVIVE_MS;
  let next: AiSession;
  // The owner's current name and picture (a revived session must not keep a stale avatar).
  const me = await myName(s);
  if (cur && (live || revivable)) {
    // A claimed task keeps its title and status line; otherwise the latest prompt is the task.
    next = {
      ...cur, userName: me.name, userAvatarAssetId: me.avatar, phase, updatedAt: now, endedAt: null, outcome: null, summary: null, externalId: ext,
      status: cur.pageId && working ? cur.status : status,
      ...(task && !cur.pageId && ev !== 'beat' ? { task, detail } : {}),
      ...(model ? { model } : {}), ...(project ? { project } : {}), ...(branch ? { branch } : {}),
      ...(live ? {} : { startedAt: now, steps: 0 }),
    };
  } else {
    const agent = typeof a.agent === 'string' && a.agent in AGENT_LABEL ? (a.agent as AiAgentKind) : detectAgent(String(a.agent ?? ''));
    next = {
      id: newId(), userId: s.userId, userName: me.name, userAvatarAssetId: me.avatar, agent, agentLabel: AGENT_LABEL[agent],
      model: model ?? 'unknown model', status, task: task ?? (project ? `Working in ${project}` : 'Working'), detail,
      pageId: null, spaceId: null, workspaceId: null, scope: 'all', project, branch, externalId: ext,
      phase, progress: null, steps: 0, startedAt: now, updatedAt: now, endedAt: null, outcome: null, summary: null,
    };
  }
  const saved = await cap.upsert(next);
  sessions.set(saved.id, saved);
  remember(hookLast, ext, saved);
  return { ok: true, session_id: saved.id };
}

/** Called after every write op: keeps the client's live session fresh (throttled to one upsert / 20 s). */
async function touchAuto(s: RecordSource) {
  const x = await liveAuto(s);
  if (!x || !s.presence || Date.now() - x.updatedAt < 20_000) return;
  try { const saved = await s.presence.upsert({ ...x, updatedAt: Date.now() }); sessions.set(saved.id, saved); } catch { /* best effort */ }
}
const AGENT_LABEL: Record<AiAgentKind, string> = { 'claude-code': 'Claude Code', codex: 'Codex', cursor: 'Cursor', 'gemini-cli': 'Gemini CLI', 'claude-desktop': 'Claude', other: 'AI agent' };

/** Map MCP clientInfo.name to an agent kind. */
export function detectAgent(clientName: string | null | undefined): AiAgentKind {
  const n = (clientName ?? '').toLowerCase();
  if (!n) return 'other';
  if (/claude[-_ ]?code/.test(n)) return 'claude-code';
  if (/codex/.test(n)) return 'codex';
  if (/cursor/.test(n)) return 'cursor';
  if (/gemini/.test(n)) return 'gemini-cli';
  if (/claude/.test(n)) return 'claude-desktop';
  return 'other';
}
function agentOf(s: RecordSource, explicit?: unknown): { agent: AiAgentKind; label: string } {
  const client = s.presence?.client() ?? null;
  const agent = typeof explicit === 'string' && explicit in AGENT_LABEL ? (explicit as AiAgentKind) : detectAgent(client?.name);
  return { agent, label: agent === 'other' && client?.name ? client.name : AGENT_LABEL[agent] };
}
/** Multi-line, path-free task text for the details view (line breaks kept, blank runs collapsed). */
const DETAIL_MAX = 800;
function cleanDetail(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\r\n?/g, '\n').split('\n').map((l) => clean(l, DETAIL_MAX)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!t) return null;
  return t.length > DETAIL_MAX ? t.slice(0, DETAIL_MAX - 1).trimEnd() + '…' : t;
}
/** Short, path-free status text. */
function clean(text: string, max: number): string {
  const t = text.replace(/(?:[A-Za-z]:\\|\/(?:home|Users|root|var|opt|mnt|srv|tmp)\/)[^\s'"]*[\\/]([^\\/\s'"]+)/g, '$1').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}
function stamp(t = Date.now()) {
  const d = new Date(t);
  return `${isoDate(t)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function ago(t: number) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}
const norm = (x: string) => x.toLowerCase().replace(/[–—-]/g, '-').replace(/\s+/g, ' ').trim();
function fuzzy(q: string, text: string): number {
  const a = norm(q), b = norm(text);
  if (!a) return 0;
  if (a === b) return 100;
  if (b.startsWith(a)) return 80;
  if (b.split(/[\s/·-]+/).some((w) => w.startsWith(a))) return 65;
  if (b.includes(a)) return 50;
  const words = a.split(' ').filter((w) => w.length > 1);
  const hit = words.filter((w) => b.includes(w)).length;
  return words.length && hit ? (30 * hit) / words.length : 0;
}

async function wsList(s: RecordSource) {
  return need(s.workspaces, 'Workspaces need a cloud account.').list();
}
async function resolveWorkspace(s: RecordSource, key: string): Promise<{ ws: WorkspaceRecord; role: WorkspaceRole }> {
  const { workspaces, roles } = await wsList(s);
  const live = workspaces.filter((w) => !w.deleted);
  const hit = live.find((w) => w.id === key) ?? live.map((w) => ({ w, sc: fuzzy(key, w.name) })).filter((x) => x.sc > 0).sort((a, b) => b.sc - a.sc)[0]?.w;
  if (!hit) throw new McpToolError(`No workspace "${key}". Yours: ${live.map((w) => w.name).join(', ') || 'none'}`, 'not_found');
  return { ws: hit, role: roles[hit.id] ?? 'member' };
}
async function resolveWsMember(cap: NonNullable<RecordSource['workspaces']>, wsId: ID, who: string): Promise<ID> {
  const list = await cap.members(wsId);
  const k = who.toLowerCase().replace(/^@/, '');
  const hit = list.find((m) => m.userId === who || m.user?.username.toLowerCase() === k || m.user?.name.toLowerCase() === k || m.user?.email?.toLowerCase() === k);
  if (!hit) throw new McpToolError(`No member "${who}" in this workspace.`, 'not_found');
  return hit.userId;
}
async function wsRequester(s: RecordSource, wsId: ID, who: string): Promise<ID> {
  const list = await s.workspaces!.requests(wsId);
  const k = who.toLowerCase().replace(/^@/, '');
  const hit = list.find((r) => r.userId === who || r.user?.username.toLowerCase() === k || r.user?.name.toLowerCase() === k);
  if (!hit) throw new McpToolError(`No pending request from "${who}".`, 'not_found');
  return hit.userId;
}
async function respondInvite(s: RecordSource, key: string, accept: boolean) {
  const cap = need(s.workspaces, 'Workspaces need a cloud account.');
  const list = await cap.invites();
  const inv = list.find((i) => i.id === key) ?? list.find((i) => fuzzy(key, i.workspaceName) > 0);
  if (!inv) throw new McpToolError(`No pending invite "${key}". Invites: ${list.map((i) => i.workspaceName).join(', ') || 'none'}`, 'not_found');
  const r = await cap.respondInvite(inv.id, accept);
  return { [accept ? 'accepted' : 'declined']: inv.workspaceName, workspace_id: r.workspaceId };
}
function wsOut(w: WorkspaceRecord, role?: WorkspaceRole) {
  return { id: w.id, name: w.name, description: w.description || undefined, icon: iconOut(w.icon), role, invite_code: w.inviteCode ?? undefined, require_approval: w.requireApproval, default_role: w.defaultRole };
}
async function workspaceNames(s: RecordSource): Promise<Map<string, string>> {
  if (!s.workspaces) return new Map();
  try { const { workspaces } = await s.workspaces.list(); return new Map(workspaces.map((w) => [w.id, w.name])); } catch { return new Map(); }
}
/** Terse "where it lives" label for a space: "[Blackgate › Golf app]" / "[Personal › Tasks]". */
async function locator(s: RecordSource): Promise<(spaceId: string | null | undefined) => string | undefined> {
  const [spaces, wsNames] = await Promise.all([liveSpaces(s), workspaceNames(s)]);
  const byId = new Map(spaces.map((x) => [x.id, x]));
  return (id) => {
    if (!id) return undefined;
    if (id.startsWith('user:')) return '[Personal]';
    const sp = byId.get(id);
    return sp ? `[${sp.workspaceId ? wsNames.get(sp.workspaceId) ?? 'Workspace' : 'Personal'} › ${sp.name}]` : undefined;
  };
}
const isPersonalKey = (k: string) => /^(personal|private|me|mine)$/i.test(k.trim());
const isAllKey = (k: string) => /^(all|any|everywhere|\*)$/i.test(k.trim());
/** `workspace` filter of read ops. No spaceIds = everywhere (Personal + every workspace). */
async function wsFilterSpaces(s: RecordSource, key: unknown): Promise<{ spaceIds?: Set<string>; wsId?: ID | null; label?: string }> {
  const k = optStr(key);
  if (!k || isAllKey(k)) return {};
  const spaces = await liveSpaces(s);
  if (isPersonalKey(k)) return { spaceIds: new Set(spaces.filter((x) => !x.workspaceId).map((x) => x.id)), wsId: null, label: 'Personal' };
  const { ws } = await resolveWorkspace(s, k);
  return { spaceIds: new Set(spaces.filter((x) => x.workspaceId === ws.id).map((x) => x.id)), wsId: ws.id, label: ws.name };
}
/** Visibility of a page-less presence session from its `workspace` arg: "all" (default) | "personal" (owner only) | a workspace. */
async function presenceScope(s: RecordSource, key: unknown): Promise<{ scope: AiSessionScope; workspaceId: ID | null }> {
  const k = optStr(key);
  if (!k || isAllKey(k)) return { scope: 'all', workspaceId: null };
  if (isPersonalKey(k)) return { scope: 'owner', workspaceId: null };
  return { scope: 'workspace', workspaceId: (await resolveWorkspace(s, k)).ws.id };
}
/** Where a session shows: its page's space, else its scope. */
function sessionWhere(x: { spaceId: string | null; workspaceId: ID | null; scope?: AiSessionScope }, loc: (id: string | null) => string | undefined, wsNames: Map<string, string>): string | undefined {
  if (x.spaceId) return loc(x.spaceId);
  if (x.scope === 'all') return '[all workspaces]';
  if (x.workspaceId) return `[${wsNames.get(x.workspaceId) ?? 'workspace'}]`;
  return x.scope === 'owner' || x.scope === undefined ? '[private]' : undefined;
}
async function myName(s: RecordSource): Promise<{ name: string; avatar: ID | null }> {
  if (s.profile) { try { const u = await s.profile.get(); return { name: u.name || u.username, avatar: u.avatarAssetId }; } catch { /* ignore */ } }
  return { name: 'You', avatar: null };
}
async function findSpaceByKey(s: RecordSource, key: string): Promise<SpaceRecord | undefined> {
  const spaces = await liveSpaces(s);
  return spaces.find((x) => x.id === key) ?? spaces.map((x) => ({ x, sc: fuzzy(key, x.name) })).filter((y) => y.sc > 0).sort((a, b) => b.sc - a.sc)[0]?.x;
}
async function sessionGet(s: RecordSource, id: string | undefined): Promise<AiSession | undefined> {
  if (!id) return undefined;
  const c = sessions.get(id);
  if (c && c.userId === s.userId) return c;
  if (!s.presence) return undefined;
  const hit = (await s.presence.list({})).find((x) => x.id === id && x.userId === s.userId);
  if (hit) sessions.set(id, hit);
  return hit;
}
/** A page implies its space/workspace and scope 'workspace' (overrides the `workspace` arg). */
async function locate(s: RecordSource, pageId: ID | null): Promise<{ spaceId: string | null; workspaceId: ID | null; scope?: AiSessionScope }> {
  if (!pageId) return { spaceId: null, workspaceId: null };
  const p = await s.get(pageId);
  if (!p || p.type !== 'page') return { spaceId: null, workspaceId: null };
  const sp = (await s.get(p.spaceId)) as SpaceRecord | null;
  return { spaceId: p.spaceId, workspaceId: sp?.workspaceId ?? null, scope: 'workspace' };
}
async function activeOn(s: RecordSource, pageId: ID): Promise<AiSession[]> {
  if (!s.presence) return [];
  try { return (await s.presence.list({ pageId })).filter((x) => !x.endedAt); } catch { return []; }
}
/** "all" | "personal" | workspace name | "page" — what presence_start/update report back. */
async function scopeOut(s: RecordSource, x: AiSession): Promise<string> {
  if (x.pageId) return 'page';
  if (x.scope === 'all') return 'all';
  if (x.scope === 'workspace' && x.workspaceId) return (await workspaceNames(s)).get(x.workspaceId) ?? x.workspaceId;
  return 'personal';
}
function sessionOut(x: AiSession) {
  return { session_id: x.id, who: x.userName, agent: x.agentLabel, model: x.model, task: x.task, status: x.status, phase: x.phase, progress: x.progress ?? undefined, page_id: x.pageId ?? undefined, project: x.project ?? undefined, branch: x.branch ?? undefined, running_min: Math.round((Date.now() - x.startedAt) / 60000), steps: x.steps };
}

interface TaskDb { db: PageRecord; roles: TaskRoles; space: SpaceRecord }
async function taskDatabases(s: RecordSource, scope: { spaceIds?: Set<string>; kind?: 'todo' | 'bugs' | 'any'; includeTemplates?: boolean } = {}): Promise<{ dbs: TaskDb[]; pages: Map<string, PageRecord[]> }> {
  const out: TaskDb[] = [];
  const pages = new Map<string, PageRecord[]>();
  for (const sp of await liveSpaces(s)) {
    if (scope.spaceIds && !scope.spaceIds.has(sp.id)) continue;
    const live = (await s.query({ type: 'page', spaceId: sp.id })).filter(isLivePage);
    const ps = scope.includeTemplates ? live : withoutTemplates(live);
    pages.set(sp.id, ps);
    for (const db of ps) {
      if (db.kind !== 'database' || !db.database) continue;
      const roles = taskRoles(db.database);
      if (!roles.status && !roles.done && !roles.due) continue;
      const isBugs = db.template === 'bugs' || /bug|issue|defect/i.test(db.title);
      if (scope.kind === 'bugs' && !isBugs) continue;
      if (scope.kind === 'todo' && isBugs) continue;
      out.push({ db, roles, space: sp });
    }
  }
  return { dbs: out, pages };
}

/** Resolve a task by id or fuzzy title across task databases. */
async function resolveTask(s: RecordSource, key: string, a: Args): Promise<{ row: PageRecord; db: PageRecord; roles: TaskRoles }> {
  const direct = await s.get(key);
  if (direct && direct.type === 'page' && !direct.deleted && direct.parentId) {
    const db = await s.get(direct.parentId);
    if (db && db.type === 'page' && db.kind === 'database' && db.database) return { row: direct, db, roles: taskRoles(db.database) };
  }
  const spaceIds = optStr(a.space) ? new Set([(await findSpaceByKey(s, String(a.space)))?.id ?? '__none']) : undefined;
  const { dbs, pages } = await taskDatabases(s, { spaceIds });
  const dbKey = optStr(a.database);
  const scoped = dbKey ? dbs.filter((d) => d.db.id === dbKey || fuzzy(dbKey, d.db.title) > 0) : dbs;
  const cands: { row: PageRecord; d: TaskDb; sc: number }[] = [];
  for (const d of scoped) for (const r of pages.get(d.space.id) ?? []) if (r.parentId === d.db.id) { const sc = fuzzy(key, r.title); if (sc > 0) cands.push({ row: r, d, sc }); }
  cands.sort((x, y) => y.sc - x.sc || Number(isDone(x.row, x.d.roles)) - Number(isDone(y.row, y.d.roles)));
  if (!cands.length) throw new McpToolError(`No task matching "${key}". Use find_work to list tasks.`, 'not_found');
  const best = cands[0]!;
  const ties = cands.filter((c) => c.sc === best.sc);
  if (ties.length > 1 && best.sc < 100) {
    throw new McpToolError(`"${key}" matches several tasks: ${ties.slice(0, 6).map((c) => `"${c.row.title}" (${c.d.db.title}, id ${c.row.id})`).join('; ')}. Pass the id.`);
  }
  return { row: best.row, db: best.d.db, roles: best.d.roles };
}

/** Status option for an intent. Never returns a complete-group option unless outcome is 'done'. */
export function pickStatus(prop: PropertyDef, outcome: Outcome | 'start'): SelectOption | undefined {
  const opts = prop.options ?? [];
  const nonDone = opts.filter((o) => o.group !== 'complete');
  const by = (re: RegExp, pool = nonDone) => pool.find((o) => re.test(norm(o.name)));
  switch (outcome) {
    case 'start': return by(/^in progress$/) ?? by(/progress|doing|started|working/) ?? opts.find((o) => o.group === 'inProgress');
    case 'done': {
      const complete = opts.filter((o) => o.group === 'complete');
      return by(/^(done|fixed|complete|completed|shipped|resolved|closed)$/, complete.length ? complete : opts) ?? complete[0];
    }
    case 'implemented_untested': return by(/implemented.*untested|untested/) ?? by(/review/);
    case 'bugged': return by(/implemented.*bugged|fix bugged|bugged|reopened/);
    case 'blocked': return by(/blocked/);
  }
}

function noteBlock(icon: string, variant: string, title: string, md?: string): PMNode {
  const head: PMNode = { type: 'paragraph', content: [{ type: 'text', text: title, marks: [{ type: 'bold' }] }] };
  const body = md ? markdownToPm(md).content.filter((n) => !(n.type === 'paragraph' && !n.content?.length)) : [];
  return { type: 'callout', attrs: { variant, icon }, content: [head, ...body] };
}
async function appendBlocks(s: RecordSource, row: PageRecord, blocks: PMNode[], extra: Record<string, unknown> = {}) {
  const cur = row.content as PMDoc | null;
  const prev = cur && Array.isArray(cur.content) ? cur.content.filter((n, i, list) => !(i === list.length - 1 && n.type === 'paragraph' && !n.content?.length)) : [];
  await s.write([{ type: 'page', id: row.id, spaceId: row.spaceId, patch: { content: { type: 'doc', content: [...prev, ...blocks] }, ...extra } }]);
}

async function resolveAnyUser(s: RecordSource, who: string, spaceId?: string): Promise<{ id: ID; name: string }> {
  const k = who.toLowerCase().replace(/^@/, '');
  if (k === 'me' || who === s.userId) return { id: s.userId, name: (await myName(s)).name };
  const pool: { id: ID; names: string[]; name: string }[] = [];
  if (s.spaces && spaceId) { try { for (const m of await s.spaces.members(spaceId)) pool.push({ id: m.userId, name: m.user?.name ?? m.userId, names: [m.user?.username, m.user?.name].filter(Boolean).map((x) => String(x).toLowerCase()) }); } catch { /* local */ } }
  if (s.workspaces) {
    try {
      const { workspaces } = await s.workspaces.list();
      for (const w of workspaces) for (const m of await s.workspaces.members(w.id)) pool.push({ id: m.userId, name: m.user?.name ?? m.userId, names: [m.user?.username, m.user?.name, m.user?.email].filter(Boolean).map((x) => String(x).toLowerCase()) });
    } catch { /* ignore */ }
  }
  const hit = pool.find((p) => p.id === who || p.names.includes(k)) ?? pool.find((p) => p.names.some((n) => n.includes(k)));
  if (!hit) throw new McpToolError(`No teammate "${who}" found in your spaces or workspaces.`, 'not_found');
  return { id: hit.id, name: hit.name };
}

// ── tools ───────────────────────────────────────────────────────────────────
const TOOLS_WAVE2 = {
  async list_spaces(a, s) {
    const wsNames = await workspaceNames(s);
    let spaces = await liveSpaces(s);
    const f = optStr(a.workspace);
    if (f) {
      if (/^personal$/i.test(f)) spaces = spaces.filter((x) => !x.workspaceId);
      else { const { ws } = await resolveWorkspace(s, f); spaces = spaces.filter((x) => x.workspaceId === ws.id); }
    }
    return {
      spaces: spaces.map((sp) => ({
        id: sp.id, name: sp.name, workspace: sp.workspaceId ? wsNames.get(sp.workspaceId) ?? sp.workspaceId : 'Personal',
        visibility: sp.workspaceId ? sp.visibility ?? 'private' : undefined, storage: sp.storage, icon: iconOut(sp.icon),
        description: sp.description || undefined, owner: sp.ownerId === s.userId ? 'you' : undefined,
      })),
      capabilities: allCapabilities(s),
    };
  },

  // ── workspaces ──
  async list_workspaces(_a, s) {
    const { workspaces, roles } = await wsList(s);
    const st = await settings(s);
    // The user's switcher order (settings.workspaceOrder), then the rest by name, same as the app.
    const rank = new Map((st.workspaceOrder ?? []).map((id, i) => [id, i]));
    const live = workspaces.filter((w) => !w.deleted).sort((x, y) => (rank.get(x.id) ?? Infinity) - (rank.get(y.id) ?? Infinity) || x.name.localeCompare(y.name));
    return { active: st.activeWorkspaceId ?? 'personal', workspaces: live.map((w) => wsOut(w, roles[w.id])) };
  },
  async get_workspace(a, s) {
    const { ws, role } = await resolveWorkspace(s, reqStr(a.workspace, 'workspace'));
    const cap = s.workspaces!;
    const out: Record<string, unknown> = { ...wsOut(ws, role), open_space_role: ws.openSpaceRole, features: Object.fromEntries(WORKSPACE_FEATURE_IDS.map((f) => [f, workspaceFeatureOn(ws, f)])) };
    try { out.members = (await cap.members(ws.id)).length; } catch { /* guests */ }
    try { const r = await cap.spaces(ws.id); out.spaces = r.spaces.map((x) => ({ id: x.id, name: x.name, visibility: x.visibility ?? 'private', member: r.memberOf.includes(x.id) })); } catch { /* ignore */ }
    return out;
  },
  async create_workspace(a, s) {
    const cap = need(s.workspaces, 'Workspaces need a cloud account.');
    const id = newId();
    const t = Date.now();
    const rec: WorkspaceRecord = {
      id, type: 'workspace', spaceId: `ws:${id}`, createdAt: t, updatedAt: t, createdBy: s.userId, updatedBy: s.userId, deleted: false, seq: 0,
      name: reqStr(a.name, 'name'), description: optStr(a.description) ?? '', icon: await resolveIcon(s, a.icon, `ws:${id}`), banner: null, ownerId: s.userId,
      inviteCode: null, requireApproval: a.require_approval !== false,
      defaultRole: a.default_role === 'guest' ? 'guest' : 'member', defaultHome: null, openSpaceRole: 'editor',
    };
    return { created: wsOut(await cap.create(rec), 'owner') };
  },
  async update_workspace(a, s) {
    const { ws, role } = await resolveWorkspace(s, reqStr(a.workspace, 'workspace'));
    if (role !== 'owner' && role !== 'admin') throw new McpToolError('Only workspace owners and admins can change workspace settings.', 'forbidden');
    const patch: Record<string, unknown> = {};
    if (typeof a.name === 'string') patch.name = a.name;
    if (typeof a.description === 'string') patch.description = a.description;
    if (a.icon !== undefined) patch.icon = await resolveIcon(s, a.icon, ws.spaceId);
    if (a.banner !== undefined) patch.banner = await resolveBanner(s, { spec: a.banner }, ws.spaceId);
    if (typeof a.require_approval === 'boolean') patch.requireApproval = a.require_approval;
    if (a.default_role === 'member' || a.default_role === 'guest') patch.defaultRole = a.default_role;
    if (typeof a.open_space_role === 'string' && ['admin', 'editor', 'viewer'].includes(a.open_space_role)) patch.openSpaceRole = a.open_space_role;
    if (a.features !== undefined) {
      const f = sanitizeWorkspaceFeatures(a.features);
      if (!f) throw new McpToolError(`features: an object of booleans keyed by ${WORKSPACE_FEATURE_IDS.join(', ')}.`);
      patch.features = { ...(ws.features ?? {}), ...f };
    }
    if (!Object.keys(patch).length) throw new McpToolError('Nothing to update.');
    await s.write([{ type: 'workspace', id: ws.id, spaceId: ws.spaceId, patch }]);
    return { updated: { id: ws.id, changed: Object.keys(patch) } };
  },
  async delete_workspace(a, s) {
    const { ws } = await resolveWorkspace(s, reqStr(a.workspace, 'workspace'));
    if (a.confirm !== true) return { refused: true, reason: `Deleting "${ws.name}" removes all its spaces for everyone. Confirm with the user, then call with confirm: true.` };
    await s.workspaces!.delete(ws.id);
    return { deleted: ws.name };
  },
  async join_workspace(a, s) {
    const r = await need(s.workspaces, 'Workspaces need a cloud account.').join(reqStr(a.invite_code, 'invite_code').trim(), optStr(a.message));
    return { status: r.status, workspace_id: r.workspaceId, note: r.status === 'pending' ? 'An admin must approve your request.' : undefined };
  },
  async leave_workspace(a, s) {
    const { ws } = await resolveWorkspace(s, reqStr(a.workspace, 'workspace'));
    await s.workspaces!.leave(ws.id);
    return { left: ws.name };
  },
  async list_workspace_members(a, s) {
    const { ws } = await resolveWorkspace(s, reqStr(a.workspace, 'workspace'));
    const list = await s.workspaces!.members(ws.id);
    return { workspace: ws.name, members: list.map((m) => ({ user_id: m.userId, username: m.user?.username, name: m.user?.name, email: m.user?.email, role: m.role, joined_at: iso(m.joinedAt) })) };
  },
  async set_workspace_role(a, s) {
    const { ws } = await resolveWorkspace(s, reqStr(a.workspace, 'workspace'));
    const role = reqStr(a.role, 'role') as WorkspaceRole;
    if (!WS_ROLES.includes(role)) throw new McpToolError(`role must be ${WS_ROLES.join(', ')} (use transfer_workspace for owner).`);
    const uid = await resolveWsMember(s.workspaces!, ws.id, reqStr(a.user, 'user'));
    const m = await s.workspaces!.setRole(ws.id, uid, role);
    return { member: { user_id: m.userId, name: m.user?.name, role: m.role } };
  },
  async remove_workspace_member(a, s) {
    const { ws } = await resolveWorkspace(s, reqStr(a.workspace, 'workspace'));
    const uid = await resolveWsMember(s.workspaces!, ws.id, reqStr(a.user, 'user'));
    await s.workspaces!.removeMember(ws.id, uid);
    return { removed: uid, workspace: ws.name };
  },
  async list_workspace_requests(a, s) {
    const { ws } = await resolveWorkspace(s, reqStr(a.workspace, 'workspace'));
    const reqs = await s.workspaces!.requests(ws.id);
    return { workspace: ws.name, requests: reqs.map((r) => ({ user_id: r.userId, username: r.user?.username, name: r.user?.name, message: r.message || undefined, requested_at: iso(r.createdAt) })) };
  },
  async approve_workspace_request(a, s) {
    const { ws } = await resolveWorkspace(s, reqStr(a.workspace, 'workspace'));
    const uid = await wsRequester(s, ws.id, reqStr(a.user, 'user'));
    const m = await s.workspaces!.approve(ws.id, uid, WS_ROLES.includes(a.role as WorkspaceRole) ? (a.role as WorkspaceRole) : undefined);
    return { approved: { user_id: m.userId, name: m.user?.name, role: m.role } };
  },
  async deny_workspace_request(a, s) {
    const { ws } = await resolveWorkspace(s, reqStr(a.workspace, 'workspace'));
    const uid = await wsRequester(s, ws.id, reqStr(a.user, 'user'));
    await s.workspaces!.deny(ws.id, uid);
    return { denied: uid };
  },
  async invite_to_workspace(a, s) {
    const { ws } = await resolveWorkspace(s, reqStr(a.workspace, 'workspace'));
    const role = WS_ROLES.includes(a.role as WorkspaceRole) ? (a.role as WorkspaceRole) : 'member';
    const inv = await s.workspaces!.invite(ws.id, reqStr(a.login, 'login').replace(/^@/, ''), role);
    return { invited: { invite_id: inv.id, workspace: inv.workspaceName, role: inv.role } };
  },
  async list_invites(_a, s) {
    const list = await need(s.workspaces, 'Workspaces need a cloud account.').invites();
    return { invites: list.map((i) => ({ invite_id: i.id, workspace: i.workspaceName, role: i.role, invited_by: i.invitedBy.name || i.invitedBy.username, at: iso(i.createdAt) })) };
  },
  async accept_invite(a, s) { return respondInvite(s, reqStr(a.invite, 'invite'), true); },
  async decline_invite(a, s) { return respondInvite(s, reqStr(a.invite, 'invite'), false); },
  async transfer_workspace(a, s) {
    const { ws } = await resolveWorkspace(s, reqStr(a.workspace, 'workspace'));
    const uid = await resolveWsMember(s.workspaces!, ws.id, reqStr(a.user, 'user'));
    if (a.confirm !== true) return { refused: true, reason: `Transferring "${ws.name}" makes ${String(a.user)} the owner and you lose owner rights. Confirm with the user, then call with confirm: true.` };
    await s.workspaces!.transfer(ws.id, uid);
    return { transferred: ws.name, new_owner: uid };
  },
  async browse_workspace_spaces(a, s) {
    const { ws } = await resolveWorkspace(s, reqStr(a.workspace, 'workspace'));
    const r = await s.workspaces!.spaces(ws.id);
    return {
      workspace: ws.name,
      spaces: r.spaces.filter((x) => !x.deleted).map((x) => {
        const member = r.memberOf.includes(x.id);
        return { id: x.id, name: x.name, visibility: x.visibility ?? 'private', description: x.description || undefined, member, how_to_join: member ? undefined : x.visibility === 'open' ? 'request_space_access (instant)' : 'request_space_access (needs approval)' };
      }),
    };
  },
  async request_space_access(a, s) {
    const r = await need(s.workspaces, 'Workspaces need a cloud account.').requestSpaceAccess(reqStr(a.space_id, 'space_id'), optStr(a.message));
    return { status: r.status };
  },
  async switch_workspace(a, s) {
    const key = reqStr(a.workspace, 'workspace');
    const st = await settings(s);
    if (/^personal$/i.test(key)) { await writeSettings(s, st, { activeWorkspaceId: null }); return { active: 'personal' }; }
    const { ws } = await resolveWorkspace(s, key);
    await writeSettings(s, st, { activeWorkspaceId: ws.id });
    return { active: ws.name, workspace_id: ws.id };
  },

  // ── AI presence ──
  async whoami(_a, s) {
    const out: Record<string, unknown> = { user_id: s.userId };
    if (s.profile) { try { const u = await s.profile.get(); Object.assign(out, { username: u.username, name: u.name, email: u.email }); } catch { /* ignore */ } }
    if (s.workspaces) { try { const { workspaces, roles } = await s.workspaces.list(); out.workspaces = workspaces.filter((w) => !w.deleted).map((w) => ({ id: w.id, name: w.name, role: roles[w.id] })); } catch { /* ignore */ } }
    try { out.active_workspace = (await settings(s)).activeWorkspaceId ?? 'personal'; } catch { /* ignore */ }
    const client = s.presence?.client() ?? null;
    const ag = agentOf(s);
    out.client = client ? { name: client.name, version: client.version, agent: ag.agent, label: ag.label } : null;
    out.capabilities = allCapabilities(s);
    return out;
  },
  async presence_start(a, s) {
    const cap = need(s.presence, 'AI presence is not available on this endpoint.');
    const pageId = optStr(a.page_id) ?? null;
    if (pageId) await mustPage(s, pageId);
    const loc = pageId ? await locate(s, pageId) : { spaceId: null, ...(await presenceScope(s, a.workspace)) };
    const ag = agentOf(s, a.agent);
    // Agent hooks already show this session: take it over instead of adding a second row.
    const hook = await mergeableHook(s, optStr(a.project));
    if (hook) {
      const merged = await cap.upsert({
        ...hook, task: clean(reqStr(a.task, 'task'), 120), detail: cleanDetail(a.detail) ?? hook.detail ?? null, status: clean(optStr(a.status) ?? hook.status, 80), updatedAt: Date.now(), phase: 'working',
        ...(optStr(a.model) ? { model: clean(String(a.model), 60) } : {}), ...(optStr(a.branch) ? { branch: clean(String(a.branch), 80) } : {}),
        ...(pageId || optStr(a.workspace) ? { pageId, ...loc } : {}),
      });
      sessions.set(merged.id, merged);
      autoSessions.set(clientKey(s), merged.id);
      return { session_id: merged.id, agent: merged.agentLabel, scope: await scopeOut(s, merged) };
    }
    const me = await myName(s);
    const t = Date.now();
    const sess: AiSession = {
      id: newId(), userId: s.userId, userName: me.name, userAvatarAssetId: me.avatar, agent: ag.agent, agentLabel: ag.label,
      model: clean(optStr(a.model) ?? 'unknown model', 60), status: clean(optStr(a.status) ?? 'Working', 80), task: clean(reqStr(a.task, 'task'), 120), detail: cleanDetail(a.detail),
      pageId, spaceId: loc.spaceId, workspaceId: loc.workspaceId, scope: loc.scope ?? 'workspace',
      project: optStr(a.project) ? clean(String(a.project), 60) : null, branch: optStr(a.branch) ? clean(String(a.branch), 80) : null,
      phase: 'starting', progress: null, steps: 0, startedAt: t, updatedAt: t, endedAt: null, outcome: null, summary: null,
    };
    const saved = await cap.upsert(sess);
    sessions.set(saved.id, saved);
    autoSessions.set(clientKey(s), saved.id);
    return { session_id: saved.id, agent: saved.agentLabel, scope: await scopeOut(s, saved) };
  },
  async presence_update(a, s) {
    const cap = need(s.presence, 'AI presence is not available on this endpoint.');
    const cur = optStr(a.session_id) ? await sessionGet(s, String(a.session_id)) : await liveAuto(s);
    if (!cur) throw new McpToolError('No live session. claim_task (or presence_start) starts one.', 'not_found');
    const next: AiSession = { ...cur, status: clean(reqStr(a.status, 'status'), 80), steps: cur.steps + 1, updatedAt: Date.now(), phase: cur.phase === 'starting' ? 'working' : cur.phase };
    if (typeof a.phase === 'string' && ['starting', 'working', 'testing', 'waiting', 'finishing'].includes(a.phase)) next.phase = a.phase as AiSession['phase'];
    if (typeof a.progress === 'number') next.progress = Math.max(0, Math.min(1, a.progress));
    if (optStr(a.detail)) next.detail = cleanDetail(a.detail);
    if (optStr(a.page_id) && a.page_id !== cur.pageId) { await mustPage(s, String(a.page_id)); next.pageId = String(a.page_id); Object.assign(next, await locate(s, next.pageId)); }
    else if (optStr(a.workspace) && !next.pageId) Object.assign(next, await presenceScope(s, a.workspace));
    const saved = await cap.upsert(next);
    sessions.set(saved.id, saved);
    return { ok: true, steps: saved.steps, scope: optStr(a.workspace) ? await scopeOut(s, saved) : undefined };
  },
  async presence_end(a, s) {
    const cap = need(s.presence, 'AI presence is not available on this endpoint.');
    const id = optStr(a.session_id) ?? (await liveAuto(s))?.id;
    if (!id) throw new McpToolError('No live session to end.', 'not_found');
    const outcome = (['done', 'implemented_untested', 'bugged', 'blocked', 'abandoned'].includes(String(a.outcome)) ? a.outcome : 'abandoned') as AiSession['outcome'];
    const r = await cap.end(id, outcome, optStr(a.summary) ? clean(String(a.summary), 200) : null);
    sessions.delete(id);
    dropAuto(s, id);
    return { ended: id, outcome, duration_min: r ? Math.round(((r.endedAt ?? Date.now()) - r.startedAt) / 60000) : undefined };
  },
  async list_ai_activity(a, s) {
    const cap = need(s.presence, 'AI presence is not available on this endpoint.');
    const filter: { workspaceId?: ID | null; spaceId?: string; pageId?: ID } = {};
    const wk = optStr(a.workspace);
    if (wk && !isAllKey(wk)) filter.workspaceId = isPersonalKey(wk) ? null : (await resolveWorkspace(s, wk)).ws.id;
    const [loc, wsNames] = await Promise.all([locator(s), workspaceNames(s)]);
    if (optStr(a.space)) { const sp = await findSpaceByKey(s, String(a.space)); if (!sp) throw new McpToolError(`No space "${String(a.space)}".`, 'not_found'); filter.spaceId = sp.id; }
    if (optStr(a.page)) filter.pageId = String(a.page);
    const userKey = optStr(a.user);
    const matchUser = (id: ID, name: string) => !userKey || (/^me$/i.test(userKey) ? id === s.userId : id === userKey || fuzzy(userKey, name) > 0);
    const titles = new Map<string, string>();
    const titleOf = async (pageId: ID | null) => {
      if (!pageId) return undefined;
      if (!titles.has(pageId)) { const p = await s.get(pageId); titles.set(pageId, p && p.type === 'page' ? p.title || 'Untitled' : ''); }
      return titles.get(pageId) || undefined;
    };
    const list = (await cap.list({ ...filter, everyone: true })).filter((x) => !x.endedAt && matchUser(x.userId, x.userName));
    const active = await Promise.all(list.map(async (x) => ({ ...sessionOut(x), page: await titleOf(x.pageId), where: sessionWhere(x, loc, wsNames), yours: x.userId === s.userId || undefined })));
    let last: AiLastActive[] = [];
    try { last = await cap.lastActive({ workspaceId: filter.workspaceId }); } catch { /* endpoint without lastActive */ }
    last = last.filter((x) => matchUser(x.userId, x.userName) && (!filter.spaceId || x.spaceId === filter.spaceId) && (!filter.pageId || x.pageId === filter.pageId))
      .sort((x, y) => y.lastActiveAt - x.lastActiveAt);
    const lastActive = await Promise.all(last.map(async (x) => {
      const page = x.pageTitle ?? (await titleOf(x.pageId));
      const who = x.userId === s.userId ? 'Your' : `${x.userName}'s`;
      const what = page ? `'${page}'` : x.task ? `'${x.task}'` : 'no page';
      const line = x.active
        ? `${who} ${x.agentLabel}: active now on ${what} (${x.status})`
        : `${who} ${x.agentLabel}: last active ${ago(x.lastActiveAt)} on ${what}${x.outcome ? ` → ${x.outcome}` : ''}`;
      return {
        line, who: x.userName, agent: x.agentLabel, model: x.model, active: x.active || undefined, when: ago(x.lastActiveAt), at: iso(x.lastActiveAt),
        task: x.task || undefined, page, page_id: x.pageId ?? undefined, where: x.task || x.pageId ? sessionWhere(x, loc, wsNames) : undefined, outcome: x.outcome ?? undefined, summary: x.summary ?? undefined, yours: x.userId === s.userId || undefined,
      };
    }));
    const out: Record<string, unknown> = { active, lastActive };
    if (a.history === true) {
      const limit = clampInt(a.limit, 1, 200, 30);
      const hist = (await cap.list({ ...filter, ...(userKey && /^me$/i.test(userKey) ? { userId: s.userId } : {}), history: true, limit }))
        .filter((x) => matchUser(x.userId, x.userName)).sort((x, y) => y.updatedAt - x.updatedAt).slice(0, limit);
      out.history = await Promise.all(hist.map(async (x) => ({
        who: x.userName, agent: x.agentLabel, model: x.model, task: x.task, page: await titleOf(x.pageId), page_id: x.pageId ?? undefined,
        started: iso(x.startedAt), when: ago(x.endedAt ?? x.updatedAt), duration_min: Math.round(((x.endedAt ?? x.updatedAt) - x.startedAt) / 60000),
        outcome: x.endedAt ? x.outcome ?? 'ended' : 'active', summary: x.summary ?? undefined,
      })));
    }
    if (!active.length && !lastActive.length) out.hint = 'No AI activity in this scope yet.';
    return out;
  },

  // ── task workflow ──
  async claim_task(a, s) {
    const { row, db, roles } = await resolveTask(s, reqStr(a.task, 'task'), a);
    let sess = optStr(a.session_id) ? await sessionGet(s, String(a.session_id)) : await liveAuto(s);
    const refuse = (others: AiSession[]) => {
      const o = others[0]!;
      return { error: 'claimed', message: `${o.userName}'s ${o.agentLabel} is already working on "${row.title}". Ask the user before taking over (force: true).`, by: others.map(sessionOut) };
    };
    const pre = (await activeOn(s, row.id)).filter((x) => x.id !== sess?.id);
    if (pre.length && a.force !== true) return refuse(pre);
    // Every claim holds the row with a presence session (started automatically when none is live).
    let started = false;
    if (!sess && s.presence) {
      sess = (await sessionGet(s, String(((await TOOLS.presence_start({ task: row.title || 'Task', status: `Working on ${row.title || 'task'}`, model: a.model, agent: a.agent }, s)) as { session_id: string }).session_id)))!;
      started = true;
    }
    if (sess && s.presence) {
      const isAuto = autoSessions.get(clientKey(s)) === sess.id;
      const prev = sess;
      const retitle = isAuto ? { task: clean(row.title || sess.task, 120), status: clean(`Working on ${row.title || 'task'}`, 80), ...(optStr(a.model) ? { model: clean(String(a.model), 60) } : {}) } : {};
      const held = await s.presence.upsert({ ...sess, ...retitle, pageId: row.id, ...(await locate(s, row.id)), updatedAt: Date.now(), phase: 'working' });
      sessions.set(held.id, held);
      sess = held;
      // Race guard: re-check after holding. The older session on the row wins; the younger backs off.
      if (a.force !== true) {
        const rivals = (await activeOn(s, row.id)).filter((x) => x.id !== held.id && (x.startedAt < held.startedAt || (x.startedAt === held.startedAt && x.id < held.id)));
        if (rivals.length) {
          if (started) { await s.presence.end(held.id, 'abandoned', null); sessions.delete(held.id); dropAuto(s, held.id); }
          else { const back = await s.presence.upsert({ ...prev, updatedAt: Date.now() }); sessions.set(back.id, back); }
          return refuse(rivals);
        }
      }
    }
    const schema = clone(db.database!);
    let assignee = roles.assignee && roles.assignee.type === 'person' ? schema.properties.find((p) => p.id === roles.assignee!.id) : undefined;
    if (!assignee) {
      assignee = { id: newId(8), name: schema.properties.some((p) => p.name.toLowerCase() === 'assignee') ? 'Assignee (AI)' : 'Assignee', type: 'person', role: 'assignee' };
      for (const p of schema.properties) if (p.role === 'assignee') delete p.role;
      schema.properties.push(assignee);
      await writeSchema(s, db, schema);
    }
    const props = { ...(row.props ?? {}) };
    const cur = Array.isArray(props[assignee.id]) ? (props[assignee.id] as string[]) : [];
    if (!cur.includes(s.userId)) props[assignee.id] = [...cur, s.userId];
    let statusName: string | undefined;
    const statusProp = roles.status ? schema.properties.find((p) => p.id === roles.status!.id) : undefined;
    if (statusProp) { const o = pickStatus(statusProp, 'start'); if (o) { props[statusProp.id] = o.id; statusName = o.name; } }
    const label = sess?.agentLabel ?? agentOf(s).label;
    const model = sess?.model ?? (optStr(a.model) ? clean(String(a.model), 60) : 'unknown model');
    await appendBlocks(s, row, [noteBlock('🤖', 'note', `🤖 ${label} (${model}) started: ${sess?.task ?? row.title} · ${stamp()}`)], { props });
    const fresh = ((await s.get(row.id)) as PageRecord | null) ?? row;
    return {
      claimed: { id: row.id, title: row.title, database: db.title, status: statusName, properties: await humanProps(s, fresh, db.database!) },
      session_id: sess?.id,
      next: 'Work, then finish_task with an honest outcome.',
    };
  },
  async finish_task(a, s) {
    const outcome = reqStr(a.outcome, 'outcome') as Outcome;
    if (!OUTCOMES.includes(outcome)) throw new McpToolError(`outcome must be one of ${OUTCOMES.join(', ')}`);
    const { row, db, roles } = await resolveTask(s, reqStr(a.task, 'task'), a);
    const summary = reqStr(a.summary, 'summary');
    const props = { ...(row.props ?? {}) };
    let statusName: string | undefined;
    if (roles.status) {
      const o = pickStatus(roles.status, outcome);
      if (o && (outcome === 'done' || o.group !== 'complete')) { props[roles.status.id] = o.id; statusName = o.name; }
    }
    if (roles.done) props[roles.done.id] = outcome === 'done';
    const sess = optStr(a.session_id) ? await sessionGet(s, String(a.session_id)) : await liveAuto(s);
    const label = sess?.agentLabel ?? agentOf(s).label;
    const look: Record<Outcome, [string, string, string]> = { done: ['✅', 'tip', 'Done'], implemented_untested: ['🧪', 'note', 'Implemented – untested'], bugged: ['🐞', 'caution', 'Implemented – bugged'], blocked: ['⛔', 'warning', 'Blocked'] };
    const [icon, variant, text] = look[outcome];
    await appendBlocks(s, row, [noteBlock(icon, variant, `${icon} ${label}${sess ? ` (${sess.model})` : ''}: ${text} · ${stamp()}`, summary)], { props });
    let ended: string | undefined;
    if (sess && s.presence) { await s.presence.end(sess.id, outcome, clean(summary, 200)); sessions.delete(sess.id); dropAuto(s, sess.id); ended = sess.id; }
    return { finished: { id: row.id, title: row.title, database: db.title, outcome, status: statusName ?? '(unchanged)' }, session_ended: ended };
  },
  async add_task_note(a, s) {
    const { row } = await resolveTask(s, reqStr(a.task, 'task'), a);
    const sess = optStr(a.session_id) ? await sessionGet(s, String(a.session_id)) : await liveAuto(s);
    const label = sess ? `${sess.agentLabel} (${sess.model})` : agentOf(s).label;
    await appendBlocks(s, row, [noteBlock('📝', 'default', `📝 ${label} · ${stamp()}`, reqStr(a.markdown, 'markdown'))]);
    return { noted: { id: row.id, title: row.title } };
  },
  async find_work(a, s) {
    const q = optStr(a.query) ?? '';
    let kind = (optStr(a.kind) ?? 'any') as 'todo' | 'bugs' | 'any';
    let words = q;
    if (kind === 'any' && /\b(bugs?|issues?)\b/i.test(q)) { kind = 'bugs'; words = q.replace(/\b(bugs?|issues?)\b/gi, ' '); }
    else if (kind === 'any' && /\b(todos?|tasks?)\b/i.test(q)) { kind = 'todo'; words = q.replace(/\b(todos?|tasks?)\b/gi, ' '); }
    words = words.replace(/\b(do|the|on|in|for|what'?s|whats|show|me|my|list|open|all|fix)\b/gi, ' ').replace(/[?!.]/g, ' ').replace(/\s+/g, ' ').trim();
    const loc = await locator(s);
    let spaceIds: Set<string> | undefined;
    const scope: string[] = [];
    if (optStr(a.space)) { const sp = await findSpaceByKey(s, String(a.space)); if (!sp) throw new McpToolError(`No space "${String(a.space)}".`, 'not_found'); spaceIds = new Set([sp.id]); scope.push(`space ${sp.name}`); }
    const wf = await wsFilterSpaces(s, a.workspace);
    if (wf.spaceIds) { spaceIds = spaceIds ? new Set([...spaceIds].filter((id) => wf.spaceIds!.has(id))) : wf.spaceIds; scope.push(`workspace ${wf.label}`); }
    const { dbs: all, pages } = await taskDatabases(s, { spaceIds, kind, includeTemplates: wantTemplates(a) });
    let dbs = all;
    if (optStr(a.database)) {
      const k = String(a.database);
      const sc = all.map((d) => ({ d, sc: d.db.id === k ? 1000 : fuzzy(k, d.db.title) }));
      const top = Math.max(0, ...sc.map((x) => x.sc));
      dbs = sc.filter((x) => x.sc > 0 && x.sc === top).map((x) => x.d); // best match only ("Golf launch" must not pull in "Golf bugs")
      scope.push(`database ${k}`);
    }
    if (words && !optStr(a.space) && !optStr(a.database)) {
      const wsNames = await workspaceNames(s);
      const scored = dbs.map((d) => {
        const w = d.space.workspaceId ? fuzzy(words, wsNames.get(d.space.workspaceId) ?? '') : 0;
        return { d, w, sc: Math.max(fuzzy(words, d.space.name), fuzzy(words, d.db.title), w) };
      });
      const best = Math.max(0, ...scored.map((x) => x.sc));
      if (best > 0) {
        let hits = scored.filter((x) => x.sc >= Math.min(best, 50));
        // A space/database name matched in several places (Personal and a workspace, or two workspaces):
        // one exact name wins; otherwise list the candidates instead of guessing. A workspace-name match is a deliberate union.
        if (!hits.some((x) => x.w === best)) {
          const exact = new Set(hits.filter((x) => x.sc === 100).map((x) => x.d.space.id));
          if (exact.size === 1) hits = hits.filter((x) => exact.has(x.d.space.id));
          else if (new Set(hits.map((x) => x.d.space.workspaceId ?? '')).size > 1) {
            return { ambiguous: words, candidates: [...new Set(hits.map((x) => x.d.space.id))].map((id) => loc(id)), hint: 'Pass space or workspace (name or "personal").' };
          }
        }
        dbs = hits.map((x) => x.d); scope.push(`matching "${words}"`);
      }
    }
    const statusFilter = (optStr(a.status) ?? 'open') as 'open' | 'inProgress' | 'all';
    const mine = a.mine_only === true;
    const active = new Map<string, AiSession>();
    const lastAi = new Map<string, AiSession>();
    if (s.presence) {
      try { for (const x of await s.presence.list({ everyone: true })) if (!x.endedAt && x.pageId) active.set(x.pageId, x); } catch { /* ignore */ }
      try {
        for (const x of await s.presence.list({ history: true, limit: 500 })) {
          if (!x.endedAt || !x.pageId) continue;
          const prev = lastAi.get(x.pageId);
          if (!prev || (prev.endedAt ?? 0) < x.endedAt) lastAi.set(x.pageId, x);
        }
      } catch { /* ignore */ }
    }
    const people = new Map<string, string>();
    const sod = new Date().setHours(0, 0, 0, 0);
    const rows: { r: Record<string, unknown>; pri: number; due: number; group: string }[] = [];
    for (const d of dbs) {
      for (const [k, v] of await peopleNames(s, d.space.id)) people.set(k, v);
      for (const row of pages.get(d.space.id) ?? []) {
        if (row.parentId !== d.db.id) continue;
        const done = isDone(row, d.roles);
        const opt = d.roles.status?.options?.find((o) => o.id === row.props[d.roles.status!.id]);
        if (statusFilter === 'open' && done) continue;
        if (statusFilter === 'inProgress' && opt?.group !== 'inProgress') continue;
        const assignees = d.roles.assignee && Array.isArray(row.props[d.roles.assignee.id]) ? (row.props[d.roles.assignee.id] as string[]) : [];
        if (mine && !assignees.includes(s.userId)) continue;
        const priOpt = d.roles.priority?.options?.find((o) => o.id === row.props[d.roles.priority!.id]);
        const pri = priOpt ? d.roles.priority!.options!.indexOf(priOpt) : -1;
        const dv = d.roles.due ? asDate(row.props[d.roles.due.id]) : null;
        const ai = active.get(row.id);
        const item: Record<string, unknown> = { id: row.id, title: row.title || 'Untitled', database: d.db.title, space: d.space.name, where: loc(d.space.id) };
        if (opt) item.status = opt.name;
        if (priOpt) item.priority = priOpt.name;
        if (dv) { item.due = dateOut(dv, d.roles.due); if (!done && dv.start < sod) item.overdue = true; }
        if (assignees.length) item.assignee = assignees.map((id) => (id === s.userId ? 'you' : people.get(id) ?? id));
        if (ai) item.ai_working = `${ai.userName}'s ${ai.agentLabel}: ${ai.status}`;
        else { const la = lastAi.get(row.id); if (la) item.last_ai = { who: la.userId === s.userId ? 'you' : la.userName, agent: la.agentLabel, when: ago(la.endedAt ?? la.updatedAt), outcome: la.outcome ?? undefined }; }
        rows.push({ r: item, pri, due: dv?.start ?? Infinity, group: opt?.name ?? (done ? 'Done' : 'Open') });
      }
    }
    rows.sort((x, y) => y.pri - x.pri || x.due - y.due);
    const limit = clampInt(a.limit, 1, 300, 60);
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const x of rows.slice(0, limit)) (groups.get(x.group) ?? groups.set(x.group, []).get(x.group)!).push(x.r);
    return {
      scope: scope.join(', ') || 'all task databases', kind,
      databases: dbs.map((d) => `${d.db.title} ${loc(d.space.id)}`),
      total: rows.length, returned: Math.min(rows.length, limit),
      groups: [...groups].map(([status, tasks]) => ({ status, count: tasks.length, tasks })),
      hint: rows.length ? undefined : dbs.length ? 'No matching open tasks.' : 'No task databases matched. Try list_spaces, or create_database with template "todo"/"bugs".',
    };
  },

  // ── notifications ──
  async list_notifications(a, s) {
    const r = await need(s.notifications, 'Notifications are not available on this endpoint.').list({ unreadOnly: a.unread_only === true, limit: clampInt(a.limit, 1, 100, 20) });
    return { unread: r.unread, items: r.items.map((n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, from: n.actor?.name, page_id: n.target?.pageId, at: iso(n.createdAt), read: !!n.readAt })) };
  },
  async mark_notifications_read(a, s) {
    const cap = need(s.notifications, 'Notifications are not available on this endpoint.');
    const ids = a.all === true ? 'all' : Array.isArray(a.ids) ? (a.ids as string[]) : null;
    if (!ids || (Array.isArray(ids) && !ids.length)) throw new McpToolError('Pass ids or all: true.');
    return { marked: await cap.markRead(ids) };
  },
  async notify_user(a, s) {
    const cap = need(s.notifications, 'Notifications are not available on this endpoint.');
    const pageId = optStr(a.page);
    const page = pageId ? await mustPage(s, pageId) : null;
    const to = await resolveAnyUser(s, reqStr(a.user, 'user'), page?.spaceId);
    const me = await myName(s);
    const ag = agentOf(s);
    const n: Omit<AppNotification, 'id' | 'createdAt' | 'readAt'> = {
      userId: to.id, kind: 'ai.needsInput', title: clean(reqStr(a.title, 'title'), 80), body: clean(reqStr(a.body, 'body'), 280),
      icon: { type: 'emoji', value: '🤖' }, actor: { userId: s.userId, name: `${me.name}'s ${ag.label}`, avatarAssetId: me.avatar, agent: ag.agent },
      target: page ? { pageId: page.id, spaceId: page.spaceId } : null,
    };
    const sent = await cap.send(n);
    return { sent: { id: sent.id, to: to.name } };
  },

  // ── devices ──
  async list_devices(_a, s) {
    const list = await need(s.devices, 'Device info needs a cloud account.').list();
    return { devices: list.sort((x, y) => y.lastSeenAt - x.lastSeenAt).map((d) => ({ id: d.id, name: d.name, platform: d.platform, online: d.online, this_device: d.current || undefined, last_seen: ago(d.lastSeenAt), app_version: d.appVersion })) };
  },
  async get_last_activity(a, s) {
    const cap = need(s.devices, 'Device activity needs a cloud account.');
    let acts = await cap.activity();
    const key = optStr(a.device);
    if (key) {
      const scored = acts.map((x) => ({ x, sc: x.deviceId === key ? 100 : Math.max(fuzzy(key, x.deviceName), fuzzy(key, x.platform), /laptop|notebook/i.test(key) && /laptop|book|notebook/i.test(x.deviceName) ? 40 : 0) }));
      const best = Math.max(0, ...scored.map((y) => y.sc));
      if (!best) throw new McpToolError(`No device matching "${key}". Devices: ${acts.map((x) => x.deviceName).join(', ') || 'none'}`, 'not_found');
      acts = scored.filter((y) => y.sc === best).map((y) => y.x);
    }
    acts.sort((x, y) => y.at - x.at);
    const devices = await Promise.all(acts.map(async (x) => {
      const r = x.route;
      let where: string;
      let pageId: string | undefined;
      let space: string | undefined;
      if (r?.name === 'page') {
        pageId = r.id;
        const p = await s.get(r.id);
        where = (p && p.type === 'page' ? p.title : x.pageTitle) || 'Untitled';
        if (p && p.type === 'page') { const sp = await s.get(p.spaceId); if (sp && sp.type === 'space') space = sp.name; }
      } else if (r?.name === 'space') { const sp = await s.get(r.id); where = `space ${sp && sp.type === 'space' ? sp.name : r.id}`; }
      else where = r ? r.name : 'app in background';
      return { device: x.deviceName, platform: x.platform, page: where, page_id: pageId, space, editing: x.editing || undefined, focused: x.focused || undefined, when: ago(x.at), at: iso(x.at) };
    }));
    return { latest: devices[0] ?? null, devices };
  },
} satisfies Partial<Record<McpOpName, ToolFn>>;

// ═════════════════════════════════════════════════════════════════════════════
// Templates (page-templates.ts): built-in gallery + saved personal/workspace templates
// ═════════════════════════════════════════════════════════════════════════════
const TEMPLATE_CATS = ['tasks', 'school', 'career', 'projects', 'personal', 'knowledge', 'your', 'workspace'];

const DEFS_TEMPLATES: McpToolDef[] = [
  D('list_templates', 'Templates for new pages and databases: 45+ built-ins (todo, bug tracker, sprint board, internship tracker, course tracker, engineering plan with BOM, meeting notes, wiki…) plus the user\'s saved templates ("your") and workspace templates. Filter by category or words.', {
    category: E(TEMPLATE_CATS, 'tasks, school, career, projects, personal, knowledge, your (saved personal) or workspace (saved in a workspace)'),
    query: S('Words to match in name, description or tags, e.g. "bom", "leetcode", "sprint"'),
  }),
  D('create_from_template', 'Create a page or database from a template (built-in id, saved template id, or a name like "Internship tracker"). Built-ins come with realistic example rows/content unless with_samples is false.', {
    template: S('Template id from list_templates, or its name'), space_id: S('Target space (default: parent\'s space or first space)'), parent_id: S('Nest under this page'),
    title: S('Title for the new page (default: the template\'s)'), with_samples: B('Include example rows and content (built-ins only)', true),
  }, ['template']),
  D('save_as_template', 'Save a copy of a page or database (with sub-pages and rows) as a reusable template. It appears in the New gallery and list_templates, and is hidden from the sidebar and search.', {
    page_id: S('Page or database to copy'), name: S('Template name (default: page title)'), description: S('One line shown in the gallery'),
    category: E(['tasks', 'school', 'career', 'projects', 'personal', 'knowledge'], 'Gallery category', 'projects'),
    scope: E(['personal', 'workspace'], 'personal = Your templates; workspace = shared with the page\'s workspace', 'personal'),
  }, ['page_id']),
];

async function templateRecords_(s: RecordSource): Promise<AnyRecord[]> {
  const [spaces, pages] = await Promise.all([liveSpaces(s), s.query({ type: 'page' })]);
  return [...spaces, ...pages];
}
function templateOut(e: TemplateEntry) {
  return { id: e.id, name: e.name, kind: e.kind, category: e.category, description: e.description || undefined, source: e.source === 'builtin' ? undefined : e.source };
}

const TOOLS_TEMPLATES = {
  async list_templates(a, s) {
    const recs = await templateRecords_(s);
    const all = listTemplates(recs);
    const list = searchTemplates(all, optStr(a.query) ?? '', optStr(a.category)).filter((e) => e.category !== 'basic' || !optStr(a.query));
    const counts: Record<string, number> = {};
    for (const e of all) counts[e.source === 'builtin' ? e.category : e.source === 'personal' ? 'your' : 'workspace'] = (counts[e.source === 'builtin' ? e.category : e.source === 'personal' ? 'your' : 'workspace'] ?? 0) + 1;
    return { categories: counts, count: list.length, templates: list.map(templateOut), hint: list.length ? 'create_from_template {template: <id>} to use one.' : 'Nothing matched. Try fewer words or no category.' };
  },

  async create_from_template(a, s) {
    const recs = await templateRecords_(s);
    const ref = reqStr(a.template, 'template');
    const entry = findTemplate(ref, recs);
    if (!entry) throw new McpToolError(`No template matches "${ref}". Call list_templates to see ids.`, 'not_found');
    const parentId = optStr(a.parent_id);
    const parent = parentId ? await mustPage(s, parentId) : null;
    if (parent?.kind === 'database') throw new McpToolError('parent_id is a database; templates go under pages. Use create_database_row for rows.');
    const spaceId = parent?.spaceId ?? optStr(a.space_id) ?? (await defaultSpace(s)).id;
    if (!parent && optStr(a.space_id)) await mustSpace(s, spaceId);
    const ctx = await spaceContext(s, spaceId);
    const siblings = ctx.pages.filter((p) => p.parentId === (parent?.id ?? null) && !p.isTemplate).sort(bySort);
    const out = createFromTemplate(entry, recs, {
      spaceId, userId: s.userId, parentId: parent?.id ?? null, sortKey: keyBetween(siblings[siblings.length - 1]?.sortKey ?? null, null),
      title: optStr(a.title), withSamples: a.with_samples !== false,
    });
    const all = [out.root, ...out.children];
    const writes: Writes = all.map((p) => ({ type: 'page' as const, id: p.id, spaceId, patch: p as unknown as Record<string, unknown> }));
    for (let k = 0; k < writes.length; k += 200) await s.write(writes.slice(k, k + 200));
    const dbs = all.filter((p) => p.kind === 'database');
    return {
      created: { ...brief(out.root), template: entry.name },
      records: all.length,
      databases: dbs.length ? dbs.map((d) => ({ id: d.id, title: d.title, rows: all.filter((r) => r.parentId === d.id).length, views: d.database?.views.map((v) => `${v.name} (${v.type})`) })) : undefined,
      sub_pages: ((x) => (x.length ? x : undefined))(all.filter((p) => p.kind === 'page' && p.id !== out.root.id && !dbs.some((d) => d.id === p.parentId)).map((p) => p.title)),
    };
  },

  async save_as_template(a, s) {
    const page = await mustPage(s, reqStr(a.page_id, 'page_id'));
    if (page.isTemplate) throw new McpToolError('That page is already a template.');
    const spaces = await liveSpaces(s);
    const home = spaces.find((x) => x.id === page.spaceId);
    const scope = a.scope === 'workspace' ? 'workspace' : 'personal';
    let target: SpaceRecord | undefined;
    if (scope === 'workspace') {
      if (!home?.workspaceId) throw new McpToolError('This page is not in a workspace space; use scope "personal".');
      target = home;
    } else {
      target = home && !home.workspaceId ? home : spaces.find((x) => !x.workspaceId);
      if (!target) throw new McpToolError('No personal space to keep the template in. Create one with create_space, or use scope "workspace".');
    }
    const recs = (await s.query({ type: 'page', spaceId: page.spaceId })).filter(isLivePage);
    const top = (await s.query({ type: 'page', spaceId: target.id })).filter((r): r is PageRecord => isLivePage(r) && r.parentId === null).sort(bySort);
    const cat = optStr(a.category);
    const out = saveAsTemplate(page, recs, {
      userId: s.userId, spaceId: target.id, name: optStr(a.name), description: optStr(a.description),
      category: (['tasks', 'school', 'career', 'projects', 'personal', 'knowledge'].includes(cat ?? '') ? cat : 'projects') as TemplateCategory,
      sortKey: keyBetween(top[top.length - 1]?.sortKey ?? null, null),
    });
    const all = [out.root, ...out.children];
    const writes: Writes = all.map((p) => ({ type: 'page' as const, id: p.id, spaceId: target.id, patch: p as unknown as Record<string, unknown> }));
    for (let k = 0; k < writes.length; k += 200) await s.write(writes.slice(k, k + 200));
    return { saved: { template_id: `page:${out.root.id}`, name: out.root.title, scope, space: target.name, records: all.length }, hint: 'create_from_template {template: template_id} makes a fresh copy.' };
  },
} satisfies Partial<Record<McpOpName, ToolFn>>;

function allCapabilities(s: RecordSource) {
  return mcpCapabilities(s);
}

// ── merged registry (exhaustive: a missing tool is a type error) ────────────
const TOOLS: Record<McpOpName, ToolFn> = { ...TOOLS_CORE, ...TOOLS_WAVE2, ...TOOLS_TEMPLATES };
/** Per-operation schemas (the 99 legacy tools). Not sent to clients; used by `help` and the docs. */
export const MCP_OP_DEFS: McpToolDef[] = [
  ...DEFS_CORE.filter((d) => !DEFS_WAVE2.some((w) => w.name === d.name)),
  ...DEFS_WAVE2,
  ...DEFS_TEMPLATES,
];

// ═════════════════════════════════════════════════════════════════════════════
// Two-tool surface: monolith_read / monolith_write  { op, args? }
// Token budget matters: these two defs are everything a client loads per prompt.
// Per-op docs come from `help`, generated from MCP_OP_DEFS above.
// ═════════════════════════════════════════════════════════════════════════════
type OpKind = 'r' | 'w';
const OP_DEF = new Map<string, McpToolDef>(MCP_OP_DEFS.map((d) => [d.name, d]));
const READ_RE = /^(list_|get_|search_|query_|find_|export_|browse_)|^whoami$/;
export function opKind(op: McpOpName): OpKind { return READ_RE.test(op) ? 'r' : 'w'; }
const PRESENCE_OPS = new Set<string>(['presence_start', 'presence_update', 'presence_end', 'claim_task', 'finish_task']);

/** Short display names (also accepted as input). Legacy names keep working. */
const SHORT: Partial<Record<McpOpName, string>> = {
  search_pages: 'search', query_database: 'query_db', get_database_schema: 'schema', export_page_markdown: 'export_md',
  list_ai_activity: 'activity', create_database_row: 'add_row', update_database_row: 'update_row', delete_database_row: 'delete_row',
  bulk_update_rows: 'bulk_update', add_task_note: 'note',
};
/** Extra input-only aliases. */
const EXTRA_ALIASES: Record<string, McpOpName> = {
  claim: 'claim_task', finish: 'finish_task', tasks: 'list_tasks', todo: 'find_work', work: 'find_work', spaces: 'list_spaces', pages: 'list_pages',
  page: 'get_page', read_page: 'get_page', workspaces: 'list_workspaces', templates: 'list_templates', notifications: 'list_notifications',
  notify: 'notify_user', devices: 'list_devices', last_activity: 'get_last_activity', recent: 'list_recent', trash: 'list_trash',
  members: 'list_members', settings: 'get_settings', profile: 'get_profile', backups: 'list_backups', me: 'whoami', complete: 'complete_task',
  query: 'query_database', create_row: 'create_database_row', update_task: 'update_database_row', status: 'presence_update',
};
const ALIAS = new Map<string, McpOpName>();
for (const op of MCP_OP_DEFS.map((d) => d.name as McpOpName)) ALIAS.set(op, op);
for (const [op, short] of Object.entries(SHORT)) ALIAS.set(short!, op as McpOpName);
for (const [k, op] of Object.entries(EXTRA_ALIASES)) if (!ALIAS.has(k)) ALIAS.set(k, op);
const disp = (op: McpOpName) => SHORT[op] ?? op;

export function resolveOp(name: string): McpOpName | undefined {
  const k = name.trim().toLowerCase().replace(/[\s.-]+/g, '_');
  return ALIAS.get(k);
}

const OP_GROUPS: [string, McpOpName[]][] = [
  ['Tasks', ['find_work', 'list_tasks', 'claim_task', 'finish_task', 'add_task_note', 'create_task', 'complete_task']],
  ['Pages', ['search_pages', 'get_page', 'list_pages', 'export_page_markdown', 'list_recent', 'list_trash', 'create_page', 'update_page', 'move_page', 'duplicate_page', 'delete_page', 'restore_page', 'pin_page', 'unpin_page']],
  ['Databases', ['query_database', 'get_database_schema', 'create_database_row', 'update_database_row', 'bulk_update_rows', 'delete_database_row', 'create_database', 'add_property', 'update_property', 'delete_property', 'create_view', 'update_view', 'delete_view', 'set_active_view', 'add_row_template', 'delete_row_template']],
  ['Templates', ['list_templates', 'create_from_template', 'save_as_template']],
  ['AI & people', ['whoami', 'list_ai_activity', 'presence_start', 'presence_update', 'presence_end', 'list_notifications', 'mark_notifications_read', 'notify_user', 'list_devices', 'get_last_activity']],
  ['Spaces', ['list_spaces', 'get_space', 'list_members', 'list_join_requests', 'create_space', 'update_space', 'delete_space', 'join_space', 'leave_space', 'set_member_role', 'remove_member', 'approve_join_request', 'deny_join_request', 'rotate_invite_code']],
  ['Workspaces', ['list_workspaces', 'get_workspace', 'list_workspace_members', 'list_workspace_requests', 'list_invites', 'browse_workspace_spaces', 'create_workspace', 'update_workspace', 'delete_workspace', 'join_workspace', 'leave_workspace', 'set_workspace_role', 'remove_workspace_member', 'approve_workspace_request', 'deny_workspace_request', 'invite_to_workspace', 'accept_invite', 'decline_invite', 'transfer_workspace', 'request_space_access', 'switch_workspace']],
  ['Settings & assets', ['get_settings', 'get_profile', 'update_home', 'update_theme', 'set_inbox_database', 'update_profile', 'upload_asset', 'set_icon', 'set_banner']],
  ['Desktop only', ['list_backups', 'create_backup', 'restore_backup', 'sync_now', 'google_calendar_sync_now', 'list_calendar_feeds', 'subscribe_calendar_url', 'sync_calendar_feed', 'remove_calendar_feed', 'list_onedrive', 'open_onedrive_file']],
];
export const MCP_OP_GROUPS: readonly [string, readonly McpOpName[]][] = OP_GROUPS;

const READ_INDEX: McpOpName[] = ['find_work', 'list_tasks', 'search_pages', 'get_page', 'list_pages', 'query_database', 'get_database_schema', 'list_spaces', 'list_workspaces', 'list_ai_activity', 'whoami'];
const WRITE_INDEX: McpOpName[] = ['create_page', 'update_page', 'create_database_row', 'update_database_row', 'create_task', 'add_task_note', 'move_page', 'delete_page'];
const N_READ = MCP_OP_DEFS.filter((d) => opKind(d.name as McpOpName) === 'r').length;
const N_WRITE = MCP_OP_DEFS.length - N_READ;
const OP_SCHEMA = { type: 'object', properties: { op: { type: 'string' }, args: { type: 'object' } }, required: ['op'] };

/** The ONLY tool definitions clients see (tools/list on the server and the desktop endpoint). */
export const MCP_TOOL_DEFS: McpToolDef[] = [
  {
    name: 'monolith_read',
    description: `Read the user's Monolith notes/tasks; only when asked. Ops: ${READ_INDEX.map(disp).join(', ')} +${N_READ - READ_INDEX.length}. op "help" (args {op?}) lists all ops/args.`,
    inputSchema: OP_SCHEMA,
  },
  {
    name: 'monolith_write',
    description: `Change Monolith. Tasks: claim_task {task}, then finish_task {task, outcome: done|implemented_untested|bugged|blocked, summary}. Ops: ${WRITE_INDEX.map(disp).join(', ')} +${N_WRITE - WRITE_INDEX.length} (see help).`,
    inputSchema: OP_SCHEMA,
  },
];

// ── help ────────────────────────────────────────────────────────────────────
type JS = { type?: string; enum?: string[]; items?: JS; description?: string; properties?: Record<string, JS>; required?: string[] };
const propsOf = (op: McpOpName) => ((OP_DEF.get(op)!.inputSchema as JS).properties ?? {}) as Record<string, JS>;
const requiredOf = (op: McpOpName) => new Set(((OP_DEF.get(op)!.inputSchema as JS).required ?? []) as string[]);
function typeStr(p: JS): string {
  if (p.enum) return p.enum.length <= 8 ? p.enum.join('|') : p.enum.slice(0, 6).join('|') + '|…';
  if (p.type === 'boolean') return 'bool';
  if (p.type === 'integer' || p.type === 'number') return 'num';
  if (p.type === 'array') return p.items?.enum ? `[${typeStr(p.items)}]` : p.items?.type === 'object' ? '[{…}]' : '[str]';
  if (p.type === 'object') return 'obj';
  return '';
}
export function opSignature(op: McpOpName): string {
  const req = requiredOf(op);
  const parts = Object.entries(propsOf(op)).map(([k, p]) => { const t = typeStr(p); return `${k}${req.has(k) ? '' : '?'}${t ? `: ${t}` : ''}`; });
  return `${disp(op)}(${parts.join(', ')})`;
}
const EXAMPLES: Partial<Record<McpOpName, Args>> = {
  find_work: { query: 'bugs on golf' }, list_tasks: { filter: 'today' }, search_pages: { query: 'roadmap' }, get_page: { page_id: '#a1b2c3' },
  list_pages: { space_id: 'Golf' }, query_database: { database_id: 'Golf bugs', filters: [{ property: 'Status', op: 'equals', value: 'Open' }] },
  claim_task: { task: 'scorecard crash' }, finish_task: { task: '#a1b2c3', outcome: 'implemented_untested', summary: 'Guarded null; needs device test' },
  add_task_note: { task: '#a1b2c3', markdown: 'Root cause: null deref in save()' }, create_task: { title: 'Fix login loop', due: 'tomorrow', priority: 'High' },
  create_page: { space_id: 'Golf', title: 'Session notes', markdown: '## Summary\n…' }, update_page: { page_id: '#a1b2c3', markdown: '- [ ] follow-up', mode: 'append' },
  create_database_row: { database_id: 'Golf bugs', title: 'Crash on save', properties: { Status: 'Open', Severity: 'S2' } },
  update_database_row: { row_id: '#a1b2c3', properties: { Status: 'In progress' } }, list_ai_activity: { space: 'golf' },
  presence_update: { status: 'Running tests', phase: 'testing' }, invite_to_workspace: { workspace: 'Blackgate', login: 'sam@example.com' },
  get_last_activity: { device: 'laptop' },
};
function placeholder(k: string, p: JS): unknown {
  if (p.enum) return p.enum[0];
  if (p.type === 'boolean') return true;
  if (p.type === 'integer' || p.type === 'number') return 1;
  if (p.type === 'array') return [];
  if (k === 'properties') return { Status: 'In progress' };
  if (p.type === 'object') return {};
  if (/(_id|^page|^task|^invite)$/.test(k)) return '#a1b2c3';
  if (k === 'markdown') return '## Notes';
  if (/space|workspace|database/.test(k)) return 'Golf';
  return k === 'user' ? 'sam' : `<${k}>`;
}
function opExample(op: McpOpName): string {
  const props = propsOf(op);
  const args = EXAMPLES[op] ?? Object.fromEntries([...requiredOf(op)].map((k) => [k, placeholder(k, props[k] ?? {})]));
  return JSON.stringify(Object.keys(args).length ? { op: disp(op), args } : { op: disp(op) });
}
function purpose(op: McpOpName): string {
  const d = OP_DEF.get(op)!.description.replace(/^Optional: (\w)/, (_m, c: string) => c.toUpperCase());
  const first = d.split(/(?<=[a-z)"])\. |: /)[0]!.replace(/\.$/, '');
  return first.length > 60 ? first.slice(0, 57).replace(/\s+\S*$/, '') + '…' : first;
}
export function opHelp(op: McpOpName): string {
  const props = propsOf(op);
  const notes = Object.entries(props).filter(([k, p]) => p.type === 'object' || p.type === 'array' || k === 'markdown' || k === 'mode').map(([k, p]) => `  ${k}: ${(p.description ?? '').slice(0, 170)}`);
  const alias = SHORT[op] ? ` (alias ${op})` : '';
  return [`${opSignature(op)} · ${opKind(op) === 'r' ? 'monolith_read' : 'monolith_write'}${alias}`, OP_DEF.get(op)!.description, ...notes, `e.g. ${opExample(op)}`].join('\n');
}
const KEY_PURPOSE: Partial<Record<McpOpName, string>> = {
  find_work: 'open tasks by status/priority', list_tasks: 'by due: today|overdue|upcoming', claim_task: 'assign, In progress, live session',
  finish_task: 'honest outcome, ends session', add_task_note: 'note on a task', create_task: 'quick task to Inbox',
  search_pages: 'full text', get_page: 'markdown + props', list_pages: 'page tree', create_page: 'from markdown',
  update_page: 'append|replace|section', query_database: 'rows by filters', get_database_schema: 'props/views',
  create_database_row: 'new row', update_database_row: 'props/body', whoami: 'user, workspaces, client',
  list_ai_activity: 'AIs live + last active', get_last_activity: '"what was I working on"', list_templates: 'gallery',
};
/** `help` with no op: grouped op names (short purposes for the main ones). verbose = one-line purpose for every op. */
export function helpOverview(verbose = false): string {
  const out = ['Monolith ops (* = monolith_write). help {op} → args; help {op:"all"} → purposes. Ids #a1b2c3; names fuzzy; any op takes limit, fields, full.'];
  for (const [title, ops] of OP_GROUPS) {
    const items = ops.map((o) => { const pp = verbose ? purpose(o) : KEY_PURPOSE[o]; return `${disp(o)}${opKind(o) === 'w' ? '*' : ''}${pp ? ` (${pp})` : ''}`; });
    out.push(`${title}: ${items.join(verbose ? '; ' : ', ')}`);
  }
  return out.join('\n');
}

// ── forgiving helpers ───────────────────────────────────────────────────────
function loose(x: string): string { return x.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, ''); }
function lev(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m || !n) return m || n;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n]!;
}
/** Closest item by edit distance (whole name or any word of it), or undefined when nothing is close. */
function nearest<T>(q: string, items: readonly T[], name: (t: T) => string): T | undefined {
  const lq = loose(q);
  if (!lq) return undefined;
  let best: T | undefined, bd = Infinity;
  for (const it of items) {
    const nm = name(it);
    const cands = [loose(nm), ...nm.split(/[\s/·_-]+/).map(loose)].filter(Boolean);
    const d = Math.min(...cands.map((c) => lev(lq, c)));
    if (d < bd) { bd = d; best = it; }
  }
  return bd <= Math.max(1, Math.floor(lq.length / 3)) ? best : undefined;
}

// ── short ids (#a1b2c3) ─────────────────────────────────────────────────────
const shortMaps = new Map<string, Map<string, string>>();
const ID_KEY_RE = /(^id$|_id$|Id$|^ids$|_ids$|^active_workspace$)/;
function isIdLike(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{16,40}$/.test(v) && /[A-Z0-9]/.test(v) && !/^[a-z]+(-[a-z0-9]+)+$/.test(v);
}
function shortMap(s: RecordSource) {
  let m = shortMaps.get(s.userId);
  if (!m) { m = new Map(); shortMaps.set(s.userId, m); if (shortMaps.size > 2000) shortMaps.delete(shortMaps.keys().next().value!); }
  return m;
}
export function shortId(s: RecordSource, id: string): string {
  const m = shortMap(s);
  let n = 6, k = `#${id.slice(0, n)}`;
  while (m.has(k) && m.get(k) !== id && n < id.length) { n += 2; k = `#${id.slice(0, n)}`; }
  if (m.size > 50_000) m.clear();
  m.set(k, id);
  return k;
}
const SHORT_RE = /^#[A-Za-z0-9_-]{4,40}$/;
async function expandShort(s: RecordSource, v: string, strict = true): Promise<string> {
  const hit = shortMap(s).get(v);
  if (hit) return hit;
  const pre = v.slice(1);
  const pool: { id: string }[] = [...(await s.listSpaces()), ...(await s.query({ type: 'page', includeDeleted: true }))];
  const ids = [...new Set(pool.map((r) => r.id).filter((id) => id.startsWith(pre)))];
  if (ids.length === 1) { shortMap(s).set(v, ids[0]!); return ids[0]!; }
  if (!strict) return v;
  throw new McpToolError(ids.length ? `id ${v} is ambiguous; use more characters.` : `unknown id ${v}. Look it up again (ids come from find_work/search).`, ids.length ? 'invalid' : 'not_found');
}

// ── arg normalization ───────────────────────────────────────────────────────
const ARG_ALIASES: Record<string, string[]> = {
  space: ['space_id'], space_id: ['space'], database: ['database_id'], database_id: ['database'], db: ['database_id', 'database'],
  page: ['page_id', 'target_id', 'row_id', 'task'], page_id: ['row_id', 'task_id', 'target_id', 'page', 'task'], row: ['row_id', 'page_id', 'task_id', 'task'],
  row_id: ['page_id', 'task_id', 'task'], task_id: ['task', 'row_id', 'page_id'], task: ['task_id', 'row_id', 'page_id'],
  id: ['page_id', 'row_id', 'task_id', 'task', 'database_id', 'space_id', 'target_id', 'backup_id', 'invite', 'workspace', 'template'],
  mine: ['mine_only'], unread: ['unread_only'], body: ['markdown', 'summary'], content: ['markdown'], md: ['markdown'], text: ['markdown', 'body', 'query'],
  note: ['markdown', 'summary'], parent: ['parent_id'], props: ['properties'], name: ['title'], title: ['name'], q: ['query'], search: ['query'],
  workspace_id: ['workspace'], ws: ['workspace'], user_id: ['user'], to: ['user'], who: ['user'], message: ['body'], result: ['outcome'],
  due_date: ['due'], date: ['due'],
};
const GENERIC_ARGS = new Set(['fields', 'full', 'json', 'limit']);
const WS_SCOPED_OPS = new Set<string>(['find_work', 'list_tasks', 'search_pages', 'query_database', 'list_pages', 'list_ai_activity']);
const SPECIAL_REFS = new Set(['home', 'root', 'none', 'null', 'personal', 'me', 'all']);
const PAGE_KEYS = new Set(['page_id', 'parent_id', 'row_id', 'task_id', 'target_id', 'before_id', 'after_id', 'database_id', 'page']);
const SPACE_KEYS = new Set(['space_id', 'space']);
const SHORTABLE_KEYS = /(_id$|^ids$|^page$|^task$|^user$|^invite$|^space$|^database$|^workspace$|^target$)/;
interface RenderOpts { fields?: string[]; full: boolean; json: boolean; cap: number; args: Args }

const snake = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
function coerce(op: McpOpName, k: string, v: unknown, p: JS): unknown {
  if (p.enum && typeof v === 'string' && !p.enum.includes(v)) {
    const lv = loose(v);
    const hit = p.enum.find((e) => loose(e) === lv) ?? (p.enum.filter((e) => loose(e).startsWith(lv)).length === 1 ? p.enum.find((e) => loose(e).startsWith(lv)) : undefined) ?? nearest(v, p.enum, (e) => e);
    if (!hit) throw new McpToolError(`${disp(op)}: ${k} must be ${p.enum.join('|')} (got '${v}').`);
    return hit;
  }
  if (p.type === 'boolean' && typeof v === 'string') return /^(true|yes|y|1|on)$/i.test(v);
  if ((p.type === 'integer' || p.type === 'number') && typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
  if (p.type === 'array' && typeof v === 'string') {
    if (v.trim().startsWith('[')) { try { return JSON.parse(v); } catch { /* fall through */ } }
    return p.items?.type === 'object' ? v : v.split(',').map((x) => x.trim()).filter(Boolean);
  }
  if (p.type === 'object' && typeof v === 'string' && v.trim().startsWith('{')) { try { return JSON.parse(v); } catch { /* keep */ } }
  return v;
}

interface Ctx { pages?: PageRecord[]; spaces?: SpaceRecord[] }
async function ctxPages(s: RecordSource, c: Ctx) {
  c.spaces ??= await liveSpaces(s);
  if (!c.pages) { c.pages = []; for (const sp of c.spaces) for (const r of await s.query({ type: 'page', spaceId: sp.id })) if (isLivePage(r)) c.pages.push(r); }
  return c.pages;
}
async function resolveSpaceRef(s: RecordSource, v: string, c: Ctx, within?: Set<string>): Promise<string> {
  if (v.startsWith('user:')) return v;
  const rec = await s.get(v);
  if (rec?.type === 'space') return v;
  c.spaces ??= await liveSpaces(s);
  const pool = within ? c.spaces.filter((x) => within.has(x.id)) : c.spaces;
  const lv = v.toLowerCase();
  const exact = pool.filter((x) => x.name.toLowerCase() === lv);
  const scored = exact.length ? exact.map((x) => ({ x, sc: 100 })) : pool.map((x) => ({ x, sc: fuzzy(v, x.name) })).filter((y) => y.sc >= 50).sort((a, b) => b.sc - a.sc);
  const ties = scored.filter((y) => y.sc === scored[0]?.sc);
  if (ties.length === 1) return ties[0]!.x.id;
  if (ties.length > 1) {
    const loc = await locator(s);
    throw new McpToolError(`'${v}' matches several spaces: ${ties.slice(0, 5).map((y) => `${shortId(s, y.x.id)} ${loc(y.x.id)}`).join('; ')}. Pass workspace or the id.`);
  }
  const near = nearest(v, pool, (x) => x.name);
  throw new McpToolError(near ? `no space matching '${v}' — did you mean '${near.name}'?` : `no space matching '${v}'. Spaces: ${c.spaces.slice(0, 8).map((x) => x.name).join(', ') || 'none'}.`, 'not_found');
}
async function resolvePageRef(s: RecordSource, key: string, v: string, scopeSpace: string | undefined, c: Ctx, within?: Set<string>): Promise<string> {
  if (SPECIAL_REFS.has(v.toLowerCase())) return v;
  if (await s.get(v)) return v;
  const pages = await ctxPages(s, c);
  const byId = new Map(pages.map((p) => [p.id, p]));
  const isRow = (p: PageRecord) => !!p.parentId && byId.get(p.parentId)?.kind === 'database';
  let pool = key === 'database_id' ? pages.filter((p) => p.kind === 'database') : key === 'row_id' || key === 'task_id' ? pages.filter(isRow) : pages;
  if (scopeSpace && key === 'database_id') pool = pool.filter((p) => p.spaceId === scopeSpace);
  else if (within) pool = pool.filter((p) => within.has(p.spaceId));
  if (key === 'target_id') { const sp = (c.spaces ?? []).find((x) => x.name.toLowerCase() === v.toLowerCase()); if (sp) return sp.id; }
  const noun = key === 'database_id' ? 'database' : isRowKey(key) ? 'task/row' : 'page';
  const amb = async (list: PageRecord[]) => {
    const loc = await locator(s);
    return new McpToolError(`'${v}' matches several ${noun}s: ${list.slice(0, 5).map((p) => `${shortId(s, p.id)} ${p.title || 'Untitled'} ${loc(p.spaceId) ?? ''}`.trim()).join('; ')}. Pass the id (or workspace).`);
  };
  const lv = v.trim().toLowerCase();
  const exact = pool.filter((p) => (p.title || '').toLowerCase() === lv);
  if (exact.length === 1) return exact[0]!.id;
  if (exact.length > 1) throw await amb(exact);
  const scored = pool.map((p) => ({ p, sc: fuzzy(v, p.title || '') })).filter((x) => x.sc >= 50).sort((a, b) => b.sc - a.sc);
  if (scored.length) {
    const ties = scored.filter((x) => x.sc === scored[0]!.sc);
    if (ties.length === 1) return ties[0]!.p.id;
    throw await amb(ties.map((x) => x.p));
  }
  if (/^[A-Za-z0-9_-]{12,}$/.test(v)) return v; // id-shaped: let the op report it
  const near = nearest(v, pool, (p) => p.title || '');
  throw new McpToolError(`no ${noun} matching '${v}'${near ? ` — did you mean '${near.title}'?` : '. Try search.'}`, 'not_found');
}
const isRowKey = (k: string) => k === 'row_id' || k === 'task_id';

async function normalizeArgs(op: McpOpName, raw: Args, s: RecordSource): Promise<{ a: Args; opts: RenderOpts }> {
  const props = propsOf(op);
  const a: Args = {};
  const opts: RenderOpts = { full: false, json: false, cap: 10, args: a };
  const unknown: string[] = [];
  for (const [k0, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    const k1 = snake(k0);
    if (k1 === 'fields' && !props.fields) { opts.fields = (Array.isArray(v) ? v.map(String) : String(v).split(',')).map((x) => x.trim()).filter(Boolean); continue; }
    if (k1 === 'full' && !props.full) { opts.full = v === true || v === 'true'; continue; }
    if (k1 === 'json' && !props.json) { opts.json = v === true || v === 'true'; continue; }
    if (k1 === 'limit' && !props.limit) { const n = Number(v); if (Number.isFinite(n) && n > 0) opts.cap = Math.min(500, Math.round(n)); continue; }
    const key = k1 in props ? k1 : (ARG_ALIASES[k1] ?? []).find((c) => c in props && !(c in a) && !(c in raw));
    if (!key) { if (!GENERIC_ARGS.has(k1)) unknown.push(k0); continue; }
    a[key] = coerce(op, key, v, props[key]!);
  }
  if (unknown.length) throw new McpToolError(`${disp(op)}: unknown arg ${unknown.map((x) => `'${x}'`).join(', ')}. Usage: ${opSignature(op)}`);
  const missing = [...requiredOf(op)].filter((k) => k !== 'confirm' && (a[k] === undefined || a[k] === ''));
  if (missing.length) throw new McpToolError(`${disp(op)} needs ${missing.join(', ')}. Usage: ${opSignature(op)}`);
  if (props.limit && a.limit !== undefined) { const n = Number(a.limit); if (Number.isFinite(n)) opts.cap = Math.max(opts.cap, n); }
  else if (props.limit && op !== 'bulk_update_rows') a.limit = opts.cap;
  // ids and names
  const c: Ctx = {};
  for (const [k, v] of Object.entries(a)) {
    if (typeof v === 'string' && SHORT_RE.test(v) && SHORTABLE_KEYS.test(k)) a[k] = await expandShort(s, v, true);
    else if (Array.isArray(v) && SHORTABLE_KEYS.test(k)) a[k] = await Promise.all(v.map((x) => (typeof x === 'string' && SHORT_RE.test(x) ? expandShort(s, x, true) : x)));
    else if (typeof v === 'string' && SHORT_RE.test(v)) { const hit = shortMap(s).get(v); if (hit) a[k] = hit; }
  }
  // Read ops span Personal + every workspace; their `workspace` arg narrows fuzzy space/page names.
  const within = WS_SCOPED_OPS.has(op) && typeof a.workspace === 'string' ? (await wsFilterSpaces(s, a.workspace)).spaceIds : undefined;
  for (const k of Object.keys(a)) if (SPACE_KEYS.has(k) && typeof a[k] === 'string' && a[k]) a[k] = await resolveSpaceRef(s, a[k] as string, c, within);
  const scope = typeof a.space_id === 'string' ? a.space_id : typeof a.space === 'string' ? a.space : undefined;
  for (const k of Object.keys(a)) if (PAGE_KEYS.has(k) && typeof a[k] === 'string' && a[k]) a[k] = await resolvePageRef(s, k, a[k] as string, scope, c, within);
  return { a, opts };
}

// ── compact rendering ───────────────────────────────────────────────────────
const MAX_BODY = 2000;
const NO_CAP_KEYS = new Set(['properties', 'views', 'options', 'schema', 'columns', 'capabilities', 'changed', 'databases']);
const ISO_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2}(\.\d+)?)?Z$/;
function compactValue(v: unknown, key: string, s: RecordSource, o: RenderOpts): unknown {
  if (v === null || v === undefined || v === '') return undefined;
  if (typeof v === 'string') {
    if (ID_KEY_RE.test(key) && isIdLike(v)) return shortId(s, v);
    const m = ISO_RE.exec(v);
    if (m) return `${m[1]} ${m[2]}Z`;
    if (!o.full && (key === 'markdown' || key === 'content' || key === 'body') && v.length > MAX_BODY) return `${v.slice(0, MAX_BODY)}\n…[+${v.length - MAX_BODY} chars; pass full:true]`;
    return v;
  }
  if (Array.isArray(v)) {
    const out = v.map((x) => compactValue(x, ID_KEY_RE.test(key) ? key : '', s, o)).filter((x) => x !== undefined);
    return out.length ? out : undefined;
  }
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) { const c = compactValue(x, k, s, o); if (c !== undefined) out[k] = c; }
    return Object.keys(out).length ? out : undefined;
  }
  return v;
}
function pick(x: unknown, fields: string[]): unknown {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return x;
  const o = x as Record<string, unknown>;
  return Object.fromEntries(Object.entries(o).filter(([k]) => k === 'id' || fields.includes(k)));
}
function capTop(v: Record<string, unknown>, o: RenderOpts) {
  const arrays = Object.entries(v).filter(([k, x]) => Array.isArray(x) && !NO_CAP_KEYS.has(k));
  for (const [k, x] of arrays) {
    let list = x as unknown[];
    const more = list.length - o.cap;
    if (more > 0) { list = list.slice(0, o.cap); v[arrays.length === 1 ? 'more' : `more_${k}`] = more; }
    if (o.fields) list = list.map((it) => pick(it, o.fields!));
    v[k] = list;
  }
  if (typeof v.total === 'number' && typeof v.returned === 'number') {
    if (v.total > v.returned && v.more === undefined) v.more = v.total - v.returned;
    delete v.returned;
  }
}
function dueStr(d: unknown, overdue: unknown): string {
  const t = typeof d === 'string' ? d : d && typeof d === 'object' ? String((d as { start?: string }).start ?? '') : '';
  return t ? `due ${t.replace('T', ' ')}${overdue ? '!' : ''}` : '';
}
function fmtFindWork(raw: Record<string, unknown>, s: RecordSource, o: RenderOpts): string {
  if (raw.ambiguous) return `"${raw.ambiguous}" matches: ${(raw.candidates as string[]).join(', ')}. ${raw.hint}`;
  const groups = (raw.groups ?? []) as { status: string; tasks: Record<string, unknown>[] }[];
  const dbs = (raw.databases ?? []) as string[];
  const shown = groups.reduce((n, g) => n + g.tasks.length, 0);
  const total = Number(raw.total ?? shown);
  const which = String(o.args.status ?? 'open');
  const head = [`${total} ${which === 'all' ? 'tasks' : which === 'inProgress' ? 'in progress' : 'open'}`, raw.kind !== 'any' ? String(raw.kind) : '', dbs.length === 1 ? dbs[0]! : dbs.length ? `${dbs.length} lists` : '', total > shown ? `more: ${total - shown}` : ''].filter(Boolean).join(' · ');
  const lines = [head];
  const places = new Set(groups.flatMap((g) => g.tasks.map((t) => t.where)));
  for (const g of groups) {
    lines.push(`${g.status}:`);
    for (const t of g.tasks) {
      const la = t.last_ai as { who?: string; agent?: string; when?: string; outcome?: string } | undefined;
      const assignee = Array.isArray(t.assignee) ? (t.assignee as string[]).join(',') : '';
      lines.push([`${shortId(s, String(t.id))} ${t.title}`, t.priority, dueStr(t.due, t.overdue), assignee, places.size > 1 ? `${t.database} ${t.where}` : dbs.length > 1 ? t.database : '',
        t.ai_working ? `AI: ${t.ai_working}` : la ? `last AI: ${la.agent} ${la.when}${la.outcome ? ` ${la.outcome}` : ''}` : ''].filter(Boolean).join(' · '));
    }
  }
  if (raw.hint) lines.push(String(raw.hint));
  return lines.join('\n');
}
function fmtTasks(raw: Record<string, unknown>, s: RecordSource): string {
  const tasks = (raw.tasks ?? []) as Record<string, unknown>[];
  const total = Number(raw.total ?? tasks.length);
  const dbs = new Set(tasks.map((t) => t.database));
  const places = new Set(tasks.map((t) => t.where));
  const lines = [`${total} ${raw.filter} (today ${raw.today})${total > tasks.length ? ` · more: ${total - tasks.length}` : ''}${dbs.size === 1 && tasks.length ? ` · ${[...dbs][0]} ${tasks[0]!.where ?? ''}`.trimEnd() : ''}`];
  for (const t of tasks) {
    const assignee = Array.isArray(t.assignee) ? (t.assignee as string[]).join(',') : t.assignee;
    lines.push([`${shortId(s, String(t.id))} ${t.done ? '✓ ' : ''}${t.title}`, t.status, t.priority, dueStr(t.due, t.overdue), assignee, places.size > 1 ? `${t.database} ${t.where}` : dbs.size > 1 ? t.database : ''].filter(Boolean).join(' · '));
  }
  return lines.join('\n');
}
function render(op: McpOpName, raw: unknown, o: RenderOpts, s: RecordSource): string {
  if (typeof raw === 'string') return !o.full && raw.length > MAX_BODY * 2 ? `${raw.slice(0, MAX_BODY * 2)}\n…[+${raw.length - MAX_BODY * 2} chars; pass full:true]` : raw;
  const textOk = !o.json && !o.fields && raw && typeof raw === 'object' && !('error' in raw);
  if (textOk && op === 'find_work') return fmtFindWork(raw as Record<string, unknown>, s, o);
  if (textOk && op === 'list_tasks') return fmtTasks(raw as Record<string, unknown>, s);
  const c = compactValue(raw, '', s, o);
  if (c === undefined) return 'ok';
  if (Array.isArray(c)) { const box = { items: c } as Record<string, unknown>; capTop(box, o); return JSON.stringify(box); }
  if (typeof c === 'object') {
    const v = c as Record<string, unknown>;
    if (op !== 'whoami') delete v.capabilities;
    capTop(v, o);
    return JSON.stringify(v);
  }
  return String(c);
}

/**
 * monolith_read / monolith_write dispatcher. Returns compact text. `hooks.raw` (tests) receives
 * the op's raw result before compaction.
 */
export async function mcpDispatch(tool: 'monolith_read' | 'monolith_write', input: unknown, s: RecordSource, hooks?: { raw?: (op: McpOpName, raw: unknown) => void }): Promise<string> {
  const inp = (input && typeof input === 'object' ? input : {}) as Args;
  let args: unknown = inp.args;
  if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
  const a0: Args = { ...((args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Args) };
  for (const [k, v] of Object.entries(inp)) if (k !== 'op' && k !== 'args' && !(k in a0)) a0[k] = v; // flattened args are fine too
  const name = typeof inp.op === 'string' ? inp.op.trim() : '';
  if (!name || /^help$/i.test(name)) {
    const which = typeof a0.op === 'string' ? a0.op : typeof a0.name === 'string' ? a0.name : '';
    if (!which) return helpOverview();
    if (/^all$/i.test(which)) return helpOverview(true);
    const op = resolveOp(which);
    if (!op) throw new McpToolError(unknownOp(which));
    return opHelp(op);
  }
  const op = resolveOp(name);
  if (!op) throw new McpToolError(unknownOp(name));
  if (tool === 'monolith_read' && opKind(op) === 'w') throw new McpToolError(`'${disp(op)}' changes data: call it with monolith_write.`);
  const { a, opts } = await normalizeArgs(op, a0, s);
  let raw: unknown;
  try {
    raw = await runOpRaw(op, a, s);
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).replace(/\b[A-Za-z0-9_-]{21}\b/g, (id) => (isIdLike(id) ? shortId(s, id) : id));
    throw new McpToolError(/^Missing required argument/.test(msg) ? `${msg}. Usage: ${opSignature(op)}` : msg, e instanceof McpToolError ? e.code : 'invalid');
  }
  hooks?.raw?.(op, raw);
  if (opKind(op) === 'w' && !PRESENCE_OPS.has(op)) await touchAuto(s);
  return render(op, raw, opts, s);
}
function unknownOp(name: string): string {
  const near = nearest(name, [...ALIAS.keys()], (k) => k);
  return `unknown op '${name}'${near ? ` — did you mean '${disp(ALIAS.get(near)!)}'?` : ''}. op "help" lists ops.`;
}
