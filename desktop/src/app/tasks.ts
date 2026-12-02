// Cross-database task helpers for Home/Inbox. Uses PropertyDef.role so any database works.
// Prefers @/database's getTodayTasks/getUpcoming when present; this is the local fallback + mutations.
import type { AnyRecord, DateValue, ID, PageRecord, PropertyDef } from '@monolith/shared';
import { updatePage } from '@/store';

export interface Task { row: PageRecord; db: PageRecord; due: number | null; done: boolean; allDay: boolean }

const role = (db: PageRecord, r: PropertyDef['role']) => db.database?.properties.find((p) => p.role === r);

export function isDone(row: PageRecord, db: PageRecord): boolean {
  const d = role(db, 'done');
  if (d) return row.props[d.id] === true;
  const s = role(db, 'status');
  if (s) {
    const opt = s.options?.find((o) => o.id === row.props[s.id]);
    return opt?.group === 'complete';
  }
  return false;
}

export function dueOf(row: PageRecord, db: PageRecord): DateValue | null {
  const d = role(db, 'due');
  const v = d ? row.props[d.id] : null;
  return v && typeof v === 'object' && !Array.isArray(v) && 'start' in v ? (v as DateValue) : null;
}

export function collect(records: Map<ID, AnyRecord>): Task[] {
  const dbs = new Map<ID, PageRecord>();
  for (const r of records.values()) {
    if (r.type === 'page' && !r.deleted && !r.isTemplate && r.kind === 'database' && r.database && (role(r, 'due') || role(r, 'done') || role(r, 'status'))) dbs.set(r.id, r);
  }
  if (!dbs.size) return [];
  const out: Task[] = [];
  for (const r of records.values()) {
    if (r.type !== 'page' || r.deleted || !r.parentId) continue;
    const db = dbs.get(r.parentId);
    if (!db) continue;
    const due = dueOf(r, db);
    out.push({ row: r, db, due: due?.start ?? null, done: isDone(r, db), allDay: due?.allDay ?? true });
  }
  return out;
}

export const endOfToday = () => { const d = new Date(); d.setHours(23, 59, 59, 999); return d.getTime(); };
export const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** Due today or overdue and open, plus today's items already completed (so check-offs stay visible). */
export function todayTasks(records: Map<ID, AnyRecord>): Task[] {
  const end = endOfToday(), start = startOfToday();
  return collect(records)
    .filter((t) => t.due !== null && t.due <= end && (!t.done || t.due >= start))
    .sort((a, b) => Number(a.done) - Number(b.done) || (a.due ?? 0) - (b.due ?? 0));
}

export function upcomingTasks(records: Map<ID, AnyRecord>, days = 7): Task[] {
  const from = endOfToday(), to = from + days * 86_400_000;
  return collect(records).filter((t) => !t.done && t.due !== null && t.due > from && t.due <= to).sort((a, b) => a.due! - b.due!);
}

export function overdueOrTodayCount(records: Map<ID, AnyRecord>): number {
  const end = endOfToday();
  let n = 0;
  for (const t of collect(records)) if (!t.done && t.due !== null && t.due <= end) n++;
  return n;
}

export function setDone(row: PageRecord, db: PageRecord, done: boolean) {
  const d = role(db, 'done');
  if (d) return updatePage(row, { props: { ...row.props, [d.id]: done } });
  const s = role(db, 'status');
  if (s?.options?.length) {
    const target = s.options.find((o) => o.group === (done ? 'complete' : 'todo')) ?? s.options[done ? s.options.length - 1 : 0]!;
    return updatePage(row, { props: { ...row.props, [s.id]: target.id } });
  }
}

export function dueLabel(t: Task): string {
  if (t.due === null) return '';
  const start = startOfToday();
  if (t.due < start) {
    const days = Math.ceil((start - t.due) / 86_400_000);
    return days <= 1 ? 'Yesterday' : `${days}d overdue`;
  }
  if (t.due <= endOfToday()) {
    if (t.allDay) return 'Due today';
    return new Date(t.due).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  const d = new Date(t.due);
  const diff = Math.round((t.due - start) / 86_400_000);
  if (diff === 1) return 'Tomorrow';
  if (diff < 7) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

const countCache = new WeakMap<Map<ID, AnyRecord>, number>();
/** Overdue + due-today open tasks; cached per records Map so selectors stay cheap. */
export function inboxCount(records: Map<ID, AnyRecord>): number {
  let n = countCache.get(records);
  if (n === undefined) { n = overdueOrTodayCount(records); countCache.set(records, n); }
  return n;
}
