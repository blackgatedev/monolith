// ─────────────────────────────────────────────────────────────────────────────
// Structural 3-way merge of a record field (used by the server for page `props`, `database`, settings objects…).
//
// Record fields sync with field-level LWW, which is too coarse for map-like fields: two people editing
// different cells of one row (both writing `props`), or one adding a property while another renames a view
// (both writing `database`), would make the later write replace the whole object and silently drop the other
// edit. So a writer also sends `Mutation.base[field]` (the value it started from) and the server merges:
//   • only what the writer changed (next vs base) is applied onto the current value;
//   • plain objects merge per key, recursively;
//   • arrays of objects with string `id`s (properties, views, options, row templates, filters with ids…)
//     merge per item (by id) and keep both sides' inserts and order changes;
//   • arrays of unique strings (multi-select values, people, relations, pinned ids) merge as sets;
//   • anything else, and real conflicts (both sides changed the same leaf), go to the LWW winner
//     (`preferNext` = the writer's timestamp wins the field).
// ─────────────────────────────────────────────────────────────────────────────
import { canon } from './collab';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const eq = (a: unknown, b: unknown) => canon(a) === canon(b);

function isIdArray(v: unknown): v is { id: string }[] {
  if (!Array.isArray(v)) return false;
  const seen = new Set<string>();
  for (const x of v) {
    if (!isObj(x) || typeof x.id !== 'string' || seen.has(x.id)) return false;
    seen.add(x.id);
  }
  return true;
}
function isStringSet(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string') && new Set(v).size === v.length;
}

/** `primary` order, then items only `secondary` has, each placed right after its nearest kept predecessor (trailing ones at the end). */
function weave(primary: string[], secondary: string[], keep: (id: string) => boolean): string[] {
  const out = primary.filter(keep);
  const at = new Set(out);
  secondary.forEach((id, i) => {
    if (at.has(id) || !keep(id)) return;
    // trailing items (nothing after them in `secondary` is placed) go to the end
    if (!secondary.slice(i + 1).some((x) => at.has(x))) { out.push(id); at.add(id); return; }
    let pos = 0;
    for (let j = i - 1; j >= 0; j--) { const k = out.indexOf(secondary[j]!); if (k >= 0) { pos = k + 1; break; } }
    out.splice(pos, 0, id);
    at.add(id);
  });
  return out;
}

/** True when the ids both arrays share appear in a different relative order. */
function reordered(a: string[], b: string[]): boolean {
  const inB = new Set(b);
  const inA = new Set(a);
  const x = a.filter((id) => inB.has(id));
  const y = b.filter((id) => inA.has(id));
  return x.some((id, i) => id !== y[i]);
}

function mergeIdArrays(base: { id: string }[], cur: { id: string }[], next: { id: string }[], preferNext: boolean): { id: string }[] {
  const B = new Map(base.map((x) => [x.id, x]));
  const C = new Map(cur.map((x) => [x.id, x]));
  const N = new Map(next.map((x) => [x.id, x]));
  const items = new Map<string, { id: string }>();
  for (const id of new Set([...C.keys(), ...N.keys(), ...B.keys()])) {
    const b = B.get(id), c = C.get(id), n = N.get(id);
    if (b && !n) {
      // the writer deleted it: keep only a version someone else changed meanwhile, if they win the conflict
      if (c && !eq(c, b) && !preferNext) items.set(id, c);
      continue;
    }
    if (b && !c) {
      // someone else deleted it: the writer's edit of it resurrects it only if the writer wins
      if (n && !eq(n, b) && preferNext) items.set(id, n);
      continue;
    }
    if (!b) { items.set(id, (c && n ? merge3(undefined, c, n, preferNext) : (n ?? c)) as { id: string }); continue; }
    items.set(id, merge3(b, c, n, preferNext) as { id: string });
  }
  const ids = (a: { id: string }[]) => a.map((x) => x.id);
  const writerReordered = reordered(ids(base), ids(next));
  const otherReordered = reordered(ids(base), ids(cur));
  const order = writerReordered && (preferNext || !otherReordered)
    ? weave(ids(next), ids(cur), (id) => items.has(id))
    : weave(ids(cur), ids(next), (id) => items.has(id));
  return order.map((id) => items.get(id)!);
}

/**
 * Merge the writer's change (`base` → `next`) into the current value `cur`. `preferNext`: the writer wins
 * conflicting leaves (its timestamp beats the field's). `undefined` means "absent".
 */
export function merge3(base: unknown, cur: unknown, next: unknown, preferNext: boolean): unknown {
  if (eq(next, base)) return cur; // the writer didn't touch it
  if (eq(cur, base) || eq(cur, next)) return next; // nobody else did (or both did the same)
  if (isObj(next) && isObj(cur) && (isObj(base) || base === undefined || base === null)) {
    const b = isObj(base) ? base : {};
    const out: Obj = {};
    for (const k of new Set([...Object.keys(cur), ...Object.keys(next), ...Object.keys(b)])) {
      const v = merge3(b[k], cur[k], next[k], preferNext);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  if (isIdArray(next) && isIdArray(cur) && (isIdArray(base) || base === undefined || base === null)) {
    return mergeIdArrays(isIdArray(base) ? base : [], cur, next, preferNext);
  }
  if (isStringSet(next) && isStringSet(cur) && (isStringSet(base) || base === undefined || base === null)) {
    const b = new Set(isStringSet(base) ? base : []);
    const n = new Set(next);
    const removed = new Set([...b].filter((x) => !n.has(x)));
    const added = next.filter((x) => !b.has(x));
    const out = cur.filter((x) => !removed.has(x));
    for (const x of added) if (!out.includes(x)) out.push(x);
    return out;
  }
  return preferNext ? next : cur;
}

/**
 * Map-like fields that merge structurally (writers send `Mutation.base` for them). Atomic values such as an
 * icon or banner object must NOT be merged key by key (that could mix two icons), so this is an allowlist.
 */
export const MERGE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  page: ['props', 'database'],
  workspace: ['features'],
  settings: ['home', 'workspaceHomes', 'pinned', 'recent', 'theme', 'notifications', 'google', 'workspaceGoogle', 'calendarFeeds'],
};

/** `Mutation.base` for a patch of an existing record (undefined when nothing in it merges). */
export function mergeBaseFor(type: string, prev: Record<string, unknown> | null | undefined, patch: Record<string, unknown>): Record<string, unknown> | undefined {
  const fields = MERGE_FIELDS[type];
  if (!prev || !fields || 'createdAt' in patch) return undefined;
  let base: Record<string, unknown> | undefined;
  for (const k of fields) {
    if (!(k in patch)) continue;
    const v = patch[k];
    if (!v || typeof v !== 'object') continue;
    (base ??= {})[k] = prev[k] ?? null;
  }
  return base;
}
