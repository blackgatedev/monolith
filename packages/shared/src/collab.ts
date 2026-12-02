// ─────────────────────────────────────────────────────────────────────────────
// Real-time page bodies (Yjs). Used by the desktop editor, the server and both MCP hosts.
//
// A page body is the Y.XmlFragment `Y_FIELD` of a per-page Y.Doc, encoded exactly like
// @tiptap/y-tiptap (y-prosemirror) does it:
//   • element node  → Y.XmlElement(node.type) with one attribute per non-null attr
//   • text run      → one Y.XmlText per run of adjacent text nodes; marks become formatting
//                     attributes { [markName]: markAttrs }
// so the TipTap Collaboration extension renders what the server/MCP wrote and vice versa.
//
// `PageRecord.content` (ProseMirror JSON) stays as a derived snapshot (`fragmentToPm`).
//
// Seeding (migration of pages that only have JSON content) is deterministic: the seed update is
// produced by a Y.Doc whose clientID is a hash of (pageId, content), so two parties that seed the
// same content independently (two clients offline, or a client and the server) produce identical
// Yjs items and merging them is a no-op instead of duplicating the body.
//
// `applyPmToDoc` writes a target JSON document into a live Y.Doc as a minimal change (common
// prefix/suffix per container, character-level diffs inside text), optionally as a 3-way merge
// against the `base` the writer started from, so AI/legacy writes merge with people typing.
// ─────────────────────────────────────────────────────────────────────────────
import * as Y from 'yjs';
import type { PMDoc, PMMark, PMNode } from './markdown';

/** Name of the XmlFragment holding the body (TipTap Collaboration's default `field`). */
export const Y_FIELD = 'default';
export const EMPTY_PM_DOC: PMDoc = { type: 'doc', content: [{ type: 'paragraph' }] };

type Attrs = Record<string, unknown>;
type Run = { insert: string; attributes: Attrs };
interface TextShape { k: 't'; runs: Run[] }
interface ElShape { k: 'e'; name: string; attrs: Attrs; children: Shape[] }
type Shape = TextShape | ElShape;
type YChild = Y.XmlElement | Y.XmlText;

// ── base64 (browser + node) ─────────────────────────────────────────────────
export function toB64(u8: Uint8Array): string {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000) as unknown as number[]);
  return btoa(s);
}
export function fromB64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ── canonical JSON (key order and null-valued keys don't matter) ────────────
export function canon(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== null && o[k] !== undefined).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canon(o[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}

const hashedMark = /(.*)(--[a-zA-Z0-9+/=]{8})$/;
const markName = (attr: string) => hashedMark.exec(attr)?.[1] ?? attr;

function cleanAttrs(a: Attrs | undefined): Attrs {
  const out: Attrs = {};
  if (a) for (const k of Object.keys(a)) if (a[k] !== null && a[k] !== undefined && k !== 'ychange') out[k] = a[k];
  return out;
}
function marksToAttrs(marks: PMMark[] | undefined): Attrs {
  const out: Attrs = {};
  for (const m of marks ?? []) if (m && typeof m.type === 'string' && m.type !== 'ychange') out[m.type] = m.attrs ?? {};
  return out;
}

/** Merge adjacent runs with identical formatting and drop empty ones (what Y.Text#toDelta yields). */
function normRuns(runs: Run[]): Run[] {
  const out: Run[] = [];
  let prevKey = '';
  for (const r of runs) {
    if (!r.insert) continue;
    const key = canon(r.attributes);
    const last = out[out.length - 1];
    if (last && key === prevKey) last.insert += r.insert;
    else { out.push({ insert: r.insert, attributes: r.attributes }); prevKey = key; }
  }
  return out;
}

// ── PM JSON → shape ─────────────────────────────────────────────────────────
function shapeChildrenOfPm(content: PMNode[] | undefined): Shape[] {
  const out: Shape[] = [];
  let runs: Run[] | null = null;
  for (const n of content ?? []) {
    if (!n || typeof n !== 'object') continue;
    if (n.type === 'text') {
      if (typeof n.text !== 'string' || !n.text) continue;
      (runs ??= []).push({ insert: n.text, attributes: marksToAttrs(n.marks) });
      continue;
    }
    if (runs) { out.push({ k: 't', runs: normRuns(runs) }); runs = null; }
    out.push(shapeOfPm(n));
  }
  if (runs) out.push({ k: 't', runs: normRuns(runs) });
  return out;
}
function shapeOfPm(n: PMNode): ElShape {
  return { k: 'e', name: String(n.type), attrs: cleanAttrs(n.attrs), children: shapeChildrenOfPm(n.content) };
}

// ── Y → shape / PM JSON ─────────────────────────────────────────────────────
function shapeOfY(t: YChild): Shape {
  if (t instanceof Y.XmlText) {
    const runs: Run[] = [];
    for (const d of t.toDelta() as { insert: unknown; attributes?: Attrs }[]) {
      if (typeof d.insert !== 'string') continue;
      const attributes: Attrs = {};
      for (const [k, v] of Object.entries(d.attributes ?? {})) attributes[markName(k)] = v;
      runs.push({ insert: d.insert, attributes });
    }
    return { k: 't', runs: normRuns(runs) };
  }
  return { k: 'e', name: t.nodeName, attrs: cleanAttrs(t.getAttributes() as Attrs), children: (t.toArray() as YChild[]).map(shapeOfY) };
}

function pmOfShape(s: Shape): PMNode | PMNode[] {
  if (s.k === 't') {
    return s.runs.map((r) => {
      const node: PMNode = { type: 'text', text: r.insert };
      const keys = Object.keys(r.attributes);
      if (keys.length) node.marks = keys.map((k) => {
        const a = r.attributes[k] as Attrs | null;
        const m: PMMark = { type: k };
        if (a && typeof a === 'object' && Object.keys(a).length) m.attrs = a;
        return m;
      });
      return node;
    });
  }
  const node: PMNode = { type: s.name };
  if (Object.keys(s.attrs).length) node.attrs = s.attrs;
  if (s.children.length) node.content = s.children.flatMap((c) => pmOfShape(c));
  return node;
}

/** ProseMirror JSON of a body fragment (same output as y-tiptap's yXmlFragmentToProsemirrorJSON). */
export function fragmentToPm(frag: Y.XmlFragment): PMDoc {
  return { type: 'doc', content: (frag.toArray() as YChild[]).flatMap((c) => pmOfShape(shapeOfY(c))) };
}
export const docToPm = (doc: Y.Doc): PMDoc => fragmentToPm(doc.getXmlFragment(Y_FIELD));

/** A valid ProseMirror doc for any stored `content` value (null/garbage → one empty paragraph). */
export function normalizePmDoc(content: unknown): PMDoc {
  const c = content as PMDoc | null;
  if (!c || typeof c !== 'object' || c.type !== 'doc' || !Array.isArray(c.content) || !c.content.length) return EMPTY_PM_DOC;
  return c;
}

/** True when two PM docs are the same body (ignores key order, null attrs and run splits). */
export function samePmContent(a: unknown, b: unknown): boolean {
  const ka = shapeChildrenOfPm(normalizePmDoc(a).content).map(canon).join('\n');
  const kb = shapeChildrenOfPm(normalizePmDoc(b).content).map(canon).join('\n');
  return ka === kb;
}

// ── shape → new Y types ─────────────────────────────────────────────────────
function toY(s: Shape): YChild {
  if (s.k === 't') {
    const t = new Y.XmlText();
    t.applyDelta(s.runs.map((r) => ({ insert: r.insert, attributes: { ...r.attributes } })));
    return t;
  }
  const el = new Y.XmlElement(s.name);
  for (const k of Object.keys(s.attrs).sort()) el.setAttribute(k, s.attrs[k] as string);
  if (s.children.length) el.insert(0, s.children.map(toY));
  return el;
}

// ── deterministic seeding ───────────────────────────────────────────────────
function fnv32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
/** clientID used for the seed of (pageId, content). Never 0. */
export function seedClientId(pageId: string, content: unknown): number {
  const key = shapeChildrenOfPm(normalizePmDoc(content).content).map(canon).join('\n');
  return (fnv32(pageId + '\u0000' + key) || 1) >>> 0;
}
/**
 * The Yjs update that seeds a page body from its JSON content. Pure: the same (pageId, content)
 * always yields byte-identical updates, so independent seeds merge without duplication.
 */
export function seedUpdate(pageId: string, content: unknown): Uint8Array {
  const d = new Y.Doc({ gc: false });
  d.clientID = seedClientId(pageId, content);
  const shapes = shapeChildrenOfPm(normalizePmDoc(content).content);
  d.transact(() => { d.getXmlFragment(Y_FIELD).insert(0, shapes.map(toY)); });
  const u = Y.encodeStateAsUpdate(d);
  d.destroy();
  return u;
}

// ── minimal application ─────────────────────────────────────────────────────
type Parent = Y.XmlFragment | Y.XmlElement;

function syncChildren(parent: Parent, next: Shape[], curShapes?: Shape[]) {
  const ys = parent.toArray() as YChild[];
  const cur = curShapes ?? ys.map(shapeOfY);
  const ck = cur.map(canon);
  const nk = next.map(canon);
  let p = 0;
  while (p < ck.length && p < nk.length && ck[p] === nk[p]) p++;
  let s = 0;
  while (s < ck.length - p && s < nk.length - p && ck[ck.length - 1 - s] === nk[nk.length - 1 - s]) s++;
  const m = ck.length - p - s;
  const n = nk.length - p - s;
  const pairs = Math.min(m, n);
  for (let i = 0; i < pairs; i++) patch(parent, p + i, ys[p + i]!, cur[p + i]!, next[p + i]!);
  if (m > n) parent.delete(p + n, m - n);
  else if (n > m) parent.insert(p + m, next.slice(p + m, p + n).map(toY));
}

function patch(parent: Parent, index: number, y: YChild, cur: Shape, next: Shape) {
  if (y instanceof Y.XmlText && cur.k === 't' && next.k === 't') return patchText(y, cur.runs, next.runs);
  if (y instanceof Y.XmlElement && cur.k === 'e' && next.k === 'e' && y.nodeName === next.name) {
    for (const k of Object.keys(cur.attrs)) if (!(k in next.attrs)) y.removeAttribute(k);
    for (const k of Object.keys(next.attrs)) if (canon(cur.attrs[k]) !== canon(next.attrs[k])) y.setAttribute(k, next.attrs[k] as string);
    syncChildren(y, next.children, cur.children);
    return;
  }
  parent.delete(index, 1);
  parent.insert(index, [toY(next)]);
}

function flat(runs: Run[]): { text: string; fmt: string[]; attrs: Attrs[] } {
  let text = '';
  const fmt: string[] = [];
  const attrs: Attrs[] = [];
  for (const r of runs) {
    const k = canon(r.attributes);
    text += r.insert;
    for (let i = 0; i < r.insert.length; i++) { fmt.push(k); attrs.push(r.attributes); }
  }
  return { text, fmt, attrs };
}
const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

function patchText(y: Y.XmlText, curRuns: Run[], nextRuns: Run[]) {
  const a = flat(curRuns);
  const b = flat(nextRuns);
  let p = 0;
  while (p < a.text.length && p < b.text.length && a.text[p] === b.text[p] && a.fmt[p] === b.fmt[p]) p++;
  if (p > 0 && isHigh(a.text.charCodeAt(p - 1))) p--;
  let s = 0;
  while (s < a.text.length - p && s < b.text.length - p
    && a.text[a.text.length - 1 - s] === b.text[b.text.length - 1 - s] && a.fmt[a.fmt.length - 1 - s] === b.fmt[b.fmt.length - 1 - s]) s++;
  if (s > 0 && isLow(a.text.charCodeAt(a.text.length - s))) s--;
  const del = a.text.length - p - s;
  if (del > 0) y.delete(p, del);
  let pos = p;
  let i = p;
  const end = b.text.length - s;
  while (i < end) {
    let j = i + 1;
    while (j < end && b.fmt[j] === b.fmt[i]) j++;
    y.insert(pos, b.text.slice(i, j), { ...b.attrs[i]! });
    pos += j - i;
    i = j;
  }
}

/** Longest-common-subsequence map a→b over string keys (index in b, or -1). */
function lcsMap(a: string[], b: string[]): Int32Array {
  const map = new Int32Array(a.length).fill(-1);
  let lo = 0;
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) { map[lo] = lo; lo++; }
  let ea = a.length, eb = b.length;
  while (ea > lo && eb > lo && a[ea - 1] === b[eb - 1]) { ea--; eb--; map[ea] = eb; }
  const n = ea - lo, m = eb - lo;
  if (!n || !m) return map;
  if (n * m > 4_000_000) {
    // Huge disjoint middles: match identical keys greedily in order (good enough, bounded cost).
    let j = lo;
    for (let i = lo; i < ea; i++) for (let k = j; k < eb; k++) if (a[i] === b[k]) { map[i] = k; j = k + 1; break; }
    return map;
  }
  const dp = new Uint32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * (m + 1) + j] = a[lo + i] === b[lo + j] ? dp[(i + 1) * (m + 1) + j + 1]! + 1 : Math.max(dp[(i + 1) * (m + 1) + j]!, dp[i * (m + 1) + j + 1]!);
    }
  }
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[lo + i] === b[lo + j]) { map[lo + i] = lo + j; i++; j++; }
    else if (dp[(i + 1) * (m + 1) + j]! >= dp[i * (m + 1) + j + 1]!) i++;
    else j++;
  }
  return map;
}

/**
 * 3-way merge of top-level blocks. The writer turned `base` into `next`; meanwhile the live body
 * became `cur`. Blocks the writer didn't touch keep their live version; inside the region the
 * writer replaced, live blocks that changed since `base` (someone typing) are kept, before the
 * writer's blocks, so nothing typed is lost.
 */
function merge3(base: Shape[], cur: Shape[], next: Shape[]): Shape[] {
  const bk = base.map(canon), ck = cur.map(canon), nk = next.map(canon);
  let ps = 0;
  while (ps < bk.length && ps < nk.length && bk[ps] === nk[ps]) ps++;
  let ss = 0;
  while (ss < bk.length - ps && ss < nk.length - ps && bk[bk.length - 1 - ss] === nk[nk.length - 1 - ss]) ss++;
  if (ps === bk.length && ps === nk.length) return cur; // writer changed nothing
  const map = lcsMap(bk, ck);
  let cs = 0;
  for (let i = ps - 1; i >= 0; i--) if (map[i]! >= 0) { cs = map[i]! + 1; break; }
  let ce = ck.length;
  for (let i = bk.length - ss; i < bk.length; i++) if (map[i]! >= 0) { ce = map[i]!; break; }
  if (ce < cs) ce = cs;
  const mapped = new Set<number>();
  for (let i = ps; i < bk.length - ss; i++) if (map[i]! >= 0) mapped.add(map[i]!);
  const kept: Shape[] = [];
  for (let j = cs; j < ce; j++) if (!mapped.has(j)) kept.push(cur[j]!);
  return [...cur.slice(0, cs), ...kept, ...next.slice(ps, next.length - ss), ...cur.slice(ce)];
}

/**
 * Write `target` (PM JSON doc) into the body of `doc` as one Yjs transaction with `origin`.
 * With `base` (the content the writer read before editing) the change is merged 3-way with
 * whatever happened since; without it the body becomes exactly `target`. Returns true if
 * anything changed.
 */
export function applyPmToDoc(doc: Y.Doc, target: unknown, opts: { base?: unknown; origin?: unknown } = {}): boolean {
  const frag = doc.getXmlFragment(Y_FIELD);
  const cur = (frag.toArray() as YChild[]).map(shapeOfY);
  let next = shapeChildrenOfPm(normalizePmDoc(target).content);
  if (opts.base !== undefined && opts.base !== null) next = merge3(shapeChildrenOfPm(normalizePmDoc(opts.base).content), cur, next);
  if (cur.map(canon).join('\n') === next.map(canon).join('\n')) return false;
  doc.transact(() => syncChildren(frag, next, cur), opts.origin ?? null);
  return true;
}

/** Fresh Y.Doc holding `content` (via the deterministic seed). */
export function docFromPm(pageId: string, content: unknown): Y.Doc {
  const d = new Y.Doc();
  Y.applyUpdate(d, seedUpdate(pageId, content), 'seed');
  return d;
}

/** True when an update carries no structs and no deletions (e.g. an empty diff). */
export function isEmptyUpdate(u: Uint8Array): boolean {
  // Y.encodeStateAsUpdate of nothing is [0, 0] (0 struct groups, 0 delete-set clients).
  return u.length <= 2;
}

// ── user colors (cursors, avatars) ──────────────────────────────────────────
export const USER_COLORS = [
  '#e5484d', '#f76b15', '#ffc53d', '#46a758', '#12a594', '#00a2c7',
  '#3e63dd', '#6e56cf', '#ab4aba', '#d6409f', '#a18072', '#8e8c99',
] as const;
/** Stable per-user color (same on every device and on the server). */
export function userColor(userId: string): string {
  return USER_COLORS[fnv32(userId) % USER_COLORS.length]!;
}

export { Y };
