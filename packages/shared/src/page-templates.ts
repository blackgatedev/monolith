// ─────────────────────────────────────────────────────────────────────────────
// Page & database template registry + user/workspace templates (pure TS).
// Owner: templates agent. Used by the desktop New gallery and the MCP tools
// list_templates / create_from_template / save_as_template.
//
//  • TEMPLATES: built-in TemplateDef[] — build(ctx, {withSamples}) → {root, children}
//  • listTemplates(records, ctx): built-ins + saved templates (isTemplate pages)
//  • instantiate(templatePage, records, target): deep copy a saved template out
//  • saveAsTemplate(page, records, opts): deep copy a page into a template
//  • createFromTemplate(idOrName, records, target): one call for both kinds
// Everything returns plain PageRecords; callers persist them in one batch.
// ─────────────────────────────────────────────────────────────────────────────
import type { AnyRecord, Icon, ID, PageKind, PageRecord, PropertyValue, SpaceRecord } from './types';
import { keysAfter, newId, newPage } from './util';
import type { CalloutVariant, PMNode } from './markdown';
import {
  at, buildDatabaseFromSpec, buildDatabaseTemplate, DAY, defaultViewFor, lucide, newView, opt, PRIORITY, STATUS_TASK, TITLE_PROPERTY,
  type DatabaseSpec, type DatabaseTemplateId,
} from './templates';

// ═════════════════════════════════════════════════════════════════════════════
// Types
// ═════════════════════════════════════════════════════════════════════════════
export type TemplateCategory = 'basic' | 'tasks' | 'school' | 'career' | 'projects' | 'personal' | 'knowledge';

export const TEMPLATE_CATEGORIES: { id: TemplateCategory; name: string; icon: string; blurb: string }[] = [
  { id: 'tasks', name: 'Tasks & dev', icon: 'SquareCode', blurb: 'Trackers, sprints, specs and release hygiene.' },
  { id: 'school', name: 'School', icon: 'GraduationCap', blurb: 'Courses, assignments, notes and exam prep.' },
  { id: 'career', name: 'Career', icon: 'BriefcaseBusiness', blurb: 'Applications, interview prep and your network.' },
  { id: 'projects', name: 'Projects', icon: 'Compass', blurb: 'Plans, meetings, reviews and decisions.' },
  { id: 'personal', name: 'Personal', icon: 'Sprout', blurb: 'Journal, habits, money, travel and training.' },
  { id: 'knowledge', name: 'Knowledge', icon: 'Library', blurb: 'Wikis, docs, ideas and people.' },
];

export interface TemplateCtx {
  spaceId: string;
  userId: ID;
  parentId?: ID | null;
  sortKey?: string;
  /** Overrides the root title. */
  title?: string;
  now?: number;
}
export interface TemplateBuildOptions { withSamples: boolean }
export interface TemplateOutput { root: PageRecord; children: PageRecord[] }

export interface TemplateDef {
  id: string;
  name: string;
  description: string;
  category: TemplateCategory;
  /** lucide-react export name */
  icon: string;
  kind: PageKind;
  tags: string[];
  build(ctx: TemplateCtx, opts?: TemplateBuildOptions): TemplateOutput;
}

/** One row of the gallery / list_templates: a built-in or a saved template page. */
export interface TemplateEntry {
  /** Built-in id, or `page:<pageId>` for saved templates. */
  id: string;
  name: string;
  description: string;
  category: TemplateCategory;
  icon: Icon;
  kind: PageKind;
  tags: string[];
  source: 'builtin' | 'personal' | 'workspace';
  pageId?: ID;
  spaceId?: string;
  workspaceId?: ID | null;
}

export interface InstantiateTarget {
  spaceId: string;
  userId: ID;
  parentId?: ID | null;
  sortKey?: string;
  title?: string;
  now?: number;
}

/** Root-page props keys holding saved-template metadata (system keys: never displayed). */
export const TEMPLATE_META = { description: 'sys.template.description', category: 'sys.template.category' } as const;

// ═════════════════════════════════════════════════════════════════════════════
// TipTap content kit (node names match desktop/src/editor/extensions)
// ═════════════════════════════════════════════════════════════════════════════
type Inline = string | PMNode | null | undefined | false;
export type Block = PMNode | string | null | undefined | false;

const pad = (n: number) => String(n).padStart(2, '0');
export function isoDay(t: number) { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

/**
 * Builders for rich TipTap JSON. Strings accept a tiny inline syntax:
 * **bold**, *italic*, `code`, ~~strike~~, {@+3} (date mention 3 days from now), {$x^2$} (inline math).
 */
export function contentKit(now: number, withSamples: boolean) {
  const text = (t: string, marks?: string[]): PMNode | null => (t ? { type: 'text', text: t, ...(marks?.length ? { marks: marks.map((type) => ({ type })) } : {}) } : null);
  const RE = /\*\*(.+?)\*\*|\*(.+?)\*|`([^`]+)`|~~(.+?)~~|\{@([+-]?\d+)\}|\{\$(.+?)\$\}/g;
  const inl = (s: string): PMNode[] => {
    const out: PMNode[] = [];
    let last = 0;
    for (const m of s.matchAll(RE)) {
      const before = text(s.slice(last, m.index));
      if (before) out.push(before);
      if (m[1]) out.push(text(m[1], ['bold'])!);
      else if (m[2]) out.push(text(m[2], ['italic'])!);
      else if (m[3]) out.push(text(m[3], ['code'])!);
      else if (m[4]) out.push(text(m[4], ['strike'])!);
      else if (m[5]) out.push({ type: 'dateMention', attrs: { date: isoDay(now + Number(m[5]) * DAY) } });
      else if (m[6]) out.push({ type: 'inlineMath', attrs: { latex: m[6] } });
      last = (m.index ?? 0) + m[0].length;
    }
    const tail = text(s.slice(last));
    if (tail) out.push(tail);
    return out;
  };
  const inlines = (parts: Inline[]): PMNode[] => parts.flatMap((x) => (typeof x === 'string' ? inl(x) : x ? [x] : []));
  const p = (...parts: Inline[]): PMNode => { const c = inlines(parts); return { type: 'paragraph', ...(c.length ? { content: c } : {}) }; };
  const B = (b: Block): PMNode | null => (typeof b === 'string' ? p(b) : b || null);
  const blocks = (bs: Block[], min = false): PMNode[] => { const out = bs.map(B).filter((x): x is PMNode => !!x); return out.length || !min ? out : [p()]; };
  const h = (level: 1 | 2 | 3, s: string): PMNode => { const c = inl(s); return { type: 'heading', attrs: { level }, ...(c.length ? { content: c } : {}) }; };
  type Item = string | [string, ...Block[]];
  const li = (it: Item): PMNode => (typeof it === 'string' ? { type: 'listItem', content: [p(it)] } : { type: 'listItem', content: [p(it[0]), ...blocks(it.slice(1) as Block[])] });
  return {
    now, withSamples, inl, p,
    /** Sample text when example content is on, else the fallback (default empty). */
    ex: <T,>(sample: T, blank: T | '' = ''): T | '' => (withSamples ? sample : blank),
    /** Arrays of samples: full list with samples, `blank` (default one empty item) without. */
    exs: <T,>(sample: T[], blank: T[]): T[] => (withSamples ? sample : blank),
    date: (days: number) => ({ type: 'dateMention', attrs: { date: isoDay(now + days * DAY) } }) as PMNode,
    h1: (s: string) => h(1, s), h2: (s: string) => h(2, s), h3: (s: string) => h(3, s),
    ul: (...items: Item[]): PMNode => ({ type: 'bulletList', content: (items.length ? items : ['']).map(li) }),
    ol: (...items: Item[]): PMNode => ({ type: 'orderedList', attrs: { start: 1 }, content: (items.length ? items : ['']).map(li) }),
    todo: (...items: (string | [string, boolean])[]): PMNode => ({
      type: 'taskList',
      content: (items.length ? items : ['']).map((it) => { const [t, c] = typeof it === 'string' ? [it, false] : it; return { type: 'taskItem', attrs: { checked: c }, content: [p(t)] }; }),
    }),
    callout: (variant: CalloutVariant, ...bs: Block[]): PMNode => ({ type: 'callout', attrs: { variant, icon: CALLOUT_EMOJI[variant] }, content: blocks(bs, true) }),
    toggle: (summary: string, ...bs: Block[]): PMNode => ({
      type: 'toggle', attrs: { open: false },
      content: [{ type: 'toggleSummary', ...(summary ? { content: inl(summary) } : {}) }, { type: 'toggleBody', content: blocks(bs, true) }],
    }),
    cols: (...columns: Block[][]): PMNode => ({ type: 'columns', attrs: { count: columns.length }, content: columns.map((c) => ({ type: 'column', content: blocks(c, true) })) }),
    hr: (): PMNode => ({ type: 'horizontalRule' }),
    quote: (...bs: Block[]): PMNode => ({ type: 'blockquote', content: blocks(bs, true) }),
    code: (language: string, src: string): PMNode => ({ type: 'codeBlock', attrs: { language }, ...(src ? { content: [{ type: 'text', text: src }] } : {}) }),
    math: (latex: string): PMNode => ({ type: 'blockMath', attrs: { latex } }),
    table: (header: string[], rows: string[][]): PMNode => ({
      type: 'table',
      content: [
        { type: 'tableRow', content: header.map((x) => ({ type: 'tableHeader', content: [p(x)] })) },
        ...(rows.length ? rows : [header.map(() => '')]).map((r) => ({ type: 'tableRow', content: header.map((_, i) => ({ type: 'tableCell', content: [p(r[i] ?? '')] })) })),
      ],
    }),
    toc: (): PMNode => ({ type: 'tableOfContents' }),
    embed: (pageId: ID): PMNode => ({ type: 'databaseEmbed', attrs: { pageId } }),
    doc: (...bs: Block[]): PMNode => ({ type: 'doc', content: blocks(bs, true) }),
  };
}
export type ContentKit = ReturnType<typeof contentKit>;

// Mirrors CALLOUT_ICONS in markdown.ts (kept local so this module stays import-light).
const CALLOUT_EMOJI: Record<CalloutVariant, string> = { default: '💡', note: 'ℹ️', tip: '✅', important: '📌', warning: '⚠️', caution: '🛑' };

// ═════════════════════════════════════════════════════════════════════════════
// Build helpers
// ═════════════════════════════════════════════════════════════════════════════
const DEFAULT_OPTS: TemplateBuildOptions = { withSamples: true };

function pageRoot(ctx: TemplateCtx, tpl: string, init: Omit<Partial<PageRecord>, 'icon' | 'title'> & { title: string; icon: string }): PageRecord {
  const { icon, title, ...rest } = init;
  return newPage({
    spaceId: ctx.spaceId, userId: ctx.userId, parentId: ctx.parentId ?? null, title: ctx.title ?? title, icon: lucide(icon), template: tpl,
    ...(ctx.sortKey ? { sortKey: ctx.sortKey } : {}), ...rest,
  });
}

function dbTemplate(tpl: string, spec: DatabaseSpec, ctx: TemplateCtx, o: TemplateBuildOptions): TemplateOutput {
  const r = buildDatabaseFromSpec(tpl, spec, { spaceId: ctx.spaceId, userId: ctx.userId, parentId: ctx.parentId ?? null, sortKey: ctx.sortKey, title: ctx.title, now: ctx.now });
  return { root: r.database, children: o.withSamples ? r.rows : [] };
}

/** A database nested under a page template (inline, embedded in the page body). */
function childDb(root: PageRecord, tpl: string, spec: DatabaseSpec, ctx: TemplateCtx, o: TemplateBuildOptions, sortKey: string): { db: PageRecord; all: PageRecord[] } {
  const r = buildDatabaseFromSpec(tpl, spec, { spaceId: root.spaceId, userId: ctx.userId, parentId: root.id, sortKey, now: ctx.now });
  r.database.fullWidth = false;
  return { db: r.database, all: [r.database, ...(o.withSamples ? r.rows : [])] };
}

/** A plain child page under a template root. */
function childPage(root: PageRecord, ctx: TemplateCtx, sortKey: string, title: string, icon: string, content: PMNode): PageRecord {
  return newPage({ spaceId: root.spaceId, userId: ctx.userId, parentId: root.id, title, icon: lucide(icon), content, sortKey });
}

const fromDatabaseTemplate = (id: DatabaseTemplateId, ctx: TemplateCtx, o: TemplateBuildOptions): TemplateOutput => {
  const r = buildDatabaseTemplate(id, { spaceId: ctx.spaceId, userId: ctx.userId, parentId: ctx.parentId ?? null, sortKey: ctx.sortKey, title: ctx.title, now: ctx.now });
  return { root: r.database, children: o.withSamples ? r.rows : [] };
};

/** Define a page template whose body is built from the content kit. */
function pageTpl(meta: Omit<TemplateDef, 'build' | 'kind'>, extra: Omit<Partial<PageRecord>, 'icon' | 'title'>, body: (k: ContentKit, ctx: TemplateCtx) => PMNode): TemplateDef {
  return {
    ...meta, kind: 'page',
    build(ctx, o = DEFAULT_OPTS) {
      const k = contentKit(ctx.now ?? Date.now(), o.withSamples);
      const root = pageRoot(ctx, meta.id, { title: meta.name, icon: meta.icon, ...extra });
      root.content = body(k, ctx);
      return { root, children: [] };
    },
  };
}

/** Define a database template from a spec factory. */
function dbTpl(meta: Omit<TemplateDef, 'build' | 'kind'>, spec: (now: number, ctx: TemplateCtx, k: ContentKit) => DatabaseSpec): TemplateDef {
  return {
    ...meta, kind: 'database',
    build(ctx, o = DEFAULT_OPTS) {
      const now = ctx.now ?? Date.now();
      return dbTemplate(meta.id, spec(now, ctx, contentKit(now, true)), ctx, o);
    },
  };
}

// Shared option sets ----------------------------------------------------------
const DEV_STATUS = STATUS_TASK;
const col = (propertyId: string, width: number) => ({ propertyId, width });

// ═════════════════════════════════════════════════════════════════════════════
// Saved templates: list / instantiate / save
// ═════════════════════════════════════════════════════════════════════════════
const livePages = (records: Iterable<AnyRecord>): PageRecord[] => {
  const out: PageRecord[] = [];
  for (const r of records) if (r.type === 'page' && !r.deleted) out.push(r);
  return out;
};

function childrenIndex(pages: PageRecord[]) {
  const m = new Map<ID, PageRecord[]>();
  for (const p of pages) if (p.parentId) { let a = m.get(p.parentId); if (!a) m.set(p.parentId, (a = [])); a.push(p); }
  return m;
}

/** Root + every live descendant (pages, databases and rows), root first. */
export function subtreeOf(root: PageRecord, records: Iterable<AnyRecord>): PageRecord[] {
  const idx = childrenIndex(livePages(records));
  const out: PageRecord[] = [root];
  const seen = new Set<ID>([root.id]);
  for (let i = 0; i < out.length; i++) for (const c of idx.get(out[i]!.id) ?? []) if (!seen.has(c.id)) { seen.add(c.id); out.push(c); }
  return out;
}

const isTemplateRoot = (p: PageRecord, byId: Map<ID, PageRecord>) => !!p.isTemplate && !(p.parentId && byId.get(p.parentId)?.isTemplate);

function walk(n: PMNode, fn: (n: PMNode) => void) { fn(n); for (const c of n.content ?? []) walk(c, fn); }

interface CopyOpts {
  spaceId: string; userId: ID; parentId: ID | null; sortKey?: string; title?: string; now?: number;
  isTemplate: boolean; rootProps?: Record<string, PropertyValue>; template?: string | null;
}

/** Deep copy with fresh ids. Remaps parents, mentions, database embeds, relation targets and relation values.
 *  System props (`sys.*`, e.g. Google Calendar ids) are dropped so copies never alias external objects. */
function copyTree(all: PageRecord[], o: CopyOpts): TemplateOutput {
  const root = all[0]!;
  const idMap = new Map(all.map((p) => [p.id, newId()]));
  const now = o.now ?? Date.now();
  const copies = all.map((src) => {
    const p = JSON.parse(JSON.stringify(src)) as PageRecord;
    const isRoot = src.id === root.id;
    if (p.content && typeof p.content === 'object') {
      walk(p.content as PMNode, (n) => {
        if (n.type === 'pageMention' && n.attrs?.id && idMap.has(String(n.attrs.id))) n.attrs.id = idMap.get(String(n.attrs.id));
        if (n.type === 'databaseEmbed' && n.attrs?.pageId && idMap.has(String(n.attrs.pageId))) n.attrs.pageId = idMap.get(String(n.attrs.pageId));
      });
    }
    if (p.database) for (const prop of p.database.properties) if (prop.relationDatabaseId && idMap.has(prop.relationDatabaseId)) prop.relationDatabaseId = idMap.get(prop.relationDatabaseId);
    const props: Record<string, PropertyValue> = {};
    for (const [k, v] of Object.entries(p.props ?? {})) {
      if (k.startsWith('sys.')) continue;
      props[k] = Array.isArray(v) ? v.map((x) => idMap.get(String(x)) ?? x) : v;
    }
    const out: PageRecord = {
      ...p,
      id: idMap.get(src.id)!, spaceId: o.spaceId, createdAt: now, updatedAt: now, createdBy: o.userId, updatedBy: o.userId, seq: 0, deleted: false,
      parentId: isRoot ? o.parentId : idMap.get(src.parentId!) ?? o.parentId,
      sortKey: isRoot && o.sortKey ? o.sortKey : p.sortKey,
      title: isRoot && o.title !== undefined ? o.title : p.title,
      props: isRoot && o.rootProps ? { ...props, ...o.rootProps } : props,
      isTemplate: o.isTemplate,
      ...(isRoot && o.template !== undefined ? { template: o.template } : {}),
    };
    return out;
  });
  return { root: copies[0]!, children: copies.slice(1) };
}

function spaceMap(records: Iterable<AnyRecord>) {
  const m = new Map<ID, SpaceRecord>();
  for (const r of records) if (r.type === 'space' && !r.deleted) m.set(r.id, r);
  return m;
}

const asCategory = (v: unknown): TemplateCategory =>
  (['basic', 'tasks', 'school', 'career', 'projects', 'personal', 'knowledge'] as const).includes(v as TemplateCategory) ? (v as TemplateCategory) : 'projects';

/** Gallery entry for a built-in. */
export function entryOf(def: TemplateDef): TemplateEntry {
  return { id: def.id, name: def.name, description: def.description, category: def.category, icon: lucide(def.icon), kind: def.kind, tags: def.tags, source: 'builtin' };
}

/**
 * Built-ins followed by saved templates. `workspaceId` (the active workspace) limits
 * "Workspace templates" to that workspace; Personal templates always show.
 */
export function listTemplates(records: Iterable<AnyRecord>, ctx: { workspaceId?: ID | null; includeBuiltins?: boolean } = {}): TemplateEntry[] {
  const arr = [...records];
  const pages = livePages(arr);
  const byId = new Map(pages.map((p) => [p.id, p]));
  const spaces = spaceMap(arr);
  const saved: TemplateEntry[] = [];
  for (const p of pages) {
    if (!isTemplateRoot(p, byId)) continue;
    const sp = spaces.get(p.spaceId);
    const ws = sp?.workspaceId ?? null;
    if (ws && ctx.workspaceId !== undefined && ctx.workspaceId !== ws) continue;
    saved.push({
      id: `page:${p.id}`, name: p.title || 'Untitled template', description: String(p.props?.[TEMPLATE_META.description] ?? ''),
      category: asCategory(p.props?.[TEMPLATE_META.category]), icon: p.icon ?? lucide(p.kind === 'database' ? 'Table2' : 'FileText'),
      kind: p.kind, tags: [], source: ws ? 'workspace' : 'personal', pageId: p.id, spaceId: p.spaceId, workspaceId: ws,
    });
  }
  saved.sort((a, b) => a.name.localeCompare(b.name));
  return [...(ctx.includeBuiltins === false ? [] : TEMPLATES.map(entryOf)), ...saved];
}

/** Filter entries by category ('your'/'workspace' select saved sources) and a fuzzy query over name/description/tags. */
export function searchTemplates(entries: TemplateEntry[], query = '', category?: string): TemplateEntry[] {
  let list = entries;
  if (category === 'your' || category === 'personal-templates') list = list.filter((e) => e.source === 'personal');
  else if (category === 'workspace') list = list.filter((e) => e.source === 'workspace');
  else if (category && category !== 'all') list = list.filter((e) => e.category === category || e.category === 'basic');
  const q = query.trim().toLowerCase();
  if (!q) return list;
  const words = q.split(/\s+/);
  const scored = list.map((e) => {
    const name = e.name.toLowerCase();
    const hay = `${name} ${e.description.toLowerCase()} ${e.tags.join(' ').toLowerCase()} ${e.category} ${e.kind}`;
    if (!words.every((w) => hay.includes(w))) return null;
    const score = (name === q ? 100 : 0) + (name.startsWith(q) ? 50 : 0) + (name.includes(q) ? 25 : 0) + (e.tags.some((t) => t.toLowerCase() === q) ? 15 : 0);
    return { e, score };
  }).filter((x): x is { e: TemplateEntry; score: number } => !!x);
  return scored.sort((a, b) => b.score - a.score).map((x) => x.e);
}

/** Resolve "bug-tracker", "page:<id>", a saved page id, or a name ("Bug tracker", "internship") to an entry. */
export function findTemplate(ref: string, records: Iterable<AnyRecord>, workspaceId?: ID | null): TemplateEntry | undefined {
  const all = listTemplates(records, workspaceId === undefined ? {} : { workspaceId });
  const r = ref.trim();
  const low = r.toLowerCase();
  return all.find((e) => e.id === r || e.pageId === r)
    ?? all.find((e) => e.name.toLowerCase() === low)
    ?? searchTemplates(all, r)[0];
}

export function templateDef(id: string): TemplateDef | undefined { return TEMPLATES.find((t) => t.id === id); }

/** Build a built-in template by id (or def). */
export function buildTemplate(idOrDef: string | TemplateDef, ctx: TemplateCtx, opts: TemplateBuildOptions = DEFAULT_OPTS): TemplateOutput {
  const def = typeof idOrDef === 'string' ? templateDef(idOrDef) : idOrDef;
  if (!def) throw new Error(`Unknown template: ${String(idOrDef)}`);
  return def.build(ctx, opts);
}

/** Deep-copy a saved template (page or database, with children and rows) into a target. New ids, isTemplate false. */
export function instantiate(templatePage: PageRecord, records: Iterable<AnyRecord>, target: InstantiateTarget): TemplateOutput {
  const all = subtreeOf(templatePage, records);
  const rootProps: Record<string, PropertyValue> = {};
  const out = copyTree(all, {
    spaceId: target.spaceId, userId: target.userId, parentId: target.parentId ?? null, sortKey: target.sortKey,
    title: target.title ?? templatePage.title, now: target.now, isTemplate: false, rootProps, template: `page:${templatePage.id}`,
  });
  for (const k of Object.values(TEMPLATE_META)) delete out.root.props[k];
  return out;
}

/** Deep-copy a page (or database with rows) into a saved template. Every copied record gets isTemplate: true. */
export function saveAsTemplate(page: PageRecord, records: Iterable<AnyRecord>, opts: {
  userId: ID; spaceId?: string; name?: string; description?: string; category?: TemplateCategory; sortKey?: string; now?: number;
}): TemplateOutput {
  const all = subtreeOf(page, records);
  const rootProps: Record<string, PropertyValue> = { [TEMPLATE_META.category]: opts.category ?? 'projects' };
  if (opts.description) rootProps[TEMPLATE_META.description] = opts.description;
  return copyTree(all, {
    spaceId: opts.spaceId ?? page.spaceId, userId: opts.userId, parentId: null, sortKey: opts.sortKey,
    title: opts.name ?? page.title, now: opts.now, isTemplate: true, rootProps, template: page.template,
  });
}

/** Create from a template entry, built-in id, saved page id or name. */
export function createFromTemplate(ref: string | TemplateEntry, records: Iterable<AnyRecord>, target: InstantiateTarget & { withSamples?: boolean }): TemplateOutput & { entry: TemplateEntry } {
  const arr = [...records];
  const entry = typeof ref === 'string' ? findTemplate(ref, arr) : ref;
  if (!entry) throw new Error(`Template not found: ${String(ref)}`);
  if (entry.source === 'builtin') {
    const out = buildTemplate(entry.id, { ...target }, { withSamples: target.withSamples ?? true });
    return { ...out, entry };
  }
  const page = arr.find((r): r is PageRecord => r.type === 'page' && r.id === entry.pageId);
  if (!page) throw new Error(`Template page missing: ${entry.pageId}`);
  return { ...instantiate(page, arr, target), entry };
}

/** All records of an output, root first, in write order. */
export const templateRecords = (o: TemplateOutput): PageRecord[] => [o.root, ...o.children];

// ═════════════════════════════════════════════════════════════════════════════
// Built-in templates
// ═════════════════════════════════════════════════════════════════════════════

// ── Basic ───────────────────────────────────────────────────────────────────
const BASIC: TemplateDef[] = [
  {
    id: 'blank-page', name: 'Blank page', description: 'An empty page. Type / for blocks.', category: 'basic', icon: 'FileText', kind: 'page', tags: ['empty', 'page', 'note'],
    build(ctx) { return { root: newPage({ spaceId: ctx.spaceId, userId: ctx.userId, parentId: ctx.parentId ?? null, title: ctx.title ?? '', ...(ctx.sortKey ? { sortKey: ctx.sortKey } : {}) }), children: [] }; },
  },
  {
    id: 'blank-database', name: 'Blank database', description: 'A table with a title column. Add properties as you go.', category: 'basic', icon: 'Table2', kind: 'database', tags: ['empty', 'table', 'database'],
    build(ctx) {
      const r = buildDatabaseTemplate('blank', { spaceId: ctx.spaceId, userId: ctx.userId, parentId: ctx.parentId ?? null, sortKey: ctx.sortKey, title: ctx.title, now: ctx.now });
      return { root: r.database, children: r.rows };
    },
  },
];

// ── Tasks & dev ─────────────────────────────────────────────────────────────
const SPRINTS = [opt('sp-1', 'Sprint 1', 'gray'), opt('sp-2', 'Sprint 2', 'blue'), opt('sp-3', 'Sprint 3', 'purple')];
const EPICS = [opt('ep-auth', 'Auth', 'orange'), opt('ep-sync', 'Sync engine', 'blue'), opt('ep-editor', 'Editor', 'pink'), opt('ep-onboard', 'Onboarding', 'green')];

const TASKS: TemplateDef[] = [
  {
    id: 'todo-list', name: 'Todo list', description: 'Tasks with status, due dates, priority, labels and a board.', category: 'tasks', icon: 'CircleCheckBig', kind: 'database',
    tags: ['tasks', 'todo', 'gtd', 'checklist'], build: (ctx, o = DEFAULT_OPTS) => fromDatabaseTemplate('todo', ctx, o),
  },
  {
    id: 'bug-tracker', name: 'Bug tracker', description: 'Triage, severity, environment and a repro template for every bug.', category: 'tasks', icon: 'Bug', kind: 'database',
    tags: ['bugs', 'issues', 'qa', 'dev'], build: (ctx, o = DEFAULT_OPTS) => fromDatabaseTemplate('bugs', ctx, o),
  },
  {
    id: 'kanban', name: 'Kanban board', description: 'Cards that move from backlog to done.', category: 'tasks', icon: 'SquareKanban', kind: 'database',
    tags: ['board', 'kanban', 'workflow'], build: (ctx, o = DEFAULT_OPTS) => fromDatabaseTemplate('board', ctx, o),
  },
  dbTpl({ id: 'team-tasks', name: 'Team task table', description: 'The classic table: labels, assignee, due date and date created.', category: 'tasks', icon: 'Sheet', tags: ['table', 'team', 'tasks', 'labels', 'assignee'] }, (now, ctx) => ({
    title: 'Team tasks', icon: lucide('Sheet'),
    properties: [
      { ...TITLE_PROPERTY, name: 'Task' },
      { id: 'status', name: 'Status', type: 'status', role: 'status', icon: lucide('CircleDashed'), options: DEV_STATUS },
      { id: 'assignee', name: 'Assignee', type: 'person', role: 'assignee', icon: lucide('UserRound') },
      { id: 'labels', name: 'Labels', type: 'multiSelect', role: 'labels', icon: lucide('Tags'), options: [opt('tl-fe', 'Frontend', 'blue'), opt('tl-be', 'Backend', 'purple'), opt('tl-design', 'Design', 'pink'), opt('tl-docs', 'Docs', 'gray'), opt('tl-infra', 'Infra', 'orange')] },
      { id: 'priority', name: 'Priority', type: 'select', role: 'priority', icon: lucide('Flag'), options: PRIORITY },
      { id: 'due', name: 'Due', type: 'date', role: 'due', icon: lucide('CalendarClock'), dateFormat: 'relative' },
      { id: 'created', name: 'Date created', type: 'createdTime', icon: lucide('Clock'), dateFormat: 'short' },
      { id: 'createdBy', name: 'Created by', type: 'createdBy', icon: lucide('PenLine') },
    ],
    views: (s) => [
      newView('table', 'All tasks', { columns: [col('title', 320), col('status', 210), col('assignee', 150), col('labels', 210), col('priority', 120), col('due', 140), col('created', 140), col('createdBy', 140)] }),
      { ...defaultViewFor(s, 'board', 'Board'), groupBy: 'status', cardProperties: ['assignee', 'labels', 'due'] },
      newView('list', 'Assigned to me', { filters: [{ propertyId: 'assignee', op: 'contains', value: 'me' }, { propertyId: 'status', op: 'isNot', value: 'group:complete' }], sorts: [{ propertyId: 'due', dir: 'asc' }] }),
      defaultViewFor(s, 'calendar'),
    ],
    rowTemplates: [{ id: 'rt-team', name: 'Task', icon: lucide('SquareCheck'), props: { status: 's-todo', priority: 'p-med' }, content: null }],
    rows: [
      { title: 'Wire up the settings page', props: { status: 's-doing', assignee: [ctx.userId], labels: ['tl-fe'], priority: 'p-high', due: at(now, 1) } },
      { title: 'Rate-limit the login endpoint', props: { status: 's-untested', labels: ['tl-be'], priority: 'p-urgent', due: at(now, 0) } },
      { title: 'Empty-state illustrations', props: { status: 's-planned', labels: ['tl-design'], priority: 'p-low', due: at(now, 6) } },
      { title: 'Document the sync protocol', props: { status: 's-todo', labels: ['tl-docs', 'tl-be'], priority: 'p-med', due: at(now, 4) } },
      { title: 'Nightly backup job', props: { status: 's-bugged', assignee: [ctx.userId], labels: ['tl-infra'], priority: 'p-high', due: at(now, -1) } },
      { title: 'Ship dark mode tokens', props: { status: 's-done', labels: ['tl-fe', 'tl-design'], priority: 'p-med', due: at(now, -3) } },
    ],
  })),
  dbTpl({ id: 'sprint-board', name: 'Sprint board', description: 'Stories with points, sprints and epics. Board, backlog and velocity.', category: 'tasks', icon: 'Zap', tags: ['scrum', 'agile', 'sprint', 'backlog', 'story points', 'epic'] }, (now, ctx, k) => ({
    title: 'Sprint board', icon: lucide('Zap'),
    properties: [
      { ...TITLE_PROPERTY, name: 'Story' },
      { id: 'status', name: 'Status', type: 'status', role: 'status', icon: lucide('CircleDashed'), options: DEV_STATUS },
      { id: 'sprint', name: 'Sprint', type: 'select', icon: lucide('Timer'), options: SPRINTS },
      { id: 'points', name: 'Points', type: 'number', icon: lucide('Hash') },
      { id: 'epic', name: 'Epic', type: 'select', role: 'labels', icon: lucide('Mountain'), options: EPICS },
      { id: 'type', name: 'Type', type: 'select', icon: lucide('Shapes'), options: [opt('ty-story', 'Story', 'green'), opt('ty-bug', 'Bug', 'red'), opt('ty-chore', 'Chore', 'gray'), opt('ty-spike', 'Spike', 'yellow')] },
      { id: 'assignee', name: 'Assignee', type: 'person', role: 'assignee', icon: lucide('UserRound') },
      { id: 'priority', name: 'Priority', type: 'select', role: 'priority', icon: lucide('Flag'), options: PRIORITY },
      { id: 'due', name: 'Due', type: 'date', role: 'due', icon: lucide('CalendarClock'), dateFormat: 'relative' },
    ],
    views: (s) => [
      { ...defaultViewFor(s, 'board', 'Current sprint'), groupBy: 'status', filters: [{ propertyId: 'sprint', op: 'is', value: 'sp-2' }], cardProperties: ['points', 'epic', 'assignee'] },
      newView('table', 'Backlog', { filters: [{ propertyId: 'sprint', op: 'isEmpty' }], sorts: [{ propertyId: 'priority', dir: 'desc' }], calcs: { points: 'sum' }, columns: [col('title', 340), col('points', 90), col('epic', 140), col('type', 110), col('priority', 120), col('status', 200)] }),
      { ...defaultViewFor(s, 'board', 'By epic'), groupBy: 'epic', cardProperties: ['points', 'status', 'sprint'] },
      newView('table', 'All stories', { calcs: { points: 'sum' }, sorts: [{ propertyId: 'sprint', dir: 'asc' }] }),
    ],
    rowTemplates: [{ id: 'rt-story', name: 'User story', icon: lucide('BookOpen'), props: { status: 's-todo', type: 'ty-story' }, content: k.doc(k.h2('Story'), k.p('As a **…**, I want **…** so that **…**.'), k.h2('Acceptance criteria'), k.todo('Given … when … then …'), k.h2('Notes'), k.p()) }],
    rows: [
      { title: 'Sign in with email link', props: { status: 's-doing', sprint: 'sp-2', points: 5, epic: 'ep-auth', type: 'ty-story', assignee: [ctx.userId], priority: 'p-high', due: at(now, 3) } },
      { title: 'Conflict-free merge for titles', props: { status: 's-untested', sprint: 'sp-2', points: 8, epic: 'ep-sync', type: 'ty-story', priority: 'p-urgent', due: at(now, 2) } },
      { title: 'Slash menu loses focus on Esc', props: { status: 's-bugged', sprint: 'sp-2', points: 2, epic: 'ep-editor', type: 'ty-bug', priority: 'p-med' } },
      { title: 'Spike: CRDT vs field-level LWW', props: { status: 's-done', sprint: 'sp-1', points: 3, epic: 'ep-sync', type: 'ty-spike', priority: 'p-med' } },
      { title: 'Welcome checklist', props: { status: 's-todo', points: 3, epic: 'ep-onboard', type: 'ty-story', priority: 'p-low' } },
      { title: 'Upgrade build tooling', props: { status: 's-todo', points: 1, type: 'ty-chore', priority: 'p-low' } },
    ],
  })),
  dbTpl({ id: 'roadmap', name: 'Roadmap', description: 'Features by quarter, on a timeline and a quarter board.', category: 'tasks', icon: 'Milestone', tags: ['roadmap', 'timeline', 'quarters', 'planning', 'product'] }, (now, ctx) => {
    const span = (a: number, b: number) => ({ start: at(now, a).start, end: at(now, b).start, allDay: true });
    return {
      title: 'Roadmap', icon: lucide('Milestone'),
      properties: [
        { ...TITLE_PROPERTY, name: 'Feature' },
        { id: 'status', name: 'Status', type: 'status', role: 'status', icon: lucide('CircleDashed'), options: [opt('r-idea', 'Idea', 'gray', 'todo'), opt('r-planned', 'Planned', 'brown', 'todo'), opt('r-building', 'Building', 'blue', 'inProgress'), opt('r-beta', 'Beta', 'purple', 'inProgress'), opt('r-shipped', 'Shipped', 'green', 'complete'), opt('r-cut', 'Cut', 'default', 'complete')] },
        { id: 'quarter', name: 'Quarter', type: 'select', icon: lucide('CalendarRange'), options: [opt('q1', 'Q1', 'blue'), opt('q2', 'Q2', 'green'), opt('q3', 'Q3', 'yellow'), opt('q4', 'Q4', 'orange')] },
        { id: 'when', name: 'Timeline', type: 'date', role: 'due', icon: lucide('ChartGantt') },
        { id: 'team', name: 'Team', type: 'multiSelect', role: 'labels', icon: lucide('Users'), options: [opt('t-app', 'App', 'blue'), opt('t-platform', 'Platform', 'purple'), opt('t-growth', 'Growth', 'green')] },
        { id: 'owner', name: 'Owner', type: 'person', role: 'assignee', icon: lucide('UserRound') },
        { id: 'impact', name: 'Impact', type: 'select', role: 'priority', icon: lucide('TrendingUp'), options: [opt('i-s', 'Small', 'gray'), opt('i-m', 'Medium', 'yellow'), opt('i-l', 'Large', 'orange'), opt('i-xl', 'Huge', 'red')] },
      ],
      views: (s) => [
        { ...defaultViewFor(s, 'timeline', 'Timeline'), dateProperty: 'when' },
        { ...defaultViewFor(s, 'board', 'By quarter'), groupBy: 'quarter', cardProperties: ['status', 'team', 'impact'] },
        newView('table', 'All features', { sorts: [{ propertyId: 'when', dir: 'asc' }] }),
      ],
      rows: [
        { title: 'Real-time collaboration', props: { status: 'r-building', quarter: 'q1', when: span(-14, 30), team: ['t-platform'], owner: [ctx.userId], impact: 'i-xl' } },
        { title: 'Mobile companion app', props: { status: 'r-planned', quarter: 'q2', when: span(40, 120), team: ['t-app'], impact: 'i-l' } },
        { title: 'Public pages', props: { status: 'r-beta', quarter: 'q1', when: span(-30, 10), team: ['t-app', 't-growth'], impact: 'i-m' } },
        { title: 'Template marketplace', props: { status: 'r-idea', quarter: 'q3', when: span(130, 200), team: ['t-growth'], impact: 'i-m' } },
        { title: 'Offline-first sync', props: { status: 'r-shipped', quarter: 'q4', when: span(-90, -40), team: ['t-platform'], impact: 'i-l' } },
      ],
    };
  }),
  pageTpl({ id: 'changelog', name: 'Changelog', description: 'Versioned release notes: added, changed, fixed.', category: 'tasks', icon: 'History', tags: ['release notes', 'versions', 'semver'] }, {}, (k) => k.doc(
    k.callout('note', 'Newest release on top. Follow **semver**: breaking changes bump the major version.'),
    k.h2(k.ex('v0.4.0 · {@0}', 'vX.Y.Z · {@0}')),
    k.h3('Added'), k.ul(...k.exs(['Template gallery with 40+ starting points', 'Save any page as a template'], [''])),
    k.h3('Changed'), k.ul(...k.exs(['Sidebar hides template pages', 'Faster cold start (−180 ms)'], [''])),
    k.h3('Fixed'), k.ul(...k.exs(['Date picker skipped a day across DST', 'Paste from Word kept list indentation'], [''])),
    k.withSamples && k.hr(),
    k.withSamples && k.h2('v0.3.2 · {@-12}'),
    k.withSamples && k.h3('Fixed'),
    k.withSamples && k.ul('Offline edits are no longer lost after reconnecting', 'Search highlights the matched words'),
  )),
  pageTpl({ id: 'release-checklist', name: 'Release checklist', description: 'Before, during and after you ship. Nothing forgotten.', category: 'tasks', icon: 'Rocket', tags: ['release', 'deploy', 'ship', 'checklist'] }, {}, (k) => k.doc(
    k.callout('important', `Release ${k.ex('**v0.4.0**', '**vX.Y.Z**')}, target date {@3}. Owner: ${k.ex('you', '…')}.`),
    k.cols(
      [k.h3('Before'), k.todo(['Freeze main, cut release branch', k.withSamples], 'All CI checks green', 'Changelog written', 'Migrations tested on a prod snapshot', 'Version bumped')],
      [k.h3('Release'), k.todo('Tag and build artifacts', 'Sign and notarize binaries', 'Publish update feed', 'Smoke test on Windows, macOS, Linux')],
      [k.h3('After'), k.todo('Announce in changelog and socials', 'Watch crash reports for 24 h', 'Close the milestone', 'Retro notes')],
    ),
    k.h2('Rollback plan'),
    k.ol(...k.exs(['Unpublish the update feed entry', 'Re-point latest to the previous build', 'Post a status update'], [''])),
    k.toggle('Release commands', k.code('bash', 'git checkout -b release/0.4.0\nnpm version minor\ngit push --follow-tags')),
  )),
  pageTpl({ id: 'prd', name: 'Feature spec / PRD', description: 'Problem, goals, requirements and launch plan for a feature.', category: 'tasks', icon: 'FileSpreadsheet', tags: ['prd', 'spec', 'product', 'requirements'] }, {}, (k) => k.doc(
    k.table(['Owner', 'Status', 'Target', 'Reviewers'], [[k.ex('You'), 'Draft', k.ex('Q1'), k.ex('Eng lead, Design')]]),
    k.toc(),
    k.h2('Problem'),
    k.p(k.ex('Students juggle courses, assignments and internship applications across five apps. Nothing shows what is due this week in one place.', 'What problem are we solving, and for whom?')),
    k.h2('Goals'), k.ul(...k.exs(['One view of everything due in the next 7 days', 'Set up in under 2 minutes from a template'], [''])),
    k.h2('Non-goals'), k.ul(...k.exs(['Grade calculation', 'LMS integrations (later)'], [''])),
    k.h2('Requirements'),
    k.table(['Priority', 'Requirement', 'Notes'], k.exs([['P0', 'Due-this-week widget on Home', 'Reads any database with a due role'], ['P1', 'Course color on cards', ''], ['P2', 'Weekly email digest', 'Needs cloud']], [['P0', '', '']])),
    k.h2('User flow'), k.ol(...k.exs(['Open New → Semester hub', 'Add courses', 'Assignments show up on Home'], [''])),
    k.h2('Success metrics'), k.ul(...k.exs(['40% of new users create a database in week one', 'Retention D30 +5 pts'], [''])),
    k.h2('Open questions'), k.toggle(k.ex('Should overdue items roll into today?', 'Question'), k.ex('Leaning yes, with a muted style.')),
  )),
  pageTpl({ id: 'rfc', name: 'RFC / Design doc', description: 'Context, proposal, alternatives and rollout for a technical change.', category: 'tasks', icon: 'DraftingCompass', tags: ['rfc', 'design doc', 'architecture', 'engineering'] }, {}, (k) => k.doc(
    k.callout('note', `**Status:** ${k.ex('In review', 'Draft')} · **Author:** ${k.ex('you', '…')} · **Updated:** {@0}`),
    k.h2('Summary'), k.p(k.ex('Replace whole-record last-write-wins with field-level LWW so two people editing different properties of a row never clobber each other.', 'One paragraph a busy reader can stop after.')),
    k.h2('Context'), k.p(k.ex('Today a write sends the full record. Concurrent edits to *different* fields lose data ~0.4% of the time in our telemetry.')),
    k.h2('Proposal'),
    k.p(k.ex('Each mutation carries only changed fields with a hybrid logical clock. The server keeps a per-field clock and applies a patch field by field:')),
    k.withSamples && k.code('ts', 'for (const [field, value] of Object.entries(patch)) {\n  if (hlc > clocks[field]) { record[field] = value; clocks[field] = hlc; }\n}'),
    k.withSamples && k.math('P(\\text{conflict}) \\approx 1 - e^{-\\lambda^2 t / f}'),
    k.h2('Alternatives considered'),
    k.toggle(k.ex('CRDTs (Yjs / Automerge)', 'Alternative A'), k.ex('Great for text, heavy for structured records; 3× storage.')),
    k.toggle(k.ex('Operational transform', 'Alternative B'), k.ex('Needs a central sequencer; hurts offline.')),
    k.h2('Rollout'), k.ol(...k.exs(['Ship behind a flag to internal spaces', 'Dual-write for one week, compare', 'Enable for everyone, remove old path'], [''])),
    k.h2('Risks'), k.ul(...k.exs(['Clock skew on devices: mitigated by HLC', 'Migration of old outbox entries'], [''])),
  )),
  pageTpl({ id: 'postmortem', name: 'Incident postmortem', description: 'Blameless write-up: impact, timeline, root cause, actions.', category: 'tasks', icon: 'Siren', tags: ['incident', 'postmortem', 'outage', 'sre', 'blameless'] }, {}, (k) => k.doc(
    k.callout('warning', `**Severity:** ${k.ex('SEV-2', '…')} · **Duration:** ${k.ex('47 min', '…')} · **Date:** {@-1}`),
    k.p('*Blameless: we look at systems and decisions, not people.*'),
    k.h2('Impact'), k.p(k.ex('Sync was delayed for ~18% of cloud users. No data was lost.', 'Who was affected, how, and for how long?')),
    k.h2('Timeline'),
    k.table(['Time', 'Event'], k.exs([['14:02', 'Deploy of sync v0.9 starts'], ['14:09', 'Error rate alert fires'], ['14:21', 'Rollback started'], ['14:49', 'Fully recovered']], [['', '']])),
    k.h2('Root cause'), k.p(k.ex('A migration added an index without `CONCURRENTLY`, locking the changes table during peak traffic.')),
    k.h2('What went well'), k.ul(...k.exs(['Alert fired within 7 minutes', 'Rollback was one command'], [''])),
    k.h2('What went wrong'), k.ul(...k.exs(['Migration was not reviewed for lock behavior'], [''])),
    k.h2('Action items'), k.todo(...k.exs<string | [string, boolean]>([['Lint migrations for blocking DDL', false], ['Add a staging load test', false], ['Status page auto-update', true]], [''])),
  )),
  pageTpl({ id: 'code-review', name: 'Code review checklist', description: 'What to check in a pull request, from correctness to naming.', category: 'tasks', icon: 'GitPullRequest', tags: ['code review', 'pr', 'pull request', 'checklist'] }, {}, (k) => k.doc(
    k.callout('tip', 'Review the **design** first, then the details. Ask questions instead of giving orders.'),
    k.p(`**PR:** ${k.ex('#128: Field-level sync', '…')} · **Author:** ${k.ex('teammate', '…')} · **Reviewed:** {@0}`),
    k.cols(
      [k.h3('Correctness'), k.todo('Does what the description says', 'Edge cases: empty, null, huge, unicode', 'Errors handled, not swallowed', 'No race conditions')],
      [k.h3('Quality'), k.todo('Tests cover the change', 'Names say what things are', 'No dead code or debug logs', 'Docs and types updated')],
    ),
    k.h3('Security & performance'), k.todo('Input validated at the boundary', 'No secrets in code or logs', 'No N+1 queries or hot-path allocations'),
    k.h2('Comments'),
    k.ul(...k.exs(['**nit:** `fetchAll` could be `listSpaces`', '**question:** why retry 5× here?', '**praise:** great test names'], [''])),
  )),
];

// ── School ──────────────────────────────────────────────────────────────────
const GRADES = [opt('g-a', 'A', 'green'), opt('g-am', 'A−', 'green'), opt('g-bp', 'B+', 'blue'), opt('g-b', 'B', 'blue'), opt('g-c', 'C', 'yellow'), opt('g-d', 'D', 'orange'), opt('g-f', 'F', 'red'), opt('g-ip', 'In progress', 'gray')];
const COURSE_CODES = [opt('c-cop3330', 'COP 3330', 'blue'), opt('c-cop3502', 'COP 3502', 'purple'), opt('c-mac2312', 'MAC 2312', 'orange'), opt('c-phy2048', 'PHY 2048', 'green'), opt('c-enc1102', 'ENC 1102', 'pink')];
const ASSIGN_STATUS = [opt('a-todo', 'Not started', 'gray', 'todo'), opt('a-doing', 'In progress', 'blue', 'inProgress'), opt('a-stuck', 'Stuck', 'orange', 'inProgress'), opt('a-sub', 'Submitted', 'purple', 'complete'), opt('a-graded', 'Graded', 'green', 'complete')];
const ASSIGN_TYPE = [opt('t-hw', 'Homework', 'blue'), opt('t-proj', 'Project', 'purple'), opt('t-exam', 'Exam', 'red'), opt('t-quiz', 'Quiz', 'orange'), opt('t-lab', 'Lab', 'green'), opt('t-read', 'Reading', 'gray')];

function courseSpec(): DatabaseSpec {
  return {
    title: 'Courses', icon: lucide('GraduationCap'),
    properties: [
      { ...TITLE_PROPERTY, name: 'Course' },
      { id: 'code', name: 'Code', type: 'text', icon: lucide('Hash') },
      { id: 'status', name: 'Status', type: 'status', icon: lucide('CircleDashed'), options: [opt('cs-plan', 'Planned', 'gray', 'todo'), opt('cs-now', 'Taking', 'blue', 'inProgress'), opt('cs-done', 'Completed', 'green', 'complete'), opt('cs-drop', 'Dropped', 'default', 'complete')] },
      { id: 'credits', name: 'Credits', type: 'number', icon: lucide('Coins') },
      { id: 'professor', name: 'Professor', type: 'text', icon: lucide('UserRound') },
      { id: 'schedule', name: 'Schedule', type: 'text', icon: lucide('Clock') },
      { id: 'room', name: 'Room', type: 'text', icon: lucide('MapPin') },
      { id: 'grade', name: 'Grade', type: 'select', icon: lucide('Award'), options: GRADES },
      { id: 'term', name: 'Term', type: 'select', icon: lucide('CalendarRange'), options: [opt('tm-f26', 'Fall 2026', 'orange'), opt('tm-s27', 'Spring 2027', 'green'), opt('tm-u27', 'Summer 2027', 'yellow')] },
      { id: 'syllabus', name: 'Syllabus', type: 'url', icon: lucide('Link') },
    ],
    views: (s) => [
      newView('table', 'All courses', { calcs: { credits: 'sum' }, columns: [col('title', 280), col('code', 110), col('status', 130), col('credits', 90), col('professor', 160), col('schedule', 170), col('room', 110), col('grade', 110), col('term', 130)] }),
      { ...defaultViewFor(s, 'board', 'By term'), groupBy: 'term', cardProperties: ['code', 'credits', 'grade'] },
      newView('gallery', 'Cards', { cover: 'none', cardProperties: ['code', 'professor', 'schedule'] }),
    ],
    rows: [
      { title: 'Object-Oriented Programming', props: { code: 'COP 3330', status: 'cs-now', credits: 3, professor: 'Dr. Alvarez', schedule: 'Tue/Thu 10:30–11:45', room: 'HEC 101', grade: 'g-ip', term: 'tm-f26' } },
      { title: 'Computer Science I', props: { code: 'COP 3502', status: 'cs-now', credits: 3, professor: 'Dr. Chen', schedule: 'Mon/Wed/Fri 9:30–10:20', room: 'CB1 121', grade: 'g-ip', term: 'tm-f26' } },
      { title: 'Calculus II', props: { code: 'MAC 2312', status: 'cs-now', credits: 4, professor: 'Prof. Okafor', schedule: 'Mon–Thu 12:00–12:50', room: 'MSB 260', grade: 'g-ip', term: 'tm-f26' } },
      { title: 'Physics I', props: { code: 'PHY 2048', status: 'cs-now', credits: 3, professor: 'Dr. Patel', schedule: 'Tue/Thu 13:30–14:45', room: 'PSB 160', grade: 'g-ip', term: 'tm-f26' } },
      { title: 'Composition II', props: { code: 'ENC 1102', status: 'cs-done', credits: 3, professor: 'Prof. Rivera', schedule: 'Online', grade: 'g-a', term: 'tm-u27' } },
    ],
  };
}

function assignmentSpec(now: number, k: ContentKit, course: PropertyDefLike): DatabaseSpec {
  return {
    title: 'Assignments', icon: lucide('ClipboardList'),
    properties: [
      { ...TITLE_PROPERTY, name: 'Assignment' },
      course,
      { id: 'type', name: 'Type', type: 'select', icon: lucide('Shapes'), options: ASSIGN_TYPE },
      { id: 'due', name: 'Due', type: 'date', role: 'due', icon: lucide('CalendarClock'), includeTime: true, dateFormat: 'relative' },
      { id: 'status', name: 'Status', type: 'status', role: 'status', icon: lucide('CircleDashed'), options: ASSIGN_STATUS },
      { id: 'priority', name: 'Priority', type: 'select', role: 'priority', icon: lucide('Flag'), options: PRIORITY },
      { id: 'weight', name: 'Weight', type: 'number', icon: lucide('Scale'), numberFormat: 'percent' },
      { id: 'grade', name: 'Grade', type: 'number', icon: lucide('Award'), numberFormat: 'percent' },
    ],
    views: (s) => [
      newView('list', 'Due soon', { filters: [{ propertyId: 'status', op: 'isNot', value: 'group:complete' }], sorts: [{ propertyId: 'due', dir: 'asc' }], cardProperties: ['course', 'type', 'due'] }),
      { ...defaultViewFor(s, 'board', 'Board'), groupBy: 'status', cardProperties: ['course', 'due', 'weight'] },
      { ...defaultViewFor(s, 'calendar', 'Calendar'), dateProperty: 'due', cardProperties: ['course'] },
      newView('table', 'All', { sorts: [{ propertyId: 'due', dir: 'asc' }], calcs: { grade: 'avg', weight: 'sum' } }),
    ],
    rowTemplates: [{ id: 'rt-assign', name: 'Assignment', icon: lucide('ClipboardList'), props: { status: 'a-todo', type: 't-hw' }, content: k.doc(k.h2('Requirements'), k.todo(''), k.h2('Resources'), k.ul(''), k.h2('Notes'), k.p()) }],
    rows: [],
  };
}
type PropertyDefLike = DatabaseSpec['properties'][number];
const at9 = (now: number, d: number) => at(now, d, 23);

const SCHOOL: TemplateDef[] = [
  dbTpl({ id: 'course-tracker', name: 'Course tracker', description: 'Credits, professor, schedule and grade for every class.', category: 'school', icon: 'GraduationCap', tags: ['courses', 'classes', 'semester', 'gpa', 'college'] }, () => courseSpec()),
  dbTpl({ id: 'assignment-tracker', name: 'Assignment tracker', description: 'Homework, projects and exams by course, due date and weight.', category: 'school', icon: 'ClipboardList', tags: ['homework', 'assignments', 'due dates', 'exams', 'college'] }, (now, _ctx, k) => {
    const spec = assignmentSpec(now, k, { id: 'course', name: 'Course', type: 'select', role: 'labels', icon: lucide('BookMarked'), options: COURSE_CODES });
    spec.rows = [
      { title: 'Project 2: Inventory system (inheritance)', props: { course: 'c-cop3330', type: 't-proj', due: at9(now, 3), status: 'a-doing', priority: 'p-high', weight: 0.15 } },
      { title: 'Linked list lab', props: { course: 'c-cop3502', type: 't-lab', due: at9(now, 1), status: 'a-stuck', priority: 'p-urgent', weight: 0.05 } },
      { title: 'Series & convergence problem set', props: { course: 'c-mac2312', type: 't-hw', due: at9(now, 5), status: 'a-todo', priority: 'p-med', weight: 0.04 } },
      { title: 'Midterm 2', props: { course: 'c-phy2048', type: 't-exam', due: at(now, 9, 13), status: 'a-todo', priority: 'p-high', weight: 0.2 } },
      { title: 'UML class diagram quiz', props: { course: 'c-cop3330', type: 't-quiz', due: at9(now, -2), status: 'a-graded', priority: 'p-low', weight: 0.02, grade: 0.95 } },
      { title: 'Argumentative essay draft', props: { course: 'c-enc1102', type: 't-proj', due: at9(now, -4), status: 'a-sub', priority: 'p-med', weight: 0.1 } },
    ];
    return spec;
  }),
  {
    id: 'semester-hub', name: 'Semester hub', description: 'Courses and assignments linked together, with this week up front.', category: 'school', icon: 'School', kind: 'page',
    tags: ['semester', 'dashboard', 'courses', 'assignments', 'relation', 'college'],
    build(ctx, o = DEFAULT_OPTS) {
      const now = ctx.now ?? Date.now();
      const k = contentKit(now, o.withSamples);
      const root = pageRoot(ctx, 'semester-hub', { title: 'Fall semester', icon: 'School', fullWidth: true });
      const [k1, k2] = keysAfter(null, 2);
      const courses = childDb(root, 'course-tracker', courseSpec(), ctx, o, k1!);
      const courseRows = courses.all.slice(1);
      const cid = (code: string) => { const r = courseRows.find((x) => x.props.code === code); return r ? [r.id] : []; };
      const spec = assignmentSpec(now, k, { id: 'course', name: 'Course', type: 'relation', icon: lucide('BookMarked'), relationDatabaseId: courses.db.id });
      spec.rows = [
        { title: 'Project 2: Inventory system (inheritance)', props: { course: cid('COP 3330'), type: 't-proj', due: at9(now, 3), status: 'a-doing', priority: 'p-high', weight: 0.15 } },
        { title: 'Linked list lab', props: { course: cid('COP 3502'), type: 't-lab', due: at9(now, 1), status: 'a-stuck', priority: 'p-urgent', weight: 0.05 } },
        { title: 'Series & convergence problem set', props: { course: cid('MAC 2312'), type: 't-hw', due: at9(now, 5), status: 'a-todo', priority: 'p-med', weight: 0.04 } },
        { title: 'Midterm 2', props: { course: cid('PHY 2048'), type: 't-exam', due: at(now, 9, 13), status: 'a-todo', priority: 'p-high', weight: 0.2 } },
      ];
      const assignments = childDb(root, 'assignment-tracker', spec, ctx, o, k2!);
      root.content = k.doc(
        k.callout('default', `Week of {@0}. Focus: ${k.ex('**COP 3330 project 2** and the **PHY 2048** midterm.', '…')}`),
        k.cols(
          [k.h3('This week'), k.todo(...k.exs(['Finish inheritance refactor', 'Office hours Thu 2pm', 'Practice exam #2'], ['']))],
          [k.h3('Links'), k.ul(...k.exs(['Canvas', 'Degree audit', 'Tutoring center hours'], ['']))],
        ),
        k.h2('Assignments'), k.embed(assignments.db.id),
        k.h2('Courses'), k.embed(courses.db.id),
      );
      return { root, children: [...courses.all, ...assignments.all] };
    },
  },
  pageTpl({ id: 'lecture-notes', name: 'Lecture notes', description: 'Cornell-style notes: cues, notes, summary and review questions.', category: 'school', icon: 'NotebookPen', tags: ['notes', 'lecture', 'cornell', 'class'] }, {}, (k) => k.doc(
    k.p(`**Course:** ${k.ex('COP 3330 · Object-Oriented Programming', '…')} · **Lecture:** ${k.ex('9', '#')} · {@0}`),
    k.callout('note', `**Summary:** ${k.ex('Polymorphism lets one interface stand for many forms; dynamic dispatch picks the method at runtime based on the object type, not the reference type.', 'Write this last, in your own words.')}`),
    k.cols(
      [k.h3('Cues'), k.ul(...k.exs(['What is dynamic dispatch?', 'Overloading vs overriding', 'When to use an interface?'], ['']))],
      [k.h3('Notes'),
        k.ul(...k.exs<string | [string, ...Block[]]>([
          ['**Overriding**: same signature in a subclass; resolved at runtime', '`@Override` catches typos at compile time'],
          '**Overloading**: same name, different parameters; resolved at compile time',
          ['**Abstract class** vs **interface**', 'Abstract: shared state + partial implementation', 'Interface: a capability contract, multiple allowed'],
        ], [''])),
        k.withSamples && k.code('java', 'Shape s = new Circle(2);\ns.area(); // calls Circle.area() via dynamic dispatch'),
      ],
    ),
    k.h2('Review questions'),
    k.toggle(k.ex('Why does `s.area()` call Circle\'s method?', 'Question'), k.ex('The JVM looks up the method on the runtime class (vtable), not the declared type.')),
    k.toggle(k.ex('Can a static method be overridden?', 'Question'), k.ex('No. Static methods are hidden, not overridden; binding is at compile time.')),
    k.h2('To do'), k.todo(...k.exs(['Read chapter 10.3', 'Redo the Shape exercise without notes'], [''])),
  )),
  pageTpl({ id: 'study-guide', name: 'Study guide', description: 'Exam prep with topics, formulas and flip-card Q&A toggles.', category: 'school', icon: 'BrainCircuit', tags: ['exam', 'study', 'flashcards', 'review', 'midterm', 'final'] }, {}, (k) => k.doc(
    k.callout('important', `**${k.ex('PHY 2048 Midterm 2', 'Exam')}** · {@9} · ${k.ex('Chapters 5–8, closed book, one formula sheet', 'Scope, format, allowed materials')}`),
    k.h2('Topics'),
    k.todo(...k.exs<string | [string, boolean]>([['Newton\'s laws & free-body diagrams', true], ['Work–energy theorem', true], ['Conservation of momentum', false], ['Rotational kinematics', false]], [''])),
    k.h2('Formulas'),
    k.withSamples ? k.math('W = \\int \\vec F \\cdot d\\vec r \\qquad K = \\tfrac12 m v^2 \\qquad \\vec p = m\\vec v') : k.math(''),
    k.h2('Flashcards'),
    k.p('*Click a question to reveal the answer. Try to answer out loud first.*'),
    k.toggle(k.ex('When is mechanical energy conserved?', 'Question 1'), k.ex('When only conservative forces do work (no friction, no drag).')),
    k.toggle(k.ex('Elastic vs inelastic collision?', 'Question 2'), k.ex('Both conserve momentum; only elastic also conserves kinetic energy.')),
    k.toggle(k.ex('Torque in terms of r and F?', 'Question 3'), k.withSamples ? k.math('\\tau = r F \\sin\\theta') : ''),
    k.h2('Practice plan'),
    k.table(['Day', 'Focus', 'Done'], k.exs([['{@6}', 'Ch. 5–6 problems', '☐'], ['{@7}', 'Ch. 7–8 problems', '☐'], ['{@8}', 'Full practice exam', '☐']], [['', '', '']])),
  )),
  dbTpl({ id: 'class-schedule', name: 'Class schedule', description: 'Lectures, labs, office hours and exams on a calendar.', category: 'school', icon: 'CalendarClock', tags: ['schedule', 'calendar', 'timetable', 'classes', 'office hours'] }, (now) => {
    const slot = (d: number, h: number, mins: number) => { const s = at(now, d, h).start; return { start: s, end: s + mins * 60_000, allDay: false }; };
    return {
      title: 'Class schedule', icon: lucide('CalendarClock'),
      properties: [
        { ...TITLE_PROPERTY, name: 'Class' },
        { id: 'when', name: 'When', type: 'date', role: 'due', icon: lucide('Clock'), includeTime: true },
        { id: 'kind', name: 'Type', type: 'select', icon: lucide('Shapes'), options: [opt('k-lec', 'Lecture', 'blue'), opt('k-lab', 'Lab', 'green'), opt('k-rec', 'Recitation', 'purple'), opt('k-oh', 'Office hours', 'yellow'), opt('k-exam', 'Exam', 'red')] },
        { id: 'course', name: 'Course', type: 'select', role: 'labels', icon: lucide('BookMarked'), options: COURSE_CODES },
        { id: 'location', name: 'Location', type: 'text', icon: lucide('MapPin') },
      ],
      views: (s) => [{ ...defaultViewFor(s, 'calendar', 'Week'), dateProperty: 'when', cardProperties: ['course', 'location'] }, newView('list', 'Upcoming', { filters: [{ propertyId: 'when', op: 'onOrAfter', value: 'today' }], sorts: [{ propertyId: 'when', dir: 'asc' }], cardProperties: ['kind', 'location'] }), defaultViewFor(s, 'table')],
      rows: [
        { title: 'COP 3330 lecture', props: { when: slot(0, 10, 75), kind: 'k-lec', course: 'c-cop3330', location: 'HEC 101' } },
        { title: 'COP 3502 lab', props: { when: slot(1, 14, 110), kind: 'k-lab', course: 'c-cop3502', location: 'ENG2 203' } },
        { title: 'Calc II recitation', props: { when: slot(1, 12, 50), kind: 'k-rec', course: 'c-mac2312', location: 'MSB 260' } },
        { title: 'Dr. Alvarez office hours', props: { when: slot(2, 15, 60), kind: 'k-oh', course: 'c-cop3330', location: 'HEC 345' } },
        { title: 'Physics midterm 2', props: { when: slot(9, 13, 75), kind: 'k-exam', course: 'c-phy2048', location: 'PSB 160' } },
      ],
    };
  }),
  pageTpl({ id: 'reading-notes', name: 'Reading notes', description: 'Summary, key ideas, quotes and questions for a book or paper.', category: 'school', icon: 'BookOpenText', tags: ['reading', 'book', 'paper', 'notes', 'summary'] }, {}, (k) => k.doc(
    k.table(['Title', 'Author', 'Type', 'Read'], [[k.ex('Clean Architecture'), k.ex('Robert C. Martin'), k.ex('Book'), '{@0}']]),
    k.h2('One-sentence summary'), k.p(k.ex('Keep business rules independent of frameworks, databases and UI so they stay easy to test and change.', '')),
    k.h2('Key ideas'), k.ol(...k.exs(['Dependencies point inward, toward policy', 'Boundaries are drawn where things change for different reasons', 'Frameworks are details'], [''])),
    k.h2('Quotes'), k.quote(k.ex('“The goal of software architecture is to minimize the human resources required to build and maintain the required system.”', '“…”')),
    k.h2('Questions'), k.toggle(k.ex('How does this apply to a small React app?', 'Question'), k.ex('Keep data/model code free of React; components stay thin adapters.')),
    k.h2('Apply it'), k.todo(...k.exs(['Move API calls out of components in my portfolio project'], [''])),
  )),
  pageTpl({ id: 'lab-report', name: 'Lab report', description: 'Hypothesis, method, data, calculations and discussion.', category: 'school', icon: 'FlaskConical', tags: ['lab', 'report', 'science', 'experiment', 'physics'] }, {}, (k) => k.doc(
    k.p(`**Course:** ${k.ex('PHY 2048L', '…')} · **Partners:** ${k.ex('J. Kim, R. Diaz', '…')} · **Date:** {@-1}`),
    k.h2('Abstract'), k.p(k.ex('We measured g using a simple pendulum of varying length and obtained 9.79 ± 0.04 m/s², within 0.2% of the accepted value.', '')),
    k.h2('Hypothesis'), k.p(k.ex('The period T grows with the square root of length L and is independent of mass.', '')),
    k.withSamples ? k.math('T = 2\\pi\\sqrt{\\frac{L}{g}}') : null,
    k.h2('Materials'), k.ul(...k.exs(['String, 3 brass bobs', 'Meter stick', 'Photogate timer'], [''])),
    k.h2('Procedure'), k.ol(...k.exs(['Set L = 0.25 m and release from 10°', 'Time 10 oscillations, repeat 3×', 'Repeat for L = 0.50, 0.75, 1.00 m'], [''])),
    k.h2('Data'),
    k.table(['L (m)', 'T₁ (s)', 'T₂ (s)', 'T₃ (s)', 'T̄ (s)'], k.exs([['0.25', '1.004', '1.002', '1.006', '1.004'], ['0.50', '1.419', '1.421', '1.418', '1.419'], ['0.75', '1.738', '1.740', '1.737', '1.738'], ['1.00', '2.007', '2.009', '2.006', '2.007']], [['', '', '', '', '']])),
    k.h2('Calculations'), k.withSamples ? k.math('g = \\frac{4\\pi^2 L}{\\bar T^2} = \\frac{4\\pi^2 (1.00)}{(2.007)^2} \\approx 9.80\\ \\text{m/s}^2') : k.p(),
    k.h2('Discussion'), k.p(k.ex('Most error came from reaction time; the photogate reduced spread to ±2 ms. Large angles (>15°) would break the small-angle approximation.', '')),
    k.h2('Conclusion'), k.p(),
    k.h2('References'), k.ol(...k.exs(['Serway & Jewett, *Physics for Scientists and Engineers*, ch. 15'], [''])),
  )),
];

// ── Career ──────────────────────────────────────────────────────────────────
const CAREER: TemplateDef[] = [
  dbTpl({ id: 'job-tracker', name: 'Internship tracker', description: 'Applications from wishlist to offer, with deadlines and referrals.', category: 'career', icon: 'BriefcaseBusiness', tags: ['internship', 'jobs', 'applications', 'recruiting', 'career'] }, (now, _ctx, k) => ({
    title: 'Internship applications', icon: lucide('BriefcaseBusiness'),
    properties: [
      { ...TITLE_PROPERTY, name: 'Company' },
      { id: 'role', name: 'Role', type: 'text', icon: lucide('IdCard') },
      { id: 'stage', name: 'Stage', type: 'status', role: 'status', icon: lucide('Route'), options: [
        opt('j-wish', 'Wishlist', 'gray', 'todo'), opt('j-applied', 'Applied', 'blue', 'inProgress'), opt('j-oa', 'Online assessment', 'yellow', 'inProgress'),
        opt('j-int', 'Interviewing', 'purple', 'inProgress'), opt('j-offer', 'Offer', 'green', 'complete'), opt('j-rej', 'Rejected', 'red', 'complete'), opt('j-wd', 'Withdrawn', 'default', 'complete'),
      ] },
      { id: 'deadline', name: 'Deadline', type: 'date', role: 'due', icon: lucide('CalendarClock'), dateFormat: 'relative' },
      { id: 'tier', name: 'Priority', type: 'select', role: 'priority', icon: lucide('Star'), options: [opt('tr-safety', 'Safety', 'gray'), opt('tr-target', 'Target', 'blue'), opt('tr-reach', 'Reach', 'orange'), opt('tr-dream', 'Dream', 'red')] },
      { id: 'referral', name: 'Referral', type: 'checkbox', icon: lucide('Handshake') },
      { id: 'referrer', name: 'Referred by', type: 'text', icon: lucide('UserRound') },
      { id: 'location', name: 'Location', type: 'select', icon: lucide('MapPin'), options: [opt('lo-remote', 'Remote', 'green'), opt('lo-hybrid', 'Hybrid', 'yellow'), opt('lo-onsite', 'On-site', 'blue')] },
      { id: 'season', name: 'Season', type: 'select', role: 'labels', icon: lucide('Sun'), options: [opt('se-s27', 'Summer 2027', 'orange'), opt('se-f27', 'Fall 2027', 'brown'), opt('se-ng', 'New grad', 'purple')] },
      { id: 'pay', name: 'Pay / hr', type: 'number', icon: lucide('DollarSign'), numberFormat: 'dollar' },
      { id: 'applied', name: 'Applied on', type: 'date', icon: lucide('Send'), dateFormat: 'short' },
      { id: 'link', name: 'Posting', type: 'url', icon: lucide('Link') },
    ],
    views: (s) => [
      { ...defaultViewFor(s, 'board', 'Pipeline'), groupBy: 'stage', cardProperties: ['role', 'deadline', 'tier', 'referral'] },
      newView('table', 'All applications', { columns: [col('title', 220), col('role', 240), col('stage', 170), col('deadline', 140), col('tier', 110), col('referral', 90), col('location', 110), col('pay', 100), col('applied', 120), col('link', 160)] }),
      newView('list', 'Deadlines', { filters: [{ propertyId: 'stage', op: 'is', value: 'j-wish' }], sorts: [{ propertyId: 'deadline', dir: 'asc' }], cardProperties: ['role', 'deadline'] }),
      { ...defaultViewFor(s, 'calendar', 'Calendar'), dateProperty: 'deadline', cardProperties: ['stage'] },
    ],
    rowTemplates: [{ id: 'rt-app', name: 'Application', icon: lucide('Send'), props: { stage: 'j-wish', season: 'se-s27' }, content: k.doc(k.h2('Why this company'), k.p(), k.h2('Contacts'), k.ul(''), k.h2('Interview log'), k.toggle('Round 1', ''), k.h2('Questions to ask'), k.ul('')) }],
    rows: [
      { title: 'Stripe', props: { role: 'Software Engineering Intern', stage: 'j-oa', deadline: at(now, 2), tier: 'tr-dream', referral: true, referrer: 'Club alum', location: 'lo-hybrid', season: 'se-s27', pay: 55, applied: at(now, -6), link: 'https://stripe.com/jobs' } },
      { title: 'Lockheed Martin', props: { role: 'Software Engineer Intern, Embedded', stage: 'j-int', deadline: at(now, 5), tier: 'tr-target', referral: false, location: 'lo-onsite', season: 'se-s27', pay: 32, applied: at(now, -14) } },
      { title: 'NVIDIA', props: { role: 'Systems Software Intern', stage: 'j-applied', tier: 'tr-reach', referral: false, location: 'lo-onsite', season: 'se-s27', pay: 48, applied: at(now, -3) } },
      { title: 'Orbital Labs', props: { role: 'Full-stack Intern', stage: 'j-offer', tier: 'tr-safety', referral: true, referrer: 'Career fair', location: 'lo-remote', season: 'se-s27', pay: 30, applied: at(now, -30) } },
      { title: 'Microsoft', props: { role: 'Explore Intern', stage: 'j-wish', deadline: at(now, 8), tier: 'tr-target', referral: false, location: 'lo-onsite', season: 'se-s27' } },
      { title: 'Jane Street', props: { role: 'Software Engineer Intern', stage: 'j-rej', tier: 'tr-dream', referral: false, location: 'lo-onsite', season: 'se-s27', applied: at(now, -40) } },
    ],
  })),
  {
    id: 'interview-prep', name: 'Interview prep', description: 'A LeetCode log, behavioral stories (STAR) and a study plan.', category: 'career', icon: 'Swords', kind: 'page',
    tags: ['leetcode', 'interview', 'dsa', 'behavioral', 'star', 'coding'],
    build(ctx, o = DEFAULT_OPTS) {
      const now = ctx.now ?? Date.now();
      const k = contentKit(now, o.withSamples);
      const root = pageRoot(ctx, 'interview-prep', { title: 'Interview prep', icon: 'Swords' });
      const log = childDb(root, 'leetcode-log', {
        title: 'LeetCode log', icon: lucide('SquareTerminal'),
        properties: [
          { ...TITLE_PROPERTY, name: 'Problem' },
          { id: 'difficulty', name: 'Difficulty', type: 'select', role: 'priority', icon: lucide('Gauge'), options: [opt('d-easy', 'Easy', 'green'), opt('d-med', 'Medium', 'yellow'), opt('d-hard', 'Hard', 'red')] },
          { id: 'topics', name: 'Topics', type: 'multiSelect', role: 'labels', icon: lucide('Tags'), options: [opt('tp-arr', 'Arrays & hashing', 'blue'), opt('tp-2p', 'Two pointers', 'purple'), opt('tp-sw', 'Sliding window', 'pink'), opt('tp-tree', 'Trees', 'green'), opt('tp-graph', 'Graphs', 'orange'), opt('tp-dp', 'Dynamic programming', 'red'), opt('tp-heap', 'Heap', 'brown')] },
          { id: 'status', name: 'Status', type: 'status', role: 'status', icon: lucide('CircleDashed'), options: [opt('lc-todo', 'To do', 'gray', 'todo'), opt('lc-try', 'Attempted', 'orange', 'inProgress'), opt('lc-review', 'Review again', 'yellow', 'inProgress'), opt('lc-solved', 'Solved', 'green', 'complete')] },
          { id: 'review', name: 'Next review', type: 'date', role: 'due', icon: lucide('RotateCcw'), dateFormat: 'relative' },
          { id: 'time', name: 'Minutes', type: 'number', icon: lucide('Timer') },
          { id: 'pattern', name: 'Key insight', type: 'text', icon: lucide('Lightbulb') },
          { id: 'link', name: 'Link', type: 'url', icon: lucide('Link') },
        ],
        views: (s) => [
          newView('table', 'Log', { calcs: { time: 'avg' }, columns: [col('title', 240), col('difficulty', 110), col('topics', 200), col('status', 140), col('time', 90), col('pattern', 280), col('review', 130)] }),
          { ...defaultViewFor(s, 'board', 'By topic'), groupBy: 'difficulty', cardProperties: ['topics', 'status'] },
          newView('list', 'Due for review', { filters: [{ propertyId: 'review', op: 'onOrBefore', value: 'today' }], sorts: [{ propertyId: 'review', dir: 'asc' }] }),
        ],
        rows: [
          { title: 'Two Sum', props: { difficulty: 'd-easy', topics: ['tp-arr'], status: 'lc-solved', time: 8, pattern: 'Hash map of complement → index', link: 'https://leetcode.com/problems/two-sum/' } },
          { title: 'Longest Substring Without Repeating Characters', props: { difficulty: 'd-med', topics: ['tp-sw'], status: 'lc-review', review: at(now, 0), time: 34, pattern: 'Window + last-seen index; jump left pointer' } },
          { title: 'Number of Islands', props: { difficulty: 'd-med', topics: ['tp-graph'], status: 'lc-solved', time: 21, pattern: 'Flood fill with DFS, mark visited in place' } },
          { title: 'Coin Change', props: { difficulty: 'd-med', topics: ['tp-dp'], status: 'lc-try', review: at(now, 1), time: 45, pattern: 'dp[a] = min(dp[a − c] + 1)' } },
          { title: 'Merge k Sorted Lists', props: { difficulty: 'd-hard', topics: ['tp-heap'], status: 'lc-todo', review: at(now, 3) } },
        ],
      }, ctx, o, keysAfter(null, 1)[0]!);
      root.content = k.doc(
        k.callout('tip', `Goal: ${k.ex('**75 problems** before {@45}, 2 mock interviews a week.', 'set a target and a date.')}`),
        k.h2('Problem log'), k.embed(log.db.id),
        k.h2('Behavioral stories (STAR)'),
        k.toggle(k.ex('Tell me about a hard technical problem', 'Story 1'),
          k.ex('**Situation:** Baja SAE data logger dropped samples at high RPM.'), k.ex('**Task:** Get clean 1 kHz logs before competition.'),
          k.ex('**Action:** Moved SD writes to a DMA double buffer; profiled ISR timing.'), k.ex('**Result:** Zero dropped samples; used for suspension tuning.')),
        k.toggle(k.ex('A time you disagreed with a teammate', 'Story 2'), k.ex('**S / T / A / R**')),
        k.h2('Checklist before an interview'),
        k.todo('Research the team and product', 'Two questions to ask them', 'Re-read my resume bullets', 'Test camera, mic and IDE'),
      );
      return { root, children: log.all };
    },
  },
  dbTpl({ id: 'portfolio-log', name: 'Project portfolio', description: 'Every project with stack, links and resume-ready highlights.', category: 'career', icon: 'FolderGit2', tags: ['portfolio', 'projects', 'resume', 'github', 'side projects'] }, (now, _ctx, k) => ({
    title: 'Portfolio', icon: lucide('FolderGit2'),
    properties: [
      { ...TITLE_PROPERTY, name: 'Project' },
      { id: 'status', name: 'Status', type: 'status', icon: lucide('CircleDashed'), options: [opt('pf-idea', 'Idea', 'gray', 'todo'), opt('pf-build', 'Building', 'blue', 'inProgress'), opt('pf-ship', 'Shipped', 'green', 'complete'), opt('pf-arch', 'Archived', 'default', 'complete')] },
      { id: 'stack', name: 'Stack', type: 'multiSelect', role: 'labels', icon: lucide('Layers'), options: [opt('st-ts', 'TypeScript', 'blue'), opt('st-react', 'React', 'purple'), opt('st-rust', 'Rust', 'orange'), opt('st-java', 'Java', 'red'), opt('st-py', 'Python', 'yellow'), opt('st-c', 'C / embedded', 'gray')] },
      { id: 'highlight', name: 'Resume bullet', type: 'text', icon: lucide('Sparkle') },
      { id: 'repo', name: 'Repo', type: 'url', icon: lucide('Github') },
      { id: 'demo', name: 'Demo', type: 'url', icon: lucide('ExternalLink') },
      { id: 'started', name: 'Started', type: 'date', icon: lucide('Calendar'), dateFormat: 'short' },
      { id: 'ready', name: 'On resume', type: 'checkbox', icon: lucide('FileCheck') },
    ],
    views: (s) => [newView('gallery', 'Gallery', { cover: 'content', cardProperties: ['status', 'stack', 'highlight'] }), newView('table', 'Table'), { ...defaultViewFor(s, 'board', 'By status'), groupBy: 'status', cardProperties: ['stack'] }],
    rowTemplates: [{ id: 'rt-proj', name: 'Project write-up', icon: lucide('FolderGit2'), props: { status: 'pf-build' }, content: k.doc(k.h2('What it does'), k.p(), k.h2('How I built it'), k.p(), k.h2('Hardest problem'), k.p(), k.h2('Impact / numbers'), k.ul('')) }],
    rows: [
      { title: 'Baja telemetry dashboard', props: { status: 'pf-ship', stack: ['st-c', 'st-ts', 'st-react'], highlight: 'Built 1 kHz CAN logger + live dashboard used to tune suspension, cutting test days 30%', started: at(now, -120), ready: true } },
      { title: 'Campus course planner', props: { status: 'pf-build', stack: ['st-ts', 'st-react'], highlight: 'Prerequisite-aware schedule builder for 400+ students', started: at(now, -40), ready: false } },
      { title: 'Library management (COP 3330)', props: { status: 'pf-ship', stack: ['st-java'], highlight: 'OOP design with 12 classes, 90% test coverage', started: at(now, -20), ready: true } },
      { title: 'Rust ray tracer', props: { status: 'pf-idea', stack: ['st-rust'] } },
    ],
  })),
  dbTpl({ id: 'networking-crm', name: 'Networking CRM', description: 'People you meet, where, and when to follow up.', category: 'career', icon: 'Contact', tags: ['networking', 'crm', 'contacts', 'linkedin', 'career fair', 'follow up'] }, (now) => ({
    title: 'Network', icon: lucide('Contact'),
    properties: [
      { ...TITLE_PROPERTY, name: 'Name' },
      { id: 'company', name: 'Company', type: 'text', icon: lucide('Building2') },
      { id: 'jobTitle', name: 'Role', type: 'text', icon: lucide('IdCard') },
      { id: 'status', name: 'Status', type: 'status', role: 'status', icon: lucide('CircleDashed'), options: [opt('n-reach', 'Reach out', 'gray', 'todo'), opt('n-wait', 'Waiting to hear back', 'yellow', 'inProgress'), opt('n-chat', 'Coffee chat set', 'blue', 'inProgress'), opt('n-conn', 'Connected', 'green', 'complete')] },
      { id: 'met', name: 'Met via', type: 'select', role: 'labels', icon: lucide('Sparkles'), options: [opt('m-fair', 'Career fair', 'blue'), opt('m-li', 'LinkedIn', 'purple'), opt('m-club', 'Club / team', 'orange'), opt('m-class', 'Class', 'green'), opt('m-hack', 'Hackathon', 'pink'), opt('m-ref', 'Intro', 'yellow')] },
      { id: 'last', name: 'Last contact', type: 'date', icon: lucide('History'), dateFormat: 'relative' },
      { id: 'next', name: 'Follow up', type: 'date', role: 'due', icon: lucide('BellRing'), dateFormat: 'relative' },
      { id: 'email', name: 'Email', type: 'email', icon: lucide('Mail') },
      { id: 'linkedin', name: 'LinkedIn', type: 'url', icon: lucide('Linkedin') },
      { id: 'notes', name: 'Notes', type: 'text', icon: lucide('StickyNote') },
    ],
    views: (s) => [
      newView('table', 'Everyone', { sorts: [{ propertyId: 'next', dir: 'asc' }] }),
      newView('list', 'Follow up this week', { filters: [{ propertyId: 'next', op: 'onOrBefore', value: 'oneWeekFromNow' }], sorts: [{ propertyId: 'next', dir: 'asc' }], cardProperties: ['company', 'next'] }),
      { ...defaultViewFor(s, 'board', 'Board'), groupBy: 'status', cardProperties: ['company', 'met', 'next'] },
    ],
    rows: [
      { title: 'Priya Nair', props: { company: 'Stripe', jobTitle: 'Software Engineer', status: 'n-chat', met: 'm-fair', last: at(now, -5), next: at(now, 2), notes: 'Works on payments infra; offered a referral after chat' } },
      { title: 'Marcus Lee', props: { company: 'Lockheed Martin', jobTitle: 'Embedded Engineer', status: 'n-wait', met: 'm-club', last: at(now, -10), next: at(now, 4), notes: 'Baja alum, 2023' } },
      { title: 'Dana Ortiz', props: { company: 'Orbital Labs', jobTitle: 'CTO', status: 'n-conn', met: 'm-hack', last: at(now, -2), next: at(now, 30) } },
      { title: 'Sam Whitaker', props: { company: 'Microsoft', jobTitle: 'Recruiter', status: 'n-reach', met: 'm-li', next: at(now, 0) } },
    ],
  })),
];

// ── Projects ────────────────────────────────────────────────────────────────
const SUBSYSTEMS = [opt('ss-chassis', 'Chassis', 'gray'), opt('ss-susp', 'Suspension', 'blue'), opt('ss-drive', 'Drivetrain', 'orange'), opt('ss-brakes', 'Brakes', 'red'), opt('ss-elec', 'Electrical', 'yellow'), opt('ss-ergo', 'Ergonomics', 'green')];

const PROJECTS: TemplateDef[] = [
  pageTpl({ id: 'project-brief', name: 'Project brief', description: 'One page that says why, what, who and by when.', category: 'projects', icon: 'Compass', tags: ['brief', 'project', 'kickoff', 'scope', 'charter'] }, {}, (k) => k.doc(
    k.callout('default', `**One-liner:** ${k.ex('A desktop notes app that works offline first and syncs when it can.', 'What are we making, in one sentence?')}`),
    k.cols(
      [k.h3('Owner'), k.p(k.ex('You', '…')), k.h3('Team'), k.p(k.ex('3 engineers, 1 designer', '…'))],
      [k.h3('Start'), k.p('{@0}'), k.h3('Ship'), k.p('{@60}')],
      [k.h3('Status'), k.p(k.ex('**On track**', '…')), k.h3('Budget'), k.p(k.ex('$2,400', '…'))],
    ),
    k.h2('Why now'), k.p(k.ex('Users lose work on flaky Wi-Fi. Competitors require a connection to open a page.', '')),
    k.h2('Scope'),
    k.cols([k.h3('In'), k.ul(...k.exs(['Offline editing', 'Background sync', 'Conflict resolution'], ['']))], [k.h3('Out'), k.ul(...k.exs(['Mobile app', 'Real-time cursors'], ['']))]),
    k.h2('Milestones'),
    k.table(['Milestone', 'Date', 'Done when'], k.exs([['Prototype', '{@14}', 'Edits survive a restart offline'], ['Beta', '{@35}', '20 testers syncing daily'], ['Launch', '{@60}', 'Public download page live']], [['', '', '']])),
    k.h2('Risks'), k.ul(...k.exs(['Sync bugs erode trust → heavy test suite and backups', 'Scope creep → weekly scope review'], [''])),
  )),
  {
    id: 'engineering-plan', name: 'Engineering project plan', description: 'Milestones, a bill of materials with costs, budget and risks.', category: 'projects', icon: 'Cog', kind: 'page',
    tags: ['engineering', 'baja', 'sae', 'bom', 'bill of materials', 'budget', 'hardware', 'milestones'],
    build(ctx, o = DEFAULT_OPTS) {
      const now = ctx.now ?? Date.now();
      const k = contentKit(now, o.withSamples);
      const root = pageRoot(ctx, 'engineering-plan', { title: k.withSamples ? 'Baja SAE 2027 car' : 'Engineering project plan', icon: 'Cog', fullWidth: true });
      const [k1, k2] = keysAfter(null, 2);
      const milestones = childDb(root, 'milestones', {
        title: 'Milestones', icon: lucide('Flag'),
        properties: [
          { ...TITLE_PROPERTY, name: 'Milestone' },
          { id: 'status', name: 'Status', type: 'status', role: 'status', icon: lucide('CircleDashed'), options: [opt('ms-todo', 'Not started', 'gray', 'todo'), opt('ms-doing', 'In progress', 'blue', 'inProgress'), opt('ms-untested', 'Built – untested', 'yellow', 'inProgress'), opt('ms-failed', 'Failed test', 'red', 'inProgress'), opt('ms-done', 'Validated', 'green', 'complete')] },
          { id: 'due', name: 'Due', type: 'date', role: 'due', icon: lucide('CalendarClock'), dateFormat: 'relative' },
          { id: 'subsystem', name: 'Subsystem', type: 'multiSelect', role: 'labels', icon: lucide('Boxes'), options: SUBSYSTEMS },
          { id: 'owner', name: 'Owner', type: 'person', role: 'assignee', icon: lucide('UserRound') },
        ],
        views: (s) => [{ ...defaultViewFor(s, 'timeline', 'Timeline'), dateProperty: 'due' }, newView('table', 'Table', { sorts: [{ propertyId: 'due', dir: 'asc' }] }), { ...defaultViewFor(s, 'board', 'Board'), groupBy: 'status' }],
        rows: [
          { title: 'Frame design freeze', props: { status: 'ms-done', due: at(now, -20), subsystem: ['ss-chassis'], owner: [ctx.userId] } },
          { title: 'Suspension geometry finalized', props: { status: 'ms-untested', due: at(now, 5), subsystem: ['ss-susp'] } },
          { title: 'CVT tuning on dyno', props: { status: 'ms-failed', due: at(now, 12), subsystem: ['ss-drive'] } },
          { title: 'Brake system pressure test', props: { status: 'ms-todo', due: at(now, 18), subsystem: ['ss-brakes'] } },
          { title: 'Full vehicle shakedown', props: { status: 'ms-todo', due: at(now, 45), subsystem: ['ss-chassis', 'ss-susp', 'ss-drive', 'ss-brakes'] } },
        ],
      }, ctx, o, k1!);
      const bom = childDb(root, 'bom', {
        title: 'Bill of materials', icon: lucide('PackageSearch'),
        properties: [
          { ...TITLE_PROPERTY, name: 'Part' },
          { id: 'subsystem', name: 'Subsystem', type: 'select', role: 'labels', icon: lucide('Boxes'), options: SUBSYSTEMS },
          { id: 'qty', name: 'Qty', type: 'number', icon: lucide('Hash') },
          { id: 'unit', name: 'Unit cost', type: 'number', icon: lucide('DollarSign'), numberFormat: 'dollar' },
          { id: 'total', name: 'Line total', type: 'number', icon: lucide('Sigma'), numberFormat: 'dollar' },
          { id: 'vendor', name: 'Vendor', type: 'select', icon: lucide('Store'), options: [opt('v-mc', 'McMaster-Carr', 'yellow'), opt('v-summit', 'Summit Racing', 'red'), opt('v-fox', 'FOX', 'orange'), opt('v-gaged', 'Gaged Engineering', 'blue'), opt('v-shop', 'Machine shop', 'gray')] },
          { id: 'status', name: 'Status', type: 'status', role: 'status', icon: lucide('Truck'), options: [opt('b-need', 'Needed', 'gray', 'todo'), opt('b-quote', 'Quoted', 'brown', 'todo'), opt('b-ordered', 'Ordered', 'blue', 'inProgress'), opt('b-recv', 'Received', 'purple', 'inProgress'), opt('b-inst', 'Installed', 'green', 'complete')] },
          { id: 'needBy', name: 'Need by', type: 'date', role: 'due', icon: lucide('CalendarClock'), dateFormat: 'relative' },
          { id: 'pn', name: 'Part #', type: 'text', icon: lucide('Barcode') },
          { id: 'link', name: 'Link', type: 'url', icon: lucide('Link') },
        ],
        views: (s) => [
          newView('table', 'All parts', { calcs: { total: 'sum', qty: 'sum' }, columns: [col('title', 260), col('subsystem', 130), col('qty', 70), col('unit', 110), col('total', 120), col('vendor', 160), col('status', 130), col('needBy', 120), col('pn', 140)] }),
          { ...defaultViewFor(s, 'board', 'Orders'), groupBy: 'status', cardProperties: ['subsystem', 'total', 'vendor'] },
          { ...defaultViewFor(s, 'board', 'By subsystem'), groupBy: 'subsystem', cardProperties: ['total', 'status'] },
        ],
        rows: [
          { title: '4130 chromoly tube, 1.25" × 0.065"', props: { subsystem: 'ss-chassis', qty: 6, unit: 89, total: 534, vendor: 'v-mc', status: 'b-inst', pn: '89955K' } },
          { title: 'FOX Float 3 shocks', props: { subsystem: 'ss-susp', qty: 4, unit: 420, total: 1680, vendor: 'v-fox', status: 'b-ordered', needBy: at(now, 7) } },
          { title: 'Gaged GX9 CVT', props: { subsystem: 'ss-drive', qty: 1, unit: 1250, total: 1250, vendor: 'v-gaged', status: 'b-recv' } },
          { title: 'Brake calipers (dual piston)', props: { subsystem: 'ss-brakes', qty: 4, unit: 95, total: 380, vendor: 'v-summit', status: 'b-quote', needBy: at(now, 14) } },
          { title: 'Kill switch + wiring harness', props: { subsystem: 'ss-elec', qty: 1, unit: 140, total: 140, vendor: 'v-mc', status: 'b-need', needBy: at(now, 20) } },
          { title: 'Seat mount brackets (machined)', props: { subsystem: 'ss-ergo', qty: 2, unit: 60, total: 120, vendor: 'v-shop', status: 'b-need' } },
        ],
      }, ctx, o, k2!);
      root.content = k.doc(
        k.callout('important', `**Goal:** ${k.ex('Compete at Baja SAE with a car under 400 lb that finishes the 4-hour endurance race.', 'What does success look like?')}`),
        k.cols(
          [k.h3('Team lead'), k.p(k.ex('You', '…')), k.h3('Competition'), k.p('{@120}')],
          [k.h3('Budget'), k.p(k.ex('**$12,000** (sponsor + SG)', '…')), k.h3('Spent'), k.p(k.ex('$4,104 (34%)', '…'))],
          [k.h3('Phase'), k.p(k.ex('Manufacturing', '…')), k.h3('Next review'), k.p('{@7}')],
        ),
        k.toc(),
        k.h2('Milestones'), k.embed(milestones.db.id),
        k.h2('Bill of materials'), k.embed(bom.db.id),
        k.h2('Budget'),
        k.table(['Subsystem', 'Allocated', 'Committed', 'Remaining'], k.exs([['Chassis', '$2,000', '$534', '$1,466'], ['Suspension', '$3,000', '$1,680', '$1,320'], ['Drivetrain', '$3,500', '$1,250', '$2,250'], ['Brakes', '$1,200', '$380', '$820'], ['Electrical', '$800', '$140', '$660'], ['Reserve', '$1,500', '$0', '$1,500']], [['', '', '', '']])),
        k.h2('Key calculations'),
        k.withSamples ? k.p('Front spring rate from target ride frequency {$f = 1.8\\,\\text{Hz}$}:') : null,
        k.withSamples ? k.math('k = m \\left(2\\pi f\\right)^2 = 45\\,\\text{kg} \\times (2\\pi \\cdot 1.8)^2 \\approx 5.76\\,\\text{kN/m}') : null,
        k.h2('Risks'),
        k.table(['Risk', 'Likelihood', 'Impact', 'Mitigation'], k.exs([['CVT shipment late', 'Medium', 'High', 'Order spare belt now; borrow last year\'s unit'], ['Weld cracks at A-arm tabs', 'Low', 'High', 'Dye-penetrant test after each session']], [['', '', '', '']])),
        k.h2('Test plan'), k.todo(...k.exs(['Static load test frame (2.5 g)', 'Brake lock-up on dirt', 'Egress under 5 s with gear on'], [''])),
      );
      return { root, children: [...milestones.all, ...bom.all] };
    },
  },
  pageTpl({ id: 'meeting-notes', name: 'Meeting notes', description: 'Agenda, notes, decisions and action items with owners.', category: 'projects', icon: 'Users', tags: ['meeting', 'notes', 'agenda', 'minutes', 'action items'] }, {}, (k) => k.doc(
    k.p(`{@0} · **Attendees:** ${k.ex('you, Maya, Jordan, Lee', '…')}`),
    k.h2('Agenda'), k.ol(...k.exs(['Sprint status (5 min)', 'Sync conflict bug: decide approach (15 min)', 'Demo day prep (10 min)'], [''])),
    k.h2('Notes'), k.ul(...k.exs(['Sprint is ~70% done; two stories at risk', 'Field-level LWW agreed as the fix (see RFC)'], [''])),
    k.h2('Decisions'), k.callout('tip', k.ex('Ship field-level LWW behind a flag next week.', 'What did we decide?')),
    k.h2('Action items'), k.todo(...k.exs(['**Maya**: write the migration by {@3}', '**You**: demo script by {@5}', '**Jordan**: book the room'], [''])),
    k.h2('Parking lot'), k.ul(''),
  )),
  pageTpl({ id: 'one-on-one', name: '1:1 notes', description: 'A running doc for recurring one-on-ones.', category: 'projects', icon: 'MessagesSquare', tags: ['1:1', 'one on one', 'mentor', 'manager', 'coaching'] }, {}, (k) => k.doc(
    k.callout('default', `${k.ex('You', 'Me')} ↔ ${k.ex('Mentor', 'Them')} · every ${k.ex('other Tuesday', '…')}. Newest on top.`),
    k.h2('{@0}'),
    k.cols(
      [k.h3('My topics'), k.ul(...k.exs(['Internship offer: how to compare', 'Getting better at code reviews'], ['']))],
      [k.h3('Their topics'), k.ul(...k.exs(['Feedback on the demo', 'Next quarter goals'], ['']))],
    ),
    k.h3('Notes'), k.p(k.ex('Compare offers on learning, team and mentorship before pay. Ask for the team\'s on-call load.', '')),
    k.h3('Follow-ups'), k.todo(...k.exs(['Send offer comparison doc', 'Review two PRs this week with comments'], [''])),
    k.withSamples && k.toggle('{@-14}', k.ul('Talked about resume bullets', 'Agreed to target 5 applications/week')),
  )),
  pageTpl({ id: 'weekly-review', name: 'Weekly review', description: 'Look back, clear the decks and plan the week ahead.', category: 'projects', icon: 'CalendarCheck2', tags: ['weekly', 'review', 'planning', 'reflection', 'gtd'] }, {}, (k) => k.doc(
    k.p(`Week of {@-6} → {@0}`),
    k.cols(
      [k.h3('Wins'), k.ul(...k.exs(['Shipped sprint story', 'Passed OA for Stripe', 'Gym 4×'], ['']))],
      [k.h3('Misses'), k.ul(...k.exs(['Skipped calc problem set review', 'Late to Baja meeting'], ['']))],
      [k.h3('Lessons'), k.ul(...k.exs(['Block mornings for deep work'], ['']))],
    ),
    k.h2('Clear the decks'), k.todo('Inbox zero (email + notes)', 'Review calendar for next 2 weeks', 'Update task statuses', 'Close stale browser tabs'),
    k.h2('Next week'),
    k.table(['Priority', 'Outcome', 'When'], k.exs([['1', 'COP 3330 project 2 submitted', '{@3}'], ['2', 'Two LeetCode mediums/day', 'Daily'], ['3', 'Suspension test session', '{@5}']], [['1', '', ''], ['2', '', ''], ['3', '', '']])),
    k.h2('Energy check'), k.p(k.ex('7/10: sleep was short midweek.', '…/10')),
  )),
  dbTpl({ id: 'okrs', name: 'OKRs & goals', description: 'Objectives with measurable key results and progress.', category: 'projects', icon: 'Target', tags: ['okr', 'goals', 'objectives', 'key results', 'quarterly'] }, (now, ctx) => ({
    title: 'Goals', icon: lucide('Target'),
    properties: [
      { ...TITLE_PROPERTY, name: 'Goal' },
      { id: 'kind', name: 'Type', type: 'select', icon: lucide('Shapes'), options: [opt('o-obj', 'Objective', 'purple'), opt('o-kr', 'Key result', 'blue')] },
      { id: 'objective', name: 'Objective', type: 'select', role: 'labels', icon: lucide('Target'), options: [opt('ob-career', 'Land a summer internship', 'orange'), opt('ob-school', 'Finish the semester strong', 'green'), opt('ob-health', 'Stay healthy', 'pink')] },
      { id: 'progress', name: 'Progress', type: 'number', icon: lucide('ChartNoAxesColumnIncreasing'), numberFormat: 'percent' },
      { id: 'status', name: 'Status', type: 'status', role: 'status', icon: lucide('CircleDashed'), options: [opt('g-ns', 'Not started', 'gray', 'todo'), opt('g-on', 'On track', 'green', 'inProgress'), opt('g-risk', 'At risk', 'yellow', 'inProgress'), opt('g-off', 'Off track', 'red', 'inProgress'), opt('g-done', 'Achieved', 'blue', 'complete'), opt('g-miss', 'Missed', 'default', 'complete')] },
      { id: 'due', name: 'Due', type: 'date', role: 'due', icon: lucide('CalendarClock'), dateFormat: 'short' },
      { id: 'owner', name: 'Owner', type: 'person', role: 'assignee', icon: lucide('UserRound') },
    ],
    views: (s) => [
      { ...defaultViewFor(s, 'board', 'By objective'), groupBy: 'objective', cardProperties: ['progress', 'status'] },
      newView('table', 'All', { calcs: { progress: 'avg' }, sorts: [{ propertyId: 'objective', dir: 'asc' }] }),
      newView('list', 'At risk', { filters: [{ propertyId: 'status', op: 'is', value: ['g-risk', 'g-off'] }] }),
    ],
    rows: [
      { title: 'Apply to 40 internships', props: { kind: 'o-kr', objective: 'ob-career', progress: 0.55, status: 'g-on', due: at(now, 30), owner: [ctx.userId] } },
      { title: 'Solve 75 LeetCode problems', props: { kind: 'o-kr', objective: 'ob-career', progress: 0.32, status: 'g-risk', due: at(now, 45) } },
      { title: 'GPA ≥ 3.7 this term', props: { kind: 'o-kr', objective: 'ob-school', progress: 0.7, status: 'g-on', due: at(now, 60) } },
      { title: 'Office hours every week', props: { kind: 'o-kr', objective: 'ob-school', progress: 0.5, status: 'g-off', due: at(now, 60) } },
      { title: 'Gym 3× per week', props: { kind: 'o-kr', objective: 'ob-health', progress: 0.8, status: 'g-on', due: at(now, 60) } },
    ],
  })),
  pageTpl({ id: 'retrospective', name: 'Retrospective', description: 'What went well, what didn\'t, and what we\'ll change.', category: 'projects', icon: 'RefreshCcwDot', tags: ['retro', 'retrospective', 'sprint', 'agile', 'team'] }, {}, (k) => k.doc(
    k.p(`${k.ex('Sprint 2', 'Sprint …')} retro · {@0} · **Facilitator:** ${k.ex('you', '…')}`),
    k.cols(
      [k.h3('Went well'), k.ul(...k.exs(['Daily standups stayed under 10 min', 'Pairing on the sync bug'], ['']))],
      [k.h3('Didn\'t go well'), k.ul(...k.exs(['Stories too big to finish', 'Flaky CI on Windows'], ['']))],
      [k.h3('Try next'), k.ul(...k.exs(['Split anything over 5 points', 'Quarantine flaky tests'], ['']))],
    ),
    k.h2('Action items'), k.todo(...k.exs(['Add story-size check to planning', 'Fix Windows CI path bug'], [''])),
    k.h2('Shout-outs'), k.p(k.ex('Maya for the migration tooling 🙌', '')),
  )),
  dbTpl({ id: 'decision-log', name: 'Decision log', description: 'Every important decision with context, options and outcome.', category: 'projects', icon: 'Scale', tags: ['decisions', 'adr', 'architecture decision record', 'log'] }, (now, ctx, k) => ({
    title: 'Decisions', icon: lucide('Scale'),
    properties: [
      { ...TITLE_PROPERTY, name: 'Decision' },
      { id: 'status', name: 'Status', type: 'status', icon: lucide('CircleDashed'), options: [opt('dc-prop', 'Proposed', 'yellow', 'todo'), opt('dc-disc', 'Discussing', 'blue', 'inProgress'), opt('dc-dec', 'Decided', 'green', 'complete'), opt('dc-sup', 'Superseded', 'default', 'complete'), opt('dc-rev', 'Reversed', 'red', 'complete')] },
      { id: 'date', name: 'Date', type: 'date', icon: lucide('Calendar'), dateFormat: 'short' },
      { id: 'area', name: 'Area', type: 'select', role: 'labels', icon: lucide('Shapes'), options: [opt('ar-arch', 'Architecture', 'purple'), opt('ar-product', 'Product', 'blue'), opt('ar-process', 'Process', 'gray'), opt('ar-hw', 'Hardware', 'orange')] },
      { id: 'owner', name: 'Owner', type: 'person', icon: lucide('UserRound') },
      { id: 'impact', name: 'Impact', type: 'select', icon: lucide('Activity'), options: [opt('im-low', 'Low', 'gray'), opt('im-med', 'Medium', 'yellow'), opt('im-high', 'High', 'red')] },
    ],
    views: (s) => [newView('table', 'Log', { sorts: [{ propertyId: 'date', dir: 'desc' }] }), { ...defaultViewFor(s, 'board', 'By status'), groupBy: 'status', cardProperties: ['area', 'impact'] }],
    rowTemplates: [{ id: 'rt-adr', name: 'Decision record', icon: lucide('Scale'), props: { status: 'dc-prop' }, content: k.doc(k.h2('Context'), k.p(), k.h2('Options'), k.ol('', ''), k.h2('Decision'), k.p(), k.h2('Consequences'), k.ul('')) }],
    rows: [
      { title: 'Use SQLite for local storage', props: { status: 'dc-dec', date: at(now, -30), area: 'ar-arch', owner: [ctx.userId], impact: 'im-high' }, content: k.doc(k.h2('Context'), k.p('Need fast, durable local storage that works offline.'), k.h2('Decision'), k.p('SQLite via the Rust core.'), k.h2('Consequences'), k.ul('Single-file backups', 'Need migrations')) },
      { title: 'Switch from coil-overs to air shocks', props: { status: 'dc-disc', date: at(now, -3), area: 'ar-hw', impact: 'im-med' } },
      { title: 'Two-week sprints', props: { status: 'dc-dec', date: at(now, -60), area: 'ar-process', impact: 'im-low' } },
      { title: 'Whole-record LWW sync', props: { status: 'dc-sup', date: at(now, -90), area: 'ar-arch', impact: 'im-high' } },
    ],
  })),
];

// ── Personal ────────────────────────────────────────────────────────────────
const PERSONAL: TemplateDef[] = [
  {
    id: 'daily-journal', name: 'Daily journal', description: 'One entry a day with mood, tags and gentle prompts.', category: 'personal', icon: 'NotebookPen', kind: 'database',
    tags: ['journal', 'diary', 'daily', 'mood', 'gratitude'], build: (ctx, o = DEFAULT_OPTS) => fromDatabaseTemplate('journal', ctx, o),
  },
  dbTpl({ id: 'habit-tracker', name: 'Habit tracker', description: 'Check off daily habits and watch the completion rate climb.', category: 'personal', icon: 'Repeat', tags: ['habits', 'streak', 'routine', 'daily'] }, (now) => {
    const habits = [['workout', 'Workout', 'Dumbbell'], ['read', 'Read 20 min', 'BookOpen'], ['code', 'Code 1 h', 'Code'], ['sleep', 'Sleep 8 h', 'Moon'], ['water', '2 L water', 'GlassWater'], ['meditate', 'Meditate', 'Wind']] as const;
    const day = (d: number) => new Date(now + d * DAY).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    const pattern = [[1, 1, 1, 0, 1, 0], [1, 0, 1, 1, 1, 1], [0, 1, 1, 1, 0, 0], [1, 1, 0, 1, 1, 1], [1, 1, 1, 1, 1, 0]];
    return {
      title: 'Habits', icon: lucide('Repeat'),
      properties: [
        { ...TITLE_PROPERTY, name: 'Day' },
        { id: 'date', name: 'Date', type: 'date', icon: lucide('Calendar'), dateFormat: 'short' },
        ...habits.map(([id, name, icon]) => ({ id, name, type: 'checkbox' as const, icon: lucide(icon) })),
      ],
      views: (s) => [
        newView('table', 'This month', { sorts: [{ propertyId: 'date', dir: 'desc' }], calcs: Object.fromEntries(habits.map(([id]) => [id, 'percentChecked'])), columns: [col('title', 160), col('date', 120), ...habits.map(([id]) => col(id, 110))] }),
        { ...defaultViewFor(s, 'calendar', 'Calendar'), dateProperty: 'date' },
      ],
      rows: pattern.map((row, i) => ({ title: day(-i), props: { date: at(now, -i), ...Object.fromEntries(habits.map(([id], j) => [id, row[j] === 1])) } })),
    };
  }),
  dbTpl({ id: 'reading-list', name: 'Reading list', description: 'Books and papers to read, reading now and finished, with ratings.', category: 'personal', icon: 'Library', tags: ['books', 'reading', 'library', 'papers', 'goodreads'] }, (now) => ({
    title: 'Reading list', icon: lucide('Library'),
    properties: [
      { ...TITLE_PROPERTY, name: 'Title' },
      { id: 'author', name: 'Author', type: 'text', icon: lucide('PenLine') },
      { id: 'status', name: 'Status', type: 'status', icon: lucide('CircleDashed'), options: [opt('rl-want', 'Want to read', 'gray', 'todo'), opt('rl-now', 'Reading', 'blue', 'inProgress'), opt('rl-done', 'Finished', 'green', 'complete'), opt('rl-drop', 'Abandoned', 'default', 'complete')] },
      { id: 'type', name: 'Type', type: 'select', icon: lucide('Shapes'), options: [opt('ty-book', 'Book', 'brown'), opt('ty-paper', 'Paper', 'blue'), opt('ty-article', 'Article', 'gray')] },
      { id: 'genre', name: 'Genre', type: 'multiSelect', icon: lucide('Tags'), options: [opt('gn-cs', 'Computer science', 'blue'), opt('gn-eng', 'Engineering', 'orange'), opt('gn-scifi', 'Sci-fi', 'purple'), opt('gn-bio', 'Biography', 'green'), opt('gn-self', 'Self-improvement', 'yellow')] },
      { id: 'rating', name: 'Rating', type: 'select', icon: lucide('Star'), options: [opt('r1', '★', 'gray'), opt('r2', '★★', 'gray'), opt('r3', '★★★', 'yellow'), opt('r4', '★★★★', 'orange'), opt('r5', '★★★★★', 'red')] },
      { id: 'finished', name: 'Finished', type: 'date', icon: lucide('CalendarCheck'), dateFormat: 'short' },
    ],
    views: (s) => [{ ...defaultViewFor(s, 'board', 'Shelf'), groupBy: 'status', cardProperties: ['author', 'rating'] }, newView('gallery', 'Gallery', { cover: 'none', cardProperties: ['author', 'genre', 'rating'] }), newView('table', 'Table')],
    rows: [
      { title: 'Designing Data-Intensive Applications', props: { author: 'Martin Kleppmann', status: 'rl-now', type: 'ty-book', genre: ['gn-cs'] } },
      { title: 'Project Hail Mary', props: { author: 'Andy Weir', status: 'rl-done', type: 'ty-book', genre: ['gn-scifi'], rating: 'r5', finished: at(now, -12) } },
      { title: 'Race Car Vehicle Dynamics', props: { author: 'Milliken & Milliken', status: 'rl-want', type: 'ty-book', genre: ['gn-eng'] } },
      { title: 'Attention Is All You Need', props: { author: 'Vaswani et al.', status: 'rl-done', type: 'ty-paper', genre: ['gn-cs'], rating: 'r4', finished: at(now, -30) } },
      { title: 'The Pragmatic Programmer', props: { author: 'Hunt & Thomas', status: 'rl-want', type: 'ty-book', genre: ['gn-cs', 'gn-self'] } },
    ],
  })),
  {
    id: 'calendar', name: 'Calendar', description: 'Events on a month grid and an agenda. Syncs with Google Calendar.', category: 'personal', icon: 'CalendarDays', kind: 'database',
    tags: ['calendar', 'events', 'schedule', 'google calendar'], build: (ctx, o = DEFAULT_OPTS) => fromDatabaseTemplate('calendar', ctx, o),
  },
  pageTpl({ id: 'travel-planner', name: 'Travel planner', description: 'Itinerary, bookings, packing list and a trip budget.', category: 'personal', icon: 'Plane', tags: ['travel', 'trip', 'itinerary', 'vacation', 'packing'] }, {}, (k) => k.doc(
    k.cols(
      [k.h3('Where'), k.p(k.ex('Tokyo & Kyoto, Japan', '…'))],
      [k.h3('When'), k.p('{@30} → {@39}')],
      [k.h3('Who'), k.p(k.ex('Me + 2 friends', '…'))],
    ),
    k.h2('Itinerary'),
    k.table(['Day', 'Plan', 'Stay'], k.exs([['{@30}', 'Land at HND, Shibuya at night', 'Shinjuku hostel'], ['{@31}', 'Akihabara, teamLab Planets', 'Shinjuku hostel'], ['{@33}', 'Shinkansen to Kyoto, Fushimi Inari at dawn', 'Kyoto ryokan'], ['{@36}', 'Nara day trip', 'Kyoto ryokan']], [['', '', '']])),
    k.h2('Bookings'),
    k.toggle(k.ex('✈️ Flights: confirmation ABC123', 'Flights'), k.ex('Outbound {@30} 11:40 · Return {@39} 17:05')),
    k.toggle(k.ex('🏨 Stays', 'Stays'), k.ul(...k.exs(['Shinjuku hostel, 3 nights', 'Kyoto ryokan, 4 nights'], ['']))),
    k.h2('Packing'),
    k.cols(
      [k.h3('Essentials'), k.todo('Passport', 'Cards + some cash', 'Phone + charger', 'Travel adapter')],
      [k.h3('Clothes'), k.todo('Walking shoes', 'Rain jacket', '4 shirts', 'Sleepwear')],
    ),
    k.h2('Budget'),
    k.table(['Item', 'Planned', 'Actual'], k.exs([['Flights', '$1,100', '$1,042'], ['Lodging', '$700', ''], ['JR pass', '$350', ''], ['Food', '$400', '']], [['', '', '']])),
  )),
  dbTpl({ id: 'recipes', name: 'Recipes', description: 'A cookbook gallery with ingredients, steps and prep time.', category: 'personal', icon: 'ChefHat', tags: ['recipes', 'cooking', 'meal prep', 'food'] }, (_now, _ctx, k) => {
    const recipe = (ing: string[], steps: string[]) => k.doc(k.h2('Ingredients'), k.todo(...ing), k.h2('Steps'), k.ol(...steps));
    return {
      title: 'Recipes', icon: lucide('ChefHat'),
      properties: [
        { ...TITLE_PROPERTY, name: 'Recipe' },
        { id: 'meal', name: 'Meal', type: 'multiSelect', icon: lucide('UtensilsCrossed'), options: [opt('ml-b', 'Breakfast', 'yellow'), opt('ml-l', 'Lunch', 'green'), opt('ml-d', 'Dinner', 'blue'), opt('ml-s', 'Snack', 'pink')] },
        { id: 'cuisine', name: 'Cuisine', type: 'select', icon: lucide('Globe'), options: [opt('cu-it', 'Italian', 'red'), opt('cu-mx', 'Mexican', 'orange'), opt('cu-jp', 'Japanese', 'pink'), opt('cu-in', 'Indian', 'yellow'), opt('cu-am', 'American', 'blue')] },
        { id: 'minutes', name: 'Time (min)', type: 'number', icon: lucide('Timer') },
        { id: 'servings', name: 'Servings', type: 'number', icon: lucide('Users') },
        { id: 'tags', name: 'Tags', type: 'multiSelect', icon: lucide('Tags'), options: [opt('tg-mp', 'Meal prep', 'green'), opt('tg-hp', 'High protein', 'purple'), opt('tg-cheap', 'Cheap', 'gray'), opt('tg-veg', 'Vegetarian', 'green')] },
        { id: 'source', name: 'Source', type: 'url', icon: lucide('Link') },
      ],
      views: () => [newView('gallery', 'Cookbook', { cover: 'content', cardProperties: ['meal', 'minutes', 'tags'] }), newView('table', 'Table', { sorts: [{ propertyId: 'minutes', dir: 'asc' }] })],
      rowTemplates: [{ id: 'rt-recipe', name: 'Recipe', icon: lucide('ChefHat'), props: {}, content: recipe([''], ['']) }],
      rows: [
        { title: 'Chicken burrito bowls', props: { meal: ['ml-l', 'ml-d'], cuisine: 'cu-mx', minutes: 35, servings: 4, tags: ['tg-mp', 'tg-hp'] }, content: recipe(['1 lb chicken thighs', '2 cups rice', '1 can black beans', 'Salsa, lime, cilantro'], ['Season and sear chicken 6 min a side', 'Cook rice with lime and cilantro', 'Slice and portion into 4 containers']) },
        { title: 'Overnight oats', props: { meal: ['ml-b'], cuisine: 'cu-am', minutes: 5, servings: 1, tags: ['tg-cheap', 'tg-veg'] }, content: recipe(['½ cup oats', '½ cup milk', '¼ cup Greek yogurt', 'Berries, honey'], ['Mix everything in a jar', 'Refrigerate overnight']) },
        { title: 'Spaghetti aglio e olio', props: { meal: ['ml-d'], cuisine: 'cu-it', minutes: 20, servings: 2, tags: ['tg-cheap', 'tg-veg'] }, content: recipe(['200 g spaghetti', '5 garlic cloves', 'Olive oil, chili flakes, parsley'], ['Boil pasta in salted water', 'Gently fry sliced garlic in oil', 'Toss with pasta water until glossy']) },
        { title: 'Chana masala', props: { meal: ['ml-d'], cuisine: 'cu-in', minutes: 40, servings: 4, tags: ['tg-veg', 'tg-mp'] }, content: recipe(['2 cans chickpeas', '1 onion, 1 can tomatoes', 'Garam masala, cumin, ginger'], ['Soften onion with spices', 'Add tomatoes and chickpeas, simmer 20 min']) },
      ],
    };
  }),
  dbTpl({ id: 'budget', name: 'Budget & expenses', description: 'Income and spending by category, with monthly totals.', category: 'personal', icon: 'Wallet', tags: ['budget', 'expenses', 'money', 'finance', 'spending'] }, (now) => ({
    title: 'Expenses', icon: lucide('Wallet'),
    properties: [
      { ...TITLE_PROPERTY, name: 'Item' },
      { id: 'amount', name: 'Amount', type: 'number', icon: lucide('DollarSign'), numberFormat: 'dollar' },
      { id: 'flow', name: 'Type', type: 'select', icon: lucide('ArrowLeftRight'), options: [opt('f-out', 'Expense', 'red'), opt('f-in', 'Income', 'green')] },
      { id: 'category', name: 'Category', type: 'select', role: 'labels', icon: lucide('Tags'), options: [opt('ct-rent', 'Rent', 'gray'), opt('ct-food', 'Food', 'orange'), opt('ct-transport', 'Transport', 'blue'), opt('ct-school', 'School', 'purple'), opt('ct-fun', 'Fun', 'pink'), opt('ct-subs', 'Subscriptions', 'yellow'), opt('ct-job', 'Job', 'green')] },
      { id: 'date', name: 'Date', type: 'date', icon: lucide('Calendar'), dateFormat: 'short' },
      { id: 'method', name: 'Paid with', type: 'select', icon: lucide('CreditCard'), options: [opt('pm-debit', 'Debit', 'blue'), opt('pm-credit', 'Credit', 'purple'), opt('pm-cash', 'Cash', 'green')] },
      { id: 'recurring', name: 'Recurring', type: 'checkbox', icon: lucide('Repeat') },
    ],
    views: (s) => [
      newView('table', 'This month', { filters: [{ propertyId: 'date', op: 'onOrAfter', value: 'oneMonthAgo' }], sorts: [{ propertyId: 'date', dir: 'desc' }], calcs: { amount: 'sum' } }),
      { ...defaultViewFor(s, 'board', 'By category'), groupBy: 'category', cardProperties: ['amount', 'date'] },
      newView('list', 'Recurring', { filters: [{ propertyId: 'recurring', op: 'checked' }], cardProperties: ['amount', 'category'] }),
      { ...defaultViewFor(s, 'calendar', 'Calendar'), dateProperty: 'date', cardProperties: ['amount'] },
    ],
    rows: [
      { title: 'Campus job paycheck', props: { amount: 640, flow: 'f-in', category: 'ct-job', date: at(now, -2), method: 'pm-debit', recurring: true } },
      { title: 'Rent', props: { amount: 725, flow: 'f-out', category: 'ct-rent', date: at(now, -1), method: 'pm-debit', recurring: true } },
      { title: 'Groceries', props: { amount: 68.4, flow: 'f-out', category: 'ct-food', date: at(now, -3), method: 'pm-credit' } },
      { title: 'Textbook (used)', props: { amount: 42, flow: 'f-out', category: 'ct-school', date: at(now, -6), method: 'pm-credit' } },
      { title: 'Gas', props: { amount: 38.2, flow: 'f-out', category: 'ct-transport', date: at(now, -4), method: 'pm-credit' } },
      { title: 'Spotify Student', props: { amount: 5.99, flow: 'f-out', category: 'ct-subs', date: at(now, -8), method: 'pm-credit', recurring: true } },
    ],
  })),
  dbTpl({ id: 'workout-log', name: 'Workout log', description: 'Sessions with type, duration, effort and what you lifted.', category: 'personal', icon: 'Dumbbell', tags: ['workout', 'gym', 'fitness', 'training', 'exercise'] }, (now, _ctx, k) => ({
    title: 'Workouts', icon: lucide('Dumbbell'),
    properties: [
      { ...TITLE_PROPERTY, name: 'Workout' },
      { id: 'date', name: 'Date', type: 'date', icon: lucide('Calendar'), dateFormat: 'short' },
      { id: 'type', name: 'Type', type: 'select', role: 'labels', icon: lucide('Shapes'), options: [opt('w-push', 'Push', 'red'), opt('w-pull', 'Pull', 'blue'), opt('w-legs', 'Legs', 'green'), opt('w-cardio', 'Cardio', 'orange'), opt('w-mob', 'Mobility', 'purple'), opt('w-sport', 'Sport', 'yellow')] },
      { id: 'minutes', name: 'Minutes', type: 'number', icon: lucide('Timer') },
      { id: 'rpe', name: 'RPE', type: 'number', icon: lucide('Gauge') },
      { id: 'exercises', name: 'Main lifts', type: 'text', icon: lucide('ListOrdered') },
      { id: 'feel', name: 'Felt', type: 'select', icon: lucide('Smile'), options: [opt('fl-great', 'Strong', 'green'), opt('fl-ok', 'Okay', 'gray'), opt('fl-tired', 'Tired', 'orange')] },
    ],
    views: (s) => [newView('table', 'Log', { sorts: [{ propertyId: 'date', dir: 'desc' }], calcs: { minutes: 'sum', rpe: 'avg' } }), { ...defaultViewFor(s, 'calendar', 'Calendar'), dateProperty: 'date', cardProperties: ['type'] }, { ...defaultViewFor(s, 'board', 'By type'), groupBy: 'type', cardProperties: ['minutes', 'rpe'] }],
    rowTemplates: [{ id: 'rt-lift', name: 'Lifting session', icon: lucide('Dumbbell'), props: {}, content: k.doc(k.table(['Exercise', 'Sets × reps', 'Weight'], [['', '', '']]), k.h3('Notes'), k.p()) }],
    rows: [
      { title: 'Push day', props: { date: at(now, 0), type: 'w-push', minutes: 65, rpe: 8, exercises: 'Bench 4×6 @ 185, OHP 3×8 @ 105', feel: 'fl-great' } },
      { title: 'Easy run', props: { date: at(now, -1), type: 'w-cardio', minutes: 30, rpe: 5, exercises: '3.2 mi @ 9:20', feel: 'fl-ok' } },
      { title: 'Pull day', props: { date: at(now, -2), type: 'w-pull', minutes: 60, rpe: 7, exercises: 'Deadlift 3×5 @ 275, rows 4×10', feel: 'fl-great' } },
      { title: 'Legs', props: { date: at(now, -4), type: 'w-legs', minutes: 70, rpe: 9, exercises: 'Squat 5×5 @ 225', feel: 'fl-tired' } },
      { title: 'Intramural soccer', props: { date: at(now, -5), type: 'w-sport', minutes: 50, rpe: 7, feel: 'fl-great' } },
    ],
  })),
];

// ── Knowledge ───────────────────────────────────────────────────────────────
const mention = (p: PageRecord): PMNode => ({ type: 'pageMention', attrs: { id: p.id, title: p.title } });

const KNOWLEDGE: TemplateDef[] = [
  {
    id: 'wiki', name: 'Team wiki', description: 'A handbook with nested pages for onboarding, engineering and process.', category: 'knowledge', icon: 'BookMarked', kind: 'page',
    tags: ['wiki', 'handbook', 'onboarding', 'team', 'knowledge base'],
    build(ctx, o = DEFAULT_OPTS) {
      const k = contentKit(ctx.now ?? Date.now(), o.withSamples);
      const root = pageRoot(ctx, 'wiki', { title: 'Team wiki', icon: 'BookMarked', banner: { type: 'preset', name: 'monolith' } });
      const keys = keysAfter(null, 4);
      const start = childPage(root, ctx, keys[0]!, 'Getting started', 'Rocket', k.doc(
        k.callout('tip', 'Your first week, step by step.'),
        k.h2('Day 1'), k.todo('Get accounts: email, chat, repo, this workspace', 'Meet your onboarding buddy', 'Set up your dev environment'),
        k.h2('Week 1'), k.todo('Ship one small fix', 'Shadow a planning meeting', 'Read the engineering handbook'),
      ));
      const eng = childPage(root, ctx, keys[1]!, 'Engineering', 'Code', k.doc(
        k.h2('How we build'), k.ul('Small PRs, reviewed within a day', 'Main is always deployable', 'Every bug gets a test'),
        k.h2('Environments'), k.table(['Env', 'URL', 'Deploys'], [['Staging', 'staging.example.com', 'Every merge'], ['Production', 'example.com', 'Tuesdays & Thursdays']]),
      ));
      const style = newPage({ spaceId: root.spaceId, userId: ctx.userId, parentId: eng.id, title: 'Code style', icon: lucide('Brush'), sortKey: keysAfter(null, 1)[0]!, content: k.doc(
        k.h2('Naming'), k.ul('Name things by what they are, not how they work', 'Booleans read as questions: `isOpen`, `hasAccess`'),
        k.h2('Formatting'), k.p('Run the formatter on save. Never argue about whitespace.'),
        k.code('ts', '// good\nconst isExpired = token.expiresAt < Date.now();'),
      ) });
      const process = childPage(root, ctx, keys[2]!, 'Processes', 'Workflow', k.doc(
        k.h2('Sprints'), k.p('Two weeks. Planning Monday, demo + retro every other Friday.'),
        k.h2('On-call'), k.toggle('What to do when paged', k.ol('Acknowledge within 5 minutes', 'Post in #incidents', 'Mitigate first, debug second', 'Write a postmortem within 48 h')),
      ));
      const tools = childPage(root, ctx, keys[3]!, 'Tools & access', 'KeyRound', k.doc(
        k.table(['Tool', 'What for', 'Ask'], [['Monolith', 'Docs, tasks, wiki', 'Workspace admin'], ['GitHub', 'Code', 'Eng lead'], ['Figma', 'Design', 'Design lead']]),
      ));
      root.content = k.doc(
        k.callout('default', k.p(`Welcome to ${k.ex('the team', 'the team')}. Start with `, mention(start), '.')),
        k.cols(
          [k.h3('Start here'), k.p(mention(start)), k.p(mention(tools))],
          [k.h3('How we work'), k.p(mention(eng)), k.p(mention(process))],
        ),
        k.h2('Mission'), k.p(k.ex('Build tools that respect people\'s time and data.', 'Why this team exists.')),
        k.h2('Values'), k.ul(...k.exs(['**Clarity over cleverness**', '**Own the outcome**', '**Leave it better than you found it**'], [''])),
        k.h2('Contacts'), k.table(['Area', 'Person', 'Channel'], k.exs([['Engineering', 'Eng lead', '#eng'], ['People', 'Ops lead', '#people']], [['', '', '']])),
      );
      return { root, children: [start, eng, style, process, tools] };
    },
  },
  {
    id: 'docs-hub', name: 'Docs hub', description: 'Product or project docs: overview, guides, reference and FAQ.', category: 'knowledge', icon: 'BookText', kind: 'page',
    tags: ['docs', 'documentation', 'readme', 'guide', 'api', 'faq'],
    build(ctx, o = DEFAULT_OPTS) {
      const k = contentKit(ctx.now ?? Date.now(), o.withSamples);
      const root = pageRoot(ctx, 'docs-hub', { title: 'Docs', icon: 'BookText' });
      const keys = keysAfter(null, 3);
      const quick = childPage(root, ctx, keys[0]!, 'Quickstart', 'Zap', k.doc(
        k.p('Get running in five minutes.'),
        k.h2('Install'), k.code('bash', 'npm install\nnpm run dev'),
        k.h2('Configure'), k.p('Copy `.env.example` to `.env` and fill in the keys.'),
        k.callout('warning', 'Never commit `.env`.'),
      ));
      const api = childPage(root, ctx, keys[1]!, 'API reference', 'Braces', k.doc(
        k.h2('GET /pages/:id'), k.p('Returns one page.'),
        k.table(['Field', 'Type', 'Description'], [['id', 'string', 'Page id'], ['title', 'string', 'Page title'], ['content', 'object', 'TipTap JSON']]),
        k.code('json', '{ "id": "p_123", "title": "Hello" }'),
      ));
      const faq = childPage(root, ctx, keys[2]!, 'FAQ', 'CircleHelp', k.doc(
        k.toggle('Does it work offline?', 'Yes. Everything is stored locally and syncs when you reconnect.'),
        k.toggle('How do I report a bug?', 'Add it to the bug tracker with steps to reproduce.'),
        k.toggle('Where are backups?', 'Settings → Backups. Auto backups run every 30 minutes.'),
      ));
      root.content = k.doc(
        k.p(k.ex('Everything you need to use and contribute to **Monolith**.', 'What these docs cover.')),
        k.cols(
          [k.h3('Get started'), k.p(mention(quick)), k.p('Install, configure, first run.')],
          [k.h3('Reference'), k.p(mention(api)), k.p('Endpoints and data shapes.')],
          [k.h3('Help'), k.p(mention(faq)), k.p('Common questions.')],
        ),
        k.h2('Changelog'), k.ul(...k.exs(['{@-2}: Template gallery', '{@-9}: Offline sync'], [''])),
      );
      return { root, children: [quick, api, faq] };
    },
  },
  pageTpl({ id: 'brainstorm', name: 'Brainstorm', description: 'Diverge with wild ideas, then converge on the best ones.', category: 'knowledge', icon: 'Lightbulb', tags: ['brainstorm', 'ideas', 'ideation', 'mind map'] }, {}, (k) => k.doc(
    k.callout('default', `**Prompt:** ${k.ex('How might we make the Baja team\'s testing days twice as productive?', 'How might we …?')}`),
    k.p('*Rules: quantity over quality, build on others, no criticism until converge.*'),
    k.h2('Diverge'),
    k.cols(
      [k.h3('Obvious'), k.ul(...k.exs(['Checklist for setup', 'Pre-charged batteries'], ['']))],
      [k.h3('Bold'), k.ul(...k.exs(['Live telemetry to a laptop', 'Two drivers, swap every 20 min'], ['']))],
      [k.h3('Wild'), k.ul(...k.exs(['Drone footage for line analysis', 'Sim day before test day'], ['']))],
    ),
    k.h2('Converge'),
    k.table(['Idea', 'Impact', 'Effort', 'Pick?'], k.exs([['Setup checklist', 'High', 'Low', '✅'], ['Live telemetry', 'High', 'High', '✅'], ['Drone footage', 'Medium', 'Medium', '']], [['', '', '', '']])),
    k.h2('Next steps'), k.todo(...k.exs(['Draft the checklist', 'Prototype telemetry over LoRa'], [''])),
  )),
  dbTpl({ id: 'content-calendar', name: 'Content calendar', description: 'Posts from idea to published, by channel and date.', category: 'knowledge', icon: 'Megaphone', tags: ['content', 'social media', 'blog', 'editorial', 'marketing', 'calendar'] }, (now, ctx, k) => ({
    title: 'Content calendar', icon: lucide('Megaphone'),
    properties: [
      { ...TITLE_PROPERTY, name: 'Title' },
      { id: 'status', name: 'Status', type: 'status', role: 'status', icon: lucide('CircleDashed'), options: [opt('cc-idea', 'Idea', 'gray', 'todo'), opt('cc-draft', 'Drafting', 'blue', 'inProgress'), opt('cc-edit', 'Editing', 'purple', 'inProgress'), opt('cc-sched', 'Scheduled', 'yellow', 'inProgress'), opt('cc-pub', 'Published', 'green', 'complete')] },
      { id: 'publish', name: 'Publish date', type: 'date', role: 'due', icon: lucide('CalendarClock'), dateFormat: 'short' },
      { id: 'channel', name: 'Channel', type: 'multiSelect', role: 'labels', icon: lucide('Radio'), options: [opt('ch-blog', 'Blog', 'brown'), opt('ch-li', 'LinkedIn', 'blue'), opt('ch-yt', 'YouTube', 'red'), opt('ch-x', 'X', 'gray'), opt('ch-ig', 'Instagram', 'pink')] },
      { id: 'owner', name: 'Owner', type: 'person', role: 'assignee', icon: lucide('UserRound') },
      { id: 'format', name: 'Format', type: 'select', icon: lucide('Shapes'), options: [opt('fm-post', 'Post', 'gray'), opt('fm-thread', 'Thread', 'blue'), opt('fm-video', 'Video', 'red'), opt('fm-article', 'Article', 'brown')] },
    ],
    views: (s) => [{ ...defaultViewFor(s, 'calendar', 'Calendar'), dateProperty: 'publish', cardProperties: ['channel', 'status'] }, { ...defaultViewFor(s, 'board', 'Pipeline'), groupBy: 'status', cardProperties: ['channel', 'publish'] }, newView('table', 'All', { sorts: [{ propertyId: 'publish', dir: 'asc' }] })],
    rowTemplates: [{ id: 'rt-post', name: 'Post brief', icon: lucide('PenLine'), props: { status: 'cc-idea' }, content: k.doc(k.h2('Hook'), k.p(), k.h2('Key points'), k.ul(''), k.h2('Call to action'), k.p()) }],
    rows: [
      { title: 'How we built a 1 kHz telemetry logger', props: { status: 'cc-draft', publish: at(now, 4), channel: ['ch-blog', 'ch-li'], owner: [ctx.userId], format: 'fm-article' } },
      { title: 'Competition recap video', props: { status: 'cc-idea', publish: at(now, 14), channel: ['ch-yt', 'ch-ig'], format: 'fm-video' } },
      { title: 'Internship search lessons', props: { status: 'cc-sched', publish: at(now, 1), channel: ['ch-li'], format: 'fm-post' } },
      { title: 'Sponsor thank-you thread', props: { status: 'cc-pub', publish: at(now, -3), channel: ['ch-x', 'ch-li'], format: 'fm-thread' } },
    ],
  })),
  dbTpl({ id: 'contacts', name: 'Contacts', description: 'People with email, phone, company and birthdays.', category: 'knowledge', icon: 'BookUser', tags: ['contacts', 'people', 'address book', 'directory'] }, (now) => ({
    title: 'Contacts', icon: lucide('BookUser'),
    properties: [
      { ...TITLE_PROPERTY, name: 'Name' },
      { id: 'email', name: 'Email', type: 'email', icon: lucide('Mail') },
      { id: 'phone', name: 'Phone', type: 'phone', icon: lucide('Phone') },
      { id: 'company', name: 'Company', type: 'text', icon: lucide('Building2') },
      { id: 'group', name: 'Group', type: 'select', icon: lucide('Users'), options: [opt('gp-fam', 'Family', 'pink'), opt('gp-friend', 'Friend', 'green'), opt('gp-school', 'School', 'blue'), opt('gp-work', 'Work', 'purple'), opt('gp-team', 'Baja team', 'orange')] },
      { id: 'birthday', name: 'Birthday', type: 'date', icon: lucide('Cake'), dateFormat: 'long' },
      { id: 'city', name: 'City', type: 'text', icon: lucide('MapPin') },
    ],
    views: (s) => [newView('table', 'Everyone', { sorts: [{ propertyId: 'title', dir: 'asc' }] }), newView('gallery', 'Cards', { cover: 'none', cardProperties: ['company', 'email', 'phone'] }), { ...defaultViewFor(s, 'board', 'By group'), groupBy: 'group', cardProperties: ['email'] }],
    rows: [
      { title: 'John Morgan', props: { email: 'john@example.com', phone: '+1 407 555 0142', group: 'gp-team', birthday: at(now, 21), city: 'Orlando' } },
      { title: 'Jamie Chen', props: { email: 'jamie@example.com', phone: '+1 321 555 0199', company: 'Orbital Labs', group: 'gp-work', city: 'Remote' } },
      { title: 'Riley Brooks', props: { email: 'riley@example.com', group: 'gp-school', birthday: at(now, 63) } },
      { title: 'Mom', props: { phone: '+1 305 555 0110', group: 'gp-fam', birthday: at(now, 110), city: 'Miami' } },
    ],
  })),
];

/** Every built-in template, Blank page and Blank database first. */
export const TEMPLATES: TemplateDef[] = [...BASIC, ...TASKS, ...SCHOOL, ...CAREER, ...PROJECTS, ...PERSONAL, ...KNOWLEDGE];

