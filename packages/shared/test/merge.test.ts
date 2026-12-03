// 3-way merge of structured record fields (row props, database schema, settings maps): concurrent edits of
// different cells / properties / views / options must all survive; real conflicts go to the LWW winner.
// Run: npx tsx packages/shared/test/merge.test.ts
import { canon } from '../src/collab.ts';
import { merge3, mergeBaseFor } from '../src/merge.ts';

let failures = 0;
const check = (c: unknown, msg: string, info?: unknown) => {
  if (!c) { failures++; console.log(`✗ ${msg}`, info !== undefined ? JSON.stringify(info) : ''); } else console.log(`✓ ${msg}`);
};
const eq = (a: unknown, b: unknown) => canon(a) === canon(b);

// ── row props: different cells ──
{
  const base = { status: 'todo', due: { start: 1 }, tags: ['a'] };
  const cur = { ...base, due: { start: 2 } }; // someone else rescheduled
  const next = { ...base, status: 'done' }; // writer changed the status
  const m = merge3(base, cur, next, true);
  check(eq(m, { status: 'done', due: { start: 2 }, tags: ['a'] }), 'props: different cells both kept', m);
  check(eq(merge3(base, cur, next, false), m), 'props: same result when the writer loses the field LWW (no conflict)');
}
// conflict on the same cell → LWW winner
{
  const base = { status: 'todo' };
  check(eq(merge3(base, { status: 'doing' }, { status: 'done' }, true), { status: 'done' }), 'props: same cell, writer wins');
  check(eq(merge3(base, { status: 'doing' }, { status: 'done' }, false), { status: 'doing' }), 'props: same cell, writer loses');
}
// writer cleared a cell / added a new cell
{
  const m = merge3({ a: 1, b: 2 }, { a: 1, b: 2, c: 3 }, { a: 1 }, true);
  check(eq(m, { a: 1, c: 3 }), 'props: delete of one key + concurrent add of another', m);
}
// multi-select / people / relation values merge as sets
{
  const m = merge3({ tags: ['a', 'b'] }, { tags: ['a', 'b', 'c'] }, { tags: ['b', 'd'] }, true);
  check(eq(m, { tags: ['b', 'c', 'd'] }), 'string sets: writer removed a, added d; other added c', m);
}

// ── database schema ──
const P = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, type: 'text', ...extra });
const V = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, type: 'table', filters: [], filterMode: 'and', sorts: [], ...extra });
{
  const base = { properties: [P('title', 'Name'), P('p1', 'One')], views: [V('v1', 'Table')], activeViewId: 'v1' };
  const cur = { ...base, views: [V('v1', 'Renamed by B')] }; // B renamed the view
  const next = { ...base, properties: [...base.properties, P('p2', 'Added by A')] }; // A added a property
  const m = merge3(base, cur, next, false) as typeof base;
  check(m.properties.length === 3 && m.properties[2]!.name === 'Added by A' && m.views[0]!.name === 'Renamed by B', 'database: add property + rename view both kept', m);
}
{
  // concurrent: A renames p1, B adds option to p1 (both inside the same property)
  const base = { properties: [P('p1', 'One', { options: [{ id: 'o1', name: 'Red', color: 'red' }] })], views: [], activeViewId: 'v1' };
  const cur = { ...base, properties: [P('p1', 'One', { options: [{ id: 'o1', name: 'Red', color: 'red' }, { id: 'o2', name: 'Blue', color: 'blue' }] })] };
  const next = { ...base, properties: [P('p1', 'Renamed', { options: [{ id: 'o1', name: 'Red', color: 'pink' }] })] };
  const m = merge3(base, cur, next, true) as typeof base;
  const p1 = m.properties[0] as ReturnType<typeof P> & { options: { id: string; color: string }[] };
  check(p1.name === 'Renamed' && p1.options.length === 2 && p1.options[0]!.color === 'pink' && p1.options[1]!.id === 'o2', 'database: rename + recolor option + concurrent new option', m);
}
{
  // A deletes property p2 while B adds p3 after it
  const base = { properties: [P('p1', '1'), P('p2', '2')] };
  const cur = { properties: [P('p1', '1'), P('p2', '2'), P('p3', '3')] };
  const next = { properties: [P('p1', '1')] };
  const m = merge3(base, cur, next, true) as typeof base;
  check(eq(m.properties.map((p) => p.id), ['p1', 'p3']), 'database: delete + concurrent add', m);
}
{
  // A reorders views, B adds one at the end
  const base = { views: [V('a', 'A'), V('b', 'B'), V('c', 'C')] };
  const cur = { views: [...base.views, V('d', 'D')] };
  const next = { views: [V('c', 'C'), V('a', 'A'), V('b', 'B')] };
  const m = merge3(base, cur, next, true) as typeof base;
  check(eq(m.views.map((v) => v.id), ['c', 'a', 'b', 'd']), 'database: reorder + concurrent append', m);
}
{
  // deleted by one side, edited by the other: the LWW winner decides
  const base = { views: [V('a', 'A'), V('b', 'B')] };
  const edited = { views: [V('a', 'A'), V('b', 'B edited')] };
  const deleted = { views: [V('a', 'A')] };
  check(eq((merge3(base, edited, deleted, true) as typeof base).views.map((v) => v.id), ['a']), 'delete (writer wins) beats concurrent edit');
  check(eq((merge3(base, edited, deleted, false) as typeof base).views.map((v) => v.id), ['a', 'b']), 'concurrent edit beats delete when the writer loses');
}
// untouched by the writer → current value wins regardless of ts
check(eq(merge3({ a: 1 }, { a: 2 }, { a: 1 }, true), { a: 2 }), 'writer did not touch → current kept even when the writer wins LWW');

// ── base computation ──
check(eq(mergeBaseFor('page', { props: { a: 1 }, title: 'x' }, { props: { a: 2 }, title: 'y' }), { props: { a: 1 } }), 'mergeBaseFor: page props only');
check(mergeBaseFor('page', { icon: { type: 'emoji', value: 'x' } }, { icon: { type: 'lucide', name: 'Y' } }) === undefined, 'mergeBaseFor: atomic icon never merged');
check(mergeBaseFor('page', undefined, { props: {} }) === undefined, 'mergeBaseFor: no prev → none');
check(mergeBaseFor('page', { props: {} }, { props: {}, createdAt: 1 }) === undefined, 'mergeBaseFor: full-record create → none');
check(eq(mergeBaseFor('page', { database: null }, { database: { properties: [] } }), { database: null }), 'mergeBaseFor: null base kept');

console.log(failures ? `\n${failures} failure(s)` : '\nall merge checks passed');
process.exit(failures ? 1 : 0);
