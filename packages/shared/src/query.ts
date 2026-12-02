// ─────────────────────────────────────────────────────────────────────────────
// Database query engine (pure TS, no DOM). Owner: database agent.
// filter → sort → group for a ViewDef, plus value formatting/comparison helpers
// shared by the desktop views, the Today widget, Google sync and MCP tools.
// ─────────────────────────────────────────────────────────────────────────────
import type {
  Color, DatabaseSchema, DateValue, FilterRule, ID, PageRecord, PropertyDef, PropertyRole, PropertyType,
  PropertyValue, SelectOption, SortRule, ViewDef,
} from './types';

export interface QueryContext {
  /** Current user id, used for the `me` filter value on person properties. */
  userId?: ID | null;
  /** Clock override for relative date filters (tests). */
  now?: number;
  /** Free-text quick search over title and text-ish values. */
  search?: string;
  /** Display names for person/createdBy/updatedBy values. */
  userName?: (id: ID) => string | undefined;
  /** Resolves relation targets for display/search. */
  pageTitle?: (id: ID) => string | undefined;
}

export interface RowGroup {
  /** Option id / user id / '__none' */
  key: string;
  label: string;
  color: Color;
  option?: SelectOption;
  rows: PageRecord[];
}

export interface ViewResult {
  rows: PageRecord[];
  groups: RowGroup[] | null;
}

/** Keys in `row.props` that aren't schema properties (integration metadata). */
export const SYSTEM_PROP_PREFIX = 'sys.';
export const COMPUTED_TYPES: PropertyType[] = ['createdTime', 'createdBy', 'updatedTime', 'updatedBy'];
export const isComputed = (p: PropertyDef) => COMPUTED_TYPES.includes(p.type);

// ── Value access ────────────────────────────────────────────────────────────
export function getValue(row: PageRecord, prop: PropertyDef): PropertyValue {
  switch (prop.type) {
    case 'title': return row.title;
    case 'createdTime': return { start: row.createdAt, allDay: false };
    case 'updatedTime': return { start: row.updatedAt, allDay: false };
    case 'createdBy': return row.createdBy ? [row.createdBy] : [];
    case 'updatedBy': return row.updatedBy ? [row.updatedBy] : [];
    default: return row.props?.[prop.id] ?? null;
  }
}

export function isDateValue(v: unknown): v is DateValue {
  return !!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as DateValue).start === 'number';
}

export function isEmptyValue(v: PropertyValue | undefined): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'boolean') return v === false;
  if (typeof v === 'number') return Number.isNaN(v);
  return false;
}

export function getProperty(schema: DatabaseSchema, id: ID | null | undefined): PropertyDef | undefined {
  return id ? schema.properties.find((p) => p.id === id) : undefined;
}

export function getRoleProperty(schema: DatabaseSchema | null | undefined, role: PropertyRole): PropertyDef | undefined {
  return schema?.properties.find((p) => p.role === role);
}

export function getOption(prop: PropertyDef, id: unknown): SelectOption | undefined {
  return typeof id === 'string' ? prop.options?.find((o) => o.id === id) : undefined;
}

// ── Task helpers (cross-database) ───────────────────────────────────────────
/** Done = `done` role checkbox is checked, or the status/done option is in the `complete` group. */
export function isTaskDone(row: PageRecord, schema: DatabaseSchema | null | undefined): boolean {
  if (!schema) return false;
  const done = getRoleProperty(schema, 'done');
  if (done) {
    const v = getValue(row, done);
    if (done.type === 'checkbox') return v === true;
    if (done.type === 'status' || done.type === 'select') return getOption(done, v)?.group === 'complete';
  }
  const status = getRoleProperty(schema, 'status') ?? schema.properties.find((p) => p.type === 'status');
  if (status) return getOption(status, getValue(row, status))?.group === 'complete';
  return false;
}

/** The row's due date (from the `due` role, else the first date property). */
export function getDue(row: PageRecord, schema: DatabaseSchema | null | undefined): DateValue | null {
  if (!schema) return null;
  const due = getRoleProperty(schema, 'due') ?? schema.properties.find((p) => p.type === 'date');
  if (!due) return null;
  const v = getValue(row, due);
  return isDateValue(v) ? v : null;
}

// ── Dates ───────────────────────────────────────────────────────────────────
const DAY = 86_400_000;
export function startOfDay(t: number): number { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }

/** Resolves a filter date value: millis, ISO string, or a relative token. */
export function resolveDateToken(v: unknown, now = Date.now()): number | null {
  if (typeof v === 'number') return v;
  if (isDateValue(v)) return v.start;
  if (typeof v !== 'string' || !v) return null;
  const today = startOfDay(now);
  switch (v) {
    case 'today': return today;
    case 'tomorrow': return today + DAY;
    case 'yesterday': return today - DAY;
    case 'oneWeekAgo': return today - 7 * DAY;
    case 'oneWeekFromNow': return today + 7 * DAY;
    case 'oneMonthAgo': return today - 30 * DAY;
    case 'oneMonthFromNow': return today + 30 * DAY;
  }
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

export const RELATIVE_DATE_TOKENS = [
  { id: 'today', label: 'Today' }, { id: 'tomorrow', label: 'Tomorrow' }, { id: 'yesterday', label: 'Yesterday' },
  { id: 'oneWeekAgo', label: 'One week ago' }, { id: 'oneWeekFromNow', label: 'One week from now' },
  { id: 'oneMonthAgo', label: 'One month ago' }, { id: 'oneMonthFromNow', label: 'One month from now' },
] as const;

// ── Filtering ───────────────────────────────────────────────────────────────
export type FilterOp = FilterRule['op'];

/** Operators that make sense per property type (first = default). */
export function filterOpsFor(type: PropertyType): FilterOp[] {
  switch (type) {
    case 'title': case 'text': case 'url': case 'email': case 'phone':
      return ['contains', 'notContains', 'is', 'isNot', 'isEmpty', 'isNotEmpty'];
    case 'number': return ['is', 'isNot', 'gt', 'lt', 'isEmpty', 'isNotEmpty'];
    case 'select': case 'status': return ['is', 'isNot', 'isEmpty', 'isNotEmpty'];
    case 'multiSelect': case 'person': case 'createdBy': case 'updatedBy': case 'relation':
      return ['contains', 'notContains', 'isEmpty', 'isNotEmpty'];
    case 'date': case 'createdTime': case 'updatedTime':
      return ['is', 'before', 'after', 'onOrBefore', 'onOrAfter', 'isEmpty', 'isNotEmpty'];
    case 'checkbox': return ['checked', 'unchecked'];
    case 'files': return ['isEmpty', 'isNotEmpty'];
  }
}

export const FILTER_OP_LABEL: Record<FilterOp, string> = {
  is: 'is', isNot: 'is not', contains: 'contains', notContains: 'does not contain', isEmpty: 'is empty',
  isNotEmpty: 'is not empty', before: 'is before', after: 'is after', onOrBefore: 'is on or before',
  onOrAfter: 'is on or after', gt: '>', lt: '<', checked: 'is checked', unchecked: 'is unchecked',
};

export const opNeedsValue = (op: FilterOp) => !['isEmpty', 'isNotEmpty', 'checked', 'unchecked'].includes(op);

export function matchesFilter(row: PageRecord, prop: PropertyDef, rule: FilterRule, ctx: QueryContext = {}): boolean {
  const v = getValue(row, prop);
  const { op } = rule;
  if (op === 'isEmpty') return prop.type === 'checkbox' ? v !== true : isEmptyValue(v);
  if (op === 'isNotEmpty') return prop.type === 'checkbox' ? v === true : !isEmptyValue(v);
  if (op === 'checked') return v === true;
  if (op === 'unchecked') return v !== true;
  // A rule without a value yet is a no-op (keeps half-built filters from hiding everything).
  if (rule.value === undefined || rule.value === null || rule.value === '' || (Array.isArray(rule.value) && !rule.value.length)) return true;
  const now = ctx.now ?? Date.now();

  switch (prop.type) {
    case 'title': case 'text': case 'url': case 'email': case 'phone': {
      const s = String(v ?? '').toLowerCase();
      const q = String(rule.value).toLowerCase();
      if (op === 'contains') return s.includes(q);
      if (op === 'notContains') return !s.includes(q);
      if (op === 'is') return s === q;
      if (op === 'isNot') return s !== q;
      return true;
    }
    case 'number': {
      const n = typeof v === 'number' ? v : null;
      const q = Number(rule.value);
      if (op === 'is') return n === q;
      if (op === 'isNot') return n !== q;
      if (n === null) return false;
      if (op === 'gt') return n > q;
      if (op === 'lt') return n < q;
      return true;
    }
    case 'select': case 'status': {
      const want = Array.isArray(rule.value) ? (rule.value as string[]) : [String(rule.value)];
      // status supports group filters: value "group:complete"
      const opt = getOption(prop, v);
      const hit = want.some((w) => w === v || (w.startsWith('group:') && opt?.group === w.slice(6)));
      return op === 'isNot' ? !hit : hit;
    }
    case 'multiSelect': case 'person': case 'createdBy': case 'updatedBy': case 'relation': {
      const arr = Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : [];
      const want = (Array.isArray(rule.value) ? rule.value : [rule.value]).map((w) => (w === 'me' ? ctx.userId ?? '' : String(w)));
      const hit = want.some((w) => arr.includes(w));
      if (op === 'contains' || op === 'is') return hit;
      if (op === 'notContains' || op === 'isNot') return !hit;
      return true;
    }
    case 'date': case 'createdTime': case 'updatedTime': {
      if (!isDateValue(v)) return false;
      const q = resolveDateToken(rule.value, now);
      if (q === null) return true;
      const day = startOfDay(q);
      const s = startOfDay(v.start);
      const e = startOfDay(v.end ?? v.start);
      if (op === 'is') return day >= s && day <= e;
      if (op === 'before') return s < day;
      if (op === 'after') return e > day;
      if (op === 'onOrBefore') return s <= day;
      if (op === 'onOrAfter') return e >= day;
      return true;
    }
    case 'checkbox': return op === 'is' ? v === Boolean(rule.value) : v !== Boolean(rule.value);
    case 'files': return true;
  }
  return true;
}

export function rowMatchesSearch(row: PageRecord, schema: DatabaseSchema, q: string, ctx: QueryContext = {}): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  if (row.title.toLowerCase().includes(needle)) return true;
  for (const p of schema.properties) {
    if (p.type === 'title' || p.type === 'checkbox' || p.type === 'files') continue;
    const v = getValue(row, p);
    if (isEmptyValue(v)) continue;
    if (formatPropertyValue(v, p, ctx).toLowerCase().includes(needle)) return true;
  }
  return false;
}

export function filterRows(rows: PageRecord[], schema: DatabaseSchema, view: Pick<ViewDef, 'filters' | 'filterMode'>, ctx: QueryContext = {}): PageRecord[] {
  const rules = view.filters
    .map((r) => ({ r, p: getProperty(schema, r.propertyId) }))
    .filter((x): x is { r: FilterRule; p: PropertyDef } => !!x.p);
  const search = ctx.search?.trim();
  if (!rules.length && !search) return rows;
  return rows.filter((row) => {
    if (search && !rowMatchesSearch(row, schema, search, ctx)) return false;
    if (!rules.length) return true;
    return view.filterMode === 'or'
      ? rules.some(({ r, p }) => matchesFilter(row, p, r, ctx))
      : rules.every(({ r, p }) => matchesFilter(row, p, r, ctx));
  });
}

// ── Sorting ─────────────────────────────────────────────────────────────────
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const STATUS_ORDER = { todo: 0, inProgress: 1, complete: 2 } as const;

/** Type-aware comparison. Empty values always sort last (regardless of direction, handled in sortRows). */
export function compareValues(a: PropertyValue, b: PropertyValue, prop: PropertyDef, ctx: QueryContext = {}): number {
  switch (prop.type) {
    case 'number': return (a as number) - (b as number);
    case 'checkbox': return (a === true ? 1 : 0) - (b === true ? 1 : 0);
    case 'date': case 'createdTime': case 'updatedTime':
      return (isDateValue(a) ? a.start : 0) - (isDateValue(b) ? b.start : 0);
    case 'select': case 'status': {
      // option order is the user's intended order (e.g. Low < Medium < High)
      const opts = prop.options ?? [];
      const ia = opts.findIndex((o) => o.id === a), ib = opts.findIndex((o) => o.id === b);
      if (prop.type === 'status') {
        const ga = STATUS_ORDER[opts[ia]?.group ?? 'todo'], gb = STATUS_ORDER[opts[ib]?.group ?? 'todo'];
        if (ga !== gb) return ga - gb;
      }
      return ia - ib;
    }
    case 'multiSelect': {
      const opts = prop.options ?? [];
      const fa = Array.isArray(a) ? opts.findIndex((o) => o.id === a[0]) : -1;
      const fb = Array.isArray(b) ? opts.findIndex((o) => o.id === b[0]) : -1;
      return fa - fb || (Array.isArray(a) ? a.length : 0) - (Array.isArray(b) ? b.length : 0);
    }
    default:
      return collator.compare(formatPropertyValue(a, prop, ctx), formatPropertyValue(b, prop, ctx));
  }
}

export function sortRows(rows: PageRecord[], schema: DatabaseSchema, sorts: SortRule[], ctx: QueryContext = {}): PageRecord[] {
  const rules = sorts
    .map((s) => ({ s, p: getProperty(schema, s.propertyId) }))
    .filter((x): x is { s: SortRule; p: PropertyDef } => !!x.p);
  const bySortKey = (a: PageRecord, b: PageRecord) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.createdAt - b.createdAt);
  const out = rows.slice();
  if (!rules.length) return out.sort(bySortKey);
  return out.sort((ra, rb) => {
    for (const { s, p } of rules) {
      const a = getValue(ra, p), b = getValue(rb, p);
      const ea = p.type !== 'checkbox' && isEmptyValue(a), eb = p.type !== 'checkbox' && isEmptyValue(b);
      if (ea || eb) { if (ea && eb) continue; return ea ? 1 : -1; }
      const c = compareValues(a, b, p, ctx);
      if (c !== 0) return s.dir === 'asc' ? c : -c;
    }
    return bySortKey(ra, rb);
  });
}

// ── Grouping ────────────────────────────────────────────────────────────────
export const NO_GROUP = '__none';
export const groupableTypes: PropertyType[] = ['select', 'status', 'person', 'multiSelect', 'checkbox', 'createdBy'];

export function groupRows(rows: PageRecord[], schema: DatabaseSchema, groupBy: ID | null | undefined, ctx: QueryContext = {}): RowGroup[] | null {
  const prop = getProperty(schema, groupBy);
  if (!prop) return null;
  const buckets = new Map<string, RowGroup>();
  const ensure = (key: string, label: string, color: Color, option?: SelectOption) => {
    let g = buckets.get(key);
    if (!g) { g = { key, label, color, option, rows: [] }; buckets.set(key, g); }
    return g;
  };
  const none = () => ensure(NO_GROUP, `No ${prop.name}`, 'default');

  if (prop.type === 'select' || prop.type === 'status' || prop.type === 'multiSelect') {
    // Pre-seed every option so empty columns still render (board).
    if (prop.type !== 'multiSelect') none();
    for (const o of prop.options ?? []) ensure(o.id, o.name, o.color, o);
    for (const r of rows) {
      const v = getValue(r, prop);
      const ids = Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : [];
      const known = ids.filter((id) => buckets.has(id) && id !== NO_GROUP);
      if (!known.length) none().rows.push(r);
      else for (const id of prop.type === 'multiSelect' ? known : known.slice(0, 1)) buckets.get(id)!.rows.push(r);
    }
  } else if (prop.type === 'checkbox') {
    ensure('false', `Not ${prop.name.toLowerCase()}`, 'default');
    ensure('true', prop.name, 'green');
    for (const r of rows) buckets.get(getValue(r, prop) === true ? 'true' : 'false')!.rows.push(r);
  } else {
    none();
    for (const r of rows) {
      const v = getValue(r, prop);
      const ids = Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : [];
      if (!ids.length) { none().rows.push(r); continue; }
      const id = ids[0]!;
      ensure(id, ctx.userName?.(id) ?? id.slice(0, 6), 'default').rows.push(r);
    }
  }
  const groups = [...buckets.values()];
  // "No X" first only when it has rows; otherwise last.
  const n = groups.findIndex((g) => g.key === NO_GROUP);
  if (n >= 0 && groups[n]!.rows.length === 0) groups.push(groups.splice(n, 1)[0]!);
  return groups;
}

/** Full pipeline: filter → sort → (board/grouped) group. */
export function applyView(rows: PageRecord[], schema: DatabaseSchema, view: ViewDef, ctx: QueryContext = {}): ViewResult {
  const filtered = filterRows(rows, schema, view, ctx);
  const sorted = sortRows(filtered, schema, view.sorts, ctx);
  const groups = view.groupBy ? groupRows(sorted, schema, view.groupBy, ctx) : null;
  return { rows: sorted, groups };
}

// ── Formatting ──────────────────────────────────────────────────────────────
export function formatNumber(n: number, fmt: PropertyDef['numberFormat'] = 'number'): string {
  if (fmt === 'percent') return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(n)}%`;
  if (fmt === 'dollar') return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
  if (fmt === 'euro') return new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(n);
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 }).format(n);
}

export function formatDate(t: number, fmt: PropertyDef['dateFormat'] = 'short', withTime = false, now = Date.now()): string {
  const d = new Date(t);
  const time = withTime ? ` ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : '';
  if (fmt === 'iso') return d.toISOString().slice(0, withTime ? 16 : 10).replace('T', ' ');
  if (fmt === 'relative') {
    const diff = Math.round((startOfDay(t) - startOfDay(now)) / DAY);
    const rel = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday'
      : Math.abs(diff) < 7 ? d.toLocaleDateString(undefined, { weekday: 'long' }) + (diff < 0 ? ' (past)' : '')
      : null;
    if (rel) return rel + time;
  }
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  const opts: Intl.DateTimeFormatOptions = fmt === 'long'
    ? { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' }
    : { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) };
  return d.toLocaleDateString(undefined, opts) + time;
}

export function formatDateValue(v: DateValue, prop?: Pick<PropertyDef, 'dateFormat' | 'includeTime'>, now?: number): string {
  const withTime = !v.allDay && (prop?.includeTime ?? true);
  const fmt = prop?.dateFormat ?? 'short';
  const s = formatDate(v.start, fmt, withTime, now);
  if (v.end && v.end !== v.start) return `${s} → ${formatDate(v.end, fmt, withTime, now)}`;
  return s;
}

/** Human string for any value (used by search, sort, CSV, MCP and plain displays). */
export function formatPropertyValue(v: PropertyValue | undefined, prop: PropertyDef, ctx: QueryContext = {}): string {
  if (v === null || v === undefined) return '';
  switch (prop.type) {
    case 'number': return typeof v === 'number' ? formatNumber(v, prop.numberFormat) : '';
    case 'checkbox': return v === true ? 'Yes' : 'No';
    case 'select': case 'status': return getOption(prop, v)?.name ?? '';
    case 'multiSelect': return Array.isArray(v) ? v.map((id) => getOption(prop, id)?.name).filter(Boolean).join(', ') : '';
    case 'person': case 'createdBy': case 'updatedBy':
      return Array.isArray(v) ? v.map((id) => ctx.userName?.(id) ?? id).join(', ') : '';
    case 'relation': return Array.isArray(v) ? v.map((id) => ctx.pageTitle?.(id) ?? 'Untitled').join(', ') : '';
    case 'files': return Array.isArray(v) ? `${v.length} file${v.length === 1 ? '' : 's'}` : '';
    case 'date': case 'createdTime': case 'updatedTime':
      return isDateValue(v) ? formatDateValue(v, prop, ctx.now) : '';
    default: return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
  }
}

// ── Type conversion (property editor "change type") ─────────────────────────
const COLORS: Color[] = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'];
export const OPTION_COLORS: Color[] = ['default', ...COLORS];
export function nextColor(i: number): Color { return COLORS[i % COLORS.length]!; }

/**
 * Converts a value from one property definition to another.
 * `to.options` may be extended in place (text → select creates options) — pass a mutable copy.
 */
export function convertValue(v: PropertyValue, from: PropertyDef, to: PropertyDef, ctx: QueryContext = {}, makeId: () => ID = () => Math.random().toString(36).slice(2, 10)): PropertyValue {
  if (isEmptyValue(v) && from.type !== 'checkbox') return null;
  const text = formatPropertyValue(v, from, ctx);
  const names = (prop: PropertyDef, value: PropertyValue): string[] =>
    from.type === 'multiSelect' && Array.isArray(value) ? value.map((id) => getOption(prop, id)?.name ?? '').filter(Boolean)
      : from.type === 'select' || from.type === 'status' ? [getOption(prop, value)?.name ?? ''].filter(Boolean)
      : text.split(',').map((s) => s.trim()).filter(Boolean);
  const optionFor = (name: string): string => {
    to.options ??= [];
    let o = to.options.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!o) {
      const srcColor = from.options?.find((x) => x.name === name)?.color;
      o = { id: makeId(), name, color: srcColor ?? nextColor(to.options.length), ...(to.type === 'status' ? { group: 'todo' as const } : {}) };
      to.options.push(o);
    }
    return o.id;
  };
  switch (to.type) {
    case 'text': case 'url': case 'email': case 'phone': case 'title': return text || null;
    case 'number': { const n = typeof v === 'number' ? v : parseFloat(text.replace(/[^0-9.+-]/g, '')); return Number.isFinite(n) ? n : null; }
    case 'checkbox': return v === true || ['yes', 'true', '1', 'done', 'x'].includes(text.toLowerCase());
    case 'select': case 'status': { const n = names(from, v)[0]; return n ? optionFor(n) : null; }
    case 'multiSelect': { const ns = names(from, v); return ns.length ? ns.map(optionFor) : null; }
    case 'date': {
      if (isDateValue(v)) return v;
      const t = Date.parse(text);
      return Number.isNaN(t) ? null : { start: t, allDay: true };
    }
    case 'person': case 'relation': case 'files': return Array.isArray(v) && from.type === to.type ? v : null;
    default: return null;
  }
}

// ── Calculations (table footer) ─────────────────────────────────────────────
export type CalcFn = 'none' | 'count' | 'countValues' | 'countEmpty' | 'countNotEmpty' | 'percentEmpty' | 'percentNotEmpty'
  | 'sum' | 'avg' | 'min' | 'max' | 'median' | 'range' | 'checked' | 'unchecked' | 'percentChecked' | 'earliest' | 'latest';

export function calcsFor(type: PropertyType): CalcFn[] {
  const base: CalcFn[] = ['none', 'count', 'countEmpty', 'countNotEmpty', 'percentEmpty', 'percentNotEmpty'];
  if (type === 'number') return [...base, 'sum', 'avg', 'median', 'min', 'max', 'range'];
  if (type === 'checkbox') return ['none', 'count', 'checked', 'unchecked', 'percentChecked'];
  if (type === 'date' || type === 'createdTime' || type === 'updatedTime') return [...base, 'earliest', 'latest', 'range'];
  return base;
}

export const CALC_LABEL: Record<CalcFn, string> = {
  none: 'None', count: 'Count all', countValues: 'Count values', countEmpty: 'Empty', countNotEmpty: 'Not empty',
  percentEmpty: 'Percent empty', percentNotEmpty: 'Percent not empty', sum: 'Sum', avg: 'Average', min: 'Min',
  max: 'Max', median: 'Median', range: 'Range', checked: 'Checked', unchecked: 'Unchecked',
  percentChecked: 'Percent checked', earliest: 'Earliest', latest: 'Latest',
};

export function computeCalc(rows: PageRecord[], prop: PropertyDef, fn: CalcFn): string {
  if (fn === 'none') return '';
  const vals = rows.map((r) => getValue(r, prop));
  const n = rows.length;
  const empty = vals.filter((v) => isEmptyValue(v)).length;
  const pct = (x: number) => (n ? `${Math.round((x / n) * 1000) / 10}%` : '0%');
  const nums = vals.filter((v): v is number => typeof v === 'number').sort((a, b) => a - b);
  const dates = vals.filter(isDateValue).map((d) => d.start).sort((a, b) => a - b);
  const num = (x: number) => formatNumber(Math.round(x * 100) / 100, prop.numberFormat);
  switch (fn) {
    case 'count': return String(n);
    case 'countValues': return String(n - empty);
    case 'countEmpty': return String(empty);
    case 'countNotEmpty': return String(n - empty);
    case 'percentEmpty': return pct(empty);
    case 'percentNotEmpty': return pct(n - empty);
    case 'checked': return String(vals.filter((v) => v === true).length);
    case 'unchecked': return String(vals.filter((v) => v !== true).length);
    case 'percentChecked': return pct(vals.filter((v) => v === true).length);
    case 'sum': return num(nums.reduce((a, b) => a + b, 0));
    case 'avg': return nums.length ? num(nums.reduce((a, b) => a + b, 0) / nums.length) : '—';
    case 'min': return nums.length ? num(nums[0]!) : '—';
    case 'max': return nums.length ? num(nums[nums.length - 1]!) : '—';
    case 'median': {
      if (!nums.length) return '—';
      const m = Math.floor(nums.length / 2);
      return num(nums.length % 2 ? nums[m]! : (nums[m - 1]! + nums[m]!) / 2);
    }
    case 'range':
      if (prop.type === 'number') return nums.length ? num(nums[nums.length - 1]! - nums[0]!) : '—';
      return dates.length ? `${Math.round((dates[dates.length - 1]! - dates[0]!) / DAY)} days` : '—';
    case 'earliest': return dates.length ? formatDate(dates[0]!, 'short') : '—';
    case 'latest': return dates.length ? formatDate(dates[dates.length - 1]!, 'short') : '—';
  }
}

// ── Cross-database task queries (Today / Upcoming widgets, MCP list_tasks) ──
export interface TaskItem {
  row: PageRecord;
  database: PageRecord;
  due: DateValue | null;
  done: boolean;
}

/** Rows of every database that has a `due` or `status`/`done` role. */
export function collectTasks(records: Iterable<{ type: string; deleted?: boolean }>): TaskItem[] {
  const dbs = new Map<ID, PageRecord>();
  const rows: PageRecord[] = [];
  for (const r of records) {
    if (r.type !== 'page' || r.deleted) continue;
    const p = r as PageRecord;
    if (p.kind === 'database' && p.database) dbs.set(p.id, p);
    else if (p.parentId) rows.push(p);
  }
  const out: TaskItem[] = [];
  for (const row of rows) {
    const db = dbs.get(row.parentId!);
    if (!db?.database) continue;
    const s = db.database;
    if (!getRoleProperty(s, 'due') && !getRoleProperty(s, 'done') && !getRoleProperty(s, 'status')) continue;
    out.push({ row, database: db, due: getDue(row, s), done: isTaskDone(row, s) });
  }
  return out;
}
