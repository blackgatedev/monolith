// ─────────────────────────────────────────────────────────────────────────────
// ICS / iCalendar parser (RFC 5545 subset), pure TS, no dependencies. Works in Vite and Node.
// Covers: folded lines, escaped text, quoted params, VEVENT + VTODO, DATE vs DATE-TIME, UTC,
// TZID (IANA, Windows names, VTIMEZONE fallbacks) via Intl, floating times, DURATION,
// RRULE (DAILY/WEEKLY/MONTHLY/YEARLY, INTERVAL, COUNT, UNTIL, BYDAY, BYMONTHDAY, BYMONTH,
// BYSETPOS, WKST), RDATE, EXDATE and RECURRENCE-ID overrides, expanded inside a window.
// Canvas LMS feeds: "Title [COURSE]" summaries and assignment detection.
//
// Feed URLs are secrets (they embed private tokens). Use redactFeedUrl() for anything shown or logged.
// ─────────────────────────────────────────────────────────────────────────────
import type { DateValue, Millis } from './types';

const DAY = 86_400_000;

// ── Low-level structure ─────────────────────────────────────────────────────
export interface IcsProp { name: string; params: Record<string, string>; value: string }
export interface IcsComponent { type: string; props: IcsProp[]; children: IcsComponent[] }

/** Split into logical lines, joining folded continuations (CRLF/LF + space or tab). */
export function unfoldLines(text: string): string[] {
  const raw = text.replace(/^﻿/, '').split(/\r\n|\n|\r/);
  const out: string[] = [];
  for (const line of raw) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && out.length) out[out.length - 1] += line.slice(1);
    else if (line.length) out.push(line);
  }
  return out;
}

/** Parse one content line: NAME;PARAM=a;PARAM="b:c":value */
export function parseContentLine(line: string): IcsProp | null {
  let i = 0;
  const n = line.length;
  while (i < n && line[i] !== ';' && line[i] !== ':') i++;
  if (i >= n) return null;
  const name = line.slice(0, i).trim().toUpperCase();
  const params: Record<string, string> = {};
  while (i < n && line[i] === ';') {
    i++;
    const ks = i;
    while (i < n && line[i] !== '=' && line[i] !== ';' && line[i] !== ':') i++;
    const key = line.slice(ks, i).trim().toUpperCase();
    let val = '';
    if (line[i] === '=') {
      i++;
      const parts: string[] = [];
      let cur = '';
      while (i < n) {
        const c = line[i]!;
        if (c === '"') {
          const end = line.indexOf('"', i + 1);
          const stop = end < 0 ? n : end;
          cur += line.slice(i + 1, stop);
          i = stop + 1;
          continue;
        }
        if (c === ';' || c === ':') break;
        if (c === ',') { parts.push(cur); cur = ''; i++; continue; }
        cur += c; i++;
      }
      parts.push(cur);
      val = parts.join(',');
    }
    if (key) params[key] = val;
  }
  if (line[i] !== ':') return null;
  return { name, params, value: line.slice(i + 1) };
}

export function parseIcsTree(text: string): IcsComponent {
  const root: IcsComponent = { type: 'ROOT', props: [], children: [] };
  const stack: IcsComponent[] = [root];
  for (const line of unfoldLines(text)) {
    const p = parseContentLine(line);
    if (!p) continue;
    const top = stack[stack.length - 1]!;
    if (p.name === 'BEGIN') {
      const c: IcsComponent = { type: p.value.trim().toUpperCase(), props: [], children: [] };
      top.children.push(c);
      stack.push(c);
    } else if (p.name === 'END') {
      const t = p.value.trim().toUpperCase();
      // tolerate mismatched END lines: pop up to the matching component
      const idx = stack.map((s) => s.type).lastIndexOf(t);
      if (idx > 0) stack.length = idx;
    } else top.props.push(p);
  }
  return root;
}

export function unescapeText(v: string): string {
  return v.replace(/\\([\\;,nN])/g, (_m, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}

const prop = (c: IcsComponent, name: string) => c.props.find((p) => p.name === name);
const props = (c: IcsComponent, name: string) => c.props.filter((p) => p.name === name);
const text = (c: IcsComponent, name: string): string | null => { const p = prop(c, name); return p ? unescapeText(p.value).trim() : null; };

// ── Time zones ──────────────────────────────────────────────────────────────
const WINDOWS_ZONES: Record<string, string> = {
  'eastern standard time': 'America/New_York', 'central standard time': 'America/Chicago', 'mountain standard time': 'America/Denver',
  'us mountain standard time': 'America/Phoenix', 'pacific standard time': 'America/Los_Angeles', 'alaskan standard time': 'America/Anchorage',
  'hawaiian standard time': 'Pacific/Honolulu', 'atlantic standard time': 'America/Halifax', 'us eastern standard time': 'America/Indiana/Indianapolis',
  'canada central standard time': 'America/Regina', 'central standard time (mexico)': 'America/Mexico_City', 'sa pacific standard time': 'America/Bogota',
  'e. south america standard time': 'America/Sao_Paulo', 'argentina standard time': 'America/Argentina/Buenos_Aires', 'newfoundland standard time': 'America/St_Johns',
  'gmt standard time': 'Europe/London', 'greenwich standard time': 'Atlantic/Reykjavik', 'w. europe standard time': 'Europe/Berlin', 'romance standard time': 'Europe/Paris',
  'central europe standard time': 'Europe/Budapest', 'central european standard time': 'Europe/Warsaw', 'e. europe standard time': 'Europe/Chisinau',
  'fle standard time': 'Europe/Kyiv', 'gtb standard time': 'Europe/Bucharest', 'russian standard time': 'Europe/Moscow', 'turkey standard time': 'Europe/Istanbul',
  'israel standard time': 'Asia/Jerusalem', 'south africa standard time': 'Africa/Johannesburg', 'egypt standard time': 'Africa/Cairo', 'arabian standard time': 'Asia/Dubai',
  'india standard time': 'Asia/Kolkata', 'china standard time': 'Asia/Shanghai', 'singapore standard time': 'Asia/Singapore', 'tokyo standard time': 'Asia/Tokyo',
  'korea standard time': 'Asia/Seoul', 'taipei standard time': 'Asia/Taipei', 'se asia standard time': 'Asia/Bangkok', 'aus eastern standard time': 'Australia/Sydney',
  'e. australia standard time': 'Australia/Brisbane', 'cen. australia standard time': 'Australia/Adelaide', 'w. australia standard time': 'Australia/Perth',
  'new zealand standard time': 'Pacific/Auckland', 'utc': 'UTC', 'coordinated universal time': 'UTC', 'gmt': 'UTC',
};

const fmtCache = new Map<string, Intl.DateTimeFormat | null>();
function fmtFor(tz: string): Intl.DateTimeFormat | null {
  if (fmtCache.has(tz)) return fmtCache.get(tz)!;
  let f: Intl.DateTimeFormat | null = null;
  try {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  } catch { f = null; }
  fmtCache.set(tz, f);
  return f;
}
export function isValidTimeZone(tz: string): boolean { return !!fmtFor(tz); }

/** Offset (ms) of an IANA zone at a UTC instant: local wall time minus UTC. */
export function zoneOffset(tz: string, utc: Millis): number {
  const f = fmtFor(tz);
  if (!f) return 0;
  const parts: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(utc))) if (p.type !== 'literal') parts[p.type] = Number(p.value);
  const wall = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour === 24 ? 0 : parts.hour!, parts.minute!, parts.second!);
  return Math.round((wall - Math.floor(utc / 1000) * 1000) / 60_000) * 60_000;
}

/** Wall-clock time in an IANA zone → UTC ms (handles DST; nonexistent times shift forward). */
export function wallToUtc(w: Wall, tz: string): Millis {
  const guess = Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm, w.ss);
  const o1 = zoneOffset(tz, guess);
  let t = guess - o1;
  const o2 = zoneOffset(tz, t);
  if (o2 !== o1) t = guess - o2;
  return t;
}

/** A resolved zone: an IANA name, a fixed offset (ms), 'utc', or 'local' (floating / device zone). */
export type Zone = { kind: 'utc' } | { kind: 'local' } | { kind: 'iana'; tz: string } | { kind: 'fixed'; offset: number };

function parseOffset(v: string | null | undefined): number | null {
  const m = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec((v ?? '').trim());
  if (!m) return null;
  const s = (Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4] ?? 0)) * 1000;
  return m[1] === '-' ? -s : s;
}

export function resolveZone(tzid: string | undefined, vtz: Map<string, IcsComponent>): Zone {
  if (!tzid) return { kind: 'local' };
  const id = tzid.replace(/^"|"$/g, '').trim();
  if (/^(utc|gmt|z|etc\/utc|etc\/gmt)$/i.test(id)) return { kind: 'utc' };
  if (isValidTimeZone(id)) return { kind: 'iana', tz: id };
  const win = WINDOWS_ZONES[id.toLowerCase()];
  if (win && isValidTimeZone(win)) return { kind: 'iana', tz: win };
  // "/mozilla.org/20050126_1/America/New_York", "(GMT-05:00) America/New_York" …
  const tail = /([A-Za-z_]+\/[A-Za-z_+-]+(?:\/[A-Za-z_+-]+)?)\s*$/.exec(id)?.[1];
  if (tail && isValidTimeZone(tail)) return { kind: 'iana', tz: tail };
  const comp = vtz.get(id);
  if (comp) {
    const loc = text(comp, 'X-LIC-LOCATION');
    if (loc && isValidTimeZone(loc)) return { kind: 'iana', tz: loc };
    const std = comp.children.find((c) => c.type === 'STANDARD') ?? comp.children[0];
    const off = parseOffset(std ? text(std, 'TZOFFSETTO') : null);
    if (off !== null) return { kind: 'fixed', offset: off };
  }
  return { kind: 'local' };
}

// ── Date values ─────────────────────────────────────────────────────────────
export interface Wall { y: number; m: number; d: number; hh: number; mm: number; ss: number }
interface IcsDate { wall: Wall; date: boolean; zone: Zone }

function parseDateToken(v: string): { wall: Wall; date: boolean; utc: boolean } | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/i.exec(v.trim());
  if (!m) return null;
  const date = m[4] === undefined;
  return { wall: { y: +m[1]!, m: +m[2]!, d: +m[3]!, hh: date ? 0 : +m[4]!, mm: date ? 0 : +m[5]!, ss: date ? 0 : +(m[6] ?? 0) }, date, utc: !!m[7] };
}

function parseDateProp(p: IcsProp | undefined, vtz: Map<string, IcsComponent>, floating: Zone): IcsDate[] {
  if (!p) return [];
  const out: IcsDate[] = [];
  const forceDate = (p.params.VALUE ?? '').toUpperCase() === 'DATE';
  for (const tok of p.value.split(',')) {
    const t = parseDateToken(tok);
    if (!t) continue;
    const date = forceDate || t.date;
    const zone: Zone = date ? { kind: 'local' } : t.utc ? { kind: 'utc' } : p.params.TZID ? resolveZone(p.params.TZID, vtz) : floating;
    out.push({ wall: date ? { ...t.wall, hh: 0, mm: 0, ss: 0 } : t.wall, date, zone });
  }
  return out;
}

export function toMillis(w: Wall, zone: Zone): Millis {
  switch (zone.kind) {
    case 'utc': return Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm, w.ss);
    case 'fixed': return Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm, w.ss) - zone.offset;
    case 'iana': return wallToUtc(w, zone.tz);
    default: return new Date(w.y, w.m - 1, w.d, w.hh, w.mm, w.ss).getTime();
  }
}

const pad = (n: number, l = 2) => String(n).padStart(l, '0');
const ymdKey = (w: Wall) => `${pad(w.y, 4)}${pad(w.m)}${pad(w.d)}`;
function utcKey(ms: Millis): string {
  const d = new Date(ms);
  return `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}
/** Stable per-instance key: YYYYMMDD for all-day, UTC basic format for timed. */
const instanceKey = (d: IcsDate) => (d.date ? ymdKey(d.wall) : utcKey(toMillis(d.wall, d.zone)));

// day arithmetic on wall dates (UTC math, no DST)
const dayNum = (y: number, m: number, d: number) => Math.floor(Date.UTC(y, m - 1, d) / DAY);
function fromDayNum(n: number): { y: number; m: number; d: number } { const t = new Date(n * DAY); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }; }
const weekday = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const cmpWall = (a: Wall, b: Wall) => (a.y - b.y) || (a.m - b.m) || (a.d - b.d) || (a.hh - b.hh) || (a.mm - b.mm) || (a.ss - b.ss);

/** ISO 8601 duration (P1D, PT1H30M, -PT15M, P2W) → { days, ms } (days kept nominal for all-day math). */
export function parseDuration(v: string | null | undefined): { days: number; ms: number } | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec((v ?? '').trim());
  if (!m || (v ?? '').trim().length <= 1) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const days = (Number(m[2] ?? 0) * 7 + Number(m[3] ?? 0)) * sign;
  const ms = ((Number(m[4] ?? 0) * 3600) + Number(m[5] ?? 0) * 60 + Number(m[6] ?? 0)) * 1000 * sign;
  return { days, ms };
}

// ── RRULE ───────────────────────────────────────────────────────────────────
const WD: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
export interface RRule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count: number | null;
  until: IcsDate | null;
  byday: { n: number; wd: number }[];
  bymonthday: number[];
  bymonth: number[];
  bysetpos: number[];
  wkst: number;
}

export function parseRRule(v: string, vtz: Map<string, IcsComponent> = new Map()): RRule | null {
  const kv: Record<string, string> = {};
  for (const part of v.split(';')) { const [k, val] = part.split('='); if (k && val !== undefined) kv[k.trim().toUpperCase()] = val.trim(); }
  const freq = (kv.FREQ ?? '').toUpperCase();
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null;
  const nums = (s?: string) => (s ? s.split(',').map((x) => parseInt(x, 10)).filter((x) => Number.isFinite(x) && x !== 0) : []);
  const until = kv.UNTIL ? parseDateProp({ name: 'UNTIL', params: {}, value: kv.UNTIL }, vtz, { kind: 'utc' })[0] ?? null : null;
  return {
    freq,
    interval: Math.max(1, parseInt(kv.INTERVAL ?? '1', 10) || 1),
    count: kv.COUNT ? Math.max(0, parseInt(kv.COUNT, 10) || 0) : null,
    until,
    byday: (kv.BYDAY ?? '').split(',').map((s) => /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/i.exec(s.trim())).filter((m): m is RegExpExecArray => !!m).map((m) => ({ n: m[1] ? parseInt(m[1], 10) : 0, wd: WD[m[2]!.toUpperCase()]! })),
    bymonthday: nums(kv.BYMONTHDAY),
    bymonth: nums(kv.BYMONTH).filter((x) => x >= 1 && x <= 12),
    bysetpos: nums(kv.BYSETPOS),
    wkst: WD[(kv.WKST ?? 'MO').toUpperCase()] ?? 1,
  };
}

type Ymd = { y: number; m: number; d: number };

function monthDays(y: number, m: number, byday: RRule['byday'], bymonthday: number[]): number[] {
  const dim = daysIn(y, m);
  let a: Set<number> | null = null;
  if (bymonthday.length) a = new Set(bymonthday.map((n) => (n > 0 ? n : dim + 1 + n)).filter((n) => n >= 1 && n <= dim));
  let b: Set<number> | null = null;
  if (byday.length) {
    b = new Set();
    for (const { n, wd } of byday) {
      const list: number[] = [];
      for (let d = 1; d <= dim; d++) if (weekday(y, m, d) === wd) list.push(d);
      if (n === 0) list.forEach((d) => b!.add(d));
      else { const d = n > 0 ? list[n - 1] : list[list.length + n]; if (d) b.add(d); }
    }
  }
  const s = a && b ? [...a].filter((d) => b!.has(d)) : [...(a ?? b ?? [])];
  return s.sort((x, y2) => x - y2);
}

function applySetPos<T>(list: T[], pos: number[]): T[] {
  if (!pos.length) return list;
  const out: T[] = [];
  for (const p of pos) { const v = p > 0 ? list[p - 1] : list[list.length + p]; if (v !== undefined && !out.includes(v)) out.push(v); }
  return out;
}

/** Candidate dates of one period (sorted). */
function periodDates(r: RRule, s: Ymd, p: number): Ymd[] {
  const filtMonth = (list: Ymd[]) => (r.bymonth.length ? list.filter((x) => r.bymonth.includes(x.m)) : list);
  if (r.freq === 'DAILY') {
    const d = fromDayNum(dayNum(s.y, s.m, s.d) + p * r.interval);
    if (r.bymonth.length && !r.bymonth.includes(d.m)) return [];
    if (r.bymonthday.length && !monthDays(d.y, d.m, [], r.bymonthday).includes(d.d)) return [];
    if (r.byday.length && !r.byday.some((b) => b.wd === weekday(d.y, d.m, d.d))) return [];
    return [d];
  }
  if (r.freq === 'WEEKLY') {
    const sn = dayNum(s.y, s.m, s.d);
    const wkStart = sn - ((weekday(s.y, s.m, s.d) - r.wkst + 7) % 7) + p * r.interval * 7;
    const wds = r.byday.length ? r.byday.map((b) => b.wd) : [weekday(s.y, s.m, s.d)];
    const days = [...new Set(wds.map((wd) => wkStart + ((wd - r.wkst + 7) % 7)))].sort((a, b) => a - b).map(fromDayNum);
    return applySetPos(filtMonth(days), r.bysetpos);
  }
  if (r.freq === 'MONTHLY') {
    const mi = (s.m - 1) + p * r.interval;
    const y = s.y + Math.floor(mi / 12), m = (mi % 12) + 1;
    if (r.bymonth.length && !r.bymonth.includes(m)) return [];
    const ds = r.byday.length || r.bymonthday.length ? monthDays(y, m, r.byday, r.bymonthday) : s.d <= daysIn(y, m) ? [s.d] : [];
    return applySetPos(ds.map((d) => ({ y, m, d })), r.bysetpos);
  }
  // YEARLY
  const y = s.y + p * r.interval;
  let out: Ymd[] = [];
  if (r.bymonth.length) {
    for (const m of [...r.bymonth].sort((a, b) => a - b)) {
      const ds = r.byday.length || r.bymonthday.length ? monthDays(y, m, r.byday, r.bymonthday) : s.d <= daysIn(y, m) ? [s.d] : [];
      out.push(...ds.map((d) => ({ y, m, d })));
    }
  } else if (r.byday.length && r.byday.some((b) => b.n !== 0) && !r.bymonthday.length) {
    // year-relative ordinals ("20MO" = 20th Monday of the year)
    const n0 = dayNum(y, 1, 1), n1 = dayNum(y + 1, 1, 1);
    const set = new Set<number>();
    for (const { n, wd } of r.byday) {
      const list: number[] = [];
      for (let k = n0; k < n1; k++) { const d = fromDayNum(k); if (weekday(d.y, d.m, d.d) === wd) list.push(k); }
      if (n === 0) list.forEach((k) => set.add(k)); else { const k = n > 0 ? list[n - 1] : list[list.length + n]; if (k !== undefined) set.add(k); }
    }
    out = [...set].sort((a, b) => a - b).map(fromDayNum);
  } else if (r.byday.length || r.bymonthday.length) {
    for (let m = 1; m <= 12; m++) out.push(...monthDays(y, m, r.byday, r.bymonthday).map((d) => ({ y, m, d })));
  } else if (s.d <= daysIn(y, s.m)) out = [{ y, m: s.m, d: s.d }];
  return applySetPos(out, r.bysetpos);
}

/**
 * Expand an RRULE from `start` (wall clock in `zone`). Returns instance start walls (including DTSTART),
 * stopping at COUNT, UNTIL or `windowEnd`. Capped for safety.
 */
export function expandRRule(rule: RRule, start: Wall, zone: Zone, isDate: boolean, windowEnd: Millis, cap = 2000, keepFrom = -Infinity): Wall[] {
  const out: Wall[] = [start];
  let count = 1;
  const untilMs = rule.until ? (rule.until.date ? toMillis({ ...rule.until.wall, hh: 23, mm: 59, ss: 59 }, isDate ? { kind: 'local' } : zone) : toMillis(rule.until.wall, rule.until.zone)) : null;
  const done = () => (rule.count !== null && count >= rule.count) || out.length >= cap;
  if (done()) return rule.count === 0 ? [] : out;
  const s: Ymd = { y: start.y, m: start.m, d: start.d };
  for (let p = 0; p < 50_000; p++) {
    const dates = periodDates(rule, s, p);
    for (const d of dates) {
      const w: Wall = { ...d, hh: start.hh, mm: start.mm, ss: start.ss };
      if (cmpWall(w, start) <= 0) continue;
      const ms = toMillis(w, isDate ? { kind: 'local' } : zone);
      if (untilMs !== null && ms > untilMs) return out;
      if (ms > windowEnd) return out;
      if (ms >= keepFrom) out.push(w);
      count++;
      if (done()) return out;
    }
    // stop when the period itself starts past the window
    if (p % 16 === 0) {
      const probe = periodProbe(rule, s, p);
      if (probe > windowEnd + 366 * DAY) return out;
    }
  }
  return out;
}
function periodProbe(r: RRule, s: Ymd, p: number): Millis {
  if (r.freq === 'DAILY') return Date.UTC(s.y, s.m - 1, s.d) + p * r.interval * DAY;
  if (r.freq === 'WEEKLY') return Date.UTC(s.y, s.m - 1, s.d) + p * r.interval * 7 * DAY;
  if (r.freq === 'MONTHLY') return Date.UTC(s.y, s.m - 1 + p * r.interval, 1);
  return Date.UTC(s.y + p * r.interval, 0, 1);
}

// ── Canvas LMS ──────────────────────────────────────────────────────────────
/** "Essay 2 [ENC1102-26Spring 0004]" → { title: "Essay 2", course: "ENC1102-26Spring 0004" } */
export function splitCourse(summary: string): { title: string; course: string | null } {
  const m = /^(.*?)\s*\[([^[\]]{1,80})\]\s*$/.exec(summary);
  if (!m || !m[1]!.trim()) return { title: summary.trim(), course: null };
  return { title: m[1]!.trim(), course: m[2]!.trim() };
}
export function looksLikeCanvas(url: string | null | undefined, prodId?: string | null): boolean {
  if (prodId && /instructure|canvas/i.test(prodId)) return true;
  if (!url) return false;
  return /\/feeds\/calendars\/(user|course|group)_/i.test(url) || /(^|\.)instructure\.com/i.test(hostOf(url));
}
export const isCanvasAssignment = (uid: string, url: string | null) => /assignment/i.test(uid) || /\/assignments\/|#assignment_|assignment_\d/i.test(url ?? '');

// ── Public parse API ────────────────────────────────────────────────────────
export type IcsKind = 'event' | 'assignment' | 'todo';

export interface IcsOccurrence {
  uid: string;
  /** '' for single events; instance key (YYYYMMDD or UTC basic) for recurrence instances. */
  rid: string;
  kind: IcsKind;
  /** Cleaned title (Canvas course suffix removed). */
  title: string;
  summary: string;
  description: string;
  location: string;
  url: string;
  course: string | null;
  categories: string[];
  start: Millis;
  /** Exclusive end (all-day: midnight after the last day). */
  end: Millis;
  allDay: boolean;
  status: string | null;
  completed: boolean;
  recurring: boolean;
}

export interface IcsCalendar {
  name: string | null;
  description: string | null;
  prodId: string | null;
  timezone: string | null;
  isCanvas: boolean;
  /** Occurrences inside the window, sorted by start. */
  items: IcsOccurrence[];
  /** VEVENT + VTODO components seen (before expansion). */
  components: number;
  windowStart: Millis;
  windowEnd: Millis;
  warnings: string[];
}

export interface ParseIcsOptions {
  now?: Millis;
  /** Expansion window (default 60 days back, 365 ahead). */
  pastDays?: number;
  futureDays?: number;
  /** Feed URL, used only for Canvas detection (never stored by the parser). */
  url?: string;
}

export class IcsParseError extends Error {}

function cleanDescription(s: string): string {
  if (!/<\/?[a-z][^>]*>/i.test(s)) return s.trim();
  return s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n').trim();
}

function addDaysWall(w: Wall, days: number): Wall { const d = fromDayNum(dayNum(w.y, w.m, w.d) + days); return { ...w, ...d }; }

export function parseIcs(input: string, opts: ParseIcsOptions = {}): IcsCalendar {
  const now = opts.now ?? Date.now();
  const windowStart = now - (opts.pastDays ?? 60) * DAY;
  const windowEnd = now + (opts.futureDays ?? 365) * DAY;
  const root = parseIcsTree(input);
  const cal = root.children.find((c) => c.type === 'VCALENDAR');
  if (!cal) throw new IcsParseError(/<html|<!doctype/i.test(input.slice(0, 500)) ? 'The URL returned a web page, not a calendar. Check that it is the ICS/iCal link.' : 'Not an iCalendar file (no BEGIN:VCALENDAR).');
  const warnings: string[] = [];
  const vtz = new Map<string, IcsComponent>();
  for (const c of cal.children) if (c.type === 'VTIMEZONE') { const id = text(c, 'TZID'); if (id) vtz.set(id, c); }
  const wrTz = text(cal, 'X-WR-TIMEZONE');
  const floating: Zone = wrTz && isValidTimeZone(wrTz) ? { kind: 'iana', tz: wrTz } : { kind: 'local' };
  const prodId = text(cal, 'PRODID');
  const isCanvas = looksLikeCanvas(opts.url, prodId);

  const comps = cal.children.filter((c) => c.type === 'VEVENT' || c.type === 'VTODO');
  // group by UID: masters + overrides
  const groups = new Map<string, { master: IcsComponent | null; overrides: IcsComponent[] }>();
  let anon = 0;
  for (const c of comps) {
    const uid = text(c, 'UID') || `anon-${(text(c, 'SUMMARY') ?? '').slice(0, 40)}-${prop(c, 'DTSTART')?.value ?? prop(c, 'DUE')?.value ?? anon++}`;
    const g = groups.get(uid) ?? { master: null, overrides: [] };
    if (prop(c, 'RECURRENCE-ID')) g.overrides.push(c); else if (!g.master) g.master = c; else warnings.push(`Duplicate UID ${uid.slice(0, 24)}`);
    groups.set(uid, g);
  }

  const items: IcsOccurrence[] = [];
  const base = (c: IcsComponent, uid: string): Omit<IcsOccurrence, 'rid' | 'start' | 'end' | 'allDay' | 'recurring'> => {
    const summary = text(c, 'SUMMARY') ?? '';
    const url = (text(c, 'URL') ?? '').trim();
    const status = text(c, 'STATUS')?.toUpperCase() ?? null;
    const split = isCanvas ? splitCourse(summary) : { title: summary.trim(), course: null };
    const todo = c.type === 'VTODO';
    return {
      uid, kind: todo ? 'todo' : isCanvas && isCanvasAssignment(uid, url) ? 'assignment' : 'event',
      title: split.title || '(No title)', summary, description: cleanDescription(text(c, 'DESCRIPTION') ?? ''), location: text(c, 'LOCATION') ?? '',
      url, course: split.course,
      categories: props(c, 'CATEGORIES').flatMap((p) => p.value.split(/(?<!\\),/).map((x) => unescapeText(x).trim())).filter(Boolean),
      status, completed: status === 'COMPLETED' || !!prop(c, 'COMPLETED'),
    };
  };
  /** Start + exclusive end for a component. */
  const timing = (c: IcsComponent): { s: IcsDate; endWall: Wall | null; endZone: Zone; dur: { days: number; ms: number } | null } | null => {
    const todo = c.type === 'VTODO';
    const s = parseDateProp(prop(c, 'DTSTART'), vtz, floating)[0] ?? (todo ? parseDateProp(prop(c, 'DUE'), vtz, floating)[0] : undefined);
    if (!s) return null;
    const e = parseDateProp(prop(c, todo ? 'DUE' : 'DTEND'), vtz, floating)[0];
    return { s, endWall: e?.wall ?? null, endZone: e?.zone ?? s.zone, dur: parseDuration(text(c, 'DURATION')) };
  };
  const spanOf = (t: NonNullable<ReturnType<typeof timing>>, startWall: Wall): { start: Millis; end: Millis } => {
    const { s } = t;
    const start = toMillis(startWall, s.zone);
    if (s.date) {
      let days = 1;
      if (t.endWall) days = Math.max(1, dayNum(t.endWall.y, t.endWall.m, t.endWall.d) - dayNum(s.wall.y, s.wall.m, s.wall.d));
      else if (t.dur) days = Math.max(1, t.dur.days + Math.round(t.dur.ms / DAY));
      return { start, end: toMillis(addDaysWall(startWall, days), { kind: 'local' }) };
    }
    let len = 0;
    if (t.endWall) len = Math.max(0, toMillis(t.endWall, t.endZone) - toMillis(s.wall, s.zone));
    else if (t.dur) len = Math.max(0, t.dur.days * DAY + t.dur.ms);
    return { start, end: start + len };
  };
  const inWindow = (o: { start: Millis; end: Millis }) => o.end >= windowStart && o.start <= windowEnd;

  for (const [uid, g] of groups) {
    const overrideByKey = new Map<string, IcsComponent>();
    for (const o of g.overrides) {
      const rid = parseDateProp(prop(o, 'RECURRENCE-ID'), vtz, floating)[0];
      if (rid) overrideByKey.set(instanceKey(rid), o);
    }
    const m = g.master;
    const rruleProp = m ? prop(m, 'RRULE') : undefined;
    const t = m ? timing(m) : null;
    if (m && !t) { warnings.push(`Skipped "${(text(m, 'SUMMARY') ?? uid).slice(0, 40)}": no start date`); }
    if (m && t && (m.type === 'VTODO' || !(text(m, 'STATUS')?.toUpperCase() === 'CANCELLED'))) {
      const rule = rruleProp ? parseRRule(rruleProp.value, vtz) : null;
      const rdates = props(m, 'RDATE').flatMap((p) => parseDateProp(p, vtz, floating));
      if (!rule && !rdates.length) {
        const span = spanOf(t, t.s.wall);
        if (inWindow(span)) items.push({ ...base(m, uid), rid: '', ...span, allDay: t.s.date, recurring: false });
      } else {
        const ex = new Set(props(m, 'EXDATE').flatMap((p) => parseDateProp(p, vtz, floating)).map(instanceKey));
        const walls = rule ? expandRRule(rule, t.s.wall, t.s.zone, t.s.date, windowEnd, 2000, windowStart - 400 * DAY) : [t.s.wall];
        const starts: IcsDate[] = walls.map((w) => ({ wall: w, date: t.s.date, zone: t.s.zone }));
        for (const r of rdates) if (!starts.some((x) => instanceKey(x) === instanceKey(r))) starts.push({ ...r, date: t.s.date, zone: t.s.date ? { kind: 'local' } : r.zone });
        const b = base(m, uid);
        for (const sd of starts) {
          const key = instanceKey(sd);
          if (ex.has(key) || overrideByKey.has(key)) continue;
          const span = spanOf(t, sd.wall);
          if (inWindow(span)) items.push({ ...b, rid: key, ...span, allDay: t.s.date, recurring: true });
        }
      }
    }
    // overrides (moved/edited instances); cancelled ones are dropped
    for (const [key, o] of overrideByKey) {
      if (text(o, 'STATUS')?.toUpperCase() === 'CANCELLED') continue;
      const ot = timing(o);
      if (!ot) continue;
      const span = spanOf(ot, ot.s.wall);
      if (inWindow(span)) items.push({ ...base(o, uid), rid: key, ...span, allDay: ot.s.date, recurring: true });
    }
  }
  items.sort((a, b) => a.start - b.start || a.title.localeCompare(b.title));
  return {
    name: text(cal, 'X-WR-CALNAME') || text(cal, 'NAME') || null,
    description: text(cal, 'X-WR-CALDESC'),
    prodId, timezone: wrTz, isCanvas, items, components: comps.length, windowStart, windowEnd, warnings,
  };
}

/** Monolith DateValue for an occurrence (all-day end is inclusive; null when single-day/instant). */
export function occurrenceDate(o: Pick<IcsOccurrence, 'start' | 'end' | 'allDay'>): DateValue {
  if (o.allDay) {
    const last = o.end - DAY;
    // DST-safe: compare calendar days
    const sameDay = new Date(last).toDateString() === new Date(o.start).toDateString() || last <= o.start;
    return { start: o.start, end: sameDay ? null : startOfLocalDay(last + 12 * 3_600_000), allDay: true };
  }
  return { start: o.start, end: o.end > o.start ? o.end : null, allDay: false };
}
function startOfLocalDay(t: Millis) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }

// ── URLs (secrets) ──────────────────────────────────────────────────────────
/** webcal:// and webcals:// → https://; trims whitespace. */
export function normalizeFeedUrl(raw: string): string {
  const s = raw.trim();
  return s.replace(/^webcals?:\/\//i, 'https://');
}
function hostOf(url: string): string { try { return new URL(normalizeFeedUrl(url)).hostname; } catch { return ''; } }

const looksSecret = (s: string) => s.length >= 16 || s.includes('@') || (/\d/.test(s) && /[a-z]/i.test(s) && s.length >= 10);
function maskSegment(seg: string, last: boolean): string {
  let s = seg;
  try { s = decodeURIComponent(seg); } catch { /* keep */ }
  if (!last) return looksSecret(s) ? '****' : s;
  const dot = s.lastIndexOf('.');
  const ext = dot > 0 && s.length - dot <= 6 ? s.slice(dot) : '';
  const stem = ext ? s.slice(0, dot) : s;
  const pre = /^([A-Za-z]{1,12}[_-])./.exec(stem)?.[1];
  if (pre) return `${pre}****${ext}`;
  return (looksSecret(stem) ? '****' : stem) + ext;
}

/**
 * Display-safe form of a feed URL: host, first path segment, an ellipsis, and the last segment
 * with its token masked. `https://webcourses.ucf.edu/feeds/calendars/user_abc123.ics`
 * → `webcourses.ucf.edu/feeds/…/user_****.ics`. Never includes credentials or the query string.
 */
export function redactFeedUrl(raw: string): string {
  let u: URL;
  try { u = new URL(normalizeFeedUrl(raw)); } catch { return '••••'; }
  const segs = u.pathname.split('/').filter(Boolean);
  const last = segs.pop();
  const parts = [u.host];
  if (segs.length) parts.push(maskSegment(segs[0]!, false));
  if (segs.length > 1) parts.push('…');
  if (last) parts.push(maskSegment(last, true));
  return parts.join('/') + (u.search ? '?…' : '');
}

/** Replace any URL-looking substring of a message with its redacted form (for error strings). */
export function redactUrlsIn(msg: string): string {
  return msg.replace(/\b(?:https?|webcals?):\/\/[^\s'"<>)]+/gi, (m) => redactFeedUrl(m));
}

/** Calendar name guess from a URL when the feed has no X-WR-CALNAME. */
export function feedNameFromUrl(raw: string, isCanvas: boolean): string {
  if (isCanvas) return 'Canvas calendar';
  const h = hostOf(raw).replace(/^www\./, '');
  return h ? h.split('.').slice(-2, -1)[0]!.replace(/^\w/, (c) => c.toUpperCase()) + ' calendar' : 'Calendar';
}

// ── Hashing (deterministic ids/signatures) ──────────────────────────────────
/** 64-bit FNV-1a (two 32-bit lanes) as base36. Deterministic across devices. */
export function stableHash(s: string): string {
  let h1 = 0x811c9dc5, h2 = 0xcbf29ce4;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c ^ (h1 >>> 7), 0x01000193) >>> 0;
  }
  return h1.toString(36).padStart(7, '0') + h2.toString(36).padStart(7, '0');
}
