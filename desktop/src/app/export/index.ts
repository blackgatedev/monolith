// Page export: Markdown, Word (.docx) and PDF, each through a native "save as" dialog.
//   · Word: export/docx.ts (lazy chunk with the `docx` package) from the page's latest TipTap JSON
//   · PDF: export/html.ts renders the page into a print-only container (#mn-print-root, light paper theme,
//     print.css), then the Rust core prints the window straight to a PDF via WebView2 PrintToPdf. When that
//     isn't available (browser dev, old WebView2 runtime) it falls back to window.print() with the same CSS.
// Database pages export their rows (active view's filters/sort/visible columns) as a table.
import type { AssetRecord, ID, PageRecord } from '@monolith/shared';
import { applyView, docToPm, formatPropertyValue, fromB64, getValue, pmToMarkdown, Y, Y_FIELD } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { getState, selectRows } from '@/store';
import { toast } from '@/ui/Toast';
import type { ExportTable } from './html';

/** File-system safe name from a page title (same rule the Markdown export always used). */
export function exportFileName(page: Pick<PageRecord, 'title'>, ext: string): string {
  const base = (page.title || 'Untitled').replace(/[\\/:*?"<>|]/g, '-').replace(/[\u0000-\u001f]/g, '').trim().replace(/\.+$/, '') || 'Untitled';
  return `${base.slice(0, 150)}.${ext}`;
}

/** Latest body: open editors flushed, then the stored Y state (what the editor shows), else `content`. */
export async function latestBody(page: PageRecord): Promise<unknown> {
  try { const c = await import('@/lib/collab'); await c.flushAllDocs(); } catch { /* not loaded */ }
  const st = await bridge.docs.load(page.id).catch(() => null);
  if (!st?.updates.length) return page.content;
  const doc = new Y.Doc();
  try {
    doc.transact(() => { for (const u of st.updates) { try { Y.applyUpdate(doc, fromB64(u)); } catch { /* skip bad row */ } } });
    return doc.getXmlFragment(Y_FIELD).length ? docToPm(doc) : page.content;
  } finally { doc.destroy(); }
}

const titleOf = (id: ID) => { const r = getState().records.get(id); return r?.type === 'page' ? r.title || 'Untitled' : undefined; };

/** A database page's rows as text, through its active view (filters, sorts, visible columns). */
export async function databaseTable(db: PageRecord): Promise<ExportTable | null> {
  const schema = db.database;
  if (!schema) return null;
  const view = schema.views.find((v) => v.id === schema.activeViewId) ?? schema.views[0];
  const s = getState();
  let userName: ((id: ID) => string | undefined) | undefined;
  try { userName = (await import('@/database/people')).personName; } catch { /* fall back to ids */ }
  const ctx = { userId: s.session?.user.id ?? null, userName, pageTitle: titleOf };
  const rows = selectRows(s, db.id).filter((r) => !r.deleted);
  const ordered = view ? applyView(rows, schema, view, ctx).rows : rows;
  let props = schema.properties;
  if (view?.columns?.length) {
    const byId = new Map(props.map((p) => [p.id, p]));
    const cols = view.columns.filter((c) => !c.hidden).map((c) => byId.get(c.propertyId)).filter((p): p is NonNullable<typeof p> => !!p);
    const seen = new Set(view.columns.map((c) => c.propertyId));
    props = [...cols, ...props.filter((p) => !seen.has(p.id) && p.type === 'title')];
  }
  const title = props.find((p) => p.type === 'title');
  if (title && props[0] !== title) props = [title, ...props.filter((p) => p !== title)];
  return {
    title: db.title || 'Untitled database',
    columns: props.map((p) => p.name),
    rows: ordered.map((r) => props.map((p) => (p.type === 'title' ? r.title || 'Untitled' : formatPropertyValue(getValue(r, p), p, ctx)))),
  };
}

/** Tables for every database embedded in a body. */
async function embeddedTables(body: unknown): Promise<Record<string, ExportTable>> {
  const ids = new Set<string>();
  const visit = (n: { type?: string; attrs?: Record<string, unknown>; content?: unknown[] }) => {
    if (n.type === 'databaseEmbed' && typeof n.attrs?.pageId === 'string') ids.add(n.attrs.pageId);
    (n.content as typeof n[] | undefined)?.forEach(visit);
  };
  if (body && typeof body === 'object') visit(body as never);
  const out: Record<string, ExportTable> = {};
  for (const id of ids) {
    const r = getState().records.get(id);
    if (r?.type === 'page' && r.kind === 'database' && !r.deleted) { const t = await databaseTable(r); if (t) out[id] = t; }
  }
  return out;
}

const emoji = (page: PageRecord) => (page.icon?.type === 'emoji' ? page.icon.value : null);

async function save(name: string, bytes: Uint8Array, filter: { name: string; extensions: string[] }, title: string) {
  try {
    const path = await bridge.win.saveFile({ name, bytes, filters: [filter], title });
    if (path) toast.success(`Exported ${path.split(/[\\/]/).pop() ?? name}`);
    return path;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Couldn’t save the file');
    return null;
  }
}

// ── Markdown ────────────────────────────────────────────────────────────────
export async function exportMarkdownFile(page: PageRecord): Promise<string | null> {
  let md: string;
  if (page.kind === 'database') {
    const t = await databaseTable(page);
    const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
    md = `# ${page.title || 'Untitled'}\n\n` + (t && t.columns.length
      ? [`| ${t.columns.map(cell).join(' | ')} |`, `| ${t.columns.map(() => '---').join(' | ')} |`, ...t.rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n') + '\n'
      : '');
  } else {
    const body = await latestBody(page);
    md = `# ${page.title || 'Untitled'}\n\n${body ? pmToMarkdown(body, { resolveTitle: titleOf }) : ''}`;
  }
  return save(exportFileName(page, 'md'), new TextEncoder().encode(md), { name: 'Markdown', extensions: ['md'] }, 'Export as Markdown');
}

// ── Word ────────────────────────────────────────────────────────────────────
type DocxImage = import('./docx').DocxImage;

function sniff(b: Uint8Array): DocxImage['type'] | null {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'gif';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'bmp';
  return null;
}

/** Image bytes Word can embed (webp/svg/avif are converted to PNG through a canvas), with pixel size. */
async function docxImage(attrs: { assetId: string | null; src: string | null }): Promise<DocxImage | null> {
  let bytes: Uint8Array | null = null;
  let mime = '';
  if (attrs.assetId) {
    const { ensureAsset } = await import('@/lib/assetFetch');
    await ensureAsset(attrs.assetId).catch(() => false);
    bytes = await bridge.assets.read(attrs.assetId).catch(() => null);
    mime = (getState().records.get(attrs.assetId) as AssetRecord | undefined)?.mime ?? '';
  } else if (attrs.src) {
    try { const r = await fetch(attrs.src); if (r.ok) { bytes = new Uint8Array(await r.arrayBuffer()); mime = r.headers.get('content-type') ?? ''; } } catch { /* offline / CORS */ }
  }
  if (!bytes?.length) return null;
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime || undefined }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const width = img.naturalWidth || 600, height = img.naturalHeight || 400;
    const type = sniff(bytes);
    if (type) return { data: bytes, type, width, height };
    const scale = Math.min(1, 2400 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
    if (!blob) return null;
    return { data: new Uint8Array(await blob.arrayBuffer()), type: 'png', width, height };
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}

export async function exportDocx(page: PageRecord): Promise<string | null> {
  try {
    const [{ buildDocx }, body] = await Promise.all([import('./docx'), page.kind === 'database' ? Promise.resolve(page.content) : latestBody(page)]);
    const bytes = await buildDocx({
      title: page.title || 'Untitled', icon: emoji(page), body,
      database: page.kind === 'database' ? await databaseTable(page) : null,
      databases: await embeddedTables(body),
      resolveImage: docxImage, resolveTitle: titleOf,
      creator: getState().session?.user.name || 'Monolith',
    });
    return await save(exportFileName(page, 'docx'), bytes, { name: 'Word document', extensions: ['docx'] }, 'Export as Word');
  } catch (e) {
    console.error('[export] docx failed', e);
    toast.error('Couldn’t export as Word');
    return null;
  }
}

// ── PDF ─────────────────────────────────────────────────────────────────────
let printing = false;

/** Letter for US/Canada locales, A4 elsewhere (inches). */
function paper() {
  const us = /^(en-(us|ca)|es-(us|mx)|fr-ca)$/i.test(navigator.language);
  return us ? { width: 8.5, height: 11, marginX: 0.75, marginY: 0.7 } : { width: 8.27, height: 11.69, marginX: 0.75, marginY: 0.7 };
}

async function printHtml(page: PageRecord): Promise<string> {
  const [{ pmToHtml, tableHtml, esc }, body] = await Promise.all([import('./html'), page.kind === 'database' ? Promise.resolve(page.content) : latestBody(page)]);
  const needsMath = JSON.stringify(body ?? '').includes('Math"');
  const needsCode = JSON.stringify(body ?? '').includes('"codeBlock"');
  const [katex, hl] = await Promise.all([
    needsMath ? Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([k]) => k.default).catch(() => null) : null,
    needsCode ? Promise.all([import('lowlight'), import('@/lib/syntax')]).then(async ([m, syn]) => {
      const ll = m.createLowlight(m.common);
      syn.registerSyntax(ll); // luau, tsx/jsx aliases…
      await syn.loadExtraGrammars(ll); // powershell, dockerfile…
      return ll;
    }).catch(() => null) : null,
  ]);
  const databases = await embeddedTables(body);
  const html = pmToHtml(body, {
    assetUrl: (id) => bridge.assets.url(id),
    resolveTitle: titleOf,
    databases,
    math: katex ? (latex, display) => { try { return katex.renderToString(latex, { displayMode: display, throwOnError: false, output: 'html' }); } catch { return null; } } : undefined,
    highlight: hl ? (code, lang) => {
      try {
        const tree = lang && hl.registered(lang) ? hl.highlight(lang, code) : null;
        return tree ? hastToHtml(tree) : null;
      } catch { return null; }
    } : undefined,
  });
  const icon = page.icon?.type === 'emoji' ? `<div class="mx-icon">${esc(page.icon.value)}</div>`
    : page.icon?.type === 'image' ? `<div class="mx-icon"><img src="${esc(bridge.assets.url(page.icon.assetId))}" alt=""></div>` : '';
  const banner = page.banner?.type === 'image' ? `<img class="mx-banner" src="${esc(bridge.assets.url(page.banner.assetId))}" alt="" style="object-position:center ${Number(page.banner.offsetY) || 50}%">` : '';
  const db = page.kind === 'database' ? await databaseTable(page) : null;
  const edited = new Date(page.updatedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  return `${banner}${icon}<h1 class="mx-title">${esc(page.title || 'Untitled')}</h1><div class="mx-meta">Last edited ${esc(edited)}${db ? ` · ${db.rows.length} row${db.rows.length === 1 ? '' : 's'}` : ''}</div>${db ? tableHtml(db, false) : ''}${html}`;
}

type Hast = { type: string; value?: string; tagName?: string; properties?: { className?: string[] }; children?: Hast[] };
function hastToHtml(n: Hast): string {
  const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
  if (n.type === 'text') return esc(n.value ?? '');
  const inner = (n.children ?? []).map(hastToHtml).join('');
  if (n.type === 'element') {
    const cls = n.properties?.className?.join(' ');
    return `<span${cls ? ` class="${esc(cls)}"` : ''}>${inner}</span>`;
  }
  return inner;
}

async function settle(root: HTMLElement) {
  const imgs = [...root.querySelectorAll('img')];
  await Promise.race([
    Promise.all(imgs.map((i) => (i.complete ? Promise.resolve() : i.decode().catch(() => {})))),
    new Promise((r) => setTimeout(r, 8000)),
  ]);
  await document.fonts?.ready.catch(() => {});
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}

export async function exportPdf(page: PageRecord): Promise<string | null> {
  if (printing) return null;
  printing = true;
  let root: HTMLElement | null = null;
  try {
    await import('./print.css');
    root = document.createElement('div');
    root.id = 'mn-print-root';
    root.dataset.font = page.font;
    root.innerHTML = await printHtml(page);
    document.body.appendChild(root);
    document.documentElement.classList.add('mn-printing');
    await settle(root);
    const name = exportFileName(page, 'pdf');
    if (bridge.kind === 'tauri') {
      try {
        const path = await bridge.win.printToPdf({ name, page: paper() });
        if (path) toast.success(`Exported ${path.split(/[\\/]/).pop() ?? name}`);
        return path;
      } catch (e) {
        console.warn('[export] direct PDF failed, falling back to the print dialog', e);
      }
    }
    // Fallback: the system print dialog ("Save as PDF"). The title becomes the suggested file name.
    const prevTitle = document.title;
    document.title = name.replace(/\.pdf$/, '');
    try { window.print(); } finally { document.title = prevTitle; }
    return null;
  } catch (e) {
    console.error('[export] pdf failed', e);
    toast.error('Couldn’t export as PDF');
    return null;
  } finally {
    document.documentElement.classList.remove('mn-printing');
    root?.remove();
    printing = false;
  }
}
