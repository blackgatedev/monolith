// ─────────────────────────────────────────────────────────────────────────────
// Database templates (pure TS). Owner: database agent.
// Each factory returns the database PageRecord plus starter rows; callers
// persist them in one `mutateMany` (desktop) or via the MCP RecordSource.
// ─────────────────────────────────────────────────────────────────────────────
import type {
  DatabaseSchema, DateValue, ID, Icon, PageRecord, PropertyDef, PropertyValue, SelectOption, ViewDef, ViewType,
} from './types';
import { keysAfter, newId, newPage } from './util';

export type DatabaseTemplateId = 'blank' | 'todo' | 'bugs' | 'board' | 'calendar' | 'journal';

export interface TemplateInfo { id: DatabaseTemplateId; name: string; description: string; icon: Icon }

export const DATABASE_TEMPLATES: TemplateInfo[] = [
  { id: 'todo', name: 'Tasks', description: 'Status, due dates, priority and a board by status.', icon: { type: 'lucide', name: 'CircleCheckBig' } },
  { id: 'bugs', name: 'Bug tracker', description: 'Triage, severity, owners and a reproducible report template.', icon: { type: 'lucide', name: 'Bug' } },
  { id: 'board', name: 'Board', description: 'A kanban board for anything that moves through stages.', icon: { type: 'lucide', name: 'SquareKanban' } },
  { id: 'calendar', name: 'Calendar', description: 'Events on a month grid. Syncs with Google Calendar.', icon: { type: 'lucide', name: 'CalendarDays' } },
  { id: 'journal', name: 'Journal', description: 'One entry a day, with mood and tags.', icon: { type: 'lucide', name: 'NotebookPen' } },
  { id: 'blank', name: 'Empty database', description: 'Start from a single title column.', icon: { type: 'lucide', name: 'Table2' } },
];

export interface TemplateOptions {
  spaceId: string;
  userId: ID;
  parentId?: ID | null;
  sortKey?: string;
  title?: string;
  now?: number;
}

export interface TemplateResult { database: PageRecord; rows: PageRecord[] }

// ── TipTap JSON helpers ─────────────────────────────────────────────────────
type Node = Record<string, unknown>;
const txt = (text: string, marks?: string[]): Node => ({ type: 'text', text, ...(marks ? { marks: marks.map((type) => ({ type })) } : {}) });
const p = (...parts: (string | Node)[]): Node => { const content = parts.filter((c) => c !== '').map((c) => (typeof c === 'string' ? txt(c) : c)); return { type: 'paragraph', ...(content.length ? { content } : {}) }; };
const h = (level: number, text: string): Node => ({ type: 'heading', attrs: { level }, content: [txt(text)] });
const ol = (...items: string[]): Node => ({ type: 'orderedList', attrs: { start: 1 }, content: items.map((i) => ({ type: 'listItem', content: [p(...(i ? [i] : []))] })) });
const ul = (...items: string[]): Node => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [p(...(i ? [i] : []))] })) });
const tasks = (...items: [string, boolean][]): Node => ({ type: 'taskList', content: items.map(([t, c]) => ({ type: 'taskItem', attrs: { checked: c }, content: [p(t)] })) });
const doc = (...content: Node[]): Node => ({ type: 'doc', content });

// ── Schema helpers ──────────────────────────────────────────────────────────
export const lucide = (name: string, color?: string): Icon => ({ type: 'lucide', name, ...(color ? { color } : {}) });
export const TITLE_PROPERTY: PropertyDef = { id: 'title', name: 'Name', type: 'title', icon: lucide('Type') };

export function newView(type: ViewType, name: string, extra: Partial<ViewDef> = {}): ViewDef {
  return { id: newId(10), name, type, filters: [], filterMode: 'and', sorts: [], ...extra };
}

/** Sensible defaults for a view type given a schema (group/date property). */
export function defaultViewFor(schema: DatabaseSchema, type: ViewType, name?: string): ViewDef {
  const props = schema.properties;
  const extra: Partial<ViewDef> = {};
  if (type === 'board') extra.groupBy = (props.find((x) => x.role === 'status') ?? props.find((x) => x.type === 'status' || x.type === 'select') ?? props.find((x) => x.type === 'person'))?.id ?? null;
  if (type === 'calendar' || type === 'timeline') extra.dateProperty = (props.find((x) => x.role === 'due') ?? props.find((x) => x.type === 'date'))?.id ?? null;
  if (type === 'gallery') extra.cover = 'banner';
  if (type === 'board' || type === 'gallery' || type === 'calendar') extra.cardProperties = props.filter((x) => x.type !== 'title' && x.id !== extra.groupBy && (x.role === 'priority' || x.role === 'assignee' || x.role === 'due' || x.role === 'labels')).map((x) => x.id);
  const labels: Record<ViewType, string> = { table: 'Table', board: 'Board', calendar: 'Calendar', list: 'List', gallery: 'Gallery', timeline: 'Timeline' };
  return newView(type, name ?? labels[type], extra);
}

export const opt = (id: string, name: string, color: SelectOption['color'], group?: SelectOption['group']): SelectOption => ({ id, name, color, ...(group ? { group } : {}) });

export const DAY = 86_400_000;
/** Date `days` from `now` (local midnight, or `hour` o'clock when given). */
export function at(now: number, days: number, hour?: number): DateValue {
  const d = new Date(now); d.setHours(hour ?? 0, 0, 0, 0);
  return { start: d.getTime() + days * DAY, allDay: hour === undefined };
}

export interface DatabaseSpec {
  title: string;
  icon: Icon;
  properties: PropertyDef[];
  views: (s: DatabaseSchema) => ViewDef[];
  rowTemplates?: DatabaseSchema['rowTemplates'];
  /** Row props; undefined values are dropped. */
  rows: { title: string; icon?: Icon; props: Record<ID, PropertyValue | undefined>; content?: unknown }[];
  fullWidth?: boolean;
}

/** Build a database page + rows from a declarative spec (used by page-templates.ts too). */
export function buildDatabaseFromSpec(template: string, spec: DatabaseSpec, o: TemplateOptions): TemplateResult {
  const schema: DatabaseSchema = { properties: spec.properties, views: [], activeViewId: '', rowTemplates: spec.rowTemplates ?? [] };
  schema.views = spec.views(schema);
  schema.activeViewId = schema.views[0]!.id;
  const database = newPage({
    spaceId: o.spaceId, userId: o.userId, parentId: o.parentId ?? null, kind: 'database', title: o.title ?? spec.title,
    icon: spec.icon, database: schema, template, fullWidth: spec.fullWidth ?? true, ...(o.sortKey ? { sortKey: o.sortKey } : {}),
  });
  const keys = keysAfter(null, spec.rows.length);
  const rows = spec.rows.map((r, i) => newPage({
    spaceId: o.spaceId, userId: o.userId, parentId: database.id, title: r.title, icon: r.icon ?? null,
    props: Object.fromEntries(Object.entries(r.props).filter(([, v]) => v !== undefined)) as Record<ID, PropertyValue>, content: r.content ?? null, sortKey: keys[i]!,
  }));
  return { database, rows };
}

// ── Templates ───────────────────────────────────────────────────────────────
export const STATUS_TASK = [
  opt('s-todo', 'Not started', 'gray', 'todo'),
  opt('s-planned', 'Planned', 'brown', 'todo'),
  opt('s-doing', 'In progress', 'blue', 'inProgress'),
  opt('s-untested', 'Implemented – untested', 'yellow', 'inProgress'),
  opt('s-bugged', 'Implemented – bugged', 'red', 'inProgress'),
  opt('s-review', 'In review', 'purple', 'inProgress'),
  opt('s-blocked', 'Blocked', 'orange', 'inProgress'),
  opt('s-done', 'Done', 'green', 'complete'),
  opt('s-wontdo', "Won't do", 'default', 'complete'),
];
export const PRIORITY = [opt('p-low', 'Low', 'gray'), opt('p-med', 'Medium', 'yellow'), opt('p-high', 'High', 'orange'), opt('p-urgent', 'Urgent', 'red')];

function todo(o: TemplateOptions): TemplateResult {
  const now = o.now ?? Date.now();
  const props: PropertyDef[] = [
    { ...TITLE_PROPERTY, name: 'Task' },
    { id: 'status', name: 'Status', type: 'status', role: 'status', icon: lucide('CircleDashed'), options: STATUS_TASK },
    { id: 'due', name: 'Due', type: 'date', role: 'due', icon: lucide('CalendarClock'), dateFormat: 'relative' },
    { id: 'priority', name: 'Priority', type: 'select', role: 'priority', icon: lucide('Flag'), options: PRIORITY },
    { id: 'assignee', name: 'Assignee', type: 'person', role: 'assignee', icon: lucide('UserRound') },
    { id: 'labels', name: 'Labels', type: 'multiSelect', role: 'labels', icon: lucide('Tags'), options: [opt('l-work', 'Work', 'blue'), opt('l-personal', 'Personal', 'purple'), opt('l-errand', 'Errand', 'brown'), opt('l-focus', 'Deep work', 'pink')] },
  ];
  return buildDatabaseFromSpec('todo', {
    title: 'Tasks', icon: lucide('CircleCheckBig'), properties: props,
    views: (s) => [
      newView('table', 'All tasks', { sorts: [], columns: [{ propertyId: 'title', width: 320 }, { propertyId: 'status', width: 210 }, { propertyId: 'due', width: 150 }, { propertyId: 'priority', width: 130 }, { propertyId: 'assignee', width: 150 }, { propertyId: 'labels', width: 200 }] }),
      defaultViewFor(s, 'board', 'By status'),
      newView('list', 'Due soon', { filters: [{ propertyId: 'status', op: 'isNot', value: 'group:complete' }, { propertyId: 'due', op: 'onOrBefore', value: 'oneWeekFromNow' }], sorts: [{ propertyId: 'due', dir: 'asc' }] }),
      defaultViewFor(s, 'calendar'),
    ],
    rowTemplates: [{
      id: 'rt-task', name: 'Task with checklist', icon: lucide('ListChecks'), props: { status: 's-todo', priority: 'p-med' },
      content: doc(h(2, 'Goal'), p(), h(2, 'Checklist'), tasks(['', false]), h(2, 'Notes'), p()),
    }],
    rows: [
      { title: 'Plan the week', props: { status: 's-doing', due: at(now, 0), priority: 'p-high', assignee: [o.userId], labels: ['l-work'] }, content: doc(tasks(['Review last week', true], ['Pick three priorities', false], ['Block focus time', false])) },
      { title: 'Reply to design feedback', props: { status: 's-review', due: at(now, 1, 10), priority: 'p-med', labels: ['l-work', 'l-focus'] } },
      { title: 'Export settings to file', props: { status: 's-untested', due: at(now, 2), priority: 'p-med', assignee: [o.userId], labels: ['l-work'] } },
      { title: 'Renew passport', props: { status: 's-blocked', due: at(now, 5), priority: 'p-high', labels: ['l-personal', 'l-errand'] } },
      { title: 'Book dentist appointment', props: { status: 's-planned', due: at(now, 3), priority: 'p-low', labels: ['l-personal', 'l-errand'] } },
      { title: 'Ship onboarding flow', props: { status: 's-done', due: at(now, -2), priority: 'p-urgent', assignee: [o.userId], labels: ['l-work'] } },
    ],
  }, o);
}

function bugs(o: TemplateOptions): TemplateResult {
  const props: PropertyDef[] = [
    { ...TITLE_PROPERTY, name: 'Bug' },
    { id: 'status', name: 'Status', type: 'status', role: 'status', icon: lucide('CircleDashed'), options: [
      opt('b-triage', 'Triage', 'gray', 'todo'),
      opt('b-open', 'Open', 'orange', 'todo'),
      opt('b-progress', 'In progress', 'blue', 'inProgress'),
      opt('b-untested', 'Fix implemented – untested', 'yellow', 'inProgress'),
      opt('b-reopened', 'Fix bugged / Reopened', 'red', 'inProgress'),
      opt('b-review', 'In review', 'purple', 'inProgress'),
      opt('b-fixed', 'Fixed', 'green', 'complete'),
      opt('b-wontfix', "Won't fix", 'default', 'complete'),
      opt('b-duplicate', 'Duplicate', 'brown', 'complete'),
    ] },
    { id: 'severity', name: 'Severity', type: 'select', role: 'priority', icon: lucide('Siren'), options: [
      opt('sev-4', 'S4 · Trivial', 'gray'), opt('sev-3', 'S3 · Minor', 'yellow'), opt('sev-2', 'S2 · Major', 'orange'), opt('sev-1', 'S1 · Critical', 'red'),
    ] },
    { id: 'assignee', name: 'Assignee', type: 'person', role: 'assignee', icon: lucide('UserRound') },
    { id: 'reporter', name: 'Reporter', type: 'createdBy', icon: lucide('Megaphone') },
    { id: 'labels', name: 'Labels', type: 'multiSelect', role: 'labels', icon: lucide('Tags'), options: [
      opt('bl-ui', 'UI', 'pink'), opt('bl-sync', 'Sync', 'blue'), opt('bl-perf', 'Performance', 'orange'), opt('bl-crash', 'Crash', 'red'), opt('bl-a11y', 'Accessibility', 'purple'),
    ] },
    { id: 'env', name: 'Environment', type: 'select', icon: lucide('MonitorSmartphone'), options: [
      opt('env-win', 'Windows', 'blue'), opt('env-mac', 'macOS', 'gray'), opt('env-linux', 'Linux', 'yellow'), opt('env-web', 'Web', 'green'),
    ] },
    { id: 'version', name: 'Version', type: 'text', icon: lucide('GitCommitHorizontal') },
    { id: 'created', name: 'Reported', type: 'createdTime', icon: lucide('Clock'), dateFormat: 'relative' },
  ];
  const report = doc(
    h(2, 'Steps to reproduce'), ol('', '', ''),
    h(2, 'Expected'), p(),
    h(2, 'Actual'), p(),
    h(2, 'Notes'), ul('Logs, screenshots, frequency'),
  );
  return buildDatabaseFromSpec('bugs', {
    title: 'Bugs', icon: lucide('Bug'), properties: props,
    views: (s) => [
      newView('table', 'All bugs', { sorts: [{ propertyId: 'severity', dir: 'desc' }], columns: [
        { propertyId: 'title', width: 320 }, { propertyId: 'status', width: 230 }, { propertyId: 'severity', width: 140 }, { propertyId: 'assignee', width: 140 },
        { propertyId: 'labels', width: 180 }, { propertyId: 'env', width: 120 }, { propertyId: 'reporter', width: 140 }, { propertyId: 'version', width: 110 }, { propertyId: 'created', width: 140 },
      ] }),
      { ...defaultViewFor(s, 'board', 'Board'), groupBy: 'status', cardProperties: ['severity', 'assignee', 'labels'] },
      newView('table', 'Needs triage', { filters: [{ propertyId: 'status', op: 'is', value: 'b-triage' }] }),
      newView('list', 'Mine', { filters: [{ propertyId: 'assignee', op: 'contains', value: 'me' }, { propertyId: 'status', op: 'isNot', value: 'group:complete' }] }),
    ],
    rowTemplates: [
      { id: 'rt-bug', name: 'Bug report', icon: lucide('Bug'), props: { status: 'b-triage', severity: 'sev-3' }, content: report },
      { id: 'rt-crash', name: 'Crash report', icon: lucide('Flame'), props: { status: 'b-triage', severity: 'sev-1', labels: ['bl-crash'] }, content: doc(h(2, 'Stack trace'), { type: 'codeBlock', attrs: { language: 'text' }, content: [txt('paste here')] }, ...(report.content as Node[])) },
    ],
    rows: [
      { title: 'Sidebar flickers when resizing quickly', props: { status: 'b-open', severity: 'sev-3', labels: ['bl-ui'], env: 'env-win', version: '0.1.0' }, content: report },
      { title: 'Offline edits lost after reconnect', props: { status: 'b-progress', severity: 'sev-1', assignee: [o.userId], labels: ['bl-sync'], env: 'env-mac', version: '0.1.0' }, content: report },
      { title: 'Search results lag on large spaces', props: { status: 'b-triage', severity: 'sev-2', labels: ['bl-perf'], env: 'env-web' }, content: report },
      { title: 'Date picker skips a day across DST', props: { status: 'b-untested', severity: 'sev-3', assignee: [o.userId], labels: ['bl-ui'], env: 'env-win', version: '0.1.0' }, content: report },
      { title: 'Paste from Word loses list indentation', props: { status: 'b-reopened', severity: 'sev-2', labels: ['bl-ui'], env: 'env-mac', version: '0.1.0' }, content: report },
    ],
  }, o);
}

function board(o: TemplateOptions): TemplateResult {
  const props: PropertyDef[] = [
    TITLE_PROPERTY,
    { id: 'stage', name: 'Stage', type: 'status', role: 'status', icon: lucide('Columns3'), options: [
      opt('k-backlog', 'Backlog', 'gray', 'todo'), opt('k-next', 'Up next', 'yellow', 'todo'), opt('k-doing', 'Doing', 'blue', 'inProgress'),
      opt('k-review', 'Review', 'purple', 'inProgress'), opt('k-done', 'Done', 'green', 'complete'),
    ] },
    { id: 'owner', name: 'Owner', type: 'person', role: 'assignee', icon: lucide('UserRound') },
    { id: 'tags', name: 'Tags', type: 'multiSelect', role: 'labels', icon: lucide('Tags'), options: [opt('t-design', 'Design', 'pink'), opt('t-eng', 'Engineering', 'blue'), opt('t-research', 'Research', 'orange')] },
    { id: 'due', name: 'Due', type: 'date', role: 'due', icon: lucide('CalendarClock'), dateFormat: 'relative' },
    { id: 'effort', name: 'Effort', type: 'number', icon: lucide('Gauge') },
  ];
  const now = o.now ?? Date.now();
  return buildDatabaseFromSpec('board', {
    title: 'Board', icon: lucide('SquareKanban'), properties: props,
    views: (s) => [{ ...defaultViewFor(s, 'board', 'Board'), groupBy: 'stage', cardProperties: ['tags', 'owner', 'due'] }, defaultViewFor(s, 'table', 'Table')],
    rows: [
      { title: 'Collect references', props: { stage: 'k-backlog', tags: ['t-research'] } },
      { title: 'Sketch layouts', props: { stage: 'k-next', tags: ['t-design'], due: at(now, 4) } },
      { title: 'Build the prototype', props: { stage: 'k-doing', tags: ['t-eng'], owner: [o.userId], effort: 5 } },
      { title: 'Usability review', props: { stage: 'k-review', tags: ['t-design', 't-research'], due: at(now, 2) } },
      { title: 'Kickoff', props: { stage: 'k-done', tags: [] } },
    ],
  }, o);
}

function calendar(o: TemplateOptions): TemplateResult {
  const now = o.now ?? Date.now();
  const props: PropertyDef[] = [
    { ...TITLE_PROPERTY, name: 'Event' },
    { id: 'date', name: 'Date', type: 'date', role: 'due', icon: lucide('CalendarDays'), includeTime: true },
    { id: 'type', name: 'Type', type: 'select', icon: lucide('Shapes'), options: [opt('c-meeting', 'Meeting', 'blue'), opt('c-focus', 'Focus', 'purple'), opt('c-personal', 'Personal', 'green'), opt('c-travel', 'Travel', 'orange')] },
    { id: 'location', name: 'Location', type: 'text', icon: lucide('MapPin') },
    { id: 'people', name: 'People', type: 'person', icon: lucide('Users') },
  ];
  return buildDatabaseFromSpec('calendar', {
    title: 'Calendar', icon: lucide('CalendarDays'), properties: props,
    views: (s) => [{ ...defaultViewFor(s, 'calendar', 'Month'), dateProperty: 'date', cardProperties: ['type'] }, newView('list', 'Agenda', { sorts: [{ propertyId: 'date', dir: 'asc' }], filters: [{ propertyId: 'date', op: 'onOrAfter', value: 'today' }] }), defaultViewFor(s, 'table')],
    rowTemplates: [{ id: 'rt-meeting', name: 'Meeting notes', icon: lucide('Users'), props: { type: 'c-meeting' }, content: doc(h(2, 'Agenda'), ul(''), h(2, 'Notes'), p(), h(2, 'Action items'), tasks(['', false])) }],
    rows: [
      { title: 'Weekly planning', props: { date: at(now, 0, 9), type: 'c-meeting' } },
      { title: 'Deep work block', props: { date: { start: at(now, 1, 13).start, end: at(now, 1, 16).start, allDay: false }, type: 'c-focus' } },
      { title: 'Weekend trip', props: { date: { start: at(now, 5).start, end: at(now, 7).start, allDay: true }, type: 'c-travel' } },
    ],
  }, o);
}

function journal(o: TemplateOptions): TemplateResult {
  const now = o.now ?? Date.now();
  const props: PropertyDef[] = [
    { ...TITLE_PROPERTY, name: 'Entry' },
    { id: 'date', name: 'Date', type: 'date', icon: lucide('Calendar'), dateFormat: 'long' },
    { id: 'mood', name: 'Mood', type: 'select', icon: lucide('Smile'), options: [opt('m-great', 'Great', 'green'), opt('m-good', 'Good', 'blue'), opt('m-okay', 'Okay', 'gray'), opt('m-low', 'Low', 'orange'), opt('m-rough', 'Rough', 'red')] },
    { id: 'tags', name: 'Tags', type: 'multiSelect', icon: lucide('Tags'), options: [opt('j-gratitude', 'Gratitude', 'yellow'), opt('j-ideas', 'Ideas', 'purple'), opt('j-health', 'Health', 'green'), opt('j-work', 'Work', 'blue')] },
  ];
  const entry = doc(h(2, 'Today I am grateful for'), ul(''), h(2, 'What happened'), p(), h(2, 'Tomorrow'), tasks(['', false]));
  const d = new Date(now);
  return buildDatabaseFromSpec('journal', {
    title: 'Journal', icon: lucide('NotebookPen'), properties: props, fullWidth: false,
    views: (s) => [newView('list', 'Entries', { sorts: [{ propertyId: 'date', dir: 'desc' }], cardProperties: ['date', 'mood', 'tags'] }), { ...defaultViewFor(s, 'calendar', 'Calendar'), dateProperty: 'date', cardProperties: ['mood'] }, newView('gallery', 'Gallery', { cover: 'content', cardProperties: ['date', 'mood'] })],
    rowTemplates: [{ id: 'rt-entry', name: 'Daily entry', icon: lucide('Sun'), props: { mood: 'm-good' }, content: entry }],
    rows: [
      { title: d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }), props: { date: at(now, 0), mood: 'm-good', tags: ['j-gratitude'] }, content: entry },
      { title: new Date(now - DAY).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }), props: { date: at(now, -1), mood: 'm-great', tags: ['j-work', 'j-ideas'] }, content: doc(h(2, 'Today I am grateful for'), ul('A quiet morning to focus'), h(2, 'What happened'), p('Finally fixed the sync bug. Long walk after.'), h(2, 'Tomorrow'), tasks(['Start the weekly review', false])) },
      { title: new Date(now - 2 * DAY).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }), props: { date: at(now, -2), mood: 'm-okay', tags: ['j-health'] }, content: doc(h(2, 'What happened'), p('Slept badly; kept the day light.')) },
    ],
  }, o);
}

function blank(o: TemplateOptions): TemplateResult {
  return buildDatabaseFromSpec('blank', {
    title: 'Untitled database', icon: lucide('Table2'),
    properties: [TITLE_PROPERTY, { id: newId(8), name: 'Tags', type: 'multiSelect', icon: lucide('Tags'), options: [] }],
    views: () => [newView('table', 'Table')],
    rows: [{ title: '', props: {} }, { title: '', props: {} }, { title: '', props: {} }],
  }, o);
}

const FACTORIES: Record<DatabaseTemplateId, (o: TemplateOptions) => TemplateResult> = { todo, bugs, board, calendar, journal, blank };

export function buildDatabaseTemplate(id: DatabaseTemplateId, o: TemplateOptions): TemplateResult {
  return (FACTORIES[id] ?? blank)(o);
}
