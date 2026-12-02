// ICS parser tests (synthetic fixtures only; no real feed URLs).  Run:  npx tsx packages/shared/test/ics.test.ts
import {
  parseIcs, parseIcsTree, unfoldLines, parseContentLine, unescapeText, parseRRule, parseDuration, redactFeedUrl, redactUrlsIn,
  normalizeFeedUrl, splitCourse, occurrenceDate, stableHash, looksLikeCanvas, IcsParseError, type IcsOccurrence,
} from '../src/ics.ts';

let passed = 0, failed = 0;
function ok(name: string, cond: unknown, info?: unknown) {
  if (cond) { passed++; return; }
  failed++;
  console.log(`✗ ${name}`, info !== undefined ? JSON.stringify(info) : '');
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const NOW = Date.UTC(2026, 11, 2, 12); // 2026-12-02
const ics = (...lines: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR'].join('\r\n');
const iso = (t: number) => new Date(t).toISOString().replace('.000', '');
const local = (y: number, m: number, d: number) => new Date(y, m - 1, d).getTime();

// ── low level ──
ok('unfold joins continuation lines', eq(unfoldLines('A:abc\r\n def\r\n\tghi\nB:x'), ['A:abcdefghi', 'B:x']));
{
  const p = parseContentLine('LOCATION;ALTREP="http://x.example/a:b";LANGUAGE=en:Room 4: east');
  ok('quoted param with colon', p?.params.ALTREP === 'http://x.example/a:b' && p?.params.LANGUAGE === 'en' && p?.value === 'Room 4: east', p);
  const q = parseContentLine('ATTENDEE;CN="Doe, John";ROLE=REQ-PARTICIPANT:mailto:john@example.com');
  ok('quoted param with comma', q?.params.CN === 'Doe, John' && q?.value === 'mailto:john@example.com', q);
}
ok('unescape', unescapeText('a\\, b\\; c\\nd\\\\e\\Nf') === 'a, b; c\nd\\e\nf');
ok('duration PT1H30M', eq(parseDuration('PT1H30M'), { days: 0, ms: 5_400_000 }));
ok('duration P2W', eq(parseDuration('P2W'), { days: 14, ms: 0 }));
ok('duration -PT15M', parseDuration('-PT15M')?.ms === -900_000);
ok('duration invalid', parseDuration('P') === null && parseDuration('1H') === null);
ok('tree nesting', parseIcsTree(ics('BEGIN:VEVENT', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'END:VALARM', 'END:VEVENT')).children[0]!.children[0]!.children[0]!.type === 'VALARM');
ok('rrule parse', (() => { const r = parseRRule('FREQ=MONTHLY;INTERVAL=2;BYDAY=2TU,-1FR;COUNT=4')!; return r.freq === 'MONTHLY' && r.interval === 2 && eq(r.byday, [{ n: 2, wd: 2 }, { n: -1, wd: 5 }]) && r.count === 4; })());
ok('rrule rejects unsupported freq', parseRRule('FREQ=HOURLY') === null);

// ── errors ──
{
  let msg = '';
  try { parseIcs('<!doctype html><html><body>Login</body></html>'); } catch (e) { msg = e instanceof IcsParseError ? e.message : 'wrong type'; }
  ok('html page is a friendly error', /web page/.test(msg), msg);
  let msg2 = '';
  try { parseIcs('hello'); } catch (e) { msg2 = (e as Error).message; }
  ok('garbage is an error', /VCALENDAR/.test(msg2), msg2);
}

// ── Canvas-style feed ──
const CANVAS_URL = 'https://canvas.example.edu/feeds/calendars/user_TESTTOKEN0000000000000000000000000000.ics';
const canvas = ics(
  'PRODID:-//Instructure//Canvas LMS//EN',
  'X-WR-CALNAME:John Doe Calendar (Canvas)',
  'BEGIN:VEVENT',
  'UID:event-assignment-1001',
  'SUMMARY:Essay 2: Rhetorical Analysis [ENC1102-26Spring 0004]',
  'DTSTART:20261210T045900Z',
  'DTEND:20261210T045900Z',
  'URL;VALUE=URI:https://canvas.example.edu/courses/77/assignments/1001',
  'DESCRIPTION:Write 1200 words\\, cite 3 sources.\\nSubmit as PDF\\; no late work.',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:event-assignment-1002',
  'SUMMARY:Lab 5 [COP3502C-26Spring 0001]',
  'DTSTART;VALUE=DATE:20261212',
  'DTEND;VALUE=DATE:20261213',
  'URL:https://canvas.example.edu/calendar?include_contexts=course_88&month=12#assignment_1002',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:event-calendar-event-501',
  'SUMMARY:Midterm review session [COP3502C-26Spring 0001]',
  'DTSTART:20261208T220000Z',
  'DTEND:20261208T233000Z',
  'LOCATION:HEC 101',
  'URL:https://canvas.example.edu/calendar?include_contexts=course_88#calendar_event_501',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:event-assignment-old',
  'SUMMARY:Ancient quiz [HIS1000]',
  'DTSTART:20250101T120000Z',
  'END:VEVENT',
);
{
  const c = parseIcs(canvas, { now: NOW, url: CANVAS_URL });
  ok('canvas detected', c.isCanvas);
  ok('calname', c.name === 'John Doe Calendar (Canvas)');
  ok('old event outside window dropped', c.items.length === 3 && c.components === 4, c.items.map((i) => i.uid));
  const a = c.items.find((i) => i.uid === 'event-assignment-1001')!;
  ok('assignment kind', a.kind === 'assignment');
  ok('course extracted', a.course === 'ENC1102-26Spring 0004' && a.title === 'Essay 2: Rhetorical Analysis', a);
  ok('description unescaped', a.description === 'Write 1200 words, cite 3 sources.\nSubmit as PDF; no late work.', a.description);
  ok('assignment url', a.url === 'https://canvas.example.edu/courses/77/assignments/1001');
  ok('utc start', iso(a.start) === '2026-12-10T04:59:00Z');
  ok('instant event date has no end', occurrenceDate(a).end === null && !occurrenceDate(a).allDay);
  const lab = c.items.find((i) => i.uid === 'event-assignment-1002')!;
  ok('all-day assignment', lab.allDay && lab.start === local(2026, 12, 12) && lab.kind === 'assignment', lab);
  ok('all-day single day → end null', occurrenceDate(lab).end === null);
  const ev = c.items.find((i) => i.uid === 'event-calendar-event-501')!;
  ok('calendar event kind', ev.kind === 'event' && ev.location === 'HEC 101' && ev.course === 'COP3502C-26Spring 0001');
  ok('event end', ev.end - ev.start === 90 * 60_000);
  ok('sorted by start', c.items[0]!.uid === 'event-calendar-event-501');
  // without a Canvas url or prodid, titles are left alone
  const plain = parseIcs(canvas.replace('PRODID:-//Instructure//Canvas LMS//EN', 'PRODID:-//Example//EN'), { now: NOW });
  ok('non-canvas keeps brackets', plain.items.find((i) => i.uid === 'event-assignment-1001')!.title.endsWith('[ENC1102-26Spring 0004]') && plain.items.every((i) => i.kind === 'event'));
  ok('canvas detected by url alone', parseIcs(canvas.replace('PRODID:-//Instructure//Canvas LMS//EN', 'PRODID:-//Example//EN'), { now: NOW, url: CANVAS_URL }).isCanvas);
}
ok('splitCourse no bracket', eq(splitCourse('Office hours'), { title: 'Office hours', course: null }));
ok('splitCourse only bracket', eq(splitCourse('[ABC]'), { title: '[ABC]', course: null }));
ok('looksLikeCanvas instructure host', looksLikeCanvas('https://school.instructure.com/feeds/x.ics'));

// ── time zones ──
const tzFeed = ics(
  'X-WR-TIMEZONE:Europe/Berlin',
  'BEGIN:VTIMEZONE', 'TZID:Custom Zone', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0530', 'TZOFFSETTO:+0530', 'END:STANDARD', 'END:VTIMEZONE',
  'BEGIN:VEVENT', 'UID:tz-ny-winter', 'SUMMARY:NY winter', 'DTSTART;TZID=America/New_York:20270115T090000', 'DTEND;TZID=America/New_York:20270115T100000', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:tz-ny-summer', 'SUMMARY:NY summer', 'DTSTART;TZID="America/New_York":20270610T090000', 'DURATION:PT45M', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:tz-windows', 'SUMMARY:Windows zone', 'DTSTART;TZID=Pacific Standard Time:20261215T083000', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:tz-mozilla', 'SUMMARY:Prefixed', 'DTSTART;TZID=/mozilla.org/20050126_1/Asia/Tokyo:20261215T090000', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:tz-fixed', 'SUMMARY:Fixed offset', 'DTSTART;TZID=Custom Zone:20261215T090000', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:tz-floating', 'SUMMARY:Floating', 'DTSTART:20261215T100000', 'END:VEVENT',
);
{
  const c = parseIcs(tzFeed, { now: NOW });
  const at = (uid: string) => c.items.find((i) => i.uid === uid)!;
  ok('NY winter EST', iso(at('tz-ny-winter').start) === '2027-01-15T14:00:00Z' && at('tz-ny-winter').end - at('tz-ny-winter').start === 3_600_000);
  ok('NY summer EDT + duration', iso(at('tz-ny-summer').start) === '2027-06-10T13:00:00Z' && at('tz-ny-summer').end - at('tz-ny-summer').start === 45 * 60_000);
  ok('Windows TZID mapped', iso(at('tz-windows').start) === '2026-12-15T16:30:00Z', iso(at('tz-windows').start));
  ok('prefixed TZID', iso(at('tz-mozilla').start) === '2026-12-15T00:00:00Z');
  ok('VTIMEZONE fixed offset fallback', iso(at('tz-fixed').start) === '2026-12-15T03:30:00Z', iso(at('tz-fixed').start));
  ok('floating uses X-WR-TIMEZONE', iso(at('tz-floating').start) === '2026-12-15T09:00:00Z');
  const noWr = parseIcs(ics('BEGIN:VEVENT', 'UID:f', 'DTSTART:20261215T100000', 'END:VEVENT'), { now: NOW });
  ok('floating without X-WR-TIMEZONE is device-local', noWr.items[0]!.start === new Date(2026, 11, 15, 10).getTime());
}

// ── recurrence ──
const recur = ics(
  'BEGIN:VEVENT', 'UID:standup', 'SUMMARY:Standup',
  'DTSTART;TZID=America/New_York:20261026T090000', 'DTEND;TZID=America/New_York:20261026T091500',
  'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=10',
  'EXDATE;TZID=America/New_York:20261104T090000',
  'END:VEVENT',
  'BEGIN:VEVENT', 'UID:standup', 'SUMMARY:Standup (moved)', 'RECURRENCE-ID;TZID=America/New_York:20261106T090000',
  'DTSTART;TZID=America/New_York:20261106T150000', 'DTEND;TZID=America/New_York:20261106T151500', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:standup', 'SUMMARY:Standup', 'RECURRENCE-ID;TZID=America/New_York:20261111T090000', 'STATUS:CANCELLED',
  'DTSTART;TZID=America/New_York:20261111T090000', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:board', 'SUMMARY:Board meeting', 'DTSTART:20261013T180000Z', 'DURATION:PT2H', 'RRULE:FREQ=MONTHLY;INTERVAL=2;BYDAY=2TU;UNTIL=20270701T000000Z', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:rent', 'SUMMARY:Rent', 'DTSTART;VALUE=DATE:20261130', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:bday', 'SUMMARY:Birthday', 'DTSTART;VALUE=DATE:19900315', 'DTEND;VALUE=DATE:19900316', 'RRULE:FREQ=YEARLY', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:water', 'SUMMARY:Water plants', 'DTSTART:20261201T080000Z', 'RRULE:FREQ=DAILY;INTERVAL=3;COUNT=5', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:class', 'SUMMARY:Class', 'DTSTART;VALUE=DATE:20261207', 'RRULE:FREQ=WEEKLY;UNTIL=20261221', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:payday', 'SUMMARY:Payday', 'DTSTART;VALUE=DATE:20261030', 'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=3', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:yoga', 'SUMMARY:Yoga', 'DTSTART:20261203T170000Z', 'RRULE:FREQ=WEEKLY', 'RDATE:20261205T170000Z', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:trip', 'SUMMARY:Trip', 'DTSTART;VALUE=DATE:20261218', 'DTEND;VALUE=DATE:20261221', 'END:VEVENT',
);
{
  const c = parseIcs(recur, { now: NOW });
  const of = (uid: string) => c.items.filter((i) => i.uid === uid);
  const su = of('standup');
  ok('weekly count minus exdate and cancelled', su.length === 8, su.map((x) => iso(x.start)));
  ok('instances keyed by UTC start', su.every((x) => /^\d{8}T\d{6}Z$/.test(x.rid)) && new Set(su.map((x) => x.rid)).size === su.length);
  ok('EDT before DST end', iso(su[0]!.start) === '2026-10-26T13:00:00Z', iso(su[0]!.start));
  ok('EST after DST end', su.some((x) => iso(x.start) === '2026-11-02T14:00:00Z'));
  ok('exdate removed', !su.some((x) => iso(x.start).startsWith('2026-11-04')));
  const moved = su.find((x) => x.title === 'Standup (moved)');
  ok('override moved + keyed by original', !!moved && iso(moved.start) === '2026-11-06T20:00:00Z' && moved.rid === '20261106T140000Z', moved);
  ok('cancelled override dropped', !su.some((x) => iso(x.start).startsWith('2026-11-11')));
  ok('instance duration kept', su.every((x) => x.end - x.start === 15 * 60_000));
  const board = of('board').map((x) => iso(x.start).slice(0, 10));
  ok('monthly 2nd Tuesday every 2 months until', eq(board, ['2026-10-13', '2026-12-08', '2027-02-09', '2027-04-13', '2027-06-08']), board);
  ok('board duration', of('board').every((x) => x.end - x.start === 7_200_000));
  const rent = of('rent').map((x) => x.start);
  ok('BYMONTHDAY=-1', eq(rent, [local(2026, 11, 30), local(2026, 12, 31), local(2027, 1, 31)]));
  const bd = of('bday');
  ok('yearly from 1990 expands into window', bd.length === 1 && bd[0]!.start === local(2027, 3, 15) && bd[0]!.rid === '20270315', bd.map((x) => x.rid));
  ok('daily interval count', eq(of('water').map((x) => iso(x.start).slice(0, 10)), ['2026-12-01', '2026-12-04', '2026-12-07', '2026-12-10', '2026-12-13']));
  ok('weekly until (date) inclusive', eq(of('class').map((x) => x.rid), ['20261207', '20261214', '20261221']));
  ok('BYSETPOS last weekday', eq(of('payday').map((x) => x.rid), ['20261030', '20261130', '20261231']));
  const yoga = of('yoga');
  ok('open-ended weekly stops at window end + RDATE added', yoga.length === 52 + 1 && yoga.some((x) => x.rid === '20261205T170000Z'), yoga.length);
  ok('no instance past window', c.items.every((i) => i.start <= c.windowEnd));
  const trip = of('trip')[0]!;
  const tv = occurrenceDate(trip);
  ok('multi-day all-day inclusive end', tv.allDay && tv.start === local(2026, 12, 18) && tv.end === local(2026, 12, 20), tv);
  ok('single events have empty rid', trip.rid === '' && !trip.recurring);
}

// ── folded + escaped lines ──
{
  const folded = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VEVENT', 'UID:fold-1',
    'SUMMARY:A very long summary that the producer folded at seventy-five octe',
    ' ts\\, with an escaped comma',
    'DESCRIPTION:Line one\\nLine two with a backslash \\\\ and semicolon \\; done',
    'LOCATION;ALTREP="http://maps.example.com/q?a=b:c":Room 12\\, Building A',
    'DTSTART:20261220T150000Z',
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\n'); // LF-only line endings are tolerated too
  const c = parseIcs(folded, { now: NOW });
  const e = c.items[0]!;
  ok('folded summary joined', e.title === 'A very long summary that the producer folded at seventy-five octets, with an escaped comma', e.title);
  ok('escaped description', e.description === 'Line one\nLine two with a backslash \\ and semicolon ; done', e.description);
  ok('location with quoted param', e.location === 'Room 12, Building A');
  const html = parseIcs(ics('BEGIN:VEVENT', 'UID:h', 'DTSTART:20261220T150000Z', 'DESCRIPTION:<p>Hello <b>there</b></p><p>Bye&amp;go</p>', 'END:VEVENT'), { now: NOW });
  ok('html description stripped', html.items[0]!.description === 'Hello there\nBye&go', html.items[0]!.description);
}

// ── VTODO ──
{
  const c = parseIcs(ics(
    'BEGIN:VTODO', 'UID:todo-1', 'SUMMARY:Submit FAFSA', 'DUE;VALUE=DATE:20261215', 'STATUS:NEEDS-ACTION', 'END:VTODO',
    'BEGIN:VTODO', 'UID:todo-2', 'SUMMARY:Return library books', 'DUE:20261210T170000Z', 'STATUS:COMPLETED', 'COMPLETED:20261201T100000Z', 'END:VTODO',
    'BEGIN:VTODO', 'UID:todo-3', 'SUMMARY:No date', 'END:VTODO',
  ), { now: NOW });
  const t1 = c.items.find((i) => i.uid === 'todo-1')!;
  const t2 = c.items.find((i) => i.uid === 'todo-2')!;
  ok('vtodo parsed', c.items.length === 2 && t1.kind === 'todo' && t2.kind === 'todo');
  ok('vtodo due date all-day', t1.allDay && t1.start === local(2026, 12, 15) && !t1.completed);
  ok('vtodo due datetime + completed', iso(t2.start) === '2026-12-10T17:00:00Z' && t2.completed);
  ok('vtodo without date warned', c.warnings.some((w) => /No date/.test(w)));
}

// ── URL redaction (feed URLs are secrets) ──
ok('redact canvas', redactFeedUrl('https://canvas.example.edu/feeds/calendars/user_AbCdEf1234567890XYZabc.ics') === 'canvas.example.edu/feeds/…/user_****.ics', redactFeedUrl('https://canvas.example.edu/feeds/calendars/user_AbCdEf1234567890XYZabc.ics'));
ok('redact webcal', redactFeedUrl('webcal://canvas.example.edu/feeds/calendars/user_AbCdEf1234567890.ics') === 'canvas.example.edu/feeds/…/user_****.ics');
ok('redact google-style private url', (() => { const r = redactFeedUrl('https://calendar.example.com/calendar/ical/john%40example.com/private-0123456789abcdef0123/basic.ics'); return !r.includes('0123456789abcdef') && !r.includes('john') && r.endsWith('/basic.ics'); })());
ok('redact query + credentials', (() => { const r = redactFeedUrl('https://john:secret@cal.example.com/export.ics?token=abcdef123456'); return r === 'cal.example.com/export.ics?…'; })(), redactFeedUrl('https://john:secret@cal.example.com/export.ics?token=abcdef123456'));
ok('redact bare token file', redactFeedUrl('https://cal.example.com/a1b2c3d4e5f6g7h8i9j0.ics') === 'cal.example.com/****.ics');
ok('redact garbage', redactFeedUrl('not a url') === '••••');
ok('redact urls in message', redactUrlsIn('GET https://canvas.example.edu/feeds/calendars/user_ABCDEF1234567890.ics failed') === 'GET canvas.example.edu/feeds/…/user_****.ics failed');
ok('normalize webcal', normalizeFeedUrl('  webcal://x.example.com/a.ics ') === 'https://x.example.com/a.ics');

// ── hashing ──
ok('stableHash deterministic', stableHash('feed|uid|rid') === stableHash('feed|uid|rid') && stableHash('a') !== stableHash('b') && stableHash('x').length === 14);

// ── robustness: huge recurrence is capped ──
{
  const t0 = Date.now();
  const c = parseIcs(ics('BEGIN:VEVENT', 'UID:every-day-forever', 'DTSTART:19700101T000000Z', 'RRULE:FREQ=DAILY', 'END:VEVENT'), { now: NOW });
  ok('daily since 1970 expands only the window, fast', c.items.length === 425 && Date.now() - t0 < 1500, { n: c.items.length, ms: Date.now() - t0 });
}

const unused: IcsOccurrence | null = null; void unused;
console.log(`ics: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
