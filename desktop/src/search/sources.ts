// JS-side search sources: commands, settings tabs, people, plus the resolvers the query
// parser needs (`in:`, `by:`, `is:task`) and display helpers (breadcrumbs, option colors).
import type { AnyRecord, Color, ID, PageRecord, SpaceRecord, WorkspaceRecord } from '@monolith/shared';
import {
  fold, isBugDatabase, isTaskDatabase, matchText, words, type Candidate, type OperatorKey, type ParseContext, type ScopeMatch,
} from '@monolith/shared';
import {
  Archive, Bot, Bug, CalendarDays, FilePlus, FolderPlus, Focus, Home as HomeIcon, Inbox as InboxIcon, Info, Keyboard, KeyRound,
  LayoutDashboard, ListTodo, Palette, PanelLeft, Plug, RefreshCw, Settings, SquareKanban, Table2, User, Building2, CircleCheckBig, House,
  FileUp, FolderUp, Cloud, GitPullRequest, Bell, Eye, Plane, Gamepad2,
} from 'lucide-react';
import { GithubIcon } from '@/integrations/github/icon';
import { DiscordIcon } from '@/integrations/discord/icon';
import { isWeb } from '@/lib/bridge';
import { getState, navigate, openSettings, selectSettings, selectSpaces, selectWorkspaces, setUi, switchWorkspace, toggleSidebar, createPage } from '@/store';
import { useMembership } from '@/app/members';
import { useAiStore } from '@/store/ai';
import { CAN, IS_TOUCH, isPhone } from '@/lib/platform';

type LucideIcon = React.ComponentType<{ size?: number; strokeWidth?: number }>;

export interface CommandDef {
  id: string;
  label: string;
  icon: LucideIcon;
  hint?: string;
  keywords?: string;
  group: 'command' | 'setting';
  run: (query: string) => void;
}

const lazyActions = () => import('@/app/actions');
const lazySync = () => import('@/lib/sync');

export function commands(): CommandDef[] {
  const s = getState();
  const settings = selectSettings(s);
  const out: CommandDef[] = [
    { id: 'new-page', label: 'New page', icon: FilePlus, hint: 'Ctrl N', keywords: 'create add document note', group: 'command', run: () => void lazyActions().then((a) => a.newPage()) },
    { id: 'new-task', label: 'New task', icon: CircleCheckBig, keywords: 'todo add capture inbox', group: 'command', run: () => void newTask() },
    { id: 'new-todo', label: 'New todo list', icon: ListTodo, keywords: 'tasks database', group: 'command', run: () => void lazyActions().then((a) => a.createDatabase('todo')) },
    { id: 'new-db', label: 'New database', icon: Table2, keywords: 'table', group: 'command', run: () => void lazyActions().then((a) => a.createDatabase('blank')) },
    { id: 'new-board', label: 'New board', icon: SquareKanban, keywords: 'kanban', group: 'command', run: () => void lazyActions().then((a) => a.createDatabase('board')) },
    { id: 'new-cal', label: 'New calendar', icon: CalendarDays, keywords: 'events schedule', group: 'command', run: () => void lazyActions().then((a) => a.createDatabase('calendar')) },
    { id: 'new-bugs', label: 'New bug tracker', icon: Bug, keywords: 'issues', group: 'command', run: () => void lazyActions().then((a) => a.createDatabase('bugs')) },
    { id: 'import-md', label: 'Import Markdown files', icon: FileUp, keywords: 'md obsidian notion upload open', group: 'command', run: () => void import('@/app/importers').then((m) => m.pickAndImportMarkdown()) },
    { id: 'onedrive', label: 'Open from OneDrive', icon: Cloud, keywords: 'onedrive microsoft sharepoint cloud files docx word markdown open browse', group: 'command', run: () => void import('@/integrations/onedrive/state').then((m) => m.openOneDriveBrowser()) },
    { id: 'github', label: 'Open GitHub', icon: GithubIcon, keywords: 'git pull requests issues repositories code review dashboard', group: 'command', run: () => navigate({ name: 'github', path: '' }) },
    { id: 'discord', label: 'Open Discord', icon: DiscordIcon, keywords: 'chat messages servers dm voice call', group: 'command', run: () => navigate({ name: 'discord' }) },
    { id: 'roblox', label: 'Open Roblox analytics', icon: Gamepad2, keywords: 'roblox game analytics revenue robux players retention dau insights experience', group: 'command', run: () => navigate({ name: 'roblox' }) },
    { id: 'gowild', label: 'Open GoWild', icon: Plane, keywords: 'frontier flights fares travel airports', group: 'command', run: () => navigate({ name: 'gowild' }) },
    { id: 'github-reviews', label: 'GitHub: Review requests', icon: Eye, keywords: 'git pull request pr approve review waiting', group: 'command', run: () => navigate({ name: 'github', path: `pulls?q=${encodeURIComponent('is:open review-requested:@me')}` }) },
    { id: 'github-prs', label: 'GitHub: My pull requests', icon: GitPullRequest, keywords: 'git pr authored open', group: 'command', run: () => navigate({ name: 'github', path: 'pulls' }) },
    { id: 'github-inbox', label: 'GitHub: Notifications', icon: Bell, keywords: 'git inbox mentions unread', group: 'command', run: () => navigate({ name: 'github', path: 'notifications' }) },
    { id: 'import-folder', label: 'Import Markdown folder', icon: FolderUp, keywords: 'md obsidian vault notion directory upload', group: 'command', run: () => void import('@/app/importers').then((m) => m.pickAndImportFolder()) },
    { id: 'home', label: 'Go home', icon: HomeIcon, hint: 'Ctrl Shift H', group: 'command', run: () => navigate({ name: 'home' }) },
    { id: 'inbox', label: 'Open inbox', icon: InboxIcon, hint: 'Ctrl Shift I', keywords: 'notifications', group: 'command', run: () => navigate({ name: 'inbox' }) },
    { id: 'space', label: 'Create a space', icon: FolderPlus, group: 'command', run: () => setUi({ createSpaceOpen: true }) },
    { id: 'join', label: 'Join a space with invite code', icon: KeyRound, group: 'command', run: () => setUi({ joinSpaceOpen: true }) },
    { id: 'sidebar', label: 'Toggle sidebar', icon: PanelLeft, hint: 'Ctrl \\', keywords: 'hide show', group: 'command', run: toggleSidebar },
    { id: 'focus', label: 'Toggle focus mode', icon: Focus, hint: 'Ctrl Shift L', keywords: 'zen distraction', group: 'command', run: () => setUi({ focusMode: !getState().ui.focusMode }) },
    { id: 'sync', label: 'Sync now', icon: RefreshCw, keywords: 'refresh upload', group: 'command', run: () => void lazySync().then((m) => m.forceSync()) },
    { id: 'tour', label: 'Watch the tour', icon: Info, keywords: 'demo onboarding intro walkthrough help', group: 'command', run: () => void import('@/onboarding').then((m) => m.startDemoTour()) },
  ];
  // Switch workspace
  const active = settings?.activeWorkspaceId ?? null;
  if (active !== null) out.push({ id: 'ws:personal', label: 'Switch to Personal', icon: House, keywords: 'workspace', group: 'command', run: () => switchWorkspace(null) });
  for (const w of selectWorkspaces(s)) {
    if (w.id === active) continue;
    out.push({ id: `ws:${w.id}`, label: `Switch to ${w.name}`, icon: Building2, keywords: 'workspace organization', group: 'command', run: () => switchWorkspace(w.id) });
  }
  // Settings tabs
  const tabs: [string, string, LucideIcon, string][] = [
    ['account', 'Account', User, 'profile name email avatar sign out'],
    ['appearance', 'Appearance', Palette, 'theme accent density motion'],
    ['home', 'Home', LayoutDashboard, 'widgets banner customize'],
    ['sync', 'Sync & server', RefreshCw, 'cloud server offline'],
    ['backups', 'Backups', Archive, 'restore export import'],
    ['integrations', 'Integrations', Plug, isWeb ? 'google calendar github token' : 'google calendar onedrive sharepoint github token'],
    ['mcp', 'MCP & AI access', Bot, 'claude codex cursor agent token'],
    ['shortcuts', 'Shortcuts', Keyboard, 'keyboard hotkeys keys'],
    ['about', 'About', Info, 'version'],
  ];
  out.push({ id: 'settings', label: 'Open settings', icon: Settings, hint: 'Ctrl ,', keywords: 'preferences', group: 'setting', run: () => openSettings() });
  for (const [id, label, icon, kw] of tabs) out.push({ id: `settings:${id}`, label: `Settings: ${label}`, icon, keywords: `${kw} preferences`, group: 'setting', run: () => openSettings(id) });
  // Leave out what this platform or layout does not have, so search never offers a dead end.
  const phone = isPhone();
  const hidden = new Set<string>([
    ...(CAN.onedrive ? [] : ['onedrive']),
    ...(CAN.discord ? [] : ['discord']),
    ...(CAN.folderImport ? [] : ['import-folder']),
    ...(CAN.localAi || isWeb ? [] : ['settings:mcp']),
    ...(CAN.shortcuts ? [] : ['settings:shortcuts']),
    ...(phone ? ['sidebar', 'focus'] : []),
    ...(phone || IS_TOUCH ? ['tour'] : []),
  ]);
  return hidden.size ? out.filter((c) => !hidden.has(c.id)) : out;
}

async function newTask() {
  const s = getState();
  const st = selectSettings(s);
  let db = st?.inboxDatabaseId ? (s.records.get(st.inboxDatabaseId) as PageRecord | undefined) : undefined;
  if (!db || db.deleted) db = [...s.records.values()].find((r): r is PageRecord => r.type === 'page' && !r.deleted && !r.isTemplate && r.kind === 'database' && isTaskDatabase(r.database));
  if (!db) { const a = await lazyActions(); await a.createDatabase('todo'); return; }
  const row = await createPage({ spaceId: db.spaceId, parentId: db.id, title: '' });
  navigate({ name: 'page', id: row.id });
}

/** "Create page “…”" fallback for a query with no strong match. */
export function createPageCommand(title: string): CommandDef {
  return { id: 'create-page', label: `Create page “${title}”`, icon: FilePlus, group: 'command', run: () => void lazyActions().then((a) => a.newPage({ title })) };
}

export function commandCandidates(list: CommandDef[]): Candidate[] {
  return list.map((c) => ({ key: `cmd:${c.id}`, kind: c.group, id: c.id, title: c.label, keywords: c.keywords, bias: c.group === 'setting' ? -40 : -25 }));
}

// ── People ──────────────────────────────────────────────────────────────────
export interface Person { id: ID; name: string; username?: string; avatarAssetId: ID | null; spaces: string[] }

export function collectPeople(): Person[] {
  const map = new Map<ID, Person>();
  const add = (id: ID, name: string, avatarAssetId: ID | null, username?: string, space?: string) => {
    if (!name) return;
    const p = map.get(id) ?? { id, name, username, avatarAssetId, spaces: [] };
    if (space && !p.spaces.includes(space)) p.spaces.push(space);
    map.set(id, p);
  };
  const s = getState();
  if (s.session) add(s.session.user.id, s.session.user.name, s.session.user.avatarAssetId, s.session.user.username);
  for (const [spaceId, members] of Object.entries(useMembership.getState().members ?? {})) {
    for (const m of members) if (m.user) add(m.userId, m.user.name, m.user.avatarAssetId, m.user.username, spaceId);
  }
  for (const x of Object.values(useAiStore.getState().sessions ?? {})) add(x.userId, x.userName, x.userAvatarAssetId);
  return [...map.values()];
}

export function personName(id: ID | null | undefined, people: Person[]): string | undefined {
  if (!id) return undefined;
  return people.find((p) => p.id === id)?.name;
}

// ── Parser context (resolvers) ──────────────────────────────────────────────
function bestByName<T>(items: T[], name: (t: T) => string, q: string): T | null {
  const terms = words(fold(q)).map((w) => w.w);
  if (!terms.length) return null;
  let best: { t: T; s: number } | null = null;
  for (const t of items) {
    const m = matchText(name(t), terms);
    if (m && m.tier !== 'fuzzy' && (!best || m.score > best.s)) best = { t, s: m.score };
  }
  return best?.t ?? null;
}

export function databases(records: Map<ID, AnyRecord>): PageRecord[] {
  const out: PageRecord[] = [];
  for (const r of records.values()) if (r.type === 'page' && !r.deleted && !r.isTemplate && r.kind === 'database') out.push(r);
  return out;
}

export function parseContext(people: Person[]): ParseContext {
  const s = getState();
  const spaces = selectSpaces(s);
  const wss = selectWorkspaces(s);
  const dbs = databases(s.records);
  return {
    me: s.session?.user.id ?? null,
    resolveScope: (name): ScopeMatch | null => {
      type Opt = { label: string; m: ScopeMatch; w: number };
      const opts: Opt[] = [
        ...spaces.map((x) => ({ label: x.name, m: { label: x.name, spaceIds: [x.id] }, w: 2 })),
        ...dbs.map((x) => ({ label: x.title || 'Untitled', m: { label: x.title || 'Untitled', databaseIds: [x.id] }, w: 1 })),
        ...wss.map((x) => ({ label: x.name, m: { label: x.name, workspaceId: x.id }, w: 0 })),
        { label: 'Personal', m: { label: 'Personal', workspaceId: null }, w: -1 },
      ];
      return bestByName(opts, (o) => o.label, name)?.m ?? null;
    },
    resolvePerson: (name) => {
      const p = bestByName(people, (x) => `${x.name} ${x.username ?? ''}`, name);
      return p ? { ids: [p.id], label: p.name.split(' ')[0] ?? p.name } : null;
    },
    resolveDatabases: (kind) => dbs.filter((d) => (kind === 'bug' ? isBugDatabase(d) : isTaskDatabase(d.database))).map((d) => d.id),
  };
}

/** Value pools for operator autocomplete. */
export function suggestionValues(op: OperatorKey, people: Person[]): { value: string; hint?: string }[] {
  const s = getState();
  const dbs = databases(s.records);
  const opts = (pred: (p: { type: string; role?: string }) => boolean) => {
    const seen = new Map<string, string>();
    for (const d of dbs) for (const p of d.database?.properties ?? []) if (pred(p)) for (const o of p.options ?? []) if (!seen.has(o.name)) seen.set(o.name, d.title);
    return [...seen].map(([value, hint]) => ({ value, hint }));
  };
  switch (op) {
    case 'in': return [
      ...selectSpaces(s).map((x) => ({ value: x.name, hint: 'Space' })),
      ...dbs.map((d) => ({ value: d.title || 'Untitled', hint: 'Database' })),
      ...selectWorkspaces(s).map((w) => ({ value: w.name, hint: 'Workspace' })),
    ];
    case 'status': return opts((p) => p.role === 'status' || p.type === 'status');
    case 'priority': return opts((p) => p.role === 'priority');
    case 'label': return opts((p) => p.role === 'labels' || p.type === 'multiSelect');
    case 'assignee': case 'by': return [...(op === 'by' ? [{ value: 'me', hint: 'You' }] : []), ...people.map((p) => ({ value: p.name, hint: p.username ? `@${p.username}` : undefined }))];
    default: return [];
  }
}

// ── Display helpers ─────────────────────────────────────────────────────────
/** Workspace › Space › …parents (excluding the record itself). */
export function breadcrumb(records: Map<ID, AnyRecord>, rec: { spaceId: string; parentId?: ID | null; kind?: string }): string[] {
  const out: string[] = [];
  const space = records.get(rec.spaceId) as SpaceRecord | undefined;
  if (space && space.type === 'space') {
    const ws = space.workspaceId ? (records.get(space.workspaceId) as WorkspaceRecord | undefined) : undefined;
    out.push(ws?.name ?? 'Personal', space.name);
  } else if (rec.spaceId.startsWith('ws:')) out.push('Workspace');
  const chain: string[] = [];
  let pid = rec.parentId ?? null;
  const seen = new Set<ID>();
  while (pid && !seen.has(pid) && chain.length < 6) {
    seen.add(pid);
    const p = records.get(pid) as PageRecord | undefined;
    if (!p || p.type !== 'page') break;
    chain.unshift(p.title || 'Untitled');
    pid = p.parentId;
  }
  if (chain.length > 2) out.push(chain[0]!, '…', chain[chain.length - 1]!);
  else out.push(...chain);
  return out;
}

export function workspaceOf(records: Map<ID, AnyRecord>, spaceId: string): ID | null {
  if (spaceId.startsWith('ws:')) return spaceId.slice(3);
  const sp = records.get(spaceId);
  return sp && sp.type === 'space' ? sp.workspaceId ?? null : null;
}

/** Color of the select/status option a property match landed on (for the badge). */
export function optionColor(db: PageRecord | undefined, propName: string | undefined, text: string): Color | null {
  if (!db?.database || !propName) return null;
  const prop = db.database.properties.find((p) => p.name === propName);
  const first = text.split(', ')[0];
  return prop?.options?.find((o) => o.name === first)?.color ?? null;
}
