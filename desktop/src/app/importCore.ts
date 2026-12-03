// Markdown import core (pure: no DOM, no store). Turns Markdown files — a few loose files or a whole folder
// (Obsidian vault, Notion/Bear/Typora export) — into new PageRecords with TipTap bodies:
//   · title: front-matter `title`, else a leading `# H1` (removed from the body), else the file name
//   · front matter: `title`, `icon`/`emoji` (emoji → page icon), `tags`/`aliases` (tags shown as a line on top,
//     aliases resolve wikilinks); everything else is dropped
//   · folders become nested pages (a folder's `index.md` / `README.md` / `<folder>.md` is its body)
//   · relative images (`![](img/a.png)`, Obsidian `![[a.png|300]]`, data: URIs) are uploaded as assets
//   · `[[Wikilinks]]`, `[[Page|alias]]`, `[[Page#heading]]` and relative `[x](other.md)` links become page
//     mentions when the target is part of the import (or an existing page title in `existingTitles`);
//     unresolved wikilinks stay plain text
// New pages carry `content` on create (CONTRACT.md: a NEW page may; the Y doc is seeded from it).
// The app binding (store writes, toasts, pickers) is importers.ts; the OneDrive integration reuses both.
import type { ID, Icon, PageRecord } from '@monolith/shared';
import { keyBetween, markdownToEditor, newId as defaultNewId, newPage, type PMDoc, type PMNode } from '@monolith/shared';

export interface ImportFile {
  /** Relative path inside the import (`notes/a.md`), or just the file name. `/` or `\` separated. */
  path: string;
  /** Markdown text (for .md/.markdown/.txt); decoded from `bytes` when absent. */
  text?: string;
  /** Raw bytes (images; markdown when `text` is absent). */
  bytes?: Uint8Array;
  mime?: string;
}

export interface ImportOptions {
  spaceId: string;
  parentId?: ID | null;
  /** Wrap everything in one page with this title (folder import: the picked folder's name). */
  rootTitle?: string;
  /** Sort key of the last existing sibling under `parentId`; new roots go after it. */
  afterSortKey?: string | null;
}

export interface ImportHost {
  userId: string;
  /** Upload an image; returns the asset id. */
  putAsset(input: { spaceId: string; name: string; mime: string; bytes: Uint8Array }): Promise<{ id: ID }>;
  /** Existing pages by lower-cased title (wikilinks to pages already in the space). */
  existingTitles?: Map<string, ID>;
  newId?: () => ID;
  now?: () => number;
}

export interface ImportResult {
  /** Every new page, parents before children. */
  pages: PageRecord[];
  /** Pages created directly under `parentId`. */
  roots: PageRecord[];
  /** Images uploaded. */
  assets: number;
  /** Human-readable notes (missing images…). */
  warnings: string[];
}

export const MARKDOWN_EXTS = ['md', 'markdown', 'mdown', 'mkd', 'txt'];
export const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'];
const IMAGE_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif',
};
const FOLDER_NOTES = ['index', 'readme', '_index'];

const ext = (p: string) => /\.([^./]+)$/.exec(p)?.[1]?.toLowerCase() ?? '';
export const isMarkdownPath = (p: string) => MARKDOWN_EXTS.includes(ext(p));
export const isImagePath = (p: string) => IMAGE_EXTS.includes(ext(p));
const stem = (p: string) => (p.split('/').pop() ?? p).replace(/\.[^.]+$/, '');
const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');

/** Resolve `rel` against the directory `dir` ('' = root). Returns null when it escapes the import root. */
export function resolvePath(dir: string, rel: string): string | null {
  const parts = dir ? dir.split('/') : [];
  for (const seg of norm(rel).split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') { if (!parts.length) return null; parts.pop(); } else parts.push(seg);
  }
  return parts.join('/');
}

// ── Front matter ────────────────────────────────────────────────────────────
export interface FrontMatter { [key: string]: string | string[] | undefined }

/** Minimal YAML front matter: `key: value`, `key: [a, b]` and `key:` followed by `- item` lines. */
export function splitFrontMatter(md: string): { data: FrontMatter; body: string } {
  const text = md.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const m = /^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(text);
  if (!m) return { data: {}, body: text };
  const data: FrontMatter = {};
  let listKey: string | null = null;
  for (const raw of m[1]!.split('\n')) {
    const line = raw.replace(/\s+#.*$/, '');
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && listKey) {
      const prev = data[listKey];
      data[listKey] = [...(Array.isArray(prev) ? prev : []), unquote(item[1]!)];
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    const val = kv[2]!.trim();
    listKey = null;
    if (!val) { listKey = key; data[key] = []; continue; }
    if (val.startsWith('[') && val.endsWith(']')) data[key] = val.slice(1, -1).split(',').map((s) => unquote(s.trim())).filter(Boolean);
    else data[key] = unquote(val);
  }
  return { data, body: text.slice(m[0].length) };
}
function unquote(s: string) { return /^(['"]).*\1$/.test(s) ? s.slice(1, -1) : s; }
const fmList = (v: string | string[] | undefined): string[] =>
  (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\s]+/) : []).map((t) => t.replace(/^#/, '').trim()).filter(Boolean);
const fmString = (v: string | string[] | undefined) => (typeof v === 'string' ? v.trim() : '');

/** A short emoji string (no letters/digits) → emoji icon. */
function emojiIcon(v: string): Icon {
  const s = v.trim();
  if (!s || s.length > 16 || /[\p{L}\p{N}]/u.test(s.replace(/️|‍/g, ''))) return null;
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s) ? { type: 'emoji', value: s } : null;
}

// ── Markdown → body ─────────────────────────────────────────────────────────
/** Obsidian embeds/comments → standard markdown the shared parser understands. */
export function preprocessMarkdown(md: string): string {
  return md
    .replace(/%%[\s\S]*?%%/g, '')
    // ![[image.png|300]] / ![[image.png]] → ![](image.png#w=300)
    .replace(/!\[\[([^\]|#\n]+\.(?:png|jpe?g|gif|webp|svg|bmp|avif))(?:\|(\d+)(?:x\d+)?)?\]\]/gi, (_m, file: string, w?: string) => `![](${encodeURI(file.trim())}${w ? `#w=${w}` : ''})`)
    // other embeds (![[Note]]) → a link to the note
    .replace(/!\[\[([^\]\n]+)\]\]/g, '[[$1]]');
}

export interface ParsedMarkdown { title: string | null; icon: Icon; tags: string[]; aliases: string[]; doc: PMDoc }

/** Parse one Markdown document: front matter + leading H1 title + TipTap body. */
export function parseMarkdownDocument(md: string): ParsedMarkdown {
  const { data, body } = splitFrontMatter(md);
  const doc = markdownToEditor(preprocessMarkdown(body)) as PMDoc;
  let title = fmString(data.title) || null;
  const first = doc.content[0];
  if (first?.type === 'heading' && Number(first.attrs?.level) === 1) {
    const h1 = inlineText(first).trim();
    if (!title || h1 === title) { title = h1 || title; doc.content.shift(); }
  }
  if (!doc.content.length) doc.content.push({ type: 'paragraph' });
  const tags = fmList(data.tags ?? data.tag);
  const al = data.aliases ?? data.alias;
  const aliases = (Array.isArray(al) ? al : al ? [al] : []).map((a) => a.trim()).filter(Boolean);
  return { title, icon: emojiIcon(fmString(data.icon) || fmString(data.emoji)), tags, aliases, doc };
}

function inlineText(n: PMNode): string {
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'pageMention') return String(n.attrs?.title ?? '');
  return (n.content ?? []).map(inlineText).join('');
}

function walk(nodes: PMNode[] | undefined, fn: (n: PMNode, parent: PMNode[], i: number) => void) {
  if (!nodes) return;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    fn(n, nodes, i);
    walk(n.content, fn);
  }
}

function decodeDataUri(uri: string): { mime: string; bytes: Uint8Array } | null {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(uri);
  if (!m || !m[1]!.startsWith('image/')) return null;
  try {
    if (m[2]) {
      const bin = atob(m[3]!.replace(/\s/g, ''));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return { mime: m[1]!, bytes };
    }
    return { mime: m[1]!, bytes: new TextEncoder().encode(decodeURIComponent(m[3]!)) };
  } catch { return null; }
}

// ── Import ──────────────────────────────────────────────────────────────────
interface Node {
  path: string; // folder path or file path ('' = import root)
  title: string;
  file: ImportFile | null; // markdown body source
  children: Map<string, Node>;
  page?: PageRecord;
  parsed?: ParsedMarkdown;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const decoder = new TextDecoder();

/** Build new pages (not yet written) from Markdown files and the images they reference. */
export async function buildMarkdownImport(input: ImportFile[], opts: ImportOptions, host: ImportHost): Promise<ImportResult> {
  const mkId = host.newId ?? defaultNewId;
  const warnings: string[] = [];
  const files = input.map((f) => ({ ...f, path: norm(f.path) })).filter((f) => f.path);
  const images = new Map<string, ImportFile>();
  for (const f of files) if (isImagePath(f.path) && f.bytes) images.set(f.path.toLowerCase(), f);
  const mdFiles = files.filter((f) => isMarkdownPath(f.path)).sort((a, b) => collator.compare(a.path, b.path));

  // 1) folder tree of markdown files
  const root: Node = { path: '', title: opts.rootTitle?.trim() || '', file: null, children: new Map() };
  for (const f of mdFiles) {
    const segs = f.path.split('/');
    const dirs = segs.slice(0, -1);
    let cur = root;
    for (let i = 0; i < dirs.length; i++) {
      const key = dirs[i]!.toLowerCase();
      let next = cur.children.get(key + '/');
      if (!next) { next = { path: dirs.slice(0, i + 1).join('/'), title: dirs[i]!, file: null, children: new Map() }; cur.children.set(key + '/', next); }
      cur = next;
    }
    const s = stem(f.path).toLowerCase();
    const folderName = dirs.length ? dirs[dirs.length - 1]!.toLowerCase() : (opts.rootTitle ?? '').toLowerCase();
    // folder note: becomes the folder page's body (first one wins)
    if ((cur !== root || opts.rootTitle) && !cur.file && (FOLDER_NOTES.includes(s) || s === folderName)) { cur.file = f; continue; }
    cur.children.set(f.path.toLowerCase(), { path: f.path, title: stem(f.path), file: f, children: new Map() });
  }

  // 2) parse + allocate ids/titles (needed before bodies so wikilinks can resolve forward)
  const byKey = new Map<string, Node>(); // lower-cased path w/o extension, stem, title, alias → node
  const allNodes: Node[] = [];
  const visit = (n: Node) => {
    if (n !== root || opts.rootTitle) allNodes.push(n);
    for (const c of n.children.values()) visit(c);
  };
  visit(root);
  for (const n of allNodes) {
    if (n.file) {
      const text = n.file.text ?? (n.file.bytes ? decoder.decode(n.file.bytes) : '');
      n.parsed = parseMarkdownDocument(text);
      if (n.parsed.title) n.title = n.parsed.title;
    }
    n.page = newPage({ id: mkId(), spaceId: opts.spaceId, userId: host.userId, title: n.title || 'Untitled', icon: n.parsed?.icon ?? null });
    const keys = [n.file ? n.file.path.replace(/\.[^./]+$/, '') : n.path, n.file ? stem(n.file.path) : '', n.title, ...(n.parsed?.aliases ?? [])];
    for (const k of keys) if (k && !byKey.has(k.toLowerCase())) byKey.set(k.toLowerCase(), n);
  }

  const resolveTarget = (raw: string, fromDir: string): { id: ID; title: string } | null => {
    const target = raw.split('|')[0]!.split('#')[0]!.trim().replace(/\.(md|markdown)$/i, '');
    if (!target) return null;
    const rel = resolvePath(fromDir, target);
    const n = (rel !== null ? byKey.get(rel.toLowerCase()) : undefined) ?? byKey.get(target.toLowerCase()) ?? byKey.get(stem(target).toLowerCase());
    if (n?.page) return { id: n.page.id, title: n.page.title };
    const existing = host.existingTitles?.get(target.toLowerCase());
    return existing ? { id: existing, title: target } : null;
  };

  // 3) bodies: images + links
  let assets = 0;
  const uploaded = new Map<string, ID>();
  const upload = async (key: string, name: string, mime: string, bytes: Uint8Array): Promise<ID | null> => {
    const have = uploaded.get(key);
    if (have) return have;
    try {
      const a = await host.putAsset({ spaceId: opts.spaceId, name, mime, bytes });
      uploaded.set(key, a.id); assets++;
      return a.id;
    } catch (e) { warnings.push(`Couldn’t upload ${name}: ${e instanceof Error ? e.message : String(e)}`); return null; }
  };

  for (const n of allNodes) {
    if (!n.parsed || !n.file) continue;
    const dir = n.file.path.split('/').slice(0, -1).join('/');
    const doc = n.parsed.doc;
    const jobs: Promise<void>[] = [];
    walk(doc.content, (node, parent, i) => {
      if (node.type === 'image' && !node.attrs?.assetId && typeof node.attrs?.src === 'string') {
        const src = node.attrs.src as string;
        if (/^data:/i.test(src)) {
          const d = decodeDataUri(src);
          if (d) jobs.push(upload(src.slice(0, 200) + src.length, `image.${d.mime.split('/')[1]?.replace('+xml', '') ?? 'png'}`, d.mime, d.bytes).then((id) => { if (id) node.attrs = { ...node.attrs, assetId: id, src: null }; }));
          return;
        }
        if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return; // http(s), file:, monolith: … keep as is
        let decoded = src;
        try { decoded = decodeURI(src); } catch { /* keep raw */ }
        const p = resolvePath(dir, decoded);
        const img = (p !== null ? images.get(p.toLowerCase()) : undefined)
          // Obsidian resolves bare names anywhere in the vault
          ?? (!decoded.includes('/') ? [...images.values()].find((f) => f.path.toLowerCase().endsWith('/' + decoded.toLowerCase()) || f.path.toLowerCase() === decoded.toLowerCase()) : undefined);
        if (img?.bytes) {
          const mime = img.mime && img.mime.startsWith('image/') ? img.mime : IMAGE_MIME[ext(img.path)] ?? 'application/octet-stream';
          jobs.push(upload(img.path.toLowerCase(), img.path.split('/').pop() ?? 'image', mime, img.bytes).then((id) => { if (id) node.attrs = { ...node.attrs, assetId: id, src: null }; }));
        } else {
          warnings.push(`Image not found: ${decoded} (in ${n.file!.path})`);
          parent[i] = { type: 'paragraph', content: [{ type: 'text', text: `[image: ${node.attrs?.alt || decoded}]`, marks: [{ type: 'italic' }] }] };
        }
        return;
      }
      if (!node.content?.length) return;
      // inline pass: wikilink mentions + relative .md links
      const out: PMNode[] = [];
      for (const c of node.content) {
        if (c.type === 'pageMention' && !c.attrs?.id) {
          const raw = String(c.attrs?.title ?? '');
          const hit = resolveTarget(raw, dir);
          if (hit) out.push({ type: 'pageMention', attrs: { id: hit.id, title: hit.title } });
          else { const label = raw.includes('|') ? raw.split('|').slice(1).join('|') : raw.split('#')[0] || raw; out.push({ type: 'text', text: label.trim() }); }
          continue;
        }
        const link = c.type === 'text' ? c.marks?.find((m) => m.type === 'link') : undefined;
        const href = typeof link?.attrs?.href === 'string' ? link.attrs.href : '';
        if (link && href && !/^[a-z][a-z0-9+.-]*:/i.test(href) && /\.(md|markdown)(#.*)?$/i.test(href)) {
          let target = href;
          try { target = decodeURI(href); } catch { /* raw */ }
          const hit = resolveTarget(target, dir);
          if (hit) { out.push({ type: 'pageMention', attrs: { id: hit.id, title: hit.title } }); continue; }
          out.push({ ...c, marks: c.marks!.filter((m) => m !== link) });
          continue;
        }
        out.push(c);
      }
      node.content = mergeText(out);
    });
    await Promise.all(jobs);
    if (n.parsed.tags.length) doc.content.unshift({ type: 'paragraph', content: [{ type: 'text', text: n.parsed.tags.map((t) => `#${t}`).join('  '), marks: [{ type: 'italic' }] }] });
    n.page!.content = doc;
  }

  // 4) tree: parent ids + sort keys (folders and files interleaved by name)
  const pages: PageRecord[] = [];
  const roots: PageRecord[] = [];
  const place = (n: Node, parentId: ID | null, sortKey: string) => {
    const page = n.page!;
    page.parentId = parentId;
    page.sortKey = sortKey;
    if (!page.content) page.content = { type: 'doc', content: [{ type: 'paragraph' }] };
    pages.push(page);
    placeChildren(n, page.id, null);
  };
  const placeChildren = (n: Node, parentId: ID | null, after: string | null) => {
    const kids = [...n.children.values()].filter(hasMarkdown).sort((a, b) => collator.compare(a.title, b.title));
    let prev = after;
    for (const c of kids) { prev = keyBetween(prev, null); place(c, parentId, prev); if (parentId === (opts.parentId ?? null)) roots.push(c.page!); }
  };
  if (opts.rootTitle) {
    place(root, opts.parentId ?? null, keyBetween(opts.afterSortKey ?? null, null));
    roots.push(root.page!);
  } else placeChildren(root, opts.parentId ?? null, opts.afterSortKey ?? null);
  const now = host.now?.() ?? Date.now();
  for (const p of pages) { p.createdAt = now; p.updatedAt = now; }
  return { pages, roots, assets, warnings };
}

function hasMarkdown(n: Node): boolean {
  return !!n.file || [...n.children.values()].some(hasMarkdown);
}

/** Join adjacent text nodes with identical marks (after mention → text fallbacks). */
function mergeText(nodes: PMNode[]): PMNode[] {
  const out: PMNode[] = [];
  for (const n of nodes) {
    const last = out[out.length - 1];
    if (n.type === 'text' && !n.text) continue;
    if (last?.type === 'text' && n.type === 'text' && JSON.stringify(last.marks ?? []) === JSON.stringify(n.marks ?? [])) {
      out[out.length - 1] = { ...last, text: (last.text ?? '') + (n.text ?? '') };
    } else out.push(n);
  }
  return out;
}
