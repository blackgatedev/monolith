// Markdown import (app/importCore.ts) and Word export (app/export/docx.ts), headless:
//   · a small Obsidian-style vault → page tree (folders → nested pages, folder notes), titles from front matter /
//     H1 / file name, emoji icons, tags, uploaded relative + embedded images, wikilinks → page mentions,
//     relative .md links → mentions, unresolved links → text; bodies survive TipTap JSON → Markdown → JSON
//   · TipTap JSON → .docx: the file unzips, word/document.xml carries the text, lists are numbered,
//     images are embedded, database rows become a table
//   · PM JSON → print HTML escapes text and renders the main blocks
// Run:  npx tsx --tsconfig desktop/tsconfig.json desktop/test/import-export.test.ts [outDir]
import { unzipSync, strFromU8 } from 'fflate';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PMNode } from '@monolith/shared';
import { markdownToPm, pmToMarkdown } from '@monolith/shared';
import { buildMarkdownImport, parseMarkdownDocument, resolvePath, splitFrontMatter, type ImportFile } from '../src/app/importCore.ts';
import { buildDocx } from '../src/app/export/docx.ts';
import { pmToHtml } from '../src/app/export/html.ts';

let passed = 0, failed = 0;
function ok(name: string, cond: unknown, info?: unknown) {
  if (cond) { passed++; return; }
  failed++;
  console.log(`✗ ${name}`, info !== undefined ? JSON.stringify(info).slice(0, 600) : '');
}
const enc = (s: string) => new TextEncoder().encode(s);
function find(doc: unknown, pred: (n: PMNode) => boolean): PMNode[] {
  const out: PMNode[] = [];
  const visit = (n: PMNode) => { if (pred(n)) out.push(n); n.content?.forEach(visit); };
  visit(doc as PMNode);
  return out;
}
// 1×1 transparent PNG
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='), (c) => c.charCodeAt(0));

// ── front matter / parsing ──────────────────────────────────────────────────
{
  const fm = splitFrontMatter('---\ntitle: "Hello"\ntags: [a, b]\naliases:\n  - Hi there\n  - Yo\nicon: 🚀\n---\n# Body\n');
  ok('fm title', fm.data.title === 'Hello', fm.data);
  ok('fm inline list', JSON.stringify(fm.data.tags) === '["a","b"]', fm.data.tags);
  ok('fm block list', JSON.stringify(fm.data.aliases) === '["Hi there","Yo"]', fm.data.aliases);
  ok('fm body', fm.body === '# Body\n', fm.body);
  ok('no fm', splitFrontMatter('# x\n---\ny').body === '# x\n---\ny');
  const p = parseMarkdownDocument('---\nicon: 🚀\ntags: work, ideas\n---\n# Launch plan\n\nSome **bold** text.');
  ok('h1 → title', p.title === 'Launch plan', p.title);
  ok('h1 removed from body', p.doc.content[0]?.type === 'paragraph', p.doc.content[0]);
  ok('emoji icon', p.icon?.type === 'emoji' && p.icon.value === '🚀', p.icon);
  ok('tags', JSON.stringify(p.tags) === '["work","ideas"]', p.tags);
  ok('non-emoji icon ignored', parseMarkdownDocument('---\nicon: rocket\n---\nx').icon === null);
  const t = parseMarkdownDocument('---\ntitle: Real\n---\n# Different\n\nx');
  ok('fm title wins, H1 kept when different', t.title === 'Real' && t.doc.content[0]?.type === 'heading');
  ok('resolvePath', resolvePath('a/b', '../img/x.png') === 'a/img/x.png' && resolvePath('', '../x') === null && resolvePath('a', './y.png') === 'a/y.png');
}

// ── folder import ───────────────────────────────────────────────────────────
{
  const files: ImportFile[] = [
    { path: 'Home.md', text: '# Home\n\nSee [[Projects/Alpha|the alpha]] and [[Beta]] and [[Missing page]].\n\nAlso [notes](Projects/Beta.md) and [[Existing]].\n\n![logo](assets/logo.png)\n\n![[diagram.png|200]]\n\n![gone](nope.png)\n\n![inline](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=)' },
    { path: 'Projects/index.md', text: '---\ntitle: All projects\nicon: 📁\n---\nOverview of projects.' },
    { path: 'Projects/Alpha.md', text: '- [ ] task one\n- [x] task two\n\n```ts\nconst a = 1;\n```' },
    { path: 'Projects/Beta.md', text: '---\naliases: [B]\ntags: [x]\n---\nBack to [[Home]] or [[B]].' },
    { path: 'Projects/sub/Deep note.md', text: 'deep' },
    { path: 'Empty folder/readme.txt.bak', text: 'ignored' },
    { path: 'assets/logo.png', bytes: PNG, mime: 'image/png' },
    { path: 'assets/attachments/diagram.png', bytes: PNG },
  ];
  const uploads: { name: string; mime: string }[] = [];
  let n = 0;
  const res = await buildMarkdownImport(files, { spaceId: 's1', parentId: null, rootTitle: 'Vault', afterSortKey: 'a0' }, {
    userId: 'u1',
    newId: () => `p${++n}`,
    now: () => 1000,
    existingTitles: new Map([['existing', 'old-page']]),
    putAsset: async (a) => { uploads.push({ name: a.name, mime: a.mime }); return { id: `asset${uploads.length}` }; },
  });
  const byTitle = new Map(res.pages.map((p) => [p.title, p]));
  ok('one root', res.roots.length === 1 && res.roots[0]!.title === 'Vault', res.roots.map((r) => r.title));
  ok('root after existing siblings', res.roots[0]!.sortKey > 'a0', res.roots[0]!.sortKey);
  ok('page count (root, Home, Projects, Alpha, Beta, sub, Deep note)', res.pages.length === 7, [...byTitle.keys()]);
  const projects = byTitle.get('All projects');
  ok('folder note → folder page title + icon', !!projects && projects.icon?.type === 'emoji', projects?.icon);
  ok('folder note body', JSON.stringify(projects?.content).includes('Overview of projects'));
  ok('folder parent', projects?.parentId === res.roots[0]!.id);
  ok('nested file parent', byTitle.get('Alpha')?.parentId === projects?.id);
  ok('sub folder page', byTitle.get('sub')?.parentId === projects?.id && byTitle.get('Deep note')?.parentId === byTitle.get('sub')?.id);
  ok('parents before children', res.pages.every((p, i) => !p.parentId || p.parentId === null || res.pages.slice(0, i).some((q) => q.id === p.parentId)));
  ok('sort keys distinct among siblings', new Set(res.pages.filter((p) => p.parentId === projects?.id).map((p) => p.sortKey)).size === 3);
  ok('timestamps', res.pages.every((p) => p.createdAt === 1000 && p.spaceId === 's1' && p.createdBy === 'u1'));

  const home = byTitle.get('Home')!;
  const mentions = find(home.content, (x) => x.type === 'pageMention');
  const ids = mentions.map((m) => m.attrs?.id);
  ok('wikilink with folder + alias', ids.includes(byTitle.get('Alpha')!.id), mentions);
  ok('wikilink by name', ids.filter((i) => i === byTitle.get('Beta')!.id).length === 2, mentions); // [[Beta]] + [notes](Projects/Beta.md)
  ok('wikilink to existing page', ids.includes('old-page'), mentions);
  ok('unresolved wikilink → text', JSON.stringify(home.content).includes('Missing page') && !mentions.some((m) => m.attrs?.title === 'Missing page'));
  const imgs = find(home.content, (x) => x.type === 'image');
  ok('images uploaded (relative, obsidian embed, data uri)', imgs.length === 3 && imgs.every((i) => typeof i.attrs?.assetId === 'string' && i.attrs?.src === null), imgs);
  ok('obsidian embed width', imgs.some((i) => i.attrs?.width === 200), imgs.map((i) => i.attrs));
  ok('upload count', res.assets === 3 && uploads.length === 3, uploads);
  ok('png mime guessed', uploads.every((u) => u.mime === 'image/png'), uploads);
  ok('missing image warned + replaced', res.warnings.some((w) => w.includes('nope.png')) && JSON.stringify(home.content).includes('[image: gone]'), res.warnings);

  const beta = byTitle.get('Beta')!;
  const bm = find(beta.content, (x) => x.type === 'pageMention').map((m) => m.attrs?.id);
  ok('backlink + alias self-link', bm.includes(home.id) && bm.includes(beta.id), bm);
  ok('tags line', JSON.stringify(beta.content).includes('#x'));

  const alpha = byTitle.get('Alpha')!;
  ok('task list', find(alpha.content, (x) => x.type === 'taskItem').length === 2);
  ok('code block', find(alpha.content, (x) => x.type === 'codeBlock')[0]?.attrs?.language === 'ts');

  // TipTap JSON → Markdown → JSON is stable for imported bodies
  for (const p of res.pages) {
    const md = pmToMarkdown(p.content);
    const again = pmToMarkdown(markdownToPm(md));
    ok(`round trip ${p.title}`, md === again, { md, again });
  }

  // loose files without rootTitle: each file a root page, README stays a normal page
  const loose = await buildMarkdownImport([{ path: 'README.md', text: 'hi' }, { path: 'b.markdown', text: '# Bee' }, { path: 'pic.png', bytes: PNG }], { spaceId: 's1' }, { userId: 'u1', putAsset: async () => ({ id: 'x' }) });
  ok('loose roots', loose.roots.length === 2 && loose.roots.map((r) => r.title).sort().join(',') === 'Bee,README', loose.roots.map((r) => r.title));
  ok('loose roots top level', loose.roots.every((r) => r.parentId === null));
}

// ── docx ────────────────────────────────────────────────────────────────────
{
  const body = markdownToPm([
    '## Heading two', '', 'Plain **bold** *italic* <u>under</u> ~~strike~~ `code` [link](https://example.com) ==marked==', '',
    '- bullet a', '  - nested b', '', '1. first', '2. second', '', '3. restart? no', '', '- [ ] open task', '- [x] done task', '',
    '> quoted text', '', '> [!NOTE]', '> callout body', '', '```js', 'const x = 1;', 'console.log(x);', '```', '', '---', '',
    '| A | B |', '| --- | --- |', '| one | two |', '', '$$', 'E = mc^2', '$$', '', '![alt text](monolith://asset/img1 "Caption")', '',
    'Inline $a^2$ math and [[Other page]](monolith://page/p9).',
  ].join('\n'));
  const bytes = await buildDocx({
    title: 'Export test', icon: '📄', body,
    database: { title: 'Tasks', columns: ['Name', 'Status'], rows: [['Write report', 'Done'], ['Review', 'Todo']] },
    resolveImage: async ({ assetId }) => (assetId === 'img1' ? { data: PNG, type: 'png', width: 1200, height: 600 } : null),
    resolveTitle: (id) => (id === 'p9' ? 'Other page (live)' : undefined),
    creator: 'John',
  });
  const out = process.argv[2] ?? join(tmpdir(), 'monolith-export-test');
  mkdirSync(out, { recursive: true });
  const file = join(out, 'export-test.docx');
  writeFileSync(file, bytes);
  const zip = unzipSync(bytes);
  const xml = zip['word/document.xml'] ? strFromU8(zip['word/document.xml']) : '';
  ok('docx: document.xml', xml.length > 0, Object.keys(zip));
  for (const t of ['Export test', 'Heading two', 'bold', 'italic', 'under', 'strike', 'code', 'link', 'marked', 'bullet a', 'nested b', 'first', 'second',
    'open task', 'done task', 'quoted text', 'callout body', 'const x = 1;', 'console.log(x);', 'one', 'two', 'E = mc^2', 'a^2', 'Other page (live)', 'Write report', 'Review', 'Status']) {
    ok(`docx text: ${t}`, xml.includes(t));
  }
  ok('docx: title style', xml.includes('w:val="Title"'));
  ok('docx: heading style', xml.includes('w:val="Heading2"'));
  ok('docx: hyperlink', xml.includes('<w:hyperlink') && strFromU8(zip['word/_rels/document.xml.rels']!).includes('https://example.com'));
  ok('docx: numbering', !!zip['word/numbering.xml'] && xml.includes('<w:numPr>'));
  ok('docx: task boxes', xml.includes('☐') && xml.includes('☑'));
  ok('docx: tables', (xml.match(/<w:tbl>/g) ?? []).length >= 2);
  ok('docx: image embedded', Object.keys(zip).some((k) => k.startsWith('word/media/')) && xml.includes('<w:drawing>'));
  ok('docx: image scaled to page width', /cx="(\d+)"/.test(xml) && Number(/cx="(\d+)"/.exec(xml)![1]) <= 624 * 9525);
  ok('docx: code font', xml.includes('Consolas'));
  console.log(`  docx written to ${file} (${bytes.length} bytes)`);
}

// ── print HTML ──────────────────────────────────────────────────────────────
{
  const doc = markdownToPm('# <script>alert(1)</script>\n\n- [x] done\n\n```py\nprint(1)\n```\n\n![a](monolith://asset/z1)\n\n[x](javascript:alert(1))');
  const html = pmToHtml(doc, { assetUrl: (id) => `http://monolith.localhost/asset/${id}`, highlight: () => null });
  ok('html escapes', !html.includes('<script>') && html.includes('&lt;script&gt;'), html);
  ok('html heading shifted under title', html.includes('<h2'));
  ok('html task', html.includes('mx-task done'));
  ok('html code', html.includes('<pre class="mx-code"><span class="mx-lang">py</span><code>print(1)</code></pre>'), html);
  ok('html image asset url', html.includes('src="http://monolith.localhost/asset/z1"'));
  ok('html drops unsafe links', !html.includes('javascript:'), html);
}

console.log(`${failed ? '✗' : '✓'} import/export: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
