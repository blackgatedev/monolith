// Round-trip tests for markdown.ts.  Run:  npx tsx packages/shared/test/markdown.roundtrip.ts
import { markdownToPm, pmToMarkdown, type PMNode } from '../src/markdown.ts';

let failed = 0, passed = 0;
const j = (x: unknown) => JSON.stringify(x);

function check(name: string, md: string, expect?: (doc: PMNode) => boolean) {
  const doc1 = markdownToPm(md);
  const md1 = pmToMarkdown(doc1);
  const doc2 = markdownToPm(md1);
  const md2 = pmToMarkdown(doc2);
  const ok = j(doc1) === j(doc2) && md1 === md2 && (!expect || expect(doc1));
  if (ok) { passed++; return; }
  failed++;
  console.log(`\n✗ ${name}`);
  console.log('  input:   ', j(md));
  console.log('  md1:     ', j(md1));
  console.log('  md2:     ', j(md2));
  if (j(doc1) !== j(doc2)) { console.log('  doc1:', j(doc1)); console.log('  doc2:', j(doc2)); }
  else if (expect) console.log('  doc:', j(doc1));
}

const first = (d: PMNode) => d.content![0]!;
const types = (d: PMNode) => d.content!.map((n) => n.type).join(',');

check('headings', '# One\n\n## Two\n\n###### Six', (d) => types(d) === 'heading,heading,heading' && first(d).attrs!.level === 1);
check('paragraph marks', 'Some **bold**, *italic*, ~~strike~~, `code`, ==mark== and ***both***.', (d) => {
  const marks = first(d).content!.flatMap((n) => (n.marks ?? []).map((m) => m.type));
  return ['bold', 'italic', 'strike', 'code', 'highlight'].every((m) => marks.includes(m));
});
check('nested marks', '**bold *and italic* inside**');
check('underscore emphasis', '_italic_ and __bold__ and snake_case_name');
check('links', 'See [the **docs**](https://example.com/a_(b)) and https://tiptap.dev/x.', (d) => first(d).content!.filter((n) => n.marks?.some((m) => m.type === 'link')).length >= 2);
check('escapes', 'Literal \\*stars\\* and \\[brackets\\] and \\$5 and a\\_b and 1 \\< 2');
check('line start escapes', '\\# not heading\n\n\\- not list\n\n1\\. not ordered\n\n\\> not quote');
check('hard breaks', 'line one\\\nline two\nline three', (d) => first(d).content!.filter((n) => n.type === 'hardBreak').length === 2);
check('bullet list nested', '- a\n- b\n  - b1\n  - b2\n    1. deep\n- c', (d) => first(d).type === 'bulletList' && first(d).content!.length === 3);
check('ordered list start', '3. three\n4. four', (d) => first(d).attrs!.start === 3);
check('task list', '- [ ] todo\n- [x] done\n  - [ ] sub', (d) => first(d).type === 'taskList' && first(d).content![1]!.attrs!.checked === true);
check('blockquote', '> quoted **text**\n>\n> second para');
check('callout default', '> [!CALLOUT]\n> Plain callout', (d) => first(d).type === 'callout' && first(d).attrs!.variant === 'default');
check('callout warning icon', '> [!WARNING] 🔥\n> Hot stuff\n>\n> - with a list', (d) => first(d).attrs!.variant === 'warning' && first(d).attrs!.icon === '🔥');
check('code block', '```ts\nconst a = `x`;\n\nfunction f() {}\n```', (d) => first(d).type === 'codeBlock' && first(d).attrs!.language === 'ts');
check('code block with fences', '````md\n```js\nx\n```\n````');
check('hr', 'a\n\n---\n\nb', (d) => types(d) === 'paragraph,horizontalRule,paragraph');
check('inline math', 'Euler: $e^{i\\pi} + 1 = 0$ costs \\$5.', (d) => first(d).content!.some((n) => n.type === 'inlineMath'));
check('block math', '$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$', (d) => first(d).type === 'blockMath');
check('block math one line', '$$a^2+b^2=c^2$$', (d) => first(d).type === 'blockMath');
check('table', '| Name | Value |\n| --- | :-: |\n| **a** | 1 \\| 2 |\n| b | `c` |', (d) => first(d).type === 'table' && first(d).content!.length === 3);
check('toggle', '<details>\n<summary>Click **me**</summary>\n\nHidden body\n\n- item\n\n</details>', (d) => first(d).type === 'toggle');
check('nested toggle', '<details open>\n<summary>Outer</summary>\n\n<details>\n<summary>Inner</summary>\n\nDeep\n\n</details>\n\n</details>', (d) => first(d).attrs!.open === true);
check('mention', 'Link to [[Project Plan]](monolith://page/abc123) here', (d) => first(d).content!.some((n) => n.type === 'pageMention' && n.attrs!.id === 'abc123'));
check('unresolved mention', 'See [[Some Page]]', (d) => first(d).content!.some((n) => n.type === 'pageMention' && n.attrs!.id === null));
check('date mention', 'Due [@Dec 2, 2026](monolith://date/2026-12-02)', (d) => first(d).content!.some((n) => n.type === 'dateMention'));
check('image asset', '![A cat](monolith://asset/xyz#w=420&align=left "Kitty")', (d) => first(d).type === 'image' && first(d).attrs!.assetId === 'xyz' && first(d).attrs!.width === 420);
check('image url', '![](https://example.com/a.png)', (d) => first(d).type === 'image');
check('image inline lifted', 'before ![x](https://e.com/x.png) after', (d) => types(d) === 'paragraph,image,paragraph');
check('file', '[📎 report.pdf](monolith://file/as1?size=1024&mime=application%2Fpdf)', (d) => first(d).type === 'fileAttachment' && first(d).attrs!.size === 1024);
check('database', '[🗃 Tasks](monolith://database/db1)', (d) => first(d).type === 'databaseEmbed');
check('columns', '<!-- columns -->\n\nLeft\n\n<!-- column -->\n\nRight\n\n- x\n\n<!-- /columns -->', (d) => first(d).type === 'columns' && first(d).content!.length === 2);
check('toc', '[TOC]\n\n# A', (d) => first(d).type === 'tableOfContents');
check('html marks', '<u>under</u> H<sub>2</sub>O x<sup>2</sup> <mark data-color="red">red</mark> <span data-color="blue">blue</span>');
check('bare url text', 'Visit https\\://not-a-link.com please');
check('entities', 'Tom &amp; Jerry \\&amp; literal');
check('loose list', '- one\n\n- two\n\n  para in two\n- three');
check('list then paragraph', '- a\n- b\n\nAfter list');
check('mixed list kinds', '- a\n1. b\n- [ ] c', (d) => types(d) === 'bulletList,orderedList,taskList');
check('emoji & unicode', 'Café — “quotes” → arrows 🎉');
check('heading with marks', '## A **bold** `heading`');
check('code in list', '- item\n\n  ```js\n  let x = 1;\n  ```\n- next');
check('quote in list', '1. item\n   > quoted');
check('stars spacing', '5 * 3 * 2 = 30');

// PM → MD → PM stability for an editor-produced doc
const doc: PMNode = { type: 'doc', content: [
  { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Title ' }, { type: 'text', text: 'bold', marks: [{ type: 'bold' }] }] },
  { type: 'paragraph', content: [
    { type: 'text', text: 'A ' }, { type: 'text', text: 'link ', marks: [{ type: 'link', attrs: { href: 'https://x.y' } }] },
    { type: 'text', text: 'bold link', marks: [{ type: 'link', attrs: { href: 'https://x.y' } }, { type: 'bold' }] },
    { type: 'text', text: ' and ' }, { type: 'text', text: 'strike ', marks: [{ type: 'strike' }] }, { type: 'text', text: 'after' },
  ] },
  { type: 'paragraph' },
  { type: 'callout', attrs: { variant: 'tip', icon: '✅' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Tip!' }] }] },
  { type: 'toggle', attrs: { open: false }, content: [
    { type: 'toggleSummary', content: [{ type: 'text', text: 'Sum' }] },
    { type: 'toggleBody', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }] },
  ] },
] };
const m1 = pmToMarkdown(doc);
const m2 = pmToMarkdown(markdownToPm(m1));
if (m1 === m2) passed++; else { failed++; console.log('\n✗ pm→md stability\n', m1, '\n---\n', m2); }

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) throw new Error('markdown round-trip failures');
