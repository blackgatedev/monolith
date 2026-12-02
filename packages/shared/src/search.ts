// ─────────────────────────────────────────────────────────────────────────────
// Universal search (pure TS, no DOM). Owner: search agent.
//  1. Query language: `in:golf is:task status:bugged @john edited:week "exact phrase"`
//  2. Fuzzy matching: word/prefix/substring/subsequence + Damerau-Levenshtein typo tolerance
//  3. Ranking: merges native (Rust FTS5) hits with JS candidates (commands, people, settings)
//  4. MemorySearchIndex: an in-memory implementation of `bridge.search.query` (mock bridge,
//     offline fallback, tests). Semantics mirror the Rust index described in bridge.ts.
// All ranges are UTF-16 [start, end) offsets.
// ─────────────────────────────────────────────────────────────────────────────
import type { AnyRecord, DatabaseSchema, ID, Millis, PageRecord, PropertyDef } from './types';
import type { SearchHit, SearchMatch, SearchRequest } from './bridge';
import { pmToPlainText, walkPm, type PMNode } from './markdown';
import { formatPropertyValue, getRoleProperty, SYSTEM_PROP_PREFIX } from './query';

export type HitRange = [number, number];
export type HitKind = SearchHit['kind'];

// ═════════════════════════════════════════════════════════════════════════════
// Normalization
// ═════════════════════════════════════════════════════════════════════════════

const foldCache = new Map<string, string>();
/** Lowercase + strip diacritics, preserving UTF-16 length so offsets map 1:1 onto the source. */
export function fold(s: string): string {
  let ascii = true;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 127) { ascii = false; break; }
  if (ascii) return s.toLowerCase();
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    const code = c.charCodeAt(0);
    if (code < 128) { out += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : c; continue; }
    let f = foldCache.get(c);
    if (f === undefined) {
      const d = c.normalize('NFD')[0]!.toLowerCase();
      f = d.length === 1 ? d : c;
      foldCache.set(c, f);
    }
    out += f;
  }
  return out;
}

const WORD_RE = /[\p{L}\p{N}_]+/gu;
/** Folded words with their offsets. */
export function words(folded: string): { w: string; at: number }[] {
  const out: { w: string; at: number }[] = [];
  for (const m of folded.matchAll(WORD_RE)) out.push({ w: m[0], at: m.index! });
  return out;
}
const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c);

// ═════════════════════════════════════════════════════════════════════════════
// Typo distance (optimal string alignment / restricted Damerau-Levenshtein) with a bound
// ═════════════════════════════════════════════════════════════════════════════

/** Edit distance with adjacent transpositions. Returns `max + 1` as soon as it must exceed `max`. */
export function damerau(a: string, b: string, max = 2): number {
  if (a === b) return 0;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  if (!la) return lb; if (!lb) return la;
  let prev2 = new Array<number>(lb + 1).fill(0);
  let prev = Array.from({ length: lb + 1 }, (_, j) => j);
  let cur = new Array<number>(lb + 1).fill(0);
  for (let i = 1; i <= la; i++) {
    cur[0] = i;
    let rowMin = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) v = Math.min(v, prev2[j - 2]! + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    [prev2, prev, cur] = [prev, cur, prev2];
  }
  return prev[lb]!;
}

/** Allowed typos for a query token: none under 3 chars, 1 up to 5, 2 from 6. */
export function typoBudget(term: string): number {
  return term.length < 3 ? 0 : term.length < 6 ? 1 : 2;
}

/** Does `word` match `term` within the typo budget (whole word or as a typo'd prefix of a longer word)? */
export function typoMatch(term: string, word: string): number | null {
  const k = typoBudget(term);
  if (!k) return null;
  if (Math.abs(word.length - term.length) <= k) {
    const d = damerau(term, word, k);
    if (d <= k) return d;
  }
  if (word.length > term.length + 1 && term.length >= 4) {
    // typo while still typing: "implmen" → "implemented"
    const d = Math.min(damerau(term, word.slice(0, term.length), k), damerau(term, word.slice(0, term.length + 1), k));
    if (d <= k && word[0] === term[0]) return d;
  }
  return null;
}

// ═════════════════════════════════════════════════════════════════════════════
// Field matching
// ═════════════════════════════════════════════════════════════════════════════

export type MatchTier = 'exact' | 'prefix' | 'word' | 'substring' | 'typo' | 'fuzzy';
export const TIER_ORDER: MatchTier[] = ['exact', 'prefix', 'word', 'substring', 'typo', 'fuzzy'];
const TIER_BASE: Record<MatchTier, number> = { exact: 100, prefix: 90, word: 76, substring: 62, typo: 46, fuzzy: 36 };

export interface TextMatch { tier: MatchTier; score: number; ranges: HitRange[] }

export function mergeRanges(ranges: HitRange[]): HitRange[] {
  if (ranges.length < 2) return ranges.slice();
  const s = ranges.slice().sort((a, b) => a[0] - b[0]);
  const out: HitRange[] = [[s[0]![0], s[0]![1]]];
  for (let i = 1; i < s.length; i++) {
    const last = out[out.length - 1]!;
    const r = s[i]!;
    if (r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

/** Subsequence match ("gsh" → "Golf Shoes"), preferring word starts. Null when chars are too scattered. */
export function subsequence(folded: string, term: string): HitRange[] | null {
  if (!term) return [];
  const ranges: HitRange[] = [];
  let ti = 0;
  let first = -1, last = -1;
  for (let i = 0; i < folded.length && ti < term.length; i++) {
    if (folded[i] !== term[ti]) continue;
    // prefer jumping to a later word start for the first char of the term
    if (ti === 0) first = i;
    last = i;
    const prev = ranges[ranges.length - 1];
    if (prev && prev[1] === i) prev[1] = i + 1; else ranges.push([i, i + 1]);
    ti++;
  }
  if (ti < term.length) return null;
  const span = last - first + 1;
  if (span > term.length * 4 + 4) return null; // too scattered to be meaningful
  if (ranges.length > Math.max(3, Math.ceil(term.length / 2) + 1)) return null;
  return ranges;
}

function findWordStart(folded: string, term: string): number {
  let i = folded.indexOf(term);
  while (i >= 0) {
    if (!isWordChar(folded[i - 1])) return i;
    i = folded.indexOf(term, i + 1);
  }
  return -1;
}

export interface MatchOptions {
  /** Pre-folded text (saves work in hot loops). */
  folded?: string;
  /** Allow subsequence matches (titles / commands; not bodies). Default true. */
  fuzzy?: boolean;
  /** Allow typo matches. Default true. */
  typo?: boolean;
}

/**
 * Matches every term against `text` (AND). Returns the weakest tier across terms (whole-string
 * exact/prefix wins first), a score (higher = better) and merged highlight ranges.
 */
export function matchText(text: string, terms: string[], opts: MatchOptions = {}): TextMatch | null {
  if (!terms.length) return null;
  const f = opts.folded ?? fold(text);
  const q = terms.join(' ');
  if (f === q) return { tier: 'exact', score: TIER_BASE.exact, ranges: [[0, f.length]] };
  const trimmed = f.trimStart();
  const lead = f.length - trimmed.length;
  if (trimmed.startsWith(q)) return { tier: 'prefix', score: TIER_BASE.prefix - Math.min(8, (f.length - q.length) * 0.05), ranges: [[lead, lead + q.length]] };
  const phraseAt = findWordStart(f, q);
  if (terms.length > 1 && phraseAt >= 0) return { tier: 'word', score: TIER_BASE.word + 4 - Math.min(6, phraseAt * 0.05), ranges: [[phraseAt, phraseAt + q.length]] };

  let worst = 0; // index into TIER_ORDER
  let penalty = 0;
  const ranges: HitRange[] = [];
  let ws: { w: string; at: number }[] | null = null;
  for (const t of terms) {
    let at = findWordStart(f, t);
    if (at >= 0) { worst = Math.max(worst, 2); ranges.push([at, at + t.length]); penalty += at * 0.01; continue; }
    at = t.length >= 2 ? f.indexOf(t) : -1;
    if (at >= 0) { worst = Math.max(worst, 3); ranges.push([at, at + t.length]); penalty += at * 0.01; continue; }
    if (opts.typo !== false && typoBudget(t)) {
      ws ??= words(f);
      let best: { at: number; len: number; d: number } | null = null;
      for (const w of ws) {
        const d = typoMatch(t, w.w);
        if (d !== null && (!best || d < best.d)) best = { at: w.at, len: Math.min(w.w.length, Math.max(t.length, w.w.length)), d };
      }
      if (best) { worst = Math.max(worst, 4); ranges.push([best.at, best.at + best.len]); penalty += best.d * 3; continue; }
    }
    if (opts.fuzzy !== false) {
      const sub = subsequence(f, t);
      if (sub) { worst = Math.max(worst, 5); ranges.push(...sub); penalty += sub.length; continue; }
    }
    return null;
  }
  const tier = TIER_ORDER[worst]!;
  return { tier, score: TIER_BASE[tier] - Math.min(12, penalty) - Math.min(4, f.length * 0.01), ranges: mergeRanges(ranges) };
}

/** All occurrences of any needle (folded) in text: used for preview highlighting. */
export function findAll(text: string, needles: string[], folded = fold(text)): HitRange[] {
  const out: HitRange[] = [];
  for (const n of needles) {
    if (!n) continue;
    let i = folded.indexOf(n);
    while (i >= 0) { out.push([i, i + n.length]); i = folded.indexOf(n, i + n.length); }
  }
  return mergeRanges(out);
}

/** Cut a ~`max`-char window around the first range, snapping to word boundaries; ranges are rebased. */
export function snippet(text: string, ranges: HitRange[], max = 140): { text: string; ranges: HitRange[] } {
  const clean = text.replace(/\s/g, ' ');
  if (clean.length <= max) return { text: clean, ranges: ranges.filter((r) => r[0] < clean.length) };
  const anchor = ranges[0]?.[0] ?? 0;
  let start = Math.max(0, anchor - Math.floor(max * 0.3));
  let end = Math.min(clean.length, start + max);
  start = Math.max(0, end - max);
  if (start > 0) { const sp = clean.indexOf(' ', start); if (sp >= 0 && sp < anchor) start = sp + 1; }
  if (end < clean.length) { const sp = clean.lastIndexOf(' ', end); if (sp > anchor + 10) end = sp; }
  const pre = start > 0 ? '…' : '';
  const post = end < clean.length ? '…' : '';
  const out: HitRange[] = [];
  for (const [a, b] of ranges) {
    if (b <= start || a >= end) continue;
    out.push([Math.max(a, start) - start + pre.length, Math.min(b, end) - start + pre.length]);
  }
  return { text: pre + clean.slice(start, end) + post, ranges: out };
}

/** Split text into plain/highlighted segments (for rendering). */
export function segments(text: string, ranges: HitRange[]): { text: string; hit: boolean }[] {
  const out: { text: string; hit: boolean }[] = [];
  let pos = 0;
  for (const [a, b] of mergeRanges(ranges)) {
    if (a > pos) out.push({ text: text.slice(pos, a), hit: false });
    if (b > a) out.push({ text: text.slice(Math.max(a, pos), b), hit: true });
    pos = Math.max(pos, b);
  }
  if (pos < text.length) out.push({ text: text.slice(pos), hit: false });
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════
// Query language
// ═════════════════════════════════════════════════════════════════════════════

export type OperatorKey = 'in' | 'is' | 'status' | 'priority' | 'label' | 'assignee' | 'by' | 'edited' | 'before' | 'after' | 'has';
export type IsValue = 'task' | 'bug' | 'page' | 'database' | 'row' | 'file' | 'space' | 'person' | 'command';

const OP_ALIASES: Record<string, OperatorKey> = {
  in: 'in', within: 'in', space: 'in', db: 'in',
  is: 'is', type: 'is', kind: 'is',
  status: 'status', state: 'status',
  priority: 'priority', prio: 'priority', severity: 'priority', sev: 'priority',
  label: 'label', labels: 'label', tag: 'label', tags: 'label',
  assignee: 'assignee', assigned: 'assignee', owner: 'assignee', for: 'assignee',
  by: 'by', author: 'by', from: 'by', creator: 'by',
  edited: 'edited', updated: 'edited', modified: 'edited', changed: 'edited',
  before: 'before', after: 'after',
  has: 'has',
};
export const OPERATORS: { key: OperatorKey; hint: string; example: string }[] = [
  { key: 'in', hint: 'Space or database', example: 'in:golf' },
  { key: 'is', hint: 'Task, bug, page, database, file, person', example: 'is:task' },
  { key: 'status', hint: 'Row status', example: 'status:bugged' },
  { key: 'priority', hint: 'Priority or severity', example: 'priority:high' },
  { key: 'label', hint: 'Label or tag', example: 'label:ui' },
  { key: 'assignee', hint: 'Assigned person (or @name)', example: '@john' },
  { key: 'by', hint: 'Created by', example: 'by:me' },
  { key: 'edited', hint: 'today, week, month or a date', example: 'edited:week' },
  { key: 'before', hint: 'Edited before a date', example: 'before:2026-11-01' },
  { key: 'after', hint: 'Edited after a date', example: 'after:monday' },
  { key: 'has', hint: 'has:image', example: 'has:image' },
];

const IS_ALIASES: Record<string, IsValue> = {
  task: 'task', tasks: 'task', todo: 'task', todos: 'task',
  bug: 'bug', bugs: 'bug', issue: 'bug', issues: 'bug',
  page: 'page', pages: 'page', doc: 'page', docs: 'page', note: 'page', notes: 'page',
  database: 'database', databases: 'database', db: 'database', table: 'database',
  row: 'row', rows: 'row', entry: 'row', item: 'row',
  file: 'file', files: 'file', asset: 'file', image: 'file', attachment: 'file',
  space: 'space', spaces: 'space', workspace: 'space',
  person: 'person', people: 'person', user: 'person', member: 'person',
  command: 'command', commands: 'command', action: 'command', cmd: 'command',
};
export const IS_VALUES: IsValue[] = ['task', 'bug', 'page', 'database', 'row', 'file', 'space', 'person', 'command'];

export interface QueryToken {
  kind: 'op' | 'mention' | 'phrase' | 'word';
  op?: OperatorKey;
  /** For ops: the value (unquoted). For words/phrases: the text. */
  value: string;
  raw: string;
  start: number;
  end: number;
  /** Followed by whitespace (or a closing quote): the user has moved on from this token. */
  complete: boolean;
}

/** Splits raw input into tokens; tolerant of half-typed operators and unclosed quotes. */
export function tokenize(raw: string): QueryToken[] {
  const out: QueryToken[] = [];
  let i = 0;
  const n = raw.length;
  while (i < n) {
    while (i < n && /\s/.test(raw[i]!)) i++;
    if (i >= n) break;
    const start = i;
    if (raw[i] === '"') {
      const close = raw.indexOf('"', i + 1);
      const end = close < 0 ? n : close + 1;
      const value = raw.slice(i + 1, close < 0 ? n : close);
      out.push({ kind: 'phrase', value, raw: raw.slice(start, end), start, end, complete: close >= 0 });
      i = end;
      continue;
    }
    // read a bare token; a `"` after `key:` or `@` opens a quoted value
    let j = i;
    while (j < n && !/\s/.test(raw[j]!)) {
      if (raw[j] === '"' && (raw[j - 1] === ':' || raw[j - 1] === '@')) {
        const close = raw.indexOf('"', j + 1);
        j = close < 0 ? n : close + 1;
        break;
      }
      j++;
    }
    const tokRaw = raw.slice(i, j);
    const complete = j < n;
    const unq = (v: string) => v.replace(/^"/, '').replace(/"$/, '');
    if (tokRaw.startsWith('@') && tokRaw.length >= 1) {
      out.push({ kind: 'mention', op: 'assignee', value: unq(tokRaw.slice(1)), raw: tokRaw, start, end: j, complete: complete || tokRaw.endsWith('"') && tokRaw.length > 2 });
    } else {
      const colon = tokRaw.indexOf(':');
      const key = colon > 0 ? OP_ALIASES[tokRaw.slice(0, colon).toLowerCase()] : undefined;
      if (key) out.push({ kind: 'op', op: key, value: unq(tokRaw.slice(colon + 1)), raw: tokRaw, start, end: j, complete });
      else out.push({ kind: 'word', value: tokRaw, raw: tokRaw, start, end: j, complete });
    }
    i = j;
  }
  return out;
}

export interface ScopeMatch { label: string; spaceIds?: string[]; databaseIds?: ID[]; workspaceId?: ID | null }

export interface ParseContext {
  now?: Millis;
  me?: ID | null;
  /** `in:<name>` → space / database / workspace. */
  resolveScope?: (name: string) => ScopeMatch | null;
  /** `by:<name>` → user ids. */
  resolvePerson?: (name: string) => { ids: ID[]; label: string } | null;
  /** `is:task` / `is:bug` → database ids holding those rows. */
  resolveDatabases?: (kind: 'task' | 'bug') => ID[];
}

export interface QueryChip {
  /** Stable key: op + value. */
  key: string;
  op: OperatorKey;
  value: string;
  raw: string;
  /** Display, e.g. "Status · bugged" */
  label: string;
  /** The value didn't resolve (unknown space/person/date); the chip is shown but ignored. */
  invalid?: string;
}

export interface ParsedQuery {
  raw: string;
  tokens: QueryToken[];
  /** Free text with operators and phrases removed. */
  text: string;
  /** Folded free-text words. */
  terms: string[];
  phrases: string[];
  chips: QueryChip[];
  is: IsValue[];
  /** The token being typed at the end of the input (no trailing space yet). */
  partial: QueryToken | null;
  /** Ready for `bridge.search.query`. */
  request: SearchRequest;
  /** No native search needed (only people/commands asked for). */
  jsOnly: boolean;
  /** True when anything at all constrains results. */
  hasFilters: boolean;
}

const DAY = 86_400_000;
const sod = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Parses a date-ish value into a [from, to) window. */
export function parseDateWindow(v: string, now = Date.now()): { from: number; to: number; label: string } | null {
  const s = v.trim().toLowerCase();
  if (!s) return null;
  const today = sod(now);
  const rel: Record<string, [number, number, string]> = {
    today: [today, today + DAY, 'today'],
    yesterday: [today - DAY, today, 'yesterday'],
    week: [now - 7 * DAY, now + DAY, 'past week'], thisweek: [now - 7 * DAY, now + DAY, 'past week'], '7d': [now - 7 * DAY, now + DAY, 'past week'],
    month: [now - 30 * DAY, now + DAY, 'past month'], thismonth: [now - 30 * DAY, now + DAY, 'past month'],
    year: [now - 365 * DAY, now + DAY, 'past year'],
  };
  const r = rel[s.replace(/[\s_-]/g, '')];
  if (r) return { from: r[0], to: r[1], label: r[2] };
  const m = s.match(/^(\d+)\s*(h|d|w|m|y)$/);
  if (m) {
    const k = Number(m[1]);
    const unit = { h: 3_600_000, d: DAY, w: 7 * DAY, m: 30 * DAY, y: 365 * DAY }[m[2] as 'h']!;
    return { from: now - k * unit, to: now + DAY, label: `past ${k}${m[2]}` };
  }
  const iso = s.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/);
  if (iso) {
    const y = Number(iso[1]), mo = Number(iso[2]) - 1;
    if (iso[3]) { const from = new Date(y, mo, Number(iso[3])).getTime(); return { from, to: from + DAY, label: s }; }
    return { from: new Date(y, mo, 1).getTime(), to: new Date(y, mo + 1, 1).getTime(), label: s };
  }
  const wd = WEEKDAYS.findIndex((d) => s.startsWith(d));
  if (wd >= 0 && /^[a-z]+$/.test(s)) {
    const cur = new Date(today).getDay();
    const back = (cur - wd + 7) % 7 || 7;
    const from = today - back * DAY;
    return { from, to: from + DAY, label: s };
  }
  const md = s.match(/^([a-z]+)\s*(\d{1,2})?(?:,?\s*(\d{4}))?$/);
  if (md) {
    const mo = MONTHS.findIndex((x) => md[1]!.startsWith(x));
    if (mo >= 0) {
      let y = md[3] ? Number(md[3]) : new Date(now).getFullYear();
      if (!md[3] && new Date(y, mo, 1).getTime() > now) y--;
      if (md[2]) { const from = new Date(y, mo, Number(md[2])).getTime(); return { from, to: from + DAY, label: s }; }
      return { from: new Date(y, mo, 1).getTime(), to: new Date(y, mo + 1, 1).getTime(), label: s };
    }
  }
  return null;
}

const OP_LABEL: Record<OperatorKey, string> = {
  in: 'In', is: 'Is', status: 'Status', priority: 'Priority', label: 'Label', assignee: 'Assignee', by: 'By',
  edited: 'Edited', before: 'Before', after: 'After', has: 'Has',
};

/** Canonical raw form of a chip (re-serializable into the input). */
export function chipRaw(op: OperatorKey, value: string): string {
  const v = /\s/.test(value) ? `"${value}"` : value;
  return op === 'assignee' ? `@${v}` : `${op}:${v}`;
}

/** Parses raw input. Completed operator tokens become chips; the trailing token is still applied while typing. */
export function parseQuery(raw: string, ctx: ParseContext = {}): ParsedQuery {
  const now = ctx.now ?? Date.now();
  const tokens = tokenize(raw);
  const last = tokens[tokens.length - 1];
  const partial = last && !last.complete && last.end === raw.length ? last : null;
  const req: SearchRequest = { text: '' };
  const textParts: string[] = [];
  const phrases: string[] = [];
  const chips: QueryChip[] = [];
  const is = new Set<IsValue>();
  const props: Record<string, string> = {};
  const createdBy: ID[] = [];
  const spaceIds: string[] = [];
  const dbScope: ID[] = [];
  let workspaceId: ID | null | undefined;
  let after: number | undefined, before: number | undefined;

  for (const t of tokens) {
    if (t.kind === 'word') { textParts.push(t.value); continue; }
    if (t.kind === 'phrase') { if (t.value.trim()) phrases.push(t.value.trim()); continue; }
    const op = t.op!;
    const value = t.value.trim();
    if (!value) continue; // half-typed `status:`: ignored until it has a value
    const chip: QueryChip = { key: `${op}:${value.toLowerCase()}`, op, value, raw: chipRaw(op, value), label: `${OP_LABEL[op]} · ${value}` };
    switch (op) {
      case 'in': {
        const sc = ctx.resolveScope?.(value);
        if (!sc) { chip.invalid = `No space or database named “${value}”`; break; }
        chip.label = `In · ${sc.label}`;
        if (sc.spaceIds) spaceIds.push(...sc.spaceIds);
        if (sc.databaseIds) dbScope.push(...sc.databaseIds);
        if (sc.workspaceId !== undefined) workspaceId = sc.workspaceId;
        break;
      }
      case 'is': {
        const k = IS_ALIASES[value.toLowerCase()];
        if (!k) { chip.invalid = `Try ${IS_VALUES.join(', ')}`; break; }
        is.add(k);
        chip.label = `Is · ${k}`;
        break;
      }
      case 'status': case 'priority': props[op] = value; break;
      case 'label': props.labels = value; break;
      case 'assignee': props.assignee = value; chip.label = `@${value}`; break;
      case 'by': {
        if (value.toLowerCase() === 'me') { if (ctx.me) createdBy.push(ctx.me); else chip.invalid = 'Not signed in'; chip.label = 'By · me'; break; }
        const p = ctx.resolvePerson?.(value);
        if (!p) { chip.invalid = `No one named “${value}”`; break; }
        createdBy.push(...p.ids);
        chip.label = `By · ${p.label}`;
        break;
      }
      case 'edited': case 'before': case 'after': {
        const w = parseDateWindow(value, now);
        if (!w) { chip.invalid = 'Try today, week, month, 3d or 2026-11-30'; break; }
        if (op === 'edited') { after = Math.max(after ?? -Infinity, w.from); before = Math.min(before ?? Infinity, w.to); chip.label = `Edited · ${w.label}`; }
        else if (op === 'before') { before = Math.min(before ?? Infinity, w.from); chip.label = `Before · ${w.label}`; }
        else { after = Math.max(after ?? -Infinity, w.to); chip.label = `After · ${w.label}`; }
        break;
      }
      case 'has': {
        if (/^(image|images|img|picture|photo)s?$/i.test(value)) { req.hasImage = true; chip.label = 'Has · image'; }
        else chip.invalid = 'Try has:image';
        break;
      }
    }
    chips.push(chip);
  }

  // is: → kinds (+ task/bug database scoping, intersected with in:<database>)
  const kinds = new Set<NonNullable<SearchRequest['kinds']>[number]>();
  let jsOnly = false;
  let isDbs: Set<ID> | null = null;
  for (const k of is) {
    if (k === 'page') kinds.add('page');
    else if (k === 'database') kinds.add('database');
    else if (k === 'row') kinds.add('row');
    else if (k === 'file') kinds.add('file');
    else if (k === 'space') { kinds.add('space'); kinds.add('workspace'); }
    else if (k === 'task' || k === 'bug') {
      kinds.add('row');
      const ids = ctx.resolveDatabases?.(k);
      if (ids) { isDbs ??= new Set(); ids.forEach((id) => isDbs!.add(id)); }
    }
  }
  if (isDbs) {
    const scoped: ID[] = dbScope.length ? dbScope.filter((id) => isDbs!.has(id)) : [...isDbs];
    dbScope.splice(0, dbScope.length, ...(scoped.length ? scoped : ['__none__']));
  }
  if (is.size && [...is].every((k) => k === 'person' || k === 'command')) jsOnly = true;
  if (Object.keys(props).length && !kinds.size) kinds.add('row');

  const text = textParts.join(' ').trim();
  req.text = text;
  if (phrases.length) req.phrases = phrases;
  if (kinds.size) req.kinds = [...kinds];
  if (spaceIds.length) req.spaceIds = [...new Set(spaceIds)];
  if (workspaceId !== undefined) req.workspaceId = workspaceId;
  if (createdBy.length) req.createdBy = [...new Set(createdBy)];
  if (after !== undefined && Number.isFinite(after)) req.updatedAfter = after;
  if (before !== undefined && Number.isFinite(before)) req.updatedBefore = before;
  if (dbScope.length) req.databaseIds = [...new Set(dbScope)];
  if (Object.keys(props).length) req.props = props;

  const terms = text ? words(fold(text)).map((w) => w.w) : [];
  const hasFilters = chips.some((c) => !c.invalid) || phrases.length > 0;
  return { raw, tokens, text, terms, phrases, chips, is: [...is], partial, request: req, jsOnly, hasFilters };
}

export interface Suggestion { label: string; hint?: string; /** Full replacement for the partial token. */ insert: string }

/**
 * Autocomplete for the token being typed: operator names (`sta` → `status:`) and values
 * (`in:go` → spaces/databases, `@ar` → people). `values` supplies candidates per operator.
 */
export function suggest(partial: QueryToken | null, values: (op: OperatorKey) => { value: string; hint?: string }[], max = 6): Suggestion[] {
  if (!partial) return [];
  if (partial.kind === 'word') {
    const w = partial.value.toLowerCase();
    if (w.length < 2) return [];
    return OPERATORS.filter((o) => o.key.startsWith(w) && o.key !== w).slice(0, 3)
      .map((o) => ({ label: o.key === 'assignee' ? '@' : `${o.key}:`, hint: o.hint, insert: o.key === 'assignee' ? '@' : `${o.key}:` }));
  }
  if (partial.kind !== 'op' && partial.kind !== 'mention') return [];
  const op = partial.op!;
  const v = fold(partial.value);
  const pool = op === 'is' ? IS_VALUES.map((x) => ({ value: x })) : op === 'has' ? [{ value: 'image' }] :
    op === 'edited' || op === 'before' || op === 'after' ? ['today', 'yesterday', 'week', 'month', 'year'].map((x) => ({ value: x })) : values(op);
  const scored: { s: number; x: { value: string; hint?: string } }[] = [];
  const seen = new Set<string>();
  for (const x of pool) {
    const key = x.value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (!v) { scored.push({ s: 0, x }); continue; }
    const m = matchText(x.value, words(v).map((w) => w.w));
    if (m) scored.push({ s: m.score, x });
  }
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, max).map(({ x }) => ({ label: op === 'assignee' ? `@${x.value}` : `${op}:${x.value}`, hint: x.hint, insert: chipRaw(op, x.value) + ' ' }));
}

// ═════════════════════════════════════════════════════════════════════════════
// Ranking
// ═════════════════════════════════════════════════════════════════════════════

export type ResultKind = 'page' | 'task' | 'row' | 'database' | 'space' | 'workspace' | 'file' | 'person' | 'command' | 'setting';
export type RankTier = MatchTier | 'property' | 'body' | 'filter';

const RANK_TIER: Record<RankTier, number> = {
  exact: 1000, prefix: 840, word: 720, substring: 610, typo: 480, fuzzy: 430, property: 400, body: 320, filter: 300,
};

export interface Candidate {
  key: string;
  kind: ResultKind;
  id: string;
  title: string;
  /** Extra text the JS matcher may use for commands/settings (keywords). */
  keywords?: string;
  hit?: SearchHit;
  updatedAt?: Millis;
  spaceId?: string;
  workspaceId?: ID | null;
  aiActive?: boolean;
  /** Small fixed bias, e.g. commands sit below equally-matched pages. */
  bias?: number;
}

export interface Ranked extends Candidate {
  score: number;
  tier: RankTier;
  titleRanges: HitRange[];
}

export interface RankContext {
  now?: Millis;
  terms: string[];
  /** settings.recent (most recent first). */
  recent?: { id: ID; at: Millis }[];
  activeWorkspaceId?: ID | null;
  currentSpaceId?: string | null;
}

/** Recency decay (edit time) + open-frequency (position and age in settings.recent). */
export function freshness(c: Pick<Candidate, 'id' | 'updatedAt'>, ctx: RankContext, recentIdx?: Map<string, { i: number; at: number }>): number {
  const now = ctx.now ?? Date.now();
  let s = 0;
  if (c.updatedAt) s += 60 * Math.exp(-Math.max(0, now - c.updatedAt) / (12 * DAY));
  const r = recentIdx?.get(c.id);
  if (r) s += 70 * Math.exp(-r.i / 8) + 50 * Math.exp(-Math.max(0, now - r.at) / (3 * DAY));
  return s;
}

/** Scores one candidate. Returns null when a JS-side candidate doesn't match the terms. */
export function rankOne(c: Candidate, ctx: RankContext, recentIdx?: Map<string, { i: number; at: number }>): Ranked | null {
  let tier: RankTier;
  let titleRanges: HitRange[] = [];
  let quality = 0;
  const tm = ctx.terms.length ? matchText(c.title, ctx.terms) : null;
  if (c.hit) {
    const first = c.hit.matches[0];
    if (tm && tm.tier !== 'fuzzy') { tier = tm.tier; titleRanges = tm.ranges; quality = tm.score; }
    else if (first?.field === 'title' || first?.field === 'name') { tier = tm?.tier ?? 'typo'; titleRanges = tm?.ranges ?? first.ranges; quality = tm?.score ?? 40; }
    else if (first?.field === 'property') tier = 'property';
    else if (first?.field === 'body' || first?.field === 'description') { tier = 'body'; if (tm) titleRanges = tm.ranges; }
    else tier = ctx.terms.length ? 'body' : 'filter';
    quality += 40 * (c.hit.score / (c.hit.score + 8)); // native bm25 → 0..40
  } else if (ctx.terms.length) {
    const km = tm ?? (c.keywords ? matchText(`${c.title} ${c.keywords}`, ctx.terms) : null);
    if (!km) return null;
    tier = tm ? tm.tier : 'fuzzy';
    titleRanges = tm ? tm.ranges : [];
    quality = km.score - (tm ? 0 : 20);
  } else tier = 'filter';

  let score = RANK_TIER[tier] + quality + freshness(c, ctx, recentIdx) + (c.bias ?? 0);
  if (ctx.activeWorkspaceId !== undefined && c.workspaceId !== undefined && (c.workspaceId ?? null) === (ctx.activeWorkspaceId ?? null)) score += 45;
  if (ctx.currentSpaceId && c.spaceId === ctx.currentSpaceId) score += 25;
  if (c.aiActive) score += 35;
  return { ...c, score, tier, titleRanges };
}

/** Merge native hits with JS candidates; dedupe by key (best wins) and sort best first. */
export function rankAll(cands: Candidate[], ctx: RankContext): Ranked[] {
  const recentIdx = new Map<string, { i: number; at: number }>();
  (ctx.recent ?? []).forEach((r, i) => { if (!recentIdx.has(r.id)) recentIdx.set(r.id, { i, at: r.at }); });
  const best = new Map<string, Ranked>();
  for (const c of cands) {
    const r = rankOne(c, ctx, recentIdx);
    if (!r) continue;
    const prev = best.get(r.key);
    if (!prev || prev.score < r.score) best.set(r.key, r);
  }
  return [...best.values()].sort((a, b) => b.score - a.score || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

// ═════════════════════════════════════════════════════════════════════════════
// In-memory index (mock bridge / offline fallback). Mirrors the Rust FTS5 semantics.
// ═════════════════════════════════════════════════════════════════════════════

interface IxProp { name: string; nameF: string; role?: string; type: string; text: string; f: string }
interface IxBlock { i: number; text: string; f: string }
interface IxDoc {
  n: number;
  id: ID;
  kind: HitKind;
  title: string;
  tf: string;
  spaceId: string;
  workspaceId: ID | null;
  parentId: ID | null;
  updatedAt: Millis;
  updatedBy: ID;
  createdBy: ID;
  blocks: IxBlock[];
  props: IxProp[];
  desc: string;
  descF: string;
  hasImage: boolean;
  /** Higher-tier text for the "name" field (spaces/workspaces/files use title as name). */
}

export interface MemoryIndexOptions {
  userName?: (id: ID) => string | undefined;
  now?: () => number;
}

const F_TITLE = 1, F_PROP = 2, F_BODY = 4, F_DESC = 8;

/** Plain text per top-level block (for block-level hits). */
export function blockTexts(content: unknown): { i: number; text: string }[] {
  const doc = content as PMNode | null;
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.content)) return [];
  const out: { i: number; text: string }[] = [];
  doc.content.forEach((b, i) => {
    const text = pmToPlainText({ type: 'doc', content: [b] }).replace(/\s+/g, ' ').trim();
    if (text) out.push({ i, text });
  });
  return out;
}

function docHasImage(content: unknown): boolean {
  let yes = false;
  walkPm(content, (n) => { if (n.type === 'image') { yes = true; return false; } return undefined; });
  return yes;
}

export class MemorySearchIndex {
  private docs: (IxDoc | undefined)[] = [];
  private byId = new Map<ID, number>();
  /** word → doc numbers, per field class. */
  private post = new Map<string, Map<number, number>>();
  private vocab: string[] = [];
  private vocabDirty = true;
  private opts: MemoryIndexOptions;

  constructor(opts: MemoryIndexOptions = {}) { this.opts = opts; }

  get size() { return this.byId.size; }

  /** Rebuild from scratch. */
  rebuild(records: Iterable<AnyRecord>) {
    this.docs = []; this.byId.clear(); this.post.clear(); this.vocabDirty = true;
    const all = new Map<ID, AnyRecord>();
    for (const r of records) all.set(r.id, r);
    for (const r of all.values()) this.add(r, all);
  }

  /** Re-index one record (pass a lookup for parent schema / space workspace). Databases also refresh their rows. */
  upsert(rec: AnyRecord, all: Map<ID, AnyRecord>) {
    this.remove(rec.id);
    this.add(rec, all);
    if (rec.type === 'page' && rec.kind === 'database') {
      for (const r of all.values()) if (r.type === 'page' && r.parentId === rec.id) { this.remove(r.id); this.add(r, all); }
    }
  }

  remove(id: ID) {
    const n = this.byId.get(id);
    if (n === undefined) return;
    this.byId.delete(id);
    this.docs[n] = undefined; // postings are lazily skipped
  }

  private add(r: AnyRecord, all: Map<ID, AnyRecord>) {
    if (r.deleted || r.type === 'settings') return;
    const wsOf = (spaceId: string): ID | null => {
      if (spaceId.startsWith('ws:')) return spaceId.slice(3);
      const sp = all.get(spaceId);
      return sp && sp.type === 'space' ? sp.workspaceId ?? null : null;
    };
    const base = {
      n: this.docs.length, id: r.id, spaceId: r.spaceId, workspaceId: wsOf(r.spaceId), updatedAt: r.updatedAt, updatedBy: r.updatedBy, createdBy: r.createdBy,
      blocks: [] as IxBlock[], props: [] as IxProp[], desc: '', descF: '', hasImage: false, parentId: null as ID | null,
    };
    let doc: IxDoc;
    if (r.type === 'page') {
      const parent = r.parentId ? all.get(r.parentId) : undefined;
      const isRow = !!parent && parent.type === 'page' && parent.kind === 'database' && !parent.deleted;
      const kind: HitKind = r.kind === 'database' ? 'database' : isRow ? 'row' : 'page';
      doc = { ...base, kind, title: r.title, tf: fold(r.title), parentId: r.parentId, hasImage: docHasImage(r.content) };
      doc.blocks = blockTexts(r.content).map((b) => ({ ...b, f: fold(b.text) }));
      if (isRow) {
        const schema = (parent as PageRecord).database;
        for (const p of schema?.properties ?? []) {
          if (p.type === 'title' || p.hidden || p.id.startsWith(SYSTEM_PROP_PREFIX)) continue;
          const v = p.type === 'createdBy' || p.type === 'updatedBy' || p.type === 'createdTime' || p.type === 'updatedTime'
            ? (p.type === 'createdBy' ? [r.createdBy] : p.type === 'updatedBy' ? [r.updatedBy] : { start: p.type === 'createdTime' ? r.createdAt : r.updatedAt, allDay: false })
            : r.props[p.id];
          let text = formatPropertyValue(v, p, { userName: this.opts.userName, pageTitle: (id) => { const x = all.get(id); return x && x.type === 'page' ? x.title : undefined; } });
          if (p.type === 'date' && v && typeof v === 'object' && 'start' in v) text = `${text} ${dateWords(v.start)}`;
          if (p.type === 'files' && Array.isArray(v)) text = v.map((id) => { const a = all.get(id); return a && a.type === 'asset' ? a.name : ''; }).filter(Boolean).join(', ');
          if (!text.trim()) continue;
          doc.props.push({ name: p.name, nameF: fold(p.name), role: p.role, type: p.type, text, f: fold(text) });
        }
      }
    } else if (r.type === 'space' || r.type === 'workspace') {
      doc = { ...base, kind: r.type, title: r.name, tf: fold(r.name), desc: r.description ?? '', descF: fold(r.description ?? '') };
    } else if (r.type === 'asset') {
      doc = { ...base, kind: 'file', title: r.name, tf: fold(r.name), hasImage: r.mime.startsWith('image/') };
    } else return;
    this.docs.push(doc);
    this.byId.set(r.id, doc.n);
    this.vocabDirty = true;
    const addWords = (text: string, field: number) => {
      for (const { w } of words(text)) {
        let m = this.post.get(w);
        if (!m) this.post.set(w, (m = new Map()));
        m.set(doc.n, (m.get(doc.n) ?? 0) | field);
      }
    };
    addWords(doc.tf, F_TITLE);
    for (const p of doc.props) addWords(p.f, F_PROP);
    for (const b of doc.blocks) addWords(b.f, F_BODY);
    if (doc.descF) addWords(doc.descF, F_DESC);
  }

  private getVocab(): string[] {
    if (this.vocabDirty) { this.vocab = [...this.post.keys()]; this.vocabDirty = false; }
    return this.vocab;
  }

  /** Expands a query term to indexed words: exact, prefix/substring (score 1..0.8), typos (0.55). */
  private expand(term: string): Map<string, number> {
    const out = new Map<string, number>();
    for (const w of this.getVocab()) {
      if (w === term) out.set(w, 1);
      else if (w.startsWith(term)) out.set(w, 0.9);
      else if (term.length >= 2 && w.includes(term)) out.set(w, 0.75);
      else if (typoBudget(term)) { const d = typoMatch(term, w); if (d !== null) out.set(w, 0.55 - d * 0.1); }
    }
    return out;
  }

  query(req: SearchRequest): SearchHit[] {
    const limit = req.limit ?? 50;
    const terms = req.text ? words(fold(req.text)).map((w) => w.w) : [];
    const phrases = (req.phrases ?? []).map(fold).filter(Boolean);
    const phraseTerms = phrases.flatMap((p) => words(p).map((w) => w.w));
    const kinds = req.kinds ? new Set(req.kinds) : null;
    const spaces = req.spaceIds ? new Set(req.spaceIds) : null;
    const dbs = req.databaseIds ? new Set(req.databaseIds) : null;
    const by = req.createdBy ? new Set(req.createdBy) : null;
    const propFilters = Object.entries(req.props ?? {}).map(([k, v]) => [fold(k), fold(v)] as const);

    // ── candidate retrieval (inverted index) ──
    let cand: Map<number, number> | null = null; // doc → accumulated weight
    const expansions: Map<string, number>[] = [];
    for (const t of [...terms, ...phraseTerms]) {
      const exp = this.expand(t);
      expansions.push(exp);
      const next = new Map<number, number>();
      for (const [w, q] of exp) {
        const posts = this.post.get(w);
        if (!posts) continue;
        for (const [n, mask] of posts) {
          if (cand && !cand.has(n)) continue;
          const fw = (mask & F_TITLE ? 10 : 0) + (mask & F_DESC ? 4 : 0) + (mask & F_PROP ? 3 : 0) + (mask & F_BODY ? 1 : 0);
          const add = fw * q;
          next.set(n, Math.max(next.get(n) ?? 0, add));
        }
      }
      if (cand) for (const [n, v] of next) next.set(n, v + cand.get(n)!);
      cand = next;
      if (!cand.size) return [];
    }
    if (!cand) { cand = new Map(); for (const d of this.docs) if (d) cand.set(d.n, 0); }

    // ── filters ──
    const now = this.opts.now?.() ?? Date.now();
    const scored: { d: IxDoc; s: number; propHits: { p: IxProp; v: string }[] }[] = [];
    for (const [n, w] of cand) {
      const d = this.docs[n];
      if (!d) continue;
      if (kinds && !kinds.has(d.kind)) continue;
      if (spaces && !spaces.has(d.spaceId) && !(d.kind === 'space' && spaces.has(d.id))) continue;
      if (req.workspaceId !== undefined && d.workspaceId !== (req.workspaceId ?? null)) continue;
      if (dbs && !(d.kind === 'row' && d.parentId && dbs.has(d.parentId))) continue;
      if (by && !by.has(d.createdBy)) continue;
      if (req.updatedAfter !== undefined && d.updatedAt < req.updatedAfter) continue;
      if (req.updatedBefore !== undefined && d.updatedAt >= req.updatedBefore) continue;
      if (req.hasImage && !d.hasImage) continue;
      const propHits: { p: IxProp; v: string }[] = [];
      let ok = true;
      for (const [k, v] of propFilters) {
        const p = d.props.find((p) => (p.nameF === k || p.role === k || p.nameF === `${k}s` || `${p.nameF}s` === k || (p.role === 'priority' && k === 'priority') || (p.role === 'labels' && k === 'labels') || (p.role === 'assignee' && k === 'assignee')) && p.f.includes(v));
        if (!p) { ok = false; break; }
        propHits.push({ p, v });
      }
      if (!ok) continue;
      if (phrases.length) {
        const hay = [d.tf, d.descF, ...d.props.map((p) => p.f), ...d.blocks.map((b) => b.f)];
        if (!phrases.every((ph) => hay.some((h) => h.includes(ph)))) continue;
      }
      const age = Math.max(0, now - d.updatedAt) / 86_400_000;
      scored.push({ d, s: w + 2 * Math.exp(-age / 30), propHits });
    }
    scored.sort((a, b) => b.s - a.s || b.d.updatedAt - a.d.updatedAt);

    // ── details for the top slice (ranges, snippets, block index) ──
    const needles = (exp: Map<string, number>) => [...exp.keys()];
    const allNeedles = [...new Set(expansions.flatMap(needles))].sort((a, b) => b.length - a.length);
    const hits: SearchHit[] = [];
    for (const { d, s, propHits } of scored.slice(0, limit)) {
      const matches: SearchMatch[] = [];
      const termsNeed = [...terms, ...phraseTerms];
      if (termsNeed.length) {
        const tm = matchText(d.title, terms.length ? terms : phraseTerms, { folded: d.tf });
        if (tm) matches.push({ field: d.kind === 'space' || d.kind === 'workspace' || d.kind === 'file' ? 'name' : 'title', text: d.title, ranges: tm.ranges });
        const titleHasAll = !!tm;
        for (const p of d.props) {
          if (matches.length >= 3) break;
          const r = findAll(p.text, allNeedles.filter((x) => x.length >= 2), p.f);
          if (r.length && !propHits.some((h) => h.p === p)) matches.push({ field: 'property', property: p.name, text: p.text, ranges: r });
        }
        if (d.descF) {
          const r = findAll(d.desc, allNeedles, d.descF);
          if (r.length) matches.push({ field: 'description', ...snippet(d.desc, r) });
        }
        // best body block: most distinct terms, phrases honoured
        let bestBlock: { b: IxBlock; r: HitRange[]; k: number } | null = null;
        for (const b of d.blocks) {
          if (phrases.length && !phrases.some((ph) => b.f.includes(ph))) continue;
          let k = 0;
          const rs: HitRange[] = [];
          for (const exp of expansions) {
            const r = findAll(b.text, needles(exp), b.f);
            if (r.length) { k++; rs.push(...r); }
          }
          if (k && (!bestBlock || k > bestBlock.k)) bestBlock = { b, r: mergeRanges(rs), k };
          if (bestBlock && bestBlock.k === expansions.length) break;
        }
        if (bestBlock && (!titleHasAll || matches.length < 3)) {
          const sn = snippet(bestBlock.b.text, bestBlock.r);
          const m: SearchMatch = { field: 'body', text: sn.text, ranges: sn.ranges, blockIndex: bestBlock.b.i };
          if (titleHasAll) matches.push(m); else matches.unshift(m);
        }
      }
      // property filter matches always shown (the "matched in Status: …" badge)
      for (const { p, v } of propHits) matches.unshift({ field: 'property', property: p.name, text: p.text, ranges: findAll(p.text, [v], p.f) });
      if (!matches.length && d.blocks[0] && !termsNeed.length) {
        const sn = snippet(d.blocks[0].text, []);
        matches.push({ field: 'body', text: sn.text, ranges: [], blockIndex: d.blocks[0].i });
      }
      hits.push({
        id: d.id, kind: d.kind, title: d.title, spaceId: d.spaceId, parentId: d.parentId,
        score: Math.round(s * 100) / 100, matches: matches.slice(0, 3), updatedAt: d.updatedAt, updatedBy: d.updatedBy,
      });
    }
    return hits;
  }
}

function dateWords(t: number): string {
  const d = new Date(t);
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `${iso} ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${d.toLocaleDateString('en-US', { month: 'long' })}`;
}

// ═════════════════════════════════════════════════════════════════════════════
// Helpers for UIs
// ═════════════════════════════════════════════════════════════════════════════

/** Is this database a task list (has status/done/due roles)? */
export function isTaskDatabase(schema: DatabaseSchema | null | undefined): boolean {
  return !!schema && !!(getRoleProperty(schema, 'status') || getRoleProperty(schema, 'done') || getRoleProperty(schema, 'due'));
}
/** Heuristic: a bug tracker (template id or a title mentioning bugs/issues). */
export function isBugDatabase(page: Pick<PageRecord, 'template' | 'title' | 'database'>): boolean {
  return page.template === 'bugs' || /\b(bugs?|issues?|defects?)\b/i.test(page.title);
}
/** Classify a hit for UI grouping. */
export function resultKindOf(hit: SearchHit, parent: PageRecord | undefined): ResultKind {
  if (hit.kind === 'row') return parent?.database && isTaskDatabase(parent.database) ? 'task' : 'row';
  return hit.kind;
}
/** Values shown for a property (helper for `suggest()` value pools). */
export function optionNames(schema: DatabaseSchema, pred: (p: PropertyDef) => boolean): string[] {
  return schema.properties.filter(pred).flatMap((p) => p.options?.map((o) => o.name) ?? []);
}
