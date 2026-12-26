// Two-way Google Calendar sync.
//  Import: events.list with per-calendar syncToken → rows in the target calendar database.
//  Export: rows with a `due`-role date (any database, when enabled) + target DB rows → events.
//  Mapping lives in hidden row props (`sys.gcal.*`, not schema properties, so views never show them).
//  Loops are prevented by comparing the stored etag (import) and a title/date signature (export).
import { create } from 'zustand';
import type { DatabaseSchema, DateValue, ID, PageRecord, PropertyDef, PropertyValue } from '@monolith/shared';
import { buildDatabaseTemplate, getRoleProperty, isDateValue, keyBetween, newPage, SYSTEM_PROP_PREFIX } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { FEATURE_DISABLED_HINT, featureAllowedIn, workspaceOfScope } from '@/lib/features';
import { activeWorkspace, onWorkspaceChange } from '@/lib/workspaceScope';
import { mutateMany, selectChildren, selectSettings, updateSettings, useStore, type PatchInput } from '@/store';
import { AuthError, isConnected, K, resetAccess } from './auth';
import { deleteEvent, GoneError, insertEvent, listCalendars, listEvents, patchEvent, type GCalendar, type GEvent } from './api';

export const P = {
  id: `${SYSTEM_PROP_PREFIX}gcal.id`,
  cal: `${SYSTEM_PROP_PREFIX}gcal.cal`,
  etag: `${SYSTEM_PROP_PREFIX}gcal.etag`,
  sig: `${SYSTEM_PROP_PREFIX}gcal.sig`,
} as const;

export interface PersistedState {
  email: string | null;
  lastSync: number | null;
  lastError: string | null;
  imported: number;
  pushed: number;
  removed: number;
  syncTokens: Record<string, string>;
  pushTasks: boolean;
  pushCalendarId: string;
  calendars: GCalendar[];
}
export interface GoogleState extends PersistedState { loaded: boolean; connected: boolean; syncing: boolean }

const initial: PersistedState = { email: null, lastSync: null, lastError: null, imported: 0, pushed: 0, removed: 0, syncTokens: {}, pushTasks: true, pushCalendarId: 'primary', calendars: [] };
export const useGoogle = create<GoogleState>(() => ({ ...initial, loaded: false, connected: false, syncing: false }));

const persist = () => {
  const { loaded: _l, connected: _c, syncing: _s, ...rest } = useGoogle.getState();
  return bridge.kv.set(K.state, rest);
};
export async function setGoogleState(patch: Partial<PersistedState>) { useGoogle.setState(patch); await persist(); }

export async function loadGoogleState() {
  const saved = await bridge.kv.get<Partial<PersistedState>>(K.state).catch(() => null);
  const connected = bridge.kind !== 'mock' ? await isConnected().catch(() => false) : false;
  useGoogle.setState({ ...initial, ...(saved ?? {}), loaded: true, connected });
}

// ── date mapping ────────────────────────────────────────────────────────────
const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const parseYmd = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y!, (m ?? 1) - 1, d ?? 1).getTime(); };
const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function eventToDate(ev: GEvent): DateValue | null {
  if (ev.start?.date) {
    const start = parseYmd(ev.start.date);
    const endEx = ev.end?.date ? parseYmd(ev.end.date) : start + DAY;
    const end = endEx - DAY;
    return { start, end: end > start ? end : null, allDay: true };
  }
  if (ev.start?.dateTime) {
    const start = Date.parse(ev.start.dateTime);
    const end = ev.end?.dateTime ? Date.parse(ev.end.dateTime) : null;
    return { start, end: end && end !== start ? end : null, allDay: false };
  }
  return null;
}

export function dateToEvent(d: DateValue): Pick<GEvent, 'start' | 'end'> {
  if (d.allDay) {
    const endInclusive = d.end && d.end > d.start ? d.end : d.start;
    return { start: { date: ymd(d.start) }, end: { date: ymd(endInclusive + DAY) } };
  }
  const end = d.end && d.end > d.start ? d.end : d.start + 3_600_000;
  return { start: { dateTime: new Date(d.start).toISOString(), timeZone: tz() }, end: { dateTime: new Date(end).toISOString(), timeZone: tz() } };
}

export const sigOf = (title: string, d: DateValue | null) => `${title}|${d?.start ?? ''}|${d?.end ?? ''}|${d?.allDay ? 1 : 0}`;

// ── helpers ─────────────────────────────────────────────────────────────────
const st = () => useStore.getState();
const latest = (id: ID) => st().records.get(id) as PageRecord | undefined;
const dateProp = (s: DatabaseSchema | null | undefined): PropertyDef | undefined => getRoleProperty(s, 'due') ?? s?.properties.find((p) => p.type === 'date');

const EMPTY_GOOGLE = { calendarDatabaseId: null, calendarIds: ['primary'] };
/** This workspace's Google Calendar setup (Personal uses `settings.google`). */
export function settingsGoogle(): { calendarDatabaseId: ID | null; calendarIds: string[] } {
  const s = selectSettings(st()), ws = activeWorkspace();
  return (ws ? s?.workspaceGoogle?.[ws] : s?.google) ?? EMPTY_GOOGLE;
}
export function updateSettingsGoogle(patch: Partial<{ calendarDatabaseId: ID | null; calendarIds: string[] }>) {
  const next = { ...settingsGoogle(), ...patch }, ws = activeWorkspace();
  return ws ? updateSettings({ workspaceGoogle: { ...(selectSettings(st())?.workspaceGoogle ?? {}), [ws]: next } }) : updateSettings({ google: next });
}

export function targetDatabase(): PageRecord | undefined {
  const id = settingsGoogle().calendarDatabaseId;
  const r = id ? latest(id) : undefined;
  return r && !r.deleted && r.kind === 'database' ? r : undefined;
}

/** Create the sync target from the calendar template (without starter rows). */
export async function createTargetDatabase(spaceId: string): Promise<PageRecord> {
  const uid = st().session?.user.id ?? 'local';
  const sibs = selectChildren(st(), spaceId, null);
  const { database } = buildDatabaseTemplate('calendar', { spaceId, userId: uid, title: 'Google Calendar', sortKey: keyBetween(sibs[sibs.length - 1]?.sortKey ?? null, null) });
  database.icon = { type: 'lucide', name: 'CalendarSync' };
  await mutateMany([{ type: 'page', id: database.id, spaceId, patch: database }]);
  await updateSettingsGoogle({ calendarDatabaseId: database.id });
  return database;
}

function rowPatch(row: PageRecord, props: Record<string, PropertyValue>, extra: Partial<PageRecord> = {}): PatchInput {
  const cur = latest(row.id) ?? row;
  return { type: 'page', id: row.id, spaceId: row.spaceId, patch: { ...extra, props: { ...cur.props, ...props } } };
}

// ── import ──────────────────────────────────────────────────────────────────
async function importCalendar(calId: string, target: PageRecord, counters: { imported: number; removed: number }) {
  const tokens = { ...useGoogle.getState().syncTokens };
  let res: Awaited<ReturnType<typeof listEvents>>;
  try { res = await listEvents(calId, tokens[calId] ?? null); }
  catch (e) {
    if (!(e instanceof GoneError)) throw e;
    delete tokens[calId];
    res = await listEvents(calId, null);
  }
  const index = new Map<string, PageRecord>();
  const byMonolith = new Map<string, PageRecord>();
  for (const r of st().records.values()) {
    if (r.type !== 'page' || r.deleted || !r.parentId) continue;
    const id = r.props?.[P.id];
    if (typeof id === 'string') index.set(`${r.props[P.cal]}:${id}`, r);
    byMonolith.set(r.id, r);
  }
  const schema = target.database!;
  const dp = dateProp(schema);
  const locProp = schema.properties.find((p) => p.type === 'text' && /location/i.test(p.name));
  if (!dp) throw new Error('The target database has no date property.');
  const patches: PatchInput[] = [];
  let lastKey = selectChildren(st(), target.spaceId, target.id).at(-1)?.sortKey ?? null;

  for (const ev of res.events) {
    const mid = ev.extendedProperties?.private?.monolithId;
    const row = index.get(`${calId}:${ev.id}`) ?? (mid ? byMonolith.get(mid) : undefined);
    if (ev.status === 'cancelled') {
      if (!row) continue;
      if (row.parentId === target.id && !mid) patches.push({ type: 'page', id: row.id, spaceId: row.spaceId, patch: { deleted: true } });
      else patches.push(rowPatch(row, { [P.id]: null, [P.cal]: null, [P.etag]: null, [P.sig]: null }));
      counters.removed++;
      continue;
    }
    if (row && row.props[P.etag] === ev.etag) continue;
    const date = eventToDate(ev);
    if (!date) continue;
    const title = ev.summary ?? '';
    const map = { [P.id]: ev.id, [P.cal]: calId, [P.etag]: ev.etag ?? null, [P.sig]: sigOf(title, date) };
    if (row) {
      const rowDb = row.parentId ? latest(row.parentId) : undefined;
      const rdp = dateProp(rowDb?.database) ?? dp;
      patches.push(rowPatch(row, { [rdp.id]: date, ...(locProp && row.parentId === target.id && ev.location ? { [locProp.id]: ev.location } : {}), ...map }, { title }));
    } else {
      lastKey = keyBetween(lastKey, null);
      const page = newPage({
        spaceId: target.spaceId, userId: st().session?.user.id ?? 'local', parentId: target.id, title, sortKey: lastKey,
        props: { [dp.id]: date, ...(locProp && ev.location ? { [locProp.id]: ev.location } : {}), ...map },
        content: ev.description ? { type: 'doc', content: ev.description.split(/\n+/).filter(Boolean).map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t.replace(/<[^>]+>/g, '') }] })) } : null,
      });
      patches.push({ type: 'page', id: page.id, spaceId: page.spaceId, patch: page });
    }
    counters.imported++;
  }
  if (patches.length) await mutateMany(patches);
  if (res.nextSyncToken) tokens[calId] = res.nextSyncToken;
  useGoogle.setState({ syncTokens: tokens });
}

// ── export ──────────────────────────────────────────────────────────────────
async function exportRows(target: PageRecord | undefined, counters: { pushed: number; removed: number }) {
  const { pushTasks, pushCalendarId } = useGoogle.getState();
  const writable = new Set(useGoogle.getState().calendars.filter((c) => c.accessRole === 'owner' || c.accessRole === 'writer').map((c) => c.id));
  const horizon = Date.now() - 30 * DAY;
  const dbs = [...st().records.values()].filter((r): r is PageRecord => r.type === 'page' && !r.deleted && r.kind === 'database' && !!r.database);
  for (const db of dbs) {
    if (!featureAllowedIn('calendarFeeds', db.spaceId)) continue; // workspace admin turned calendar sync off there
    if (workspaceOfScope(db.spaceId) !== activeWorkspace()) continue; // another workspace's calendar account handles it
    const isTarget = db.id === target?.id;
    if (!isTarget && !pushTasks) continue;
    const dp = isTarget ? dateProp(db.database) : getRoleProperty(db.database, 'due');
    if (!dp || dp.type !== 'date') continue;
    const rows = [...st().records.values()].filter((r): r is PageRecord => r.type === 'page' && !r.deleted && r.parentId === db.id);
    for (const row of rows) {
      const date = row.props[dp.id];
      const id = row.props[P.id];
      const cal = (row.props[P.cal] as string | undefined) ?? pushCalendarId;
      if (!isDateValue(date)) {
        if (typeof id === 'string') {
          if (writable.has(cal) || cal === 'primary') await deleteEvent(cal, id);
          await mutateMany([rowPatch(row, { [P.id]: null, [P.cal]: null, [P.etag]: null, [P.sig]: null })]);
          counters.removed++;
        }
        continue;
      }
      const sig = sigOf(row.title, date);
      if (sig === row.props[P.sig]) continue;
      if (typeof id !== 'string' && date.start < horizon) continue;
      const body: Partial<GEvent> = { summary: row.title || 'Untitled', ...dateToEvent(date), extendedProperties: { private: { monolithId: row.id } } };
      try {
        let ev: GEvent;
        if (typeof id === 'string') {
          if (writable.size && !writable.has(cal) && cal !== 'primary') { await mutateMany([rowPatch(row, { [P.sig]: sig })]); continue; }
          try { ev = await patchEvent(cal, id, body); }
          catch { ev = await insertEvent(cal, { ...body, description: `From Monolith · ${db.title || 'Untitled'}` }); }
        } else {
          ev = await insertEvent(pushCalendarId, { ...body, description: `From Monolith · ${db.title || 'Untitled'}` });
        }
        await mutateMany([rowPatch(row, { [P.id]: ev.id, [P.cal]: typeof id === 'string' ? cal : pushCalendarId, [P.etag]: ev.etag ?? null, [P.sig]: sig })]);
        counters.pushed++;
      } catch (e) {
        // remember the signature so a permanently failing row doesn't retry every minute
        await mutateMany([rowPatch(row, { [P.sig]: sig })]);
        console.warn('[google] push failed', row.id, e);
      }
    }
  }
  // tombstoned rows → delete their events
  const all = await bridge.db.query({ type: 'page', includeDeleted: true });
  for (const r of all) {
    if (r.type !== 'page' || !r.deleted) continue;
    const id = r.props?.[P.id];
    if (typeof id !== 'string') continue;
    const cal = (r.props[P.cal] as string | undefined) ?? pushCalendarId;
    await deleteEvent(cal, id).catch((e) => console.warn('[google] delete failed', e));
    await mutateMany([{ type: 'page', id: r.id, spaceId: r.spaceId, patch: { props: { ...r.props, [P.id]: null, [P.etag]: null, [P.sig]: null } } }]);
    counters.removed++;
  }
}

// ── engine ──────────────────────────────────────────────────────────────────
export async function refreshCalendars() {
  const calendars = await listCalendars();
  const primary = calendars.find((c) => c.primary);
  await setGoogleState({ calendars, email: primary?.id ?? useGoogle.getState().email });
  return calendars;
}

let running: Promise<void> | null = null;
export function runSync(): Promise<void> {
  if (bridge.kind === 'mock') return Promise.resolve();
  return (running ??= (async () => {
    const g = useGoogle.getState();
    if (!g.connected || !selectSettings(st())) return;
    useGoogle.setState({ syncing: true });
    const counters = { imported: 0, pushed: 0, removed: 0 };
    try {
      if (!g.calendars.length) await refreshCalendars();
      const target = targetDatabase();
      if (target && !featureAllowedIn('calendarFeeds', target.spaceId)) throw new Error(`Calendar sync: ${FEATURE_DISABLED_HINT.toLowerCase()} in this database's workspace`);
      if (target) for (const cal of settingsGoogle().calendarIds) await importCalendar(cal, target, counters);
      await exportRows(target, counters);
      await setGoogleState({ lastSync: Date.now(), lastError: null, imported: g.imported + counters.imported, pushed: g.pushed + counters.pushed, removed: g.removed + counters.removed });
    } catch (e) {
      if (e instanceof AuthError && e.revoked) useGoogle.setState({ connected: false });
      await setGoogleState({ lastError: e instanceof Error ? e.message : String(e) });
    } finally {
      useGoogle.setState({ syncing: false });
      running = null;
    }
  })());
}

let started = false;
let changeTimer: ReturnType<typeof setTimeout> | null = null;
/** Called by the shell after login. Polls every 60 s, on focus, and shortly after local edits. */
export async function startGoogleSync(): Promise<void> {
  if (bridge.kind === 'mock') return;
  if (started) { await loadGoogleState(); return; }
  started = true;
  await loadGoogleState();
  setInterval(() => { void runSync(); }, 60_000);
  window.addEventListener('focus', () => {
    const last = useGoogle.getState().lastSync ?? 0;
    if (Date.now() - last > 15_000) void runSync();
  });
  bridge.db.onChange((e) => {
    if (e.source !== 'local' && e.source !== 'mcp') return;
    if (!e.records.some((r) => r.type === 'page')) return;
    if (changeTimer) clearTimeout(changeTimer);
    changeTimer = setTimeout(() => { void runSync(); }, 5_000);
  });
  // A different workspace means a different Google account and setup.
  onWorkspaceChange(() => {
    void (async () => {
      await running?.catch(() => {});
      resetAccess();
      await loadGoogleState();
      void runSync();
    })();
  });
  void runSync();
}
