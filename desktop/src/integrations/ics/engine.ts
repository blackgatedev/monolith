// ICS subscription engine (pure: talks to the app only through IcsHost, so it runs under Node tests).
//
//  • Rows are keyed by hidden props `sys.ics.feed` + `sys.ics.uid` + `sys.ics.rid` (recurrence instance),
//    AND get a deterministic record id derived from them, so two devices importing the same feed at the
//    same time write the same records (sync merges them) instead of duplicating.
//  • `sys.ics.src` remembers what the feed last said per field; a resync only touches fields the feed
//    changed, so user edits elsewhere survive. In Tasks mode status is set once on create and never again.
//  • Events that leave the feed are archived (soft delete, restorable) or marked "Removed from feed".
//    Rows whose date simply aged out of the expansion window are left alone.
//  • Imports only from @monolith/shared (no '@/…') so tests can run it with tsx.
import type {
  AnyRecord, CalendarFeed, Color, DatabaseSchema, DateValue, ID, IcsFetchRequest, IcsFetchResult, IcsOccurrence, PageRecord, PropertyDef, PropertyValue,
} from '@monolith/shared';
import {
  buildDatabaseTemplate, feedNameFromUrl, getRoleProperty, IcsParseError, keyBetween, newId, newPage, nextColor, occurrenceDate, parseIcs,
  redactFeedUrl, redactUrlsIn, stableHash,
} from '@monolith/shared';

export const P = {
  feed: 'sys.ics.feed',
  uid: 'sys.ics.uid',
  rid: 'sys.ics.rid',
  src: 'sys.ics.src',
  removed: 'sys.ics.removed',
} as const;

export interface PatchInput { type: AnyRecord['type']; id: ID; spaceId: string; patch: Record<string, unknown> }

export interface IcsHost {
  userId: string;
  /** All page records including tombstones (authoritative store). */
  pages(): Promise<PageRecord[]>;
  write(items: PatchInput[]): Promise<void>;
  fetchIcs(req: IcsFetchRequest): Promise<IcsFetchResult>;
  feeds(): CalendarFeed[];
  saveFeeds(next: CalendarFeed[]): Promise<void>;
  /** Space for auto-created databases when the feed has none. */
  defaultSpaceId(): string | null;
  now?(): number;
}

export interface SyncResult {
  feedId: ID;
  status: 'ok' | 'unchanged' | 'skipped' | 'error';
  created: number;
  updated: number;
  removed: number;
  restored: number;
  total: number;
  databaseId: ID | null;
  error?: string;
}

export const DEFAULT_REFRESH = 30;
const DAY = 86_400_000;
export const FEED_COLORS: Color[] = ['blue', 'purple', 'green', 'orange', 'pink', 'yellow', 'red', 'brown', 'gray'];

// ── feeds ───────────────────────────────────────────────────────────────────
export interface NewFeedInput {
  url: string;
  name?: string;
  mode?: CalendarFeed['mode'];
  color?: Color;
  targetDatabaseId?: ID | null;
  refreshMinutes?: number;
  onRemove?: CalendarFeed['onRemove'];
  spaceId?: string | null;
}

export function newFeed(input: NewFeedInput, existing: CalendarFeed[] = []): CalendarFeed {
  return {
    id: newId(12),
    url: input.url.trim(),
    name: input.name?.trim() || feedNameFromUrl(input.url, false),
    color: input.color ?? FEED_COLORS[existing.length % FEED_COLORS.length]!,
    targetDatabaseId: input.targetDatabaseId ?? null,
    mode: input.mode ?? 'events',
    refreshMinutes: clampRefresh(input.refreshMinutes ?? DEFAULT_REFRESH),
    enabled: true,
    lastSyncAt: null,
    lastError: null,
    etag: null,
    lastModified: null,
    onRemove: input.onRemove ?? 'archive',
    spaceId: input.spaceId ?? null,
    lastParsedAt: null,
    lastCount: 0,
  };
}
export const clampRefresh = (m: number) => Math.max(5, Math.min(24 * 60, Math.round(Number.isFinite(m) ? m : DEFAULT_REFRESH)));

/** Due for a refresh? `lastSyncAt` is shared across devices via settings, so devices take turns. */
export function isStale(f: CalendarFeed, now = Date.now()): boolean {
  return f.enabled && (!f.lastSyncAt || now - f.lastSyncAt >= clampRefresh(f.refreshMinutes) * 60_000);
}

async function patchFeed(host: IcsHost, id: ID, patch: Partial<CalendarFeed>): Promise<CalendarFeed | null> {
  const feeds = host.feeds();
  const i = feeds.findIndex((f) => f.id === id);
  if (i < 0) return null;
  const next = feeds.slice();
  next[i] = { ...feeds[i]!, ...patch };
  await host.saveFeeds(next);
  return next[i]!;
}

export async function addFeed(host: IcsHost, input: NewFeedInput): Promise<CalendarFeed> {
  const feeds = host.feeds();
  const norm = input.url.trim();
  if (feeds.some((f) => f.url.trim() === norm)) throw new Error('You are already subscribed to this calendar.');
  const feed = newFeed(input, feeds);
  await host.saveFeeds([...feeds, feed]);
  return feed;
}

export async function updateFeed(host: IcsHost, id: ID, patch: Partial<Omit<CalendarFeed, 'id'>>): Promise<CalendarFeed | null> {
  const p = { ...patch };
  if (p.refreshMinutes !== undefined) p.refreshMinutes = clampRefresh(p.refreshMinutes);
  if (p.url !== undefined) Object.assign(p, { etag: null, lastModified: null, lastParsedAt: null });
  return patchFeed(host, id, p);
}

export async function removeFeed(host: IcsHost, id: ID, removeItems: boolean): Promise<{ removed: number }> {
  let removed = 0;
  if (removeItems) {
    const rows = (await host.pages()).filter((r) => !r.deleted && r.props?.[P.feed] === id);
    const ts = host.now?.() ?? Date.now();
    const patches = rows.map((r) => ({ type: 'page' as const, id: r.id, spaceId: r.spaceId, patch: { deleted: true, props: { ...r.props, [P.removed]: ts } } }));
    await writeChunked(host, patches);
    removed = rows.length;
  }
  await host.saveFeeds(host.feeds().filter((f) => f.id !== id));
  return { removed };
}

export function rowsOfFeed(records: Iterable<AnyRecord>, feedId: ID): PageRecord[] {
  const out: PageRecord[] = [];
  for (const r of records) if (r.type === 'page' && !r.deleted && r.props?.[P.feed] === feedId) out.push(r);
  return out;
}

// ── fetch + parse ───────────────────────────────────────────────────────────
function httpError(status: number): string {
  if (status === 401 || status === 403) return `The calendar server refused access (${status}). The link may have expired or been reset; copy a fresh one.`;
  if (status === 404 || status === 410) return `Calendar not found (${status}). The link may have been reset; copy a fresh one.`;
  if (status === 429) return 'The calendar server is rate limiting requests (429). Monolith will retry later.';
  if (status >= 500) return `The calendar server had an error (${status}). Monolith will retry later.`;
  return `The calendar server answered ${status}.`;
}

const errText = (e: unknown) => redactUrlsIn(e instanceof Error ? e.message : String(e));

export interface FeedPreview {
  name: string;
  isCanvas: boolean;
  total: number;
  assignments: number;
  events: number;
  todos: number;
  courses: string[];
  suggestedMode: CalendarFeed['mode'];
  upcoming: { title: string; start: number; allDay: boolean; kind: IcsOccurrence['kind']; course: string | null }[];
  display: string;
}

/** Fetch + parse without writing anything (Settings "paste URL" step). */
export async function previewFeed(host: Pick<IcsHost, 'fetchIcs' | 'now'>, url: string): Promise<FeedPreview> {
  const res = await host.fetchIcs({ url });
  if (res.status < 200 || res.status >= 300) throw new Error(httpError(res.status));
  const now = host.now?.() ?? Date.now();
  const cal = parseIcs(res.body, { now, url });
  const count = (k: IcsOccurrence['kind']) => cal.items.filter((i) => i.kind === k).length;
  const assignments = count('assignment'), events = count('event'), todos = count('todo');
  return {
    name: cal.name || feedNameFromUrl(url, cal.isCanvas),
    isCanvas: cal.isCanvas,
    total: cal.items.length,
    assignments, events, todos,
    courses: [...new Set(cal.items.map((i) => i.course).filter((c): c is string => !!c))].sort(),
    suggestedMode: cal.isCanvas || todos > events ? 'tasks' : 'events',
    upcoming: cal.items.filter((i) => i.end >= now || i.start >= now).slice(0, 5).map((i) => ({ title: i.title, start: i.start, allDay: i.allDay, kind: i.kind, course: i.course })),
    display: redactFeedUrl(url),
  };
}

// ── database setup ──────────────────────────────────────────────────────────
interface Schema { db: PageRecord; date: PropertyDef; status?: PropertyDef; todoOpt?: string; doneOpt?: string; course?: PropertyDef; link?: PropertyDef; location?: PropertyDef; state?: PropertyDef; changed: boolean }

function findOrAdd(s: DatabaseSchema, match: (p: PropertyDef) => boolean, make: () => PropertyDef, need: boolean): { prop?: PropertyDef; added: boolean } {
  const found = s.properties.find(match);
  if (found || !need) return { prop: found, added: false };
  const p = make();
  s.properties.push(p);
  return { prop: p, added: true };
}

function prepareSchema(db: PageRecord, items: IcsOccurrence[], mode: CalendarFeed['mode'], needState: boolean): Schema {
  const s: DatabaseSchema = structuredClone(db.database!);
  let changed = false;
  const added: PropertyDef[] = [];
  const add = (r: { prop?: PropertyDef; added: boolean }) => { if (r.added && r.prop) { changed = true; added.push(r.prop); } return r.prop; };
  const date = add(findOrAdd(s, (p) => p.type === 'date' && p.role === 'due', () => ({ id: 'ics-date', name: mode === 'tasks' ? 'Due' : 'Date', type: 'date', role: 'due', includeTime: true }), false))
    ?? add(findOrAdd(s, (p) => p.type === 'date', () => ({ id: 'ics-date', name: mode === 'tasks' ? 'Due' : 'Date', type: 'date', role: 'due', includeTime: true }), true))!;
  const course = add(findOrAdd(s, (p) => (p.type === 'select' || p.type === 'multiSelect') && /^(course|class)$/i.test(p.name), () => ({ id: 'ics-course', name: 'Course', type: 'select', icon: { type: 'lucide', name: 'GraduationCap' }, options: [] }), items.some((i) => i.course)));
  const link = add(findOrAdd(s, (p) => p.type === 'url', () => ({ id: 'ics-link', name: 'Link', type: 'url', icon: { type: 'lucide', name: 'Link2' } }), items.some((i) => i.url)));
  const location = add(findOrAdd(s, (p) => p.type === 'text' && /location|where|room/i.test(p.name), () => ({ id: 'ics-location', name: 'Location', type: 'text', icon: { type: 'lucide', name: 'MapPin' } }), items.some((i) => i.location)));
  const state = add(findOrAdd(s, (p) => p.id === 'ics-state', () => ({ id: 'ics-state', name: 'Feed', type: 'select', icon: { type: 'lucide', name: 'Rss' }, options: [{ id: 'ics-removed', name: 'Removed from feed', color: 'red' }] }), needState));
  // course options (select ids are stable per name)
  if (course) {
    const opts = course.options ?? (course.options = []);
    for (const name of new Set(items.map((i) => i.course).filter((c): c is string => !!c))) {
      if (!opts.some((o) => o.name === name)) { opts.push({ id: `ics-c-${stableHash(name).slice(0, 8)}`, name, color: nextColor(opts.length + 1) }); changed = true; }
    }
  }
  if (date.type === 'date' && !date.includeTime && items.some((i) => !i.allDay)) { date.includeTime = true; changed = true; }
  // new properties show up next to the date in table views that list explicit columns
  const WIDTH: Record<string, number> = { select: 210, url: 220, text: 180, date: 170 };
  for (const v of s.views) {
    if (!v.columns || !added.length) continue;
    const cols = v.columns.filter((c) => !added.some((p) => p.id === c.propertyId));
    const at = cols.findIndex((c) => c.propertyId === date.id);
    cols.splice(at < 0 ? cols.length : at + 1, 0, ...added.map((p) => ({ propertyId: p.id, width: WIDTH[p.type] ?? 180 })));
    v.columns = cols;
    if (v.type === 'board' || v.type === 'calendar') v.cardProperties = [...new Set([...(v.cardProperties ?? []), ...added.filter((p) => p.type === 'select' && p.id !== 'ics-state').map((p) => p.id)])];
  }
  const status = mode === 'tasks' ? getRoleProperty(s, 'status') ?? s.properties.find((p) => p.type === 'status') : undefined;
  const todoOpt = status?.options?.find((o) => /^not started$/i.test(o.name))?.id ?? status?.options?.find((o) => o.group === 'todo')?.id ?? status?.options?.[0]?.id;
  const doneOpt = status?.options?.find((o) => o.group === 'complete' && /done|complete/i.test(o.name))?.id ?? status?.options?.find((o) => o.group === 'complete')?.id;
  return { db: changed ? { ...db, database: s } : db, date, status, todoOpt, doneOpt, course, link, location, state, changed };
}

async function ensureDatabase(host: IcsHost, feed: CalendarFeed, pages: Map<ID, PageRecord>, isCanvas: boolean): Promise<PageRecord> {
  const cur = feed.targetDatabaseId ? pages.get(feed.targetDatabaseId) : undefined;
  if (cur && !cur.deleted && cur.kind === 'database' && cur.database) return cur;
  // deterministic id: two devices auto-creating at once converge on one database
  const id = `icsdb${stableHash(`db|${feed.id}`)}`;
  const existing = pages.get(id);
  if (existing && existing.kind === 'database' && existing.database) {
    if (existing.deleted) await host.write([{ type: 'page', id, spaceId: existing.spaceId, patch: { deleted: false } }]);
    return { ...existing, deleted: false };
  }
  const spaceId = feed.spaceId ?? host.defaultSpaceId();
  if (!spaceId) throw new Error('Create a space first: imported events need somewhere to live.');
  const siblings = [...pages.values()].filter((p) => !p.deleted && p.spaceId === spaceId && p.parentId === null).sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));
  const { database } = buildDatabaseTemplate(feed.mode === 'tasks' ? 'todo' : 'calendar', {
    spaceId, userId: host.userId, title: feed.name, sortKey: keyBetween(siblings[siblings.length - 1]?.sortKey ?? null, null),
  });
  const db: PageRecord = { ...database, id, icon: { type: 'lucide', name: feed.mode === 'tasks' ? (isCanvas ? 'GraduationCap' : 'CalendarCheck') : 'CalendarSync' } };
  await host.write([{ type: 'page', id, spaceId, patch: db as unknown as Record<string, unknown> }]);
  return db;
}

// ── row mapping ─────────────────────────────────────────────────────────────
interface Src { t: string; s: number; e: number | null; a: boolean; l: string; d: string; u: string; c: string | null }
const srcOf = (o: IcsOccurrence, dv: DateValue): Src => ({ t: o.title, s: dv.start, e: dv.end ?? null, a: dv.allDay, l: o.location, d: o.description ? stableHash(o.description) : '', u: o.url, c: o.course });
function readSrc(v: PropertyValue | undefined): Src | null { if (typeof v !== 'string') return null; try { return JSON.parse(v) as Src; } catch { return null; } }

export function descriptionDoc(text: string): unknown | null {
  const paras = text.split(/\n/).map((t) => t.trimEnd());
  if (!paras.some(Boolean)) return null;
  return { type: 'doc', content: paras.map((t) => (t ? { type: 'paragraph', content: [{ type: 'text', text: t }] } : { type: 'paragraph' })) };
}

export const rowIdFor = (feedId: ID, uid: string, rid: string) => `ics${stableHash(`${feedId}|${uid}|${rid}`)}`;
const keyOf = (uid: string, rid: string) => `${uid}\u0000${rid}`;

async function writeChunked(host: IcsHost, patches: PatchInput[]) {
  for (let i = 0; i < patches.length; i += 200) await host.write(patches.slice(i, i + 200));
}

// ── sync ────────────────────────────────────────────────────────────────────
const running = new Map<ID, Promise<SyncResult>>();

export interface SyncOptions {
  /** Ignore refreshMinutes / paused state (manual "Sync now"). */
  force?: boolean;
  /** One-time import: a feed object that is not stored in settings. */
  oneTime?: CalendarFeed;
}

export function syncFeed(host: IcsHost, feedId: ID, opts: SyncOptions = {}): Promise<SyncResult> {
  const key = opts.oneTime ? `once:${opts.oneTime.id}` : feedId;
  const cur = running.get(key);
  if (cur) return cur;
  const p = runSync(host, feedId, opts).finally(() => running.delete(key));
  running.set(key, p);
  return p;
}

export function isSyncing(feedId: ID) { return running.has(feedId); }

async function runSync(host: IcsHost, feedId: ID, opts: SyncOptions): Promise<SyncResult> {
  const now = host.now?.() ?? Date.now();
  const stored = !opts.oneTime;
  const feed = opts.oneTime ?? host.feeds().find((f) => f.id === feedId);
  const result: SyncResult = { feedId, status: 'ok', created: 0, updated: 0, removed: 0, restored: 0, total: 0, databaseId: feed?.targetDatabaseId ?? null };
  if (!feed) return { ...result, status: 'error', error: 'Subscription not found.' };
  if (!opts.force && (!feed.enabled || !isStale(feed, now))) return { ...result, status: 'skipped' };
  const save = (patch: Partial<CalendarFeed>) => (stored ? patchFeed(host, feed.id, patch) : Promise.resolve(null));

  try {
    const pageList = await host.pages();
    const pages = new Map(pageList.map((p) => [p.id, p]));
    const target = feed.targetDatabaseId ? pages.get(feed.targetDatabaseId) : undefined;
    const targetOk = !!target && !target.deleted && target.kind === 'database';
    // Conditional GET only when we parsed recently and the target still exists; a daily full fetch rolls recurrences forward.
    const conditional = stored && targetOk && !!feed.lastParsedAt && now - feed.lastParsedAt < DAY;
    const res = await host.fetchIcs({ url: feed.url, etag: conditional ? feed.etag : null, lastModified: conditional ? feed.lastModified : null });
    if (res.status === 304) {
      await save({ lastSyncAt: now, lastError: null });
      return { ...result, status: 'unchanged', total: feed.lastCount ?? 0 };
    }
    if (res.status < 200 || res.status >= 300) throw new Error(httpError(res.status));
    const cal = parseIcs(res.body, { now, url: feed.url });
    const items = feed.mode === 'tasks' && cal.isCanvas ? cal.items.filter((i) => i.kind !== 'event') : cal.items;
    result.total = items.length;

    let db = await ensureDatabase(host, feed, pages, cal.isCanvas);
    pages.set(db.id, db);
    result.databaseId = db.id;
    if (stored && feed.targetDatabaseId !== db.id) await save({ targetDatabaseId: db.id });

    // index existing rows (including archived ones)
    const index = new Map<string, PageRecord>();
    for (const r of pages.values()) {
      if (r.props?.[P.feed] !== feed.id) continue;
      const uid = r.props[P.uid], rid = r.props[P.rid];
      if (typeof uid === 'string') index.set(keyOf(uid, typeof rid === 'string' ? rid : ''), r);
    }
    const seen = new Set<string>();
    const onRemove = feed.onRemove ?? 'archive';
    // rows that will be marked removed need the "Feed" select
    const willMark = onRemove === 'mark' && [...index.entries()].some(([k, r]) => !r.deleted && !items.some((i) => keyOf(i.uid, i.rid) === k));
    const sc = prepareSchema(db, items, feed.mode, willMark || !!db.database?.properties.some((p) => p.id === 'ics-state'));
    if (sc.changed) {
      await host.write([{ type: 'page', id: db.id, spaceId: db.spaceId, patch: { database: sc.db.database } }]);
      db = sc.db;
    }
    const courseOpt = (name: string | null) => (name && sc.course ? sc.course.options?.find((o) => o.name === name)?.id ?? null : null);
    const courseValue = (name: string | null): PropertyValue => { const id = courseOpt(name); return sc.course?.type === 'multiSelect' ? (id ? [id] : []) : id; };

    const patches: PatchInput[] = [];
    let lastKey = [...pages.values()].filter((p) => p.parentId === db.id && !p.deleted).sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1)).at(-1)?.sortKey ?? null;

    for (const o of items) {
      const k = keyOf(o.uid, o.rid);
      if (seen.has(k)) continue;
      seen.add(k);
      const dv = occurrenceDate(o);
      const src = srcOf(o, dv);
      const detId = rowIdFor(feed.id, o.uid, o.rid);
      const row = index.get(k) ?? pages.get(detId);
      if (!row) {
        lastKey = keyBetween(lastKey, null);
        const props: Record<string, PropertyValue> = {
          [sc.date.id]: dv,
          [P.feed]: feed.id, [P.uid]: o.uid, [P.rid]: o.rid, [P.src]: JSON.stringify(src),
        };
        if (sc.location && o.location) props[sc.location.id] = o.location;
        if (sc.link && o.url) props[sc.link.id] = o.url;
        if (sc.course && o.course) props[sc.course.id] = courseValue(o.course);
        if (sc.status) { const st = o.completed ? sc.doneOpt ?? sc.todoOpt : sc.todoOpt; if (st) props[sc.status.id] = st; }
        const page = newPage({ id: detId, spaceId: db.spaceId, userId: host.userId, parentId: db.id, title: o.title, sortKey: lastKey, props, content: descriptionDoc(o.description) });
        patches.push({ type: 'page', id: page.id, spaceId: page.spaceId, patch: page as unknown as Record<string, unknown> });
        result.created++;
        continue;
      }
      // a row the user deleted themselves stays deleted
      if (row.deleted && !row.props[P.removed]) continue;
      const old = readSrc(row.props[P.src]);
      const props: Record<string, PropertyValue> = { ...row.props };
      const patch: Record<string, unknown> = {};
      let touched = false;
      const changedField = (f: keyof Src) => !old || old[f] !== src[f];
      if (changedField('t')) { patch.title = o.title; touched = true; }
      if (changedField('s') || changedField('e') || changedField('a')) { props[sc.date.id] = dv; touched = true; }
      if (sc.location && changedField('l')) { props[sc.location.id] = o.location || null; touched = true; }
      if (sc.link && changedField('u')) { props[sc.link.id] = o.url || null; touched = true; }
      if (sc.course && changedField('c')) { props[sc.course.id] = courseValue(o.course); touched = true; }
      if (changedField('d')) { patch.content = descriptionDoc(o.description); touched = true; }
      const wasRemoved = !!row.props[P.removed];
      if (wasRemoved) {
        props[P.removed] = null;
        if (sc.state && props[sc.state.id] === 'ics-removed') props[sc.state.id] = null;
        if (row.deleted) { patch.deleted = false; result.restored++; }
        touched = true;
      }
      if (!touched) continue;
      props[P.src] = JSON.stringify(src);
      props[P.feed] = feed.id; props[P.uid] = o.uid; props[P.rid] = o.rid;
      patches.push({ type: 'page', id: row.id, spaceId: row.spaceId, patch: { ...patch, props } });
      if (!(wasRemoved && row.deleted)) result.updated++;
    }

    // removed from the feed
    for (const [k, row] of index) {
      if (seen.has(k) || row.deleted || row.props[P.removed]) continue;
      const old = readSrc(row.props[P.src]);
      const last = old ? (old.e ?? old.s) : null;
      if (last !== null && last < cal.windowStart) continue; // aged out of the window, not removed
      if (onRemove === 'archive') {
        patches.push({ type: 'page', id: row.id, spaceId: row.spaceId, patch: { deleted: true, props: { ...row.props, [P.removed]: now } } });
      } else {
        patches.push({ type: 'page', id: row.id, spaceId: row.spaceId, patch: { props: { ...row.props, [P.removed]: now, ...(sc.state ? { [sc.state.id]: 'ics-removed' } : {}) } } });
      }
      result.removed++;
    }

    await writeChunked(host, patches);
    await save({
      lastSyncAt: now, lastError: null, etag: res.etag, lastModified: res.lastModified, lastParsedAt: now, lastCount: items.length,
      ...(feed.name ? {} : { name: cal.name ?? feedNameFromUrl(feed.url, cal.isCanvas) }),
    });
    return result;
  } catch (e) {
    const msg = e instanceof IcsParseError ? `Couldn't read the calendar: ${e.message}` : errText(e);
    await save({ lastSyncAt: now, lastError: msg }).catch(() => null);
    return { ...result, status: 'error', error: msg };
  }
}

/** Sync every stale, enabled feed (sequentially; feeds are small). */
export async function syncAll(host: IcsHost, opts: { force?: boolean } = {}): Promise<SyncResult[]> {
  const out: SyncResult[] = [];
  for (const f of host.feeds()) {
    if (!f.enabled || (!opts.force && !isStale(f, host.now?.() ?? Date.now()))) continue;
    out.push(await syncFeed(host, f.id, opts));
  }
  return out;
}
