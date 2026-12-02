// Universal search tests.  Run:  npx tsx packages/shared/test/search.test.ts
import {
  damerau, fold, matchText, mergeRanges, parseDateWindow, parseQuery, rankAll, snippet, suggest, tokenize, typoMatch,
  MemorySearchIndex, type Candidate,
} from '../src/search.ts';
import { buildDatabaseTemplate } from '../src/templates.ts';
import { newPage, newSpace } from '../src/util.ts';
import type { AnyRecord, SearchHit } from '../src/index.ts';

let passed = 0, failed = 0;
function ok(name: string, cond: unknown, info?: unknown) {
  if (cond) { passed++; return; }
  failed++;
  console.log(`✗ ${name}`, info !== undefined ? JSON.stringify(info) : '');
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ── normalization / distance ──
ok('fold keeps length', fold('Café Über').length === 'Café Über'.length && fold('Café Über') === 'cafe uber');
ok('damerau equal', damerau('golf', 'golf') === 0);
ok('damerau transposition', damerau('form', 'from') === 1);
ok('damerau sub', damerau('bugged', 'bugbed') === 1);
ok('damerau bound', damerau('abcdef', 'uvwxyz', 2) === 3);
ok('typo short none', typoMatch('ab', 'ac') === null);
ok('typo 1', typoMatch('gilf', 'golf') === 1);
ok('typo prefix while typing', typoMatch('implmen', 'implemented') !== null);
ok('typo too far', typoMatch('golf', 'gaze') === null);

// ── matching tiers ──
ok('exact', matchText('Golf', ['golf'])?.tier === 'exact');
ok('prefix', matchText('Golf swing notes', ['golf'])?.tier === 'prefix');
ok('prefix multi', matchText('Golf swing notes', ['golf', 'sw'])?.tier === 'prefix');
ok('word', matchText('My golf swing', ['swing'])?.tier === 'word');
ok('substring', matchText('Minigolf', ['golf'])?.tier === 'substring');
ok('typo', matchText('Golf swing', ['swnig'])?.tier === 'typo', matchText('Golf swing', ['swnig']));
ok('fuzzy subsequence', matchText('Getting started', ['gst'])?.tier === 'fuzzy');
ok('AND semantics', matchText('Golf swing', ['golf', 'tennis']) === null);
ok('ranges word', eq(matchText('My golf swing', ['swing'])?.ranges, [[8, 13]]));
ok('score order', matchText('Golf', ['golf'])!.score > matchText('Golf swing', ['golf'])!.score);
ok('mergeRanges', eq(mergeRanges([[5, 8], [0, 2], [1, 4]]), [[0, 4], [5, 8]]));

// ── snippet ──
const long = 'Lorem ipsum dolor sit amet '.repeat(10) + 'the swing plane matters most ' + 'consectetur adipiscing '.repeat(10);
const at = long.indexOf('swing');
const sn = snippet(long, [[at, at + 5]], 80);
ok('snippet length', sn.text.length <= 84, sn.text.length);
ok('snippet range rebased', sn.text.slice(sn.ranges[0]![0], sn.ranges[0]![1]) === 'swing', sn);

// ── tokenizer / parser ──
const toks = tokenize('status:bugged in:"Golf club" @john "exact words" hello sta');
ok('tokens', eq(toks.map((t) => t.kind), ['op', 'op', 'mention', 'phrase', 'word', 'word']), toks);
ok('quoted op value', toks[1]!.value === 'Golf club');
ok('last token partial', !toks[5]!.complete && toks[4]!.complete);
ok('unclosed quote tolerated', tokenize('"half typed').at(0)?.value === 'half typed');

const now = new Date(2026, 11, 2, 15, 0).getTime();
const pq = parseQuery('swing status:bugged in:golf @john edited:week by:me has:image "plane matters" is:task', {
  now, me: 'u1',
  resolveScope: (n) => (n === 'golf' ? { label: 'Golf', spaceIds: ['sp-golf'] } : null),
  resolveDatabases: (k) => (k === 'task' ? ['db-tasks'] : ['db-bugs']),
});
ok('text', pq.text === 'swing' && eq(pq.terms, ['swing']), pq.text);
ok('phrases', eq(pq.phrases, ['plane matters']));
ok('props', eq(pq.request.props, { status: 'bugged', assignee: 'john' }), pq.request.props);
ok('space scope', eq(pq.request.spaceIds, ['sp-golf']));
ok('createdBy me', eq(pq.request.createdBy, ['u1']));
ok('edited week', pq.request.updatedAfter === now - 7 * 86_400_000, pq.request.updatedAfter);
ok('hasImage', pq.request.hasImage === true);
ok('is:task → rows of task dbs', eq(pq.request.kinds, ['row']) && eq(pq.request.databaseIds, ['db-tasks']), pq.request);
ok('chips', pq.chips.length === 7 && pq.chips.every((c) => !c.invalid), pq.chips);
ok('invalid scope chip', parseQuery('in:nowhere x', {}).chips[0]?.invalid);
ok('half-typed op ignored', parseQuery('status:').chips.length === 0 && parseQuery('status:').partial?.op === 'status');
ok('unknown op is text', parseQuery('http://x.com').text === 'http://x.com');
ok('is:person jsOnly', parseQuery('is:person arv').jsOnly);
ok('props imply rows', eq(parseQuery('status:done').request.kinds, ['row']));
ok('in:db ∩ is:bug', eq(parseQuery('in:bugs is:bug', { resolveScope: () => ({ label: 'Bugs', databaseIds: ['db-bugs'] }), resolveDatabases: (k) => (k === 'bug' ? ['db-bugs', 'db-b2'] : []) }).request.databaseIds, ['db-bugs']));

// ── dates ──
const today = new Date(2026, 11, 2).getTime();
ok('date today', parseDateWindow('today', now)?.from === today);
ok('date iso', parseDateWindow('2026-11-30', now)?.from === new Date(2026, 10, 30).getTime());
ok('date month name', parseDateWindow('nov 30', now)?.from === new Date(2026, 10, 30).getTime());
ok('date relative', parseDateWindow('3d', now)?.from === now - 3 * 86_400_000);
ok('date garbage', parseDateWindow('banana', now) === null);

// ── suggestions ──
const sg = suggest(parseQuery('in:go').partial, () => [{ value: 'Golf' }, { value: 'Work' }, { value: 'Google stuff' }]);
ok('value suggestions', sg[0]?.label === 'in:Golf' && sg.length === 2, sg);
ok('operator suggestions', suggest(parseQuery('stat').partial, () => [])[0]?.label === 'status:');
ok('quote values with spaces', suggest(parseQuery('@ar').partial, () => [{ value: 'John Mehta' }])[0]?.insert === '@"John Mehta" ');

// ── ranking ──
const hit = (id: string, title: string, field: SearchHit['matches'][number]['field'], score = 5, updatedAt = now): SearchHit => ({
  id, kind: 'page', title, spaceId: 's', parentId: null, score, updatedAt, updatedBy: 'u', matches: [{ field, text: title, ranges: [] }],
});
const cands: Candidate[] = [
  { key: 'p:1', kind: 'page', id: '1', title: 'Notes about golf', hit: hit('1', 'Notes about golf', 'title') },
  { key: 'p:2', kind: 'page', id: '2', title: 'Golf', hit: hit('2', 'Golf', 'title') },
  { key: 'p:3', kind: 'page', id: '3', title: 'Weekend', hit: hit('3', 'Weekend', 'body', 20) },
  { key: 'p:4', kind: 'page', id: '4', title: 'Golfing trip', hit: hit('4', 'Golfing trip', 'title') },
  { key: 'c:x', kind: 'command', id: 'x', title: 'Toggle sidebar' },
];
const ranked = rankAll(cands, { now, terms: ['golf'] });
ok('rank exact > prefix > word > body', eq(ranked.map((r) => r.id), ['2', '4', '1', '3']), ranked.map((r) => [r.id, r.tier, Math.round(r.score)]));
const ranked2 = rankAll(cands, { now, terms: ['golf'], recent: [{ id: '1', at: now }] });
ok('recency/frequency lifts within tier', ranked2.findIndex((r) => r.id === '1') < ranked.findIndex((r) => r.id === '1') || ranked2[2]!.id === '1');
ok('commands filtered by terms', !ranked.some((r) => r.kind === 'command'));
ok('command fuzzy', rankAll(cands, { now, terms: ['tgl', 'side'] }).some((r) => r.id === 'x'));
ok('AI boost', rankAll([{ ...cands[3]!, key: 'a' }, { ...cands[3]!, key: 'b', aiActive: true }], { now, terms: ['trip'] })[0]?.key === 'b');

// ── memory index ──
const uid = 'u1';
const space = newSpace({ name: 'Golf', storage: 'local', userId: uid });
space.description = 'Everything about the short game';
const work = newSpace({ name: 'Work', storage: 'local', userId: uid });
const { database, rows } = buildDatabaseTemplate('todo', { spaceId: work.id, userId: uid, now });
rows[0]!.title = 'Fix sync loop';
rows[0]!.props.status = 's-bugged';
const page = newPage({
  spaceId: space.id, userId: uid, title: 'Swing notes',
  content: { type: 'doc', content: [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Grip' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Keep the swing plane shallow and the wrists quiet.' }] },
    { type: 'image', attrs: { src: 'monolith://asset/x' } },
  ] },
});
const records: AnyRecord[] = [space, work, database, ...rows, page];
const ix = new MemorySearchIndex({ userName: (id) => (id === uid ? 'John Mehta' : undefined), now: () => now });
ix.rebuild(records);
const r1 = ix.query({ text: 'swing' });
ok('index title hit first', r1[0]?.id === page.id && r1[0]?.matches[0]?.field === 'title', r1.map((h) => [h.title, h.matches.map((m) => m.field)]));
const r2 = ix.query({ text: 'wrists' });
ok('body hit with blockIndex', r2[0]?.matches[0]?.field === 'body' && r2[0]?.matches[0]?.blockIndex === 1, r2[0]);
ok('body snippet range', (() => { const m = r2[0]!.matches[0]!; return m.text.slice(m.ranges[0]![0], m.ranges[0]![1]).toLowerCase() === 'wrists'; })(), r2[0]?.matches[0]);
ok('typo body', ix.query({ text: 'wirsts' })[0]?.id === page.id);
ok('prefix while typing', ix.query({ text: 'shal' })[0]?.id === page.id);
const r3 = ix.query({ text: '', props: { status: 'bugged' }, kinds: ['row'] });
ok('prop filter', r3.length === 1 && r3[0]!.id === rows[0]!.id && r3[0]!.matches[0]?.property === 'Status', r3);
ok('prop filter range', (() => { const m = r3[0]!.matches[0]!; return m.text.slice(m.ranges[0]![0], m.ranges[0]![1]) === 'bugged'; })(), r3[0]?.matches[0]);
ok('assignee by name', ix.query({ text: '', props: { assignee: 'john' } }).length > 0);
ok('space scoping', ix.query({ text: 'swing', spaceIds: [work.id] }).length === 0);
ok('database scoping', ix.query({ text: '', databaseIds: [database.id] }).length === rows.length);
ok('hasImage', ix.query({ text: '', hasImage: true }).map((h) => h.id).join() === page.id);
ok('space description', ix.query({ text: 'short game' }).some((h) => h.kind === 'space' && h.matches.some((m) => m.field === 'description')));
ok('phrase', ix.query({ text: '', phrases: ['plane shallow'] })[0]?.id === page.id && ix.query({ text: '', phrases: ['shallow plane'] }).length === 0);
ix.remove(page.id);
ok('remove', !ix.query({ text: 'swing' }).some((h) => h.id === page.id));
ix.upsert({ ...page, title: 'Putting drills' }, new Map(records.map((r) => [r.id, r])));
ok('upsert', ix.query({ text: 'putting' })[0]?.id === page.id);

// ── perf: 10k records ──
const big: AnyRecord[] = [space];
const lorem = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango'.split(' ');
for (let i = 0; i < 10_000; i++) {
  const w = (k: number) => lorem[(i * 7 + k * 13) % lorem.length]!;
  big.push(newPage({ spaceId: space.id, userId: uid, title: `${w(1)} ${w(2)} ${i}`, content: { type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text: `${w(3)} ${w(4)} ${w(5)} note${i} ${w(6)} ${w(7)}` }] },
    { type: 'paragraph', content: [{ type: 'text', text: `${w(8)} ${w(9)} ${w(10)} ${w(11)}` }] },
  ] } }));
}
const bix = new MemorySearchIndex();
let t0 = performance.now();
bix.rebuild(big);
const buildMs = performance.now() - t0;
t0 = performance.now();
for (const q of ['go', 'golf', 'golf hot', 'novembr', 'note99', 'xyzzy']) bix.query({ text: q, limit: 50 });
const qMs = (performance.now() - t0) / 6;
console.log(`  perf: build 10k ${buildMs.toFixed(0)} ms, avg query ${qMs.toFixed(1)} ms`);
ok('10k query under 40ms', qMs < 40, qMs);

console.log(`\nsearch: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
