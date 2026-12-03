// List reordering helpers (ui/reorder.ts) used by pins, spaces and the workspace switcher, plus the settings
// merge rules that make unpinning / reordering stick across devices.
// Run:  npx tsx --tsconfig desktop/tsconfig.json desktop/test/reorder.test.ts
import { merge3 } from '@monolith/shared';
import { applyOrder, moveInList, stepInList } from '../src/ui/reorder.ts';

let passed = 0, failed = 0;
function ok(name: string, cond: unknown, info?: unknown) {
  if (cond) { passed++; return; }
  failed++;
  console.log(`✗ ${name}`, info !== undefined ? JSON.stringify(info) : '');
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// moveInList
ok('move before', eq(moveInList(['a', 'b', 'c'], 'c', 'a', 'before'), ['c', 'a', 'b']));
ok('move after', eq(moveInList(['a', 'b', 'c'], 'a', 'c', 'after'), ['b', 'c', 'a']));
ok('move after middle', eq(moveInList(['a', 'b', 'c', 'd'], 'a', 'b', 'after'), ['b', 'a', 'c', 'd']));
ok('move onto itself is a no-op', eq(moveInList(['a', 'b'], 'a', 'a', 'before'), ['a', 'b']));
ok('unknown target is a no-op', eq(moveInList(['a', 'b'], 'a', 'x', 'before'), ['a', 'b']));
ok('returns a copy', (() => { const l = ['a', 'b']; return moveInList(l, 'a', 'a', 'after') !== l; })());

// stepInList: hidden ids (deleted / not synced pins) keep their slots
const all = ['a', 'ghost', 'b', 'c'];
const visible = ['a', 'b', 'c'];
ok('step down skips hidden', eq(stepInList(all, visible, 'a', 1), ['ghost', 'b', 'a', 'c']), stepInList(all, visible, 'a', 1));
ok('step up', eq(stepInList(all, visible, 'c', -1), ['a', 'ghost', 'c', 'b']));
ok('step past the top', stepInList(all, visible, 'a', -1) === null);
ok('step past the bottom', stepInList(all, visible, 'c', 1) === null);
ok('step unknown id', stepInList(all, visible, 'zz', 1) === null);

// applyOrder (workspace switcher order: listed ids first, the rest in default order)
const ws = [{ id: 'acme' }, { id: 'black' }, { id: 'zeph' }];
ok('no order → default', eq(applyOrder(ws, undefined).map((w) => w.id), ['acme', 'black', 'zeph']));
ok('order first', eq(applyOrder(ws, ['zeph', 'acme']).map((w) => w.id), ['zeph', 'acme', 'black']));
ok('stale ids ignored', eq(applyOrder(ws, ['gone', 'black']).map((w) => w.id), ['black', 'acme', 'zeph']));

// settings.pinned merge on the server (string set): an unpin from one device survives a concurrent pin elsewhere
ok('unpin sticks against a concurrent pin', eq(merge3(['welcome', 'tasks'], ['welcome', 'tasks', 'roadmap'], ['tasks'], true), ['tasks', 'roadmap']));
ok('reorder with no concurrent change applies', eq(merge3(['a', 'b', 'c'], ['a', 'b', 'c'], ['c', 'a', 'b'], true), ['c', 'a', 'b']));
ok('unpinning a starter pin does not re-add it', eq(merge3(['welcome'], ['welcome'], [], true), []));

console.log(`${failed ? '✗' : '✓'} reorder: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
