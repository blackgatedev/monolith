// Every node and mark the editor registers must survive the Yjs round trips page bodies go through:
//   editor (y-tiptap) → Y → shared fragmentToPm (server-derived `content`, MCP reads, search)
//   shared seedUpdate / applyPmToDoc (migration, MCP/AI writes, legacy pushes) → Y → editor (y-tiptap)
//   edits made through y-tiptap's reconciliation (updateYFragment) on a body the shared code wrote, and back
// The node/mark list is generated from the real extension registry (buildExtensions), so a new extension is
// covered automatically; a node type no generated document contains fails the coverage check.
// Also: markdown written by MCP/AI must produce schema-valid bodies (y-tiptap deletes invalid nodes it can't
// project), and unknown node types (a newer client's) must pass through the shared conversion untouched.
// Run:  npx tsx --tsconfig desktop/tsconfig.json desktop/test/editor-yjs.test.ts
import * as Y from 'yjs';
import { getSchema } from '@tiptap/core';
import type { Mark, MarkType, Node as PMNode, NodeType, Schema } from '@tiptap/pm/model';
import { prosemirrorJSONToYXmlFragment, updateYFragment, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap';
import { Y_FIELD, applyPmToDoc, canon, docFromPm, docToPm, fragmentToPm, markdownToPm, pmToMarkdown, samePmContent, seedUpdate } from '@monolith/shared';
import { loadEditorExtensions } from './editor-bundle.ts';

let passed = 0, failed = 0;
function ok(name: string, cond: unknown, info?: unknown) {
  if (cond) { passed++; return; }
  failed++;
  console.log(`✗ ${name}`, info !== undefined ? JSON.stringify(info).slice(0, 1200) : '');
}

const m = await loadEditorExtensions();
const schema: Schema = getSchema(m.buildExtensions({ pageId: 'p', spaceId: 's' }));

// ── sample attribute values (non-default wherever possible) ─────────────────
const OVERRIDES: Record<string, unknown> = {
  level: 3, checked: true, open: false, start: 3, textAlign: 'center', blockColor: 'blue', language: 'python', wrap: true,
  src: 'https://example.com/i.png', alt: 'a caption', title: 'A title', width: 320, height: 200, align: 'right',
  colspan: 2, rowspan: 2, colwidth: [100, 140], variant: 'warning', icon: '🔥', count: 3, pageId: 'db_1', assetId: 'asset_1',
  name: 'report.pdf', size: 12345, mime: 'application/pdf', id: 'page_1', date: '2026-12-25', latex: '\\int_0^1 x\\,dx',
  href: 'https://example.com', target: '_blank', rel: 'nofollow', class: 'c', color: 'red', type: 'a',
};
function sampleAttrs(spec: Record<string, { default?: unknown }> | undefined, alt = false): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, a] of Object.entries(spec ?? {})) {
    const d = a.default;
    let v: unknown = k in OVERRIDES ? OVERRIDES[k] : typeof d === 'string' ? `${d}-x` : typeof d === 'number' ? d + 1 : typeof d === 'boolean' ? !d : `v-${k}`;
    if (alt) v = Array.isArray(v) ? v.map((x) => (typeof x === 'number' ? x + 11 : x)) : typeof v === 'string' ? `${v}-2` : typeof v === 'number' ? v + 1 : typeof v === 'boolean' ? !v : v;
    if (canon(v) === canon(d) && typeof d === 'string') v = `${d}-y`;
    out[k] = v;
  }
  return out;
}

const text = (s: string, marks: readonly Mark[] = []) => schema.text(s, marks);
function filled(type: NodeType, attrs: Record<string, unknown>): PMNode {
  if (type.inlineContent && type.validContent(schema.nodes.paragraph!.create().content) !== undefined) {
    const withText = type.contentMatch.matchType(schema.nodes.text!) ? type.create(attrs, text(`${type.name} text`)) : null;
    if (withText) try { withText.check(); return withText; } catch { /* fall through */ }
  }
  const n = type.createAndFill(attrs);
  if (!n) throw new Error(`cannot fill ${type.name}`);
  return n;
}
function wrapInDoc(node: PMNode): PMNode | null {
  const doc = schema.topNodeType;
  if (doc.contentMatch.matchType(node.type)) return doc.create(null, node);
  if (node.isInline) return doc.create(null, schema.nodes.paragraph!.create(null, [text('before '), node, text(' after')]));
  return null;
}

// ── generate one document per node type and per mark type ──────────────────
const samples: { name: string; doc: PMNode; alt: () => PMNode }[] = [];
for (const type of Object.values(schema.nodes)) {
  if (type === schema.topNodeType || type.name === 'text') continue;
  const make = (alt: boolean) => wrapInDoc(filled(type, sampleAttrs(type.spec.attrs as never, alt)));
  const d = make(false);
  if (d) samples.push({ name: `node ${type.name}`, doc: d, alt: () => make(true)! });
}
const markTypes = Object.values(schema.marks);
for (const mt of markTypes) {
  const make = (alt: boolean) => schema.topNodeType.create(null, schema.nodes.paragraph!.create(null, [text('plain '), text('marked', [mt.create(sampleAttrs(mt.spec.attrs as never, alt))]), text(' tail')]));
  samples.push({ name: `mark ${mt.name}`, doc: make(false), alt: () => make(true) });
}
// overlapping marks on one run (every mark that can coexist with the others)
{
  const combo: Mark[] = [];
  for (const mt of markTypes as MarkType[]) { const mk = mt.create(sampleAttrs(mt.spec.attrs as never)); if (mk.isInSet(combo) || !combo.every((c) => !c.type.excludes(mt) && !mt.excludes(c.type))) continue; combo.push(mk); }
  const make = (alt: boolean) => schema.topNodeType.create(null, schema.nodes.paragraph!.create(null, [text('all marks', alt ? combo.slice(1) : combo), schema.nodes.hardBreak ? schema.nodes.hardBreak.create() : text(' '), text('after')]));
  samples.push({ name: `marks combined (${combo.map((c) => c.type.name).join('+')})`, doc: make(false), alt: () => make(true) });
}
// a realistic table: header row, merged cells, colwidths, marks inside cells, nested blocks
if (schema.nodes.table) {
  const S = schema.nodes;
  const cell = (t: NodeType, attrs: Record<string, unknown>, ...content: PMNode[]) => t.create({ colspan: 1, rowspan: 1, colwidth: null, ...attrs }, content.length ? content : [S.paragraph!.create()]);
  const p = (...c: PMNode[]) => S.paragraph!.create(null, c);
  const make = (alt: boolean) => schema.topNodeType.create(null, S.table!.create(null, [
    S.tableRow!.create(null, [cell(S.tableHeader!, { colwidth: [180] }, p(text('H1'))), cell(S.tableHeader!, { colwidth: [alt ? 260 : 240] }, p(text('H2'))), cell(S.tableHeader!, {}, p(text('H3')))]),
    S.tableRow!.create(null, [cell(S.tableCell!, { colspan: 2, colwidth: [180, 240] }, p(text('merged', [schema.marks.bold!.create()]))), cell(S.tableCell!, { rowspan: 2 }, p(text('tall')), S.bulletList!.create(null, S.listItem!.create(null, p(text('in cell')))))]),
    S.tableRow!.create(null, [cell(S.tableCell!, { colwidth: [180] }, p(text('a', [schema.marks.link!.create({ href: 'https://e.com' })]))), cell(S.tableCell!, { colwidth: [240] }, p(text(alt ? 'B!' : 'b', [schema.marks.highlight!.create({ color: 'green' })])))]),
  ]));
  samples.push({ name: 'table (header, merged, colwidth, marks, nested list)', doc: make(false), alt: () => make(true) });
}

// coverage: every node type appears in some sample
{
  const seen = new Set<string>();
  for (const s of samples) s.doc.descendants((n) => { seen.add(n.type.name); for (const mk of n.marks) seen.add(`mark:${mk.type.name}`); });
  for (const t of Object.keys(schema.nodes)) if (t !== 'doc') ok(`coverage: node ${t} is exercised`, seen.has(t));
  for (const t of Object.keys(schema.marks)) ok(`coverage: mark ${t} is exercised`, seen.has(`mark:${t}`));
}

// ── round trips ─────────────────────────────────────────────────────────────
const meta = () => ({ mapping: new Map(), isOMark: new Map() });
const jsonOf = (n: PMNode) => n.toJSON() as { type: 'doc'; content: never[] };

for (const s of samples) {
  const json = jsonOf(s.doc);
  try { s.doc.check(); } catch (e) { ok(`${s.name}: sample is schema-valid`, false, String(e)); continue; }

  // 1. editor writes (y-tiptap) → shared read (server-derived content)
  const yd1 = new Y.Doc();
  prosemirrorJSONToYXmlFragment(schema, json, yd1.getXmlFragment(Y_FIELD));
  ok(`${s.name}: y-tiptap → shared fragmentToPm`, samePmContent(fragmentToPm(yd1.getXmlFragment(Y_FIELD)), json), { got: docToPm(yd1), want: json });

  // 2. shared seed (migration of pre-Yjs JSON) → editor projection: identical, nothing deleted
  const yd2 = docFromPm('page-1', json);
  const before = canon(docToPm(yd2));
  let projected: PMNode | null = null;
  try { projected = yXmlFragmentToProseMirrorRootNode(yd2.getXmlFragment(Y_FIELD), schema); } catch (e) { ok(`${s.name}: seed projects`, false, String(e)); }
  ok(`${s.name}: shared seed → y-tiptap projection`, projected && samePmContent(projected.toJSON(), json), projected?.toJSON());
  ok(`${s.name}: projection deleted nothing from Y`, canon(docToPm(yd2)) === before);
  if (projected) { try { projected.check(); ok(`${s.name}: projection is schema-valid`, true); } catch (e) { ok(`${s.name}: projection is schema-valid`, false, String(e)); } }
  // seeds by the editor and by the shared code produce the same Y shape
  ok(`${s.name}: seed shape == y-tiptap shape`, canon(docToPm(yd2)) === canon(docToPm(yd1)));

  // 3. an edit through y-tiptap's reconciliation on a body the shared code wrote
  const next = s.alt();
  const nextJson = jsonOf(next);
  updateYFragment(yd2, yd2.getXmlFragment(Y_FIELD), next, meta() as never);
  ok(`${s.name}: y-tiptap edit → shared read`, samePmContent(docToPm(yd2), nextJson), { got: docToPm(yd2), want: nextJson });

  // 4. a shared write (MCP/AI, applyPmToDoc) on a body the editor wrote → editor projection
  applyPmToDoc(yd1, nextJson, { origin: 'test' });
  const p4 = yXmlFragmentToProseMirrorRootNode(yd1.getXmlFragment(Y_FIELD), schema);
  ok(`${s.name}: shared applyPmToDoc → y-tiptap projection`, samePmContent(p4.toJSON(), nextJson), p4.toJSON());

  // 5. both paths converge when merged (two devices)
  const a = new Y.Doc(), b = new Y.Doc();
  Y.applyUpdate(a, seedUpdate('page-2', json));
  Y.applyUpdate(b, seedUpdate('page-2', json));
  updateYFragment(a, a.getXmlFragment(Y_FIELD), next, meta() as never);
  applyPmToDoc(b, nextJson);
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  ok(`${s.name}: two devices converge`, canon(docToPm(a)) === canon(docToPm(b)));
  let pa: PMNode | null = null;
  try { pa = yXmlFragmentToProseMirrorRootNode(a.getXmlFragment(Y_FIELD), schema); pa.check(); } catch (e) { ok(`${s.name}: merged body is schema-valid`, false, String(e)); }
  if (pa) ok(`${s.name}: merged body is schema-valid`, true);

  // 6. markdown export → import (MCP/AI rewrites) stays schema-valid
  try {
    const md = pmToMarkdown(json);
    schema.nodeFromJSON(markdownToPm(md)).check();
    ok(`${s.name}: markdown round trip is schema-valid`, true);
  } catch (e) { ok(`${s.name}: markdown round trip is schema-valid`, false, String(e)); }
}

// ── a kitchen-sink page: everything at once through seed + projection ───────
{
  const blocks: PMNode[] = [];
  for (const s of samples) s.doc.forEach((n) => blocks.push(n));
  const doc = schema.topNodeType.create(null, blocks);
  const json = jsonOf(doc);
  const yd = docFromPm('sink', json);
  const pj = yXmlFragmentToProseMirrorRootNode(yd.getXmlFragment(Y_FIELD), schema);
  ok('kitchen sink: seed → projection identical', samePmContent(pj.toJSON(), json));
  ok('kitchen sink: derived content identical', samePmContent(docToPm(yd), json));
}

// ── unknown node types / attrs (a newer client's) pass through the shared conversion untouched ──
{
  const future = {
    type: 'doc',
    content: [
      { type: 'futureWidget', attrs: { list: [1, 2, 3], obj: { x: 1, nested: { y: [true] } }, n: 0, s: '' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'inside', marks: [{ type: 'futureMark', attrs: { k: [1] } }] }] }] },
      { type: 'paragraph', attrs: { futureAttr: { a: 1 } }, content: [{ type: 'text', text: 'x' }] },
    ],
  };
  const yd = docFromPm('future', future);
  ok('unknown nodes/marks/attrs survive seed → derived content', canon(docToPm(yd)) === canon(future), docToPm(yd));
  applyPmToDoc(yd, { ...future, content: [...future.content, { type: 'paragraph', content: [{ type: 'text', text: 'appended' }] }] });
  ok('unknown nodes survive an unrelated shared write', canon(docToPm(yd).content[0]) === canon(future.content[0]));
}

console.log(`\n${passed} passed, ${failed} failed (${samples.length} samples, ${Object.keys(schema.nodes).length} node types, ${markTypes.length} mark types)`);
process.exit(failed ? 1 : 0);
