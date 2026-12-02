// Yjs page bodies: PM JSON ⇄ Y fidelity (cross-checked against @tiptap/y-tiptap), deterministic seeding,
// markdown → Y application, 3-way merges with concurrent typing, convergence.
// Run: npx tsx packages/shared/test/collab.test.ts
import * as Y from 'yjs';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import {
  Y_FIELD, applyPmToDoc, canon, docFromPm, docToPm, fragmentToPm, fromB64, normalizePmDoc, samePmContent, seedClientId, seedUpdate, toB64,
} from '../src/collab.ts';
import { markdownToPm, pmToMarkdown, pmToPlainText } from '../src/markdown.ts';
import type { PMDoc } from '../src/markdown.ts';

let failures = 0;
const check = (c: unknown, msg: string) => { if (!c) { failures++; console.log(`✗ ${msg}`); } else console.log(`✓ ${msg}`); };

const doc = (...content: unknown[]) => ({ type: 'doc', content }) as PMDoc;
const p = (...c: unknown[]) => ({ type: 'paragraph', ...(c.length ? { content: c } : {}) });
const t = (text: string, ...marks: string[]) => ({ type: 'text', text, ...(marks.length ? { marks: marks.map((m) => ({ type: m })) } : {}) });
const plain = (d: Y.Doc) => pmToPlainText(docToPm(d));
/** Exchange all missing updates between docs (a full sync round). */
function syncAll(...docs: Y.Doc[]) {
  for (const a of docs) for (const b of docs) if (a !== b) Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)), 'remote');
}

// ── 1. fidelity vs y-tiptap ──────────────────────────────────────────────────
const RICH = doc(
  { type: 'heading', attrs: { level: 2 }, content: [t('Title ', 'bold'), t('mixed', 'bold', 'italic')] },
  p(t('Hello '), { type: 'text', text: 'link', marks: [{ type: 'link', attrs: { href: 'https://example.com', target: null } }] }, t(' and '), t('code', 'code'), { type: 'hardBreak' }, t('after break')),
  { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('one'))] }, { type: 'listItem', content: [p(t('two 😀 emoji'))] }] },
  { type: 'codeBlock', attrs: { language: 'ts' }, content: [t('const x = 1;\nconst y = 2;')] },
  { type: 'blockquote', content: [p(t('quote'))] },
  { type: 'horizontalRule' },
  p(),
);
const schema = getSchema([StarterKit]);
{
  const ref = new Y.Doc();
  prosemirrorJSONToYXmlFragment(schema, RICH, ref.getXmlFragment(Y_FIELD));
  const mine = docFromPm('page-1', RICH);
  check(samePmContent(fragmentToPm(ref.getXmlFragment(Y_FIELD)), schema.nodeFromJSON(RICH).toJSON()), 'y-tiptap encoding reads back through fragmentToPm');
  // and y-tiptap's own encoding of a doc edits cleanly through applyPmToDoc
  check(!applyPmToDoc(ref, schema.nodeFromJSON(RICH).toJSON()), 'applyPmToDoc sees a y-tiptap-encoded body as already equal');
  check(canon(fragmentToPm(mine.getXmlFragment(Y_FIELD))) === canon(yXmlFragmentToProsemirrorJSON(mine.getXmlFragment(Y_FIELD))), 'fragmentToPm === y-tiptap yXmlFragmentToProsemirrorJSON');
  // our seed must be a valid document for the real schema
  let valid = true;
  try { schema.nodeFromJSON(fragmentToPm(mine.getXmlFragment(Y_FIELD))).check(); } catch { valid = false; }
  check(valid, 'seeded body is valid for the TipTap schema');
  check(samePmContent(docToPm(mine), RICH), 'seed round-trips the JSON content');
}

// ── 2. deterministic seeding ─────────────────────────────────────────────────
{
  const a = seedUpdate('pg', RICH), b = seedUpdate('pg', RICH);
  check(toB64(a) === toB64(b), 'seed is byte-identical for the same content');
  check(seedClientId('pg', RICH) !== seedClientId('pg2', RICH), 'seed client id depends on the page');
  check(toB64(fromB64(toB64(a))) === toB64(a), 'base64 round trip');
  // two clients seed independently, then both type, then merge: body appears once
  const c1 = docFromPm('pg', RICH), c2 = docFromPm('pg', RICH), server = docFromPm('pg', RICH);
  applyPmToDoc(c1, doc(...RICH.content, p(t('from c1'))));
  applyPmToDoc(c2, doc(p(t('from c2')), ...RICH.content));
  syncAll(c1, c2, server);
  const txt = plain(server);
  check(txt.split('quote').length === 2 && txt.includes('from c1') && txt.includes('from c2'), 'independent seeds merge without duplicating the body');
  check(canon(docToPm(c1)) === canon(docToPm(c2)) && canon(docToPm(c2)) === canon(docToPm(server)), 'all replicas converge');
  check(samePmContent(docToPm(docFromPm('x', null)), { type: 'doc', content: [{ type: 'paragraph' }] }), 'null content seeds one empty paragraph');
  check(normalizePmDoc({ type: 'doc', content: [] }).content.length === 1, 'empty doc normalizes to one paragraph');
}

// ── 3. markdown → Y ──────────────────────────────────────────────────────────
{
  const md = '# Plan\n\nSome **bold** text and a [link](https://example.com).\n\n- [ ] task one\n- [x] task two\n\n> [!NOTE]\n> A callout\n\n```js\nlet a = 1\n```\n';
  const d = docFromPm('m', null);
  check(applyPmToDoc(d, markdownToPm(md)), 'markdown applies as a Y transaction');
  check(pmToMarkdown(docToPm(d)).trim() === pmToMarkdown(markdownToPm(md)).trim(), 'markdown → PM → Y → PM → markdown is stable');
  check(!applyPmToDoc(d, markdownToPm(md)), 'applying the same content again is a no-op');
  // character-level: editing one word only touches that word
  const before = Y.encodeStateVector(d);
  applyPmToDoc(d, markdownToPm(md.replace('Some', 'Some more')));
  const delta = Y.encodeStateAsUpdate(d, before);
  check(delta.length < 60, `small edit produces a small update (${delta.length} bytes)`);
  check(plain(d).includes('Some more bold'), 'word-level edit applied');
}

// ── 4. concurrent typing at the same position (two humans) ───────────────────
{
  const base = doc(p(t('Hello world')));
  const a = docFromPm('c', base), b = docFromPm('c', base);
  const ta = a.getXmlFragment(Y_FIELD).get(0) as Y.XmlElement;
  const tb = b.getXmlFragment(Y_FIELD).get(0) as Y.XmlElement;
  (ta.get(0) as Y.XmlText).insert(5, ' AAA');
  (tb.get(0) as Y.XmlText).insert(5, ' BBB');
  syncAll(a, b);
  const s = plain(a);
  check(s.includes('AAA') && s.includes('BBB') && s === plain(b), `same-position typing keeps both edits ("${s}")`);
}

// ── 5. MCP append during concurrent typing (3-way merge) ─────────────────────
{
  const base = doc(p(t('Intro')), p(t('Body')), p());
  const server = docFromPm('m3', base), human = docFromPm('m3', base);
  // human types in the trailing empty paragraph, not yet synced
  const last = human.getXmlFragment(Y_FIELD).get(2) as Y.XmlElement;
  last.insert(0, [new Y.XmlText('typing…')]);
  // AI read `base`, appends a note (dropping the trailing empty paragraph, like finish_task does)
  const aiTarget = doc(p(t('Intro')), p(t('Body')), { type: 'callout', attrs: { variant: 'note', icon: 'x' }, content: [p(t('AI note'))] });
  // the server already got the first keystrokes
  syncAll(server, human);
  (last.get(0) as Y.XmlText).insert(7, ' more');
  applyPmToDoc(server, aiTarget, { base, origin: 'mcp' });
  syncAll(server, human);
  const s = plain(server);
  check(s.includes('typing… more') && s.includes('AI note') && s.includes('Intro') && s === plain(human), `AI append preserves concurrent typing ("${s.replace(/\n/g, ' | ')}")`);

  // writer edits block 1 while a human edits block 3 (stale base): both survive
  const b2 = doc(p(t('one')), p(t('two')), p(t('three')));
  const live = docFromPm('m4', b2);
  ((live.getXmlFragment(Y_FIELD).get(2) as Y.XmlElement).get(0) as Y.XmlText).insert(5, '!!!');
  applyPmToDoc(live, doc(p(t('ONE')), p(t('two')), p(t('three'))), { base: b2 });
  check(plain(live) === 'ONE\ntwo\nthree!!!', `3-way keeps a concurrent edit in another block ("${plain(live).replace(/\n/g, ' | ')}")`);

  // without base the body becomes exactly the target
  applyPmToDoc(live, doc(p(t('reset'))));
  check(plain(live) === 'reset', 'replace without base sets the exact body');
}

// ── 6. offline edits merge on reconnect ──────────────────────────────────────
{
  const base = doc(p(t('Shared paragraph')));
  const online = docFromPm('o', base), offline = docFromPm('o', base);
  const svBefore = Y.encodeStateVector(online);
  applyPmToDoc(offline, doc(p(t('Shared paragraph, edited offline'))));
  applyPmToDoc(online, doc(p(t('Online: Shared paragraph'))));
  // reconnect: offline sends its diff against the server state vector and vice versa
  Y.applyUpdate(online, Y.encodeStateAsUpdate(offline, Y.encodeStateVector(online)));
  Y.applyUpdate(offline, Y.encodeStateAsUpdate(online, svBefore));
  check(plain(online) === 'Online: Shared paragraph, edited offline' && plain(online) === plain(offline), `offline edits merge on reconnect ("${plain(online)}")`);
}

console.log(failures ? `${failures} failures` : 'all collab checks passed');
if (failures) process.exit(1);
