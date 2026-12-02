// Non-React database operations. All writes go through the store (optimistic).
import type {
  AnyRecord, DatabaseSchema, DatabaseTemplateId, ID, PageRecord, PropertyDef, PropertyType, PropertyValue, TaskItem, ViewDef,
} from '@monolith/shared';
import {
  buildDatabaseTemplate, collectTasks, convertValue, defaultViewFor, getValue, isComputed, keyBetween, newId, newPage,
  nextColor, startOfDay, TITLE_PROPERTY,
} from '@monolith/shared';
import { mutateMany, selectChildren, useStore, type PatchInput } from '@/store';

const st = () => useStore.getState();
export const uid = () => st().session?.user.id ?? 'local';
export const latest = (id: ID) => st().records.get(id) as PageRecord | undefined;

// ── Schema ──────────────────────────────────────────────────────────────────
export function updateSchema(dbId: ID, fn: (s: DatabaseSchema) => DatabaseSchema) {
  const db = latest(dbId);
  if (!db?.database) return;
  return mutateMany([{ type: 'page', id: db.id, spaceId: db.spaceId, patch: { database: fn(db.database) } }]);
}

export function updateView(dbId: ID, viewId: ID, patch: Partial<ViewDef> | ((v: ViewDef) => Partial<ViewDef>)) {
  return updateSchema(dbId, (s) => ({ ...s, views: s.views.map((v) => (v.id === viewId ? { ...v, ...(typeof patch === 'function' ? patch(v) : patch) } : v)) }));
}

export function setActiveView(dbId: ID, viewId: ID) { return updateSchema(dbId, (s) => ({ ...s, activeViewId: viewId })); }

export function addView(dbId: ID, type: ViewDef['type']) {
  const db = latest(dbId); if (!db?.database) return;
  const v = defaultViewFor(db.database, type);
  // calendar without date prop: create one
  let props = db.database.properties;
  if ((type === 'calendar' || type === 'timeline') && !v.dateProperty) {
    const p: PropertyDef = { id: newId(8), name: 'Date', type: 'date', icon: { type: 'lucide', name: 'Calendar' } };
    props = [...props, p]; v.dateProperty = p.id;
  }
  if (type === 'board' && !v.groupBy) {
    const p: PropertyDef = { id: newId(8), name: 'Status', type: 'status', role: 'status', icon: { type: 'lucide', name: 'CircleDashed' }, options: [
      { id: newId(6), name: 'Not started', color: 'gray', group: 'todo' }, { id: newId(6), name: 'In progress', color: 'blue', group: 'inProgress' }, { id: newId(6), name: 'Done', color: 'green', group: 'complete' }] };
    props = [...props, p]; v.groupBy = p.id;
  }
  updateSchema(dbId, (s) => ({ ...s, properties: props, views: [...s.views, v], activeViewId: v.id }));
  return v;
}

export function duplicateView(dbId: ID, viewId: ID) {
  updateSchema(dbId, (s) => {
    const i = s.views.findIndex((v) => v.id === viewId); const v = s.views[i]; if (!v) return s;
    const copy = { ...structuredClone(v), id: newId(10), name: `${v.name} copy` };
    const views = [...s.views]; views.splice(i + 1, 0, copy);
    return { ...s, views, activeViewId: copy.id };
  });
}

export function deleteView(dbId: ID, viewId: ID) {
  updateSchema(dbId, (s) => {
    if (s.views.length <= 1) return s;
    const views = s.views.filter((v) => v.id !== viewId);
    return { ...s, views, activeViewId: s.activeViewId === viewId ? views[0]!.id : s.activeViewId };
  });
}

export const PROPERTY_TYPES: { type: PropertyType; label: string; icon: string }[] = [
  { type: 'text', label: 'Text', icon: 'TextAlignStart' },
  { type: 'number', label: 'Number', icon: 'Hash' },
  { type: 'select', label: 'Select', icon: 'CircleChevronDown' },
  { type: 'multiSelect', label: 'Multi-select', icon: 'List' },
  { type: 'status', label: 'Status', icon: 'CircleDashed' },
  { type: 'date', label: 'Date', icon: 'Calendar' },
  { type: 'person', label: 'Person', icon: 'UserRound' },
  { type: 'checkbox', label: 'Checkbox', icon: 'SquareCheck' },
  { type: 'url', label: 'URL', icon: 'Link' },
  { type: 'email', label: 'Email', icon: 'AtSign' },
  { type: 'phone', label: 'Phone', icon: 'Phone' },
  { type: 'files', label: 'Files & media', icon: 'Paperclip' },
  { type: 'relation', label: 'Relation', icon: 'ArrowUpRight' },
  { type: 'createdTime', label: 'Created time', icon: 'Clock' },
  { type: 'createdBy', label: 'Created by', icon: 'UserPen' },
  { type: 'updatedTime', label: 'Last edited time', icon: 'Clock' },
  { type: 'updatedBy', label: 'Last edited by', icon: 'UserPen' },
];
export const typeIconName = (t: PropertyType) => (t === 'title' ? 'Type' : PROPERTY_TYPES.find((x) => x.type === t)?.icon ?? 'TextAlignStart');
export const typeLabel = (t: PropertyType) => (t === 'title' ? 'Title' : PROPERTY_TYPES.find((x) => x.type === t)?.label ?? t);

export function addProperty(dbId: ID, type: PropertyType = 'text', name?: string, afterId?: ID): PropertyDef {
  const p: PropertyDef = { id: newId(8), name: name ?? typeLabel(type), type };
  if (type === 'status') p.options = [
    { id: newId(6), name: 'Not started', color: 'gray', group: 'todo' },
    { id: newId(6), name: 'In progress', color: 'blue', group: 'inProgress' },
    { id: newId(6), name: 'Done', color: 'green', group: 'complete' },
  ];
  if (type === 'select' || type === 'multiSelect') p.options = [];
  updateSchema(dbId, (s) => {
    const props = [...s.properties];
    const i = afterId ? props.findIndex((x) => x.id === afterId) : -1;
    props.splice(i >= 0 ? i + 1 : props.length, 0, p);
    // insert into each table view's columns right after `afterId`
    const views = s.views.map((v) => {
      if (!v.columns) return v;
      const cols = [...v.columns]; const ci = afterId ? cols.findIndex((c) => c.propertyId === afterId) : -1;
      cols.splice(ci >= 0 ? ci + 1 : cols.length, 0, { propertyId: p.id, width: defaultWidth(type) });
      return { ...v, columns: cols };
    });
    return { ...s, properties: props, views };
  });
  return p;
}

export function defaultWidth(t: PropertyType) {
  return t === 'title' ? 300 : t === 'checkbox' ? 90 : t === 'number' ? 120 : t === 'multiSelect' || t === 'relation' ? 200 : 160;
}

export function updateProperty(dbId: ID, propId: ID, patch: Partial<PropertyDef>) {
  return updateSchema(dbId, (s) => ({ ...s, properties: s.properties.map((p) => (p.id === propId ? { ...p, ...patch } : p)) }));
}

export function deleteProperty(dbId: ID, propId: ID) {
  if (propId === 'title') return;
  return updateSchema(dbId, (s) => ({
    ...s,
    properties: s.properties.filter((p) => p.id !== propId),
    views: s.views.map((v) => ({
      ...v,
      filters: v.filters.filter((f) => f.propertyId !== propId),
      sorts: v.sorts.filter((f) => f.propertyId !== propId),
      groupBy: v.groupBy === propId ? null : v.groupBy,
      dateProperty: v.dateProperty === propId ? null : v.dateProperty,
      columns: v.columns?.filter((c) => c.propertyId !== propId),
      cardProperties: v.cardProperties?.filter((c) => c !== propId),
    })),
  }));
}

export function duplicateProperty(dbId: ID, propId: ID) {
  const db = latest(dbId); const p = db?.database?.properties.find((x) => x.id === propId);
  if (!db || !p || p.type === 'title') return;
  const copy: PropertyDef = { ...structuredClone(p), id: newId(8), name: `${p.name} copy`, role: undefined };
  updateSchema(dbId, (s) => {
    const props = [...s.properties]; props.splice(props.indexOf(props.find((x) => x.id === propId)!) + 1, 0, copy);
    return { ...s, properties: props };
  });
  const rows = rowsOf(dbId).filter((r) => r.props[propId] !== undefined);
  if (rows.length) mutateMany(rows.map((r) => rowPatch(r, { props: { ...r.props, [copy.id]: structuredClone(r.props[propId]!) } })));
}

/** Change type with value conversion across all rows (one batched write). */
export function changePropertyType(dbId: ID, propId: ID, type: PropertyType) {
  const db = latest(dbId); const from = db?.database?.properties.find((p) => p.id === propId);
  if (!db?.database || !from || from.type === type || from.type === 'title') return;
  const to: PropertyDef = { ...from, type, options: type === 'select' || type === 'multiSelect' || type === 'status' ? [] : undefined };
  if (type === 'status' && (from.type === 'select' || from.type === 'multiSelect')) to.options = [];
  if (type === 'select' || type === 'multiSelect' || type === 'status') {
    // keep existing options across select-like conversions
    if (from.options?.length) to.options = from.options.map((o) => ({ ...o, ...(type === 'status' ? { group: o.group ?? 'todo' } : { group: undefined }) }));
  }
  const userName = (id: ID) => (id === uid() ? st().session?.user.name : undefined);
  const rows = rowsOf(dbId);
  const patches: PatchInput[] = [];
  if (!isComputed(to)) {
    for (const r of rows) {
      const v = getValue(r, from);
      const next = from.options && to.options && (type === 'select' || type === 'multiSelect' || type === 'status') && (from.type === 'select' || from.type === 'multiSelect' || from.type === 'status')
        ? (type === 'multiSelect' ? (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : null) : (Array.isArray(v) ? v[0] ?? null : v))
        : convertValue(v, from, to, { userName }, () => newId(6));
      if (next !== (r.props[propId] ?? null)) patches.push(rowPatch(r, { props: { ...r.props, [propId]: next } }));
    }
  }
  if (to.options) to.options = to.options.map((o, i) => ({ ...o, color: o.color ?? nextColor(i) }));
  const schema: DatabaseSchema = {
    ...db.database,
    properties: db.database.properties.map((p) => (p.id === propId ? to : p)),
    views: db.database.views.map((v) => ({ ...v, filters: v.filters.filter((f) => f.propertyId !== propId), groupBy: v.groupBy === propId && !['select', 'status', 'person', 'multiSelect', 'checkbox'].includes(type) ? null : v.groupBy })),
  };
  mutateMany([{ type: 'page', id: db.id, spaceId: db.spaceId, patch: { database: schema } }, ...patches]);
}

// ── Rows ────────────────────────────────────────────────────────────────────
export function rowsOf(dbId: ID): PageRecord[] {
  const out: PageRecord[] = [];
  for (const r of st().records.values()) if (r.type === 'page' && !r.deleted && r.parentId === dbId) out.push(r);
  return out.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
}

export function rowPatch(r: PageRecord, patch: Partial<PageRecord>): PatchInput {
  return { type: 'page', id: r.id, spaceId: r.spaceId, patch };
}

/** Write one cell. Reads the freshest row so concurrent cell edits don't clobber each other. */
export function setCell(rowId: ID, propId: ID, value: PropertyValue) {
  const r = latest(rowId); if (!r) return;
  if (propId === 'title') return mutateMany([rowPatch(r, { title: typeof value === 'string' ? value : '' })]);
  return mutateMany([rowPatch(r, { props: { ...r.props, [propId]: value } })]);
}

export function setCells(rowIds: ID[], propId: ID, value: PropertyValue) {
  const ps: PatchInput[] = [];
  for (const id of rowIds) { const r = latest(id); if (r) ps.push(rowPatch(r, propId === 'title' ? { title: String(value ?? '') } : { props: { ...r.props, [propId]: value } })); }
  return mutateMany(ps);
}

export interface NewRowInit { title?: string; props?: Record<ID, PropertyValue>; content?: unknown; icon?: PageRecord['icon']; after?: ID | null; before?: ID | null; templateId?: ID }

export function createRow(dbId: ID, init: NewRowInit = {}): PageRecord | undefined {
  const db = latest(dbId); if (!db?.database) return;
  const rows = rowsOf(dbId);
  let a: string | null = rows[rows.length - 1]?.sortKey ?? null, b: string | null = null;
  if (init.after !== undefined || init.before !== undefined) {
    const i = init.after ? rows.findIndex((r) => r.id === init.after) : init.before ? rows.findIndex((r) => r.id === init.before) - 1 : -1;
    a = i >= 0 ? rows[i]!.sortKey : null;
    b = rows[i + 1]?.sortKey ?? null;
  }
  const tpl = init.templateId ? db.database.rowTemplates?.find((t) => t.id === init.templateId) : undefined;
  const row = newPage({
    spaceId: db.spaceId, userId: uid(), parentId: db.id, sortKey: safeKey(a, b),
    title: init.title ?? '', icon: init.icon ?? tpl?.icon ?? null,
    props: { ...(tpl ? structuredClone(tpl.props) : {}), ...(init.props ?? {}) },
    content: init.content ?? (tpl?.content ? structuredClone(tpl.content) : null),
  });
  mutateMany([{ type: 'page', id: row.id, spaceId: row.spaceId, patch: row }]);
  return row;
}

export function safeKey(a: string | null, b: string | null): string {
  try { return keyBetween(a, b); } catch { return keyBetween(a, null); }
}

export function deleteRows(ids: ID[]) {
  const ps: PatchInput[] = [];
  for (const id of ids) { const r = latest(id); if (r) ps.push(rowPatch(r, { deleted: true })); }
  return mutateMany(ps);
}

export function duplicateRows(ids: ID[]) {
  const ps: PatchInput[] = [];
  for (const id of ids) {
    const r = latest(id); if (!r) continue;
    const sibs = rowsOf(r.parentId!); const i = sibs.findIndex((x) => x.id === r.id);
    const copy = newPage({ ...structuredClone(r), id: newId(), userId: uid(), title: r.title ? `${r.title} (copy)` : '', sortKey: safeKey(r.sortKey, sibs[i + 1]?.sortKey ?? null), seq: 0 });
    ps.push({ type: 'page', id: copy.id, spaceId: copy.spaceId, patch: copy });
  }
  return mutateMany(ps);
}

/** Move a row between two neighbours (by id) in the base sortKey order, optionally patching props. */
export function moveRow(rowId: ID, prevId: ID | null, nextId: ID | null, patch: Partial<PageRecord> = {}) {
  const r = latest(rowId); if (!r) return;
  const a = prevId ? latest(prevId)?.sortKey ?? null : null;
  const b = nextId ? latest(nextId)?.sortKey ?? null : null;
  const inPlace = (a === null || a < r.sortKey) && (b === null || r.sortKey < b);
  const key = inPlace ? r.sortKey : safeKey(a, b);
  return mutateMany([rowPatch(r, { ...patch, sortKey: key })]);
}

// ── Templates & widgets ─────────────────────────────────────────────────────
export async function createDatabaseFromTemplate(spaceId: string, template: DatabaseTemplateId, parentId: ID | null = null): Promise<PageRecord> {
  const siblings = selectChildren(st(), spaceId, parentId);
  const last = siblings[siblings.length - 1]?.sortKey ?? null;
  const { database, rows } = buildDatabaseTemplate(template, { spaceId, userId: uid(), parentId, sortKey: keyBetween(last, null) });
  await mutateMany([database, ...rows].map((p) => ({ type: 'page' as const, id: p.id, spaceId: p.spaceId, patch: p })));
  return database;
}

type RecordsInput = Map<ID, AnyRecord> | Iterable<AnyRecord>;
/** Records without template databases (their rows then have no parent db and drop out of task lists). */
const iter = (r: RecordsInput): Iterable<AnyRecord> => [...(r instanceof Map ? r.values() : r)].filter((x) => !(x.type === 'page' && x.isTemplate));

/** Open tasks due today or overdue, across every database (most overdue first). */
export function getTodayTasks(records: RecordsInput): TaskItem[] {
  const end = startOfDay(Date.now()) + 86_400_000;
  return collectTasks(iter(records))
    .filter((t) => !t.done && t.due && t.due.start < end)
    .sort((a, b) => a.due!.start - b.due!.start);
}

/** Open tasks/events from tomorrow through `days` days ahead. */
export function getUpcoming(records: RecordsInput, days = 7): TaskItem[] {
  const start = startOfDay(Date.now()) + 86_400_000;
  const end = start + days * 86_400_000;
  return collectTasks(iter(records))
    .filter((t) => !t.done && t.due && t.due.start >= start && t.due.start < end)
    .sort((a, b) => a.due!.start - b.due!.start);
}

export { TITLE_PROPERTY };
