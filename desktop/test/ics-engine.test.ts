// ICS subscription engine against a local HTTP server (synthetic feeds only), through the mock
// bridge's fetch implementation.  Run:  npx tsx --tsconfig desktop/tsconfig.json desktop/test/ics-engine.test.ts
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CalendarFeed, PageRecord, SpaceRecord } from '@monolith/shared';
import { newSpace, isDateValue } from '@monolith/shared';
import { addFeed, isStale, P, removeFeed, rowIdFor, syncFeed, newFeed, type IcsHost, type PatchInput } from '../src/integrations/ics/engine.ts';
import { webFetchIcs } from '../src/lib/icsFetch.web.ts';

let passed = 0, failed = 0;
function ok(name: string, cond: unknown, info?: unknown) {
  if (cond) { passed++; return; }
  failed++;
  console.log(`✗ ${name}`, info !== undefined ? JSON.stringify(info) : '');
}

// ── local feed server ───────────────────────────────────────────────────────
const feeds: Record<string, string> = {};
const log: { path: string; inm: string | null; status: number }[] = [];
const etagOf = (s: string) => `"${s.length}-${[...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36)}"`;
const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const path = (req.url ?? '/').split('?')[0]!;
  const body = feeds[path];
  const inm = (req.headers['if-none-match'] as string | undefined) ?? null;
  let status = 200;
  if (body === undefined) { status = 404; res.writeHead(404).end('not found'); }
  else if (inm && inm === etagOf(body)) { status = 304; res.writeHead(304, { ETag: etagOf(body) }).end(); }
  else res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', ETag: etagOf(body), 'Last-Modified': 'Tue, 01 Dec 2026 00:00:00 GMT' }).end(body);
  log.push({ path, inm, status });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const TOKEN = 'TESTTOKEN0000000000000000000000000000000';

// ── in-memory app (store semantics: next = {...existing, ...patch}) ─────────
function makeHost(now: () => number, shared?: { pages: Map<string, PageRecord>; feeds: { list: CalendarFeed[] } }) {
  const pages = shared?.pages ?? new Map<string, PageRecord>();
  const feedBox = shared?.feeds ?? { list: [] as CalendarFeed[] };
  const space: SpaceRecord = newSpace({ name: 'Personal', storage: 'local', userId: 'u1' });
  const writes: PatchInput[][] = [];
  const host: IcsHost = {
    userId: 'u1',
    async pages() { return [...pages.values()]; },
    async write(items) {
      writes.push(items);
      for (const i of items) {
        const prev = pages.get(i.id);
        pages.set(i.id, { ...(prev ?? {}), ...i.patch, id: i.id, type: 'page', spaceId: i.spaceId, updatedAt: now() } as PageRecord);
      }
    },
    fetchIcs: (r) => webFetchIcs(r),
    feeds: () => feedBox.list,
    async saveFeeds(next) { feedBox.list = next; },
    defaultSpaceId: () => space.id,
    now,
  };
  return { host, pages, feedBox, writes };
}
const live = (pages: Map<string, PageRecord>, dbId: string) => [...pages.values()].filter((p) => p.parentId === dbId && !p.deleted);
const byUid = (pages: Map<string, PageRecord>, uid: string) => [...pages.values()].find((p) => p.props?.[P.uid] === uid);

// ── fixtures ────────────────────────────────────────────────────────────────
const NOW = Date.UTC(2026, 11, 2, 12);
let clock = NOW;
const now = () => clock;
const vcal = (...ev: string[][]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Instructure//Canvas LMS//EN', 'X-WR-CALNAME:John Doe (Canvas)', ...ev.flat(), 'END:VCALENDAR'].join('\r\n');
const assignment = (id: string, title: string, due: string, extra: string[] = []) => ['BEGIN:VEVENT', `UID:event-assignment-${id}`, `SUMMARY:${title}`, `DTSTART:${due}`, `DTEND:${due}`, `URL:https://canvas.example.edu/courses/7/assignments/${id}`, ...extra, 'END:VEVENT'];
const calEvent = (id: string, title: string, start: string) => ['BEGIN:VEVENT', `UID:event-calendar-event-${id}`, `SUMMARY:${title}`, `DTSTART:${start}`, 'DURATION:PT1H', 'END:VEVENT'];
const canvasPath = `/feeds/calendars/user_${TOKEN}.ics`;
feeds[canvasPath] = vcal(
  assignment('1', 'Essay 2 [ENC1102-26Spring 0004]', '20261210T045900Z', ['DESCRIPTION:Write 1200 words\\nCite three sources']),
  assignment('2', 'Lab 5 [COP3502C-26Spring 0001]', '20261212T045900Z'),
  calEvent('9', 'Review session [COP3502C-26Spring 0001]', '20261208T220000Z'),
);

// ── 1. tasks mode import ────────────────────────────────────────────────────
const A = makeHost(now);
const feed = await addFeed(A.host, { url: `${base}${canvasPath}`, mode: 'tasks', name: 'Canvas' });
let r = await syncFeed(A.host, feed.id, { force: true });
ok('import ok', r.status === 'ok' && r.created === 2 && r.total === 2, r);
const dbId = r.databaseId!;
const db = A.pages.get(dbId)!;
ok('todo database auto-created', db.kind === 'database' && db.template === 'todo' && db.title === 'Canvas' && A.feedBox.list[0]!.targetDatabaseId === dbId);
ok('no template starter rows', live(A.pages, dbId).length === 2);
ok('canvas class events skipped in tasks mode', !byUid(A.pages, 'event-calendar-event-9'));
const essay = byUid(A.pages, 'event-assignment-1')!;
const course = db.database!.properties.find((p) => p.name === 'Course')!;
const link = db.database!.properties.find((p) => p.type === 'url')!;
ok('title cleaned', essay.title === 'Essay 2');
ok('status Not started', essay.props.status === 's-todo');
ok('due role date', isDateValue(essay.props.due) && (essay.props.due as { start: number }).start === Date.UTC(2026, 11, 10, 4, 59));
ok('course select', course?.type === 'select' && course.options!.some((o) => o.name === 'ENC1102-26Spring 0004' && o.id === essay.props[course.id]));
ok('link property', essay.props[link.id] === 'https://canvas.example.edu/courses/7/assignments/1');
ok('description in body', JSON.stringify(essay.content).includes('Cite three sources'));
ok('deterministic row id', essay.id === rowIdFor(feed.id, 'event-assignment-1', ''));
ok('feed saved etag + time', !!A.feedBox.list[0]!.etag && A.feedBox.list[0]!.lastSyncAt === NOW && A.feedBox.list[0]!.lastError === null);

// ── 2. resync idempotence + 304 ─────────────────────────────────────────────
const before = log.length;
r = await syncFeed(A.host, feed.id, { force: true });
ok('second sync uses conditional GET → 304 unchanged', r.status === 'unchanged' && log[before]?.status === 304 && !!log[before]?.inm, { r, l: log[before] });
clock += 25 * 3_600_000; // > 1 day: full fetch again (no conditional headers)
const writesBefore = A.writes.length;
r = await syncFeed(A.host, feed.id, { force: true });
ok('full re-parse is idempotent', r.status === 'ok' && r.created === 0 && r.updated === 0 && r.removed === 0 && live(A.pages, dbId).length === 2, r);
ok('nothing written when unchanged', A.writes.length === writesBefore);

// ── 3. user progress survives feed changes ──────────────────────────────────
await A.host.write([{ type: 'page', id: essay.id, spaceId: essay.spaceId, patch: { props: { ...A.pages.get(essay.id)!.props, status: 's-untested', priority: 'p-high' } } }]);
feeds[canvasPath] = vcal(
  assignment('1', 'Essay 2 [ENC1102-26Spring 0004]', '20261214T045900Z', ['DESCRIPTION:Write 1200 words\\nCite three sources']), // due moved
  assignment('3', 'Quiz 4 [COP3502C-26Spring 0001]', '20261216T150000Z'), // new; Lab 5 removed
);
clock += 31 * 60_000;
r = await syncFeed(A.host, feed.id, { force: true });
const essay2 = A.pages.get(essay.id)!;
ok('changed due date updated', (essay2.props.due as { start: number }).start === Date.UTC(2026, 11, 14, 4, 59), essay2.props.due);
ok('status untouched on update', essay2.props.status === 's-untested');
ok('user fields untouched', essay2.props.priority === 'p-high');
ok('counts', r.created === 1 && r.updated === 1 && r.removed === 1, r);
const lab = byUid(A.pages, 'event-assignment-2')!;
ok('removed event archived (soft delete + marker)', lab.deleted === true && typeof lab.props[P.removed] === 'number');
ok('new assignment Not started', byUid(A.pages, 'event-assignment-3')?.props.status === 's-todo');

// ── 4. comes back → restored, status still kept ─────────────────────────────
feeds[canvasPath] = vcal(
  assignment('1', 'Essay 2 [ENC1102-26Spring 0004]', '20261214T045900Z', ['DESCRIPTION:Write 1200 words\\nCite three sources']),
  assignment('2', 'Lab 5 [COP3502C-26Spring 0001]', '20261212T045900Z'),
  assignment('3', 'Quiz 4 [COP3502C-26Spring 0001]', '20261216T150000Z'),
);
r = await syncFeed(A.host, feed.id, { force: true });
ok('archived row restored', r.restored === 1 && byUid(A.pages, 'event-assignment-2')!.deleted === false && !byUid(A.pages, 'event-assignment-2')!.props[P.removed], r);
ok('still no duplicates', live(A.pages, dbId).length === 3);
// a row the user deleted on purpose stays deleted
const quiz = byUid(A.pages, 'event-assignment-3')!;
await A.host.write([{ type: 'page', id: quiz.id, spaceId: quiz.spaceId, patch: { deleted: true } }]);
r = await syncFeed(A.host, feed.id, { force: true });
ok('user-deleted row not resurrected or duplicated', A.pages.get(quiz.id)!.deleted === true && r.created === 0 && live(A.pages, dbId).length === 2, r);

// ── 5. cross-device coordination ────────────────────────────────────────────
ok('fresh lastSyncAt → not stale', !isStale(A.feedBox.list[0]!, clock + 60_000));
r = await syncFeed(A.host, feed.id); // scheduler call, not forced
ok('non-forced sync skipped while fresh', r.status === 'skipped');
ok('stale after refreshMinutes', isStale(A.feedBox.list[0]!, clock + 31 * 60_000));
// two devices importing the same subscription at once write the same record ids
const B = makeHost(now);
B.feedBox.list = [{ ...A.feedBox.list[0]!, targetDatabaseId: null, lastParsedAt: null, etag: null }];
const C = makeHost(now);
C.feedBox.list = [{ ...A.feedBox.list[0]!, targetDatabaseId: null, lastParsedAt: null, etag: null }];
// (sequential: the engine already de-dupes concurrent runs of one feed inside a single process)
const rb = await syncFeed(B.host, feed.id, { force: true });
const rc2 = await syncFeed(C.host, feed.id, { force: true });
const idsB = [...B.pages.keys()].sort(), idsC = [...C.pages.keys()].sort();
ok('two devices converge on identical database + row ids', !!rb && rb.status === 'ok' && rc2.status === 'ok' && JSON.stringify(idsB) === JSON.stringify(idsC) && rb.databaseId === rc2.databaseId, { idsB, idsC });

// ── 6. events mode: recurrence + exceptions, mark-on-remove ─────────────────
const evPath = '/cal/team.ics';
const team = (withLunch: boolean) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example Corp//Cal//EN', 'X-WR-CALNAME:Team',
  'BEGIN:VEVENT', 'UID:standup@example.com', 'SUMMARY:Standup', 'LOCATION:Room 4', 'DTSTART;TZID=America/New_York:20261207T090000', 'DTEND;TZID=America/New_York:20261207T091500',
  'RRULE:FREQ=DAILY;COUNT=5', 'EXDATE;TZID=America/New_York:20261209T090000', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:standup@example.com', 'RECURRENCE-ID;TZID=America/New_York:20261210T090000', 'SUMMARY:Standup (late)', 'DTSTART;TZID=America/New_York:20261210T110000', 'DTEND;TZID=America/New_York:20261210T111500', 'END:VEVENT',
  ...(withLunch ? ['BEGIN:VEVENT', 'UID:lunch@example.com', 'SUMMARY:Team lunch', 'DTSTART;VALUE=DATE:20261218', 'END:VEVENT'] : []),
  'END:VCALENDAR'].join('\r\n');
feeds[evPath] = team(true);
const E = makeHost(now);
const ef = await addFeed(E.host, { url: base + evPath, onRemove: 'mark' });
r = await syncFeed(E.host, ef.id, { force: true });
const edb = E.pages.get(r.databaseId!)!;
ok('calendar database auto-created', edb.template === 'calendar' && r.created === 5, r);
const inst = live(E.pages, edb.id).filter((p) => p.props[P.uid] === 'standup@example.com');
ok('one row per instance (count 5 − exdate)', inst.length === 4 && new Set(inst.map((p) => p.props[P.rid])).size === 4);
ok('override applied', inst.some((p) => p.title === 'Standup (late)' && (p.props.date as { start: number }).start === Date.UTC(2026, 11, 10, 16)));
ok('location mapped', inst.every((p) => p.props.location === 'Room 4' || p.title === 'Standup (late)'));
r = await syncFeed(E.host, ef.id, { force: true });
ok('events resync: 304, no duplicates', r.status === 'unchanged' && live(E.pages, edb.id).length === 5);
feeds[evPath] = team(false);
clock += 2 * 86_400_000;
r = await syncFeed(E.host, ef.id, { force: true });
const lunch = byUid(E.pages, 'lunch@example.com')!;
const stateProp = E.pages.get(edb.id)!.database!.properties.find((p) => p.id === 'ics-state');
ok('mark mode keeps the row with "Removed from feed"', r.removed === 1 && !lunch.deleted && lunch.props['ics-state'] === 'ics-removed' && stateProp?.options?.[0]?.name === 'Removed from feed', r);

// ── 7. errors: 404 + parse, never crash, never leak the URL ─────────────────
const bad = await addFeed(A.host, { url: `${base}/feeds/calendars/user_${TOKEN}x.ics` });
r = await syncFeed(A.host, bad.id, { force: true });
const stored = A.feedBox.list.find((f) => f.id === bad.id)!;
ok('404 → error status with friendly message', r.status === 'error' && /not found \(404\)/i.test(r.error ?? '') && stored.lastError === r.error, r);
ok('error never contains the token', !(r.error ?? '').includes(TOKEN));
feeds['/html'] = '<!doctype html><html><body>Log in</body></html>';
const html = await addFeed(A.host, { url: `${base}/html` });
r = await syncFeed(A.host, html.id, { force: true });
ok('html page → readable parse error', r.status === 'error' && /web page/.test(r.error ?? ''), r);
const down = await addFeed(A.host, { url: 'http://127.0.0.1:1/x.ics' });
r = await syncFeed(A.host, down.id, { force: true });
ok('connection refused → error, no throw', r.status === 'error' && !!r.error);
let dup = '';
try { await addFeed(A.host, { url: `${base}/html` }); } catch (e) { dup = (e as Error).message; }
ok('duplicate subscription refused', /already subscribed/.test(dup));

// ── 8. one-time import (no subscription stored) ─────────────────────────────
const O = makeHost(now);
const once = newFeed({ url: base + evPath, mode: 'events', name: 'Team (once)' });
r = await syncFeed(O.host, once.id, { force: true, oneTime: once });
ok('one-time import writes rows, stores no feed', r.status === 'ok' && r.created === 4 && O.feedBox.list.length === 0, r);

// ── 9. unsubscribe + remove items ───────────────────────────────────────────
const res = await removeFeed(A.host, feed.id, true);
ok('remove with items archives rows', res.removed === 2 && live(A.pages, dbId).length === 0 && !A.feedBox.list.some((f) => f.id === feed.id), res);

server.close();
console.log(`ics engine: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
