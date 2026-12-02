// ─────────────────────────────────────────────────────────────────────────────
// ProseMirror JSON ⇄ Markdown. Pure TS: no DOM, no TipTap. Runs in Vite + Node.
//
// Node/mark vocabulary (must match desktop/src/editor/extensions):
//   blocks: paragraph, heading{level}, bulletList, orderedList{start}, listItem,
//           taskList, taskItem{checked}, blockquote, horizontalRule,
//           codeBlock{language}, blockMath{latex}, table/tableRow/tableHeader/tableCell,
//           image{src,assetId,alt,title,width,align}, callout{variant,icon},
//           toggle{open} > toggleSummary(inline*) + toggleBody(block+),
//           columns > column(block+), fileAttachment{assetId,name,size,mime},
//           databaseEmbed{pageId}, tableOfContents
//   inline: text, hardBreak, inlineMath{latex}, pageMention{id,title}, dateMention{date}
//   marks:  bold, italic, strike, code, underline, link{href}, highlight{color},
//           textColor{color}, subscript, superscript
//
// Markdown extensions (all degrade gracefully in other renderers):
//   callout   > [!NOTE] 💡            (variants: CALLOUT NOTE TIP IMPORTANT WARNING CAUTION)
//   toggle    <details><summary>…</summary> … </details>
//   mention   [[Title]](monolith://page/<id>)      date  [@Dec 2, 2026](monolith://date/2026-12-02)
//   file      [📎 name](monolith://file/<assetId>?size=…&mime=…)
//   database  [🗃 Title](monolith://database/<pageId>)
//   columns   <!-- columns --> … <!-- column --> … <!-- /columns -->
//   toc       [TOC]
//   image     ![alt](monolith://asset/<id> "title")  (+ #w=480&align=center)
// ─────────────────────────────────────────────────────────────────────────────

export interface PMMark { type: string; attrs?: Record<string, unknown> }
export interface PMNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: PMNode[];
  text?: string;
  marks?: PMMark[];
}
export interface PMDoc extends PMNode { type: 'doc'; content: PMNode[] }

export interface MarkdownOptions {
  /** Resolve live titles for mentions / database embeds. */
  resolveTitle?: (pageId: string) => string | undefined;
}

export const CALLOUT_VARIANTS = ['default', 'note', 'tip', 'important', 'warning', 'caution'] as const;
export type CalloutVariant = (typeof CALLOUT_VARIANTS)[number];
export const CALLOUT_ICONS: Record<CalloutVariant, string> = {
  default: '💡', note: 'ℹ️', tip: '✅', important: '📌', warning: '⚠️', caution: '🛑',
};

// ═════════════════════════════════════════════════════════════════════════════
// Serializer: PM → Markdown
// ═════════════════════════════════════════════════════════════════════════════

export function pmToMarkdown(doc: unknown, opts: MarkdownOptions = {}): string {
  const root = doc as PMNode | null | undefined;
  if (!root || typeof root !== 'object') return '';
  const blocks = root.type === 'doc' ? root.content ?? [] : [root];
  return serializeBlocks(blocks, opts).replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function serializeBlocks(nodes: PMNode[], o: MarkdownOptions): string {
  const out: string[] = [];
  for (const n of nodes) {
    const s = serializeBlock(n, o);
    if (s !== null) out.push(s);
  }
  return out.join('\n\n');
}

function indent(s: string, pad: string): string {
  return s.split('\n').map((l) => (l ? pad + l : l)).join('\n');
}

function serializeBlock(n: PMNode, o: MarkdownOptions): string | null {
  const a = n.attrs ?? {};
  const c = n.content ?? [];
  switch (n.type) {
    case 'paragraph': {
      if (!c.length) return null;
      return escapeLineStarts(serializeInline(c, o));
    }
    case 'heading': {
      const lvl = Math.min(6, Math.max(1, Number(a.level) || 1));
      return '#'.repeat(lvl) + ' ' + serializeInline(c, o).replace(/\n/g, ' ');
    }
    case 'blockquote':
      return quote(serializeBlocks(c, o));
    case 'callout': {
      const variant = (CALLOUT_VARIANTS as readonly string[]).includes(String(a.variant)) ? (a.variant as CalloutVariant) : 'default';
      const tag = variant === 'default' ? 'CALLOUT' : variant.toUpperCase();
      const icon = typeof a.icon === 'string' && a.icon && a.icon !== CALLOUT_ICONS[variant] ? ' ' + a.icon : '';
      const body = serializeBlocks(c, o);
      return quote(`[!${tag}]${icon}` + (body ? '\n' + body : ''));
    }
    case 'bulletList':
    case 'orderedList':
    case 'taskList': {
      let i = Number(a.start) || 1;
      return c.map((item) => {
        let marker = n.type === 'orderedList' ? `${i++}.` : '-';
        if (item.type === 'taskItem' || n.type === 'taskList') marker += item.attrs?.checked ? ' [x]' : ' [ ]';
        return listItem(marker, item.content ?? [], o);
      }).join('\n');
    }
    case 'listItem':
    case 'taskItem':
      return listItem(n.type === 'taskItem' ? (a.checked ? '- [x]' : '- [ ]') : '-', c, o);
    case 'horizontalRule':
      return '---';
    case 'codeBlock': {
      const text = c.map((t) => t.text ?? '').join('');
      const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((m) => m.length));
      const fence = '`'.repeat(longest + 1);
      return `${fence}${a.language ? String(a.language) : ''}\n${text}\n${fence}`;
    }
    case 'blockMath':
      return `$$\n${String(a.latex ?? '').trim()}\n$$`;
    case 'image':
      return imageMd(a);
    case 'table':
      return tableMd(n, o);
    case 'toggle': {
      const summary = c.find((x) => x.type === 'toggleSummary');
      const body = c.find((x) => x.type === 'toggleBody');
      const sum = serializeInline(summary?.content ?? [], o).replace(/\n/g, ' ');
      const inner = serializeBlocks(body?.content ?? [], o);
      return `<details${a.open ? ' open' : ''}>\n<summary>${sum}</summary>\n\n${inner}${inner ? '\n\n' : ''}</details>`;
    }
    case 'columns': {
      const cols = c.filter((x) => x.type === 'column').map((col) => serializeBlocks(col.content ?? [], o));
      return `<!-- columns -->\n\n${cols.join('\n\n<!-- column -->\n\n')}\n\n<!-- /columns -->`;
    }
    case 'column':
      return serializeBlocks(c, o);
    case 'fileAttachment': {
      const q = new URLSearchParams();
      if (a.size) q.set('size', String(a.size));
      if (a.mime) q.set('mime', String(a.mime));
      const qs = q.toString();
      return `[📎 ${escapeLinkText(String(a.name ?? 'file'))}](monolith://file/${a.assetId ?? ''}${qs ? '?' + qs : ''})`;
    }
    case 'databaseEmbed': {
      const id = String(a.pageId ?? '');
      const title = o.resolveTitle?.(id) ?? 'Database';
      return `[🗃 ${escapeLinkText(title || 'Database')}](monolith://database/${id})`;
    }
    case 'tableOfContents':
      return '[TOC]';
    case 'toggleSummary':
      return serializeInline(c, o);
    case 'toggleBody':
      return serializeBlocks(c, o);
    default:
      // Unknown block: best effort — inline content or children.
      if (c.length && c.every((x) => x.type === 'text' || x.type === 'hardBreak')) return serializeInline(c, o);
      return c.length ? serializeBlocks(c, o) : null;
  }
}

function quote(s: string): string {
  return s.split('\n').map((l) => (l ? '> ' + l : '>')).join('\n');
}

function listItem(marker: string, children: PMNode[], o: MarkdownOptions): string {
  const pad = ' '.repeat(marker.replace(/ \[[ x]\]$/, '').length + 1);
  const parts: string[] = [];
  children.forEach((ch, idx) => {
    let s = serializeBlock(ch, o) ?? '';
    if (idx === 0) {
      if (ch.type !== 'paragraph') { parts.push(marker); s = indent(s, pad); parts.push('\n' + s); return; }
      const lines = s.split('\n');
      parts.push(marker + (lines[0] ? ' ' + lines[0] : ''));
      if (lines.length > 1) parts.push('\n' + indent(lines.slice(1).join('\n'), pad));
      return;
    }
    const isList = /List$/.test(ch.type);
    parts.push((isList ? '\n' : '\n\n') + indent(s, pad));
  });
  if (!parts.length) parts.push(marker);
  return parts.join('');
}

function imageMd(a: Record<string, unknown>): string {
  let src = a.assetId ? `monolith://asset/${a.assetId}` : String(a.src ?? '');
  const frag = new URLSearchParams();
  if (a.width) frag.set('w', String(Math.round(Number(a.width))));
  if (a.align && a.align !== 'center') frag.set('align', String(a.align));
  if ([...frag].length) src += '#' + frag.toString();
  const title = a.title ? ` "${String(a.title).replace(/"/g, '\\"')}"` : '';
  return `![${escapeLinkText(String(a.alt ?? ''))}](${src.replace(/ /g, '%20')}${title})`;
}

function tableMd(n: PMNode, o: MarkdownOptions): string {
  const rows = (n.content ?? []).filter((r) => r.type === 'tableRow');
  if (!rows.length) return '';
  const grid = rows.map((r) => (r.content ?? []).map((cell) => {
    const paras = (cell.content ?? []).map((b) => (b.content && b.type !== 'paragraph' ? serializeBlock(b, o) ?? '' : serializeInline(b.content ?? [], o)));
    return paras.join('<br>').replace(/\n/g, '<br>').replace(/\|/g, '\\|');
  }));
  const cols = Math.max(...grid.map((r) => r.length));
  for (const r of grid) while (r.length < cols) r.push('');
  const line = (cells: string[]) => '| ' + cells.map((c) => c || ' ').join(' | ') + ' |';
  const out = [line(grid[0]!), '| ' + Array(cols).fill('---').join(' | ') + ' |'];
  for (const r of grid.slice(1)) out.push(line(r));
  return out.join('\n');
}

// ── inline serialization ────────────────────────────────────────────────────
const MARK_ORDER = ['link', 'bold', 'italic', 'strike', 'underline', 'highlight', 'textColor', 'subscript', 'superscript'];
const DELIM_MARKS = new Set(['bold', 'italic', 'strike', 'highlight']);

function markOpen(m: PMMark): string {
  const c = m.attrs?.color;
  switch (m.type) {
    case 'bold': return '**';
    case 'italic': return '*';
    case 'strike': return '~~';
    case 'underline': return '<u>';
    case 'highlight': return c ? `<mark data-color="${c}">` : '==';
    case 'textColor': return `<span data-color="${c ?? 'default'}">`;
    case 'subscript': return '<sub>';
    case 'superscript': return '<sup>';
    case 'link': return '[';
    default: return '';
  }
}
function markClose(m: PMMark): string {
  switch (m.type) {
    case 'bold': return '**';
    case 'italic': return '*';
    case 'strike': return '~~';
    case 'underline': return '</u>';
    case 'highlight': return m.attrs?.color ? '</mark>' : '==';
    case 'textColor': return '</span>';
    case 'subscript': return '</sub>';
    case 'superscript': return '</sup>';
    case 'link': {
      const href = String(m.attrs?.href ?? '');
      let depth = 0, balanced = true;
      for (const ch of href) { if (ch === '(') depth++; else if (ch === ')' && --depth < 0) balanced = false; }
      return /[\s<>]/.test(href) || !balanced || depth !== 0 ? `](<${href.replace(/[<>]/g, encodeURIComponent)}>)` : `](${href})`;
    }
    default: return '';
  }
}
const markKey = (m: PMMark) => m.type + (m.attrs && Object.keys(m.attrs).length ? JSON.stringify(sortObj(m.attrs)) : '');
function sortObj(o: Record<string, unknown>) {
  const r: Record<string, unknown> = {};
  for (const k of Object.keys(o).sort()) if (o[k] != null) r[k] = o[k];
  return r;
}
const knownMark = (m: PMMark) => MARK_ORDER.includes(m.type);
const hasMark = (n: PMNode | undefined, type: string) => !!n?.marks?.some((m) => m.type === type);

/** Moves whitespace at the edges of emphasis spans outside them (keeps flanking rules happy). */
function hoistWhitespace(nodes: PMNode[]): PMNode[] {
  const out: PMNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.type !== 'text' || !n.marks?.some((m) => DELIM_MARKS.has(m.type)) || hasMark(n, 'code')) { out.push(n); continue; }
    const text = n.text ?? '';
    const lead = /^\s+/.exec(text)?.[0] ?? '';
    const trail = text.length > lead.length ? /\s+$/.exec(text)?.[0] ?? '' : '';
    const prev = nodes[i - 1], next = nodes[i + 1];
    const strip = (keepIf: PMNode | undefined) => (n.marks ?? []).filter((m) => !DELIM_MARKS.has(m.type) || hasMark(keepIf, m.type));
    const mid = text.slice(lead.length, text.length - trail.length);
    if (lead) out.push({ type: 'text', text: lead, marks: strip(prev) });
    if (mid) out.push({ ...n, text: mid });
    if (trail) out.push({ type: 'text', text: trail, marks: strip(next) });
  }
  return out;
}

export function serializeInline(nodes: PMNode[], o: MarkdownOptions = {}): string {
  const list = hoistWhitespace(nodes);
  let out = '';
  const stack: PMMark[] = [];
  for (const n of list) {
    const want = (n.marks ?? []).filter((m) => knownMark(m)).sort((a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type));
    const wantKeys = new Set(want.map(markKey));
    let k = 0;
    while (k < stack.length && wantKeys.has(markKey(stack[k]!))) k++;
    for (let j = stack.length - 1; j >= k; j--) out += markClose(stack[j]!);
    stack.length = k;
    const open = new Set(stack.map(markKey));
    for (const m of want) if (!open.has(markKey(m))) { out += markOpen(m); stack.push(m); }
    out += inlineAtom(n, o, out);
  }
  for (let j = stack.length - 1; j >= 0; j--) out += markClose(stack[j]!);
  return out;
}

function inlineAtom(n: PMNode, o: MarkdownOptions, before: string): string {
  const a = n.attrs ?? {};
  switch (n.type) {
    case 'text': {
      const t = n.text ?? '';
      if (hasMark(n, 'code')) {
        const longest = Math.max(0, ...(t.match(/`+/g) ?? []).map((m) => m.length));
        const fence = '`'.repeat(longest + 1);
        const pad = t.startsWith('`') || t.endsWith('`') || (t.startsWith(' ') && t.endsWith(' ') && t.trim()) ? ' ' : '';
        return fence + pad + t + pad + fence;
      }
      return escapeText(t, before, hasMark(n, 'link'));
    }
    case 'hardBreak': return '\\\n';
    case 'inlineMath': return `$${String(a.latex ?? '').trim()}$`;
    case 'pageMention': {
      const title = (a.id ? o.resolveTitle?.(String(a.id)) : undefined) ?? String(a.title ?? 'Untitled');
      return `[[${title.replace(/[[\]]/g, '')}]]` + (a.id ? `(monolith://page/${a.id})` : '');
    }
    case 'dateMention': {
      const d = String(a.date ?? '');
      return `[@${formatDateLabel(d)}](monolith://date/${d})`;
    }
    case 'image': return imageMd(a);
    case 'text-placeholder': return '';
    default: return n.text ? escapeText(n.text, before) : '';
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function formatDateLabel(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${MONTHS[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}, ${m[1]}`;
}

function escapeText(t: string, before: string, inLink = false): string {
  let s = '';
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    const prev = i > 0 ? t[i - 1]! : before[before.length - 1] ?? '';
    const next = t[i + 1] ?? '';
    if ('\\*`[]$'.includes(ch)) s += '\\' + ch;
    else if (ch === '_' && !(/[\p{L}\p{N}]/u.test(prev) && /[\p{L}\p{N}]/u.test(next))) s += '\\_';
    else if ((ch === '~' || ch === '=') && (next === ch || prev === ch)) s += '\\' + ch;
    else if (ch === '<' && /[A-Za-z/!]/.test(next)) s += '\\<';
    else if (ch === '&' && /^&(#\d+|[a-z]+);/.test(t.slice(i))) s += '\\&';
    else if (!inLink && ch === ':' && t.slice(i, i + 3) === '://' && /https?$/i.test(t.slice(Math.max(0, i - 5), i))) s += '\\:';
    else s += ch;
  }
  return s;
}

function escapeLinkText(t: string): string {
  return t.replace(/([\\[\]])/g, '\\$1');
}

function escapeLineStarts(s: string): string {
  return s.split('\n').map((line) => {
    if (/^(#{1,6}(\s|$)|>|[-+](\s|$)|\||~~~|[-_]{3,}\s*$)/.test(line)) return '\\' + line;
    const m = /^(\d+)([.)])(\s|$)/.exec(line);
    if (m) return m[1] + '\\' + line.slice(m[1]!.length);
    if (/^ {4}/.test(line)) return line.trimStart();
    return line;
  }).join('\n');
}

// ═════════════════════════════════════════════════════════════════════════════
// Parser: Markdown → PM
// ═════════════════════════════════════════════════════════════════════════════

export function markdownToPm(md: string): PMDoc {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  const content = parseBlocks(lines);
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] };
}

/** Parses inline markdown only (titles, table cells…). */
export function markdownInlineToPm(md: string): PMNode[] {
  return parseInline(md);
}

const RE = {
  fence: /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)?.*$/,
  heading: /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/,
  hr: /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/,
  quote: /^ {0,3}> ?/,
  list: /^( *)([-*+]|\d{1,9}[.)])(?:( +)(.*))?$/,
  tableSep: /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/,
  mathOpen: /^ {0,3}\$\$(.*)$/,
  details: /^ {0,3}<details(\s+open)?\s*>\s*(.*)$/i,
  columns: /^ {0,3}<!--\s*columns(?::\d)?\s*-->\s*$/i,
  column: /^ {0,3}<!--\s*column\s*-->\s*$/i,
  columnsEnd: /^ {0,3}<!--\s*\/columns\s*-->\s*$/i,
  toc: /^ {0,3}\[TOC\]\s*$/i,
};

function isBlank(l: string | undefined) { return l === undefined || /^\s*$/.test(l); }
function leadingSpaces(l: string) { return /^ */.exec(l)![0].length; }

function startsBlock(line: string, next: string | undefined): boolean {
  return RE.fence.test(line) || RE.heading.test(line) || RE.hr.test(line) || RE.quote.test(line) ||
    RE.mathOpen.test(line) || RE.details.test(line) || RE.columns.test(line) || RE.column.test(line) || RE.columnsEnd.test(line) ||
    (RE.list.test(line) && !!RE.list.exec(line)![3]) || (line.includes('|') && next !== undefined && RE.tableSep.test(next) && next.includes('-'));
}

function parseBlocks(lines: string[]): PMNode[] {
  const out: PMNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) { i++; continue; }

    // fenced code
    let m = RE.fence.exec(line);
    if (m) {
      const fence = m[1]!;
      const ind = leadingSpaces(line);
      const body: string[] = [];
      i++;
      while (i < lines.length) {
        const l = lines[i]!;
        const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
        if (close.test(l)) { i++; break; }
        body.push(l.slice(Math.min(ind, leadingSpaces(l))));
        i++;
      }
      const text = body.join('\n');
      out.push({ type: 'codeBlock', attrs: { language: m[2] || null }, content: text ? [{ type: 'text', text }] : [] });
      continue;
    }

    // block math
    m = RE.mathOpen.exec(line);
    if (m) {
      const rest = m[1]!;
      const one = /^(.*)\$\$\s*$/.exec(rest);
      if (one && rest.trim().length > 2) { out.push({ type: 'blockMath', attrs: { latex: one[1]!.trim() } }); i++; continue; }
      const body: string[] = rest.trim() ? [rest] : [];
      i++;
      while (i < lines.length && !/^\s*(.*)\$\$\s*$/.test(lines[i]!)) body.push(lines[i++]!);
      if (i < lines.length) { const tail = /^\s*(.*)\$\$\s*$/.exec(lines[i]!)![1]!; if (tail.trim()) body.push(tail); i++; }
      out.push({ type: 'blockMath', attrs: { latex: body.join('\n').trim() } });
      continue;
    }

    if (RE.toc.test(line)) { out.push({ type: 'tableOfContents' }); i++; continue; }

    // columns
    if (RE.columns.test(line)) {
      const cols: string[][] = [[]];
      let depth = 0;
      i++;
      while (i < lines.length) {
        const l = lines[i]!;
        if (RE.columns.test(l)) depth++;
        else if (RE.columnsEnd.test(l)) { if (depth === 0) { i++; break; } depth--; }
        else if (RE.column.test(l) && depth === 0) { cols.push([]); i++; continue; }
        cols[cols.length - 1]!.push(l);
        i++;
      }
      out.push({
        type: 'columns', attrs: { count: cols.length },
        content: cols.map((c) => { const b = parseBlocks(c); return { type: 'column', content: b.length ? b : [{ type: 'paragraph' }] }; }),
      });
      continue;
    }
    if (RE.column.test(line) || RE.columnsEnd.test(line)) { i++; continue; }

    // details → toggle
    m = RE.details.exec(line);
    if (m) {
      const open = !!m[1];
      const buf: string[] = [];
      let first = m[2] ?? '';
      let depth = 0;
      i++;
      const pushLine = (l: string) => buf.push(l);
      if (first.trim()) pushLine(first);
      first = '';
      while (i < lines.length) {
        const l = lines[i]!;
        if (/<details[\s>]/i.test(l)) depth++;
        if (/<\/details>\s*$/i.test(l)) {
          if (depth === 0) { const before = l.replace(/<\/details>\s*$/i, ''); if (before.trim()) pushLine(before); i++; break; }
          depth--;
        }
        pushLine(l);
        i++;
      }
      let summary = '';
      const joined = buf.join('\n');
      const sm = /^\s*<summary>([\s\S]*?)<\/summary>\s*\n?/i.exec(joined);
      let rest = joined;
      if (sm) { summary = sm[1]!.trim(); rest = joined.slice(sm[0].length); }
      const body = parseBlocks(rest.split('\n'));
      out.push({
        type: 'toggle', attrs: { open },
        content: [
          { type: 'toggleSummary', content: parseInline(summary) },
          { type: 'toggleBody', content: body.length ? body : [{ type: 'paragraph' }] },
        ],
      });
      continue;
    }

    // heading
    m = RE.heading.exec(line);
    if (m) {
      out.push({ type: 'heading', attrs: { level: m[1]!.length }, content: parseInline((m[2] ?? '').trim()) });
      i++;
      continue;
    }

    if (RE.hr.test(line)) { out.push({ type: 'horizontalRule' }); i++; continue; }

    // blockquote / callout
    if (RE.quote.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && RE.quote.test(lines[i]!)) buf.push(lines[i++]!.replace(RE.quote, ''));
      const cm = /^\[!(CALLOUT|NOTE|TIP|IMPORTANT|WARNING|CAUTION|INFO|DANGER|SUCCESS|QUESTION|EXAMPLE|BUG|ABSTRACT|QUOTE)\][-+]?\s*(.*)$/i.exec(buf[0] ?? '');
      if (cm) {
        const map: Record<string, CalloutVariant> = { callout: 'default', info: 'note', danger: 'caution', bug: 'caution', success: 'tip', question: 'important', example: 'default', abstract: 'note', quote: 'default' };
        const key = cm[1]!.toLowerCase();
        const variant: CalloutVariant = (CALLOUT_VARIANTS as readonly string[]).includes(key) ? (key as CalloutVariant) : map[key] ?? 'default';
        let icon = CALLOUT_ICONS[variant];
        let firstText = cm[2]!.trim();
        const em = /^(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*)\s*(.*)$/u.exec(firstText);
        if (em) { icon = em[1]!; firstText = em[2]!; }
        const body = parseBlocks([...(firstText ? [firstText, ''] : []), ...buf.slice(1)]);
        out.push({ type: 'callout', attrs: { variant, icon }, content: body.length ? body : [{ type: 'paragraph' }] });
      } else {
        const body = parseBlocks(buf);
        out.push({ type: 'blockquote', content: body.length ? body : [{ type: 'paragraph' }] });
      }
      continue;
    }

    // list
    m = RE.list.exec(line);
    if (m && (m[3] || isBlank(m[4] ?? ''))) {
      const r = parseList(lines, i);
      out.push(...r.nodes);
      i = r.next;
      continue;
    }

    // table
    if (line.includes('|') && i + 1 < lines.length && RE.tableSep.test(lines[i + 1]!) && lines[i + 1]!.includes('-')) {
      const header = splitRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && !isBlank(lines[i]) && lines[i]!.includes('|')) rows.push(splitRow(lines[i++]!));
      const cols = header.length;
      const mkCell = (type: string, s: string): PMNode => ({ type, content: [{ type: 'paragraph', content: parseInline(s) }] });
      out.push({
        type: 'table',
        content: [
          { type: 'tableRow', content: header.map((h) => mkCell('tableHeader', h)) },
          ...rows.map((r) => ({ type: 'tableRow', content: Array.from({ length: cols }, (_, k) => mkCell('tableCell', r[k] ?? '')) })),
        ],
      });
      continue;
    }

    // paragraph
    const buf: string[] = [line.replace(/^ {1,3}/, '')];
    i++;
    while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines[i]!, lines[i + 1])) buf.push(lines[i++]!.replace(/^ +/, ''));
    out.push(...paragraphFrom(buf.join('\n')));
  }
  return out;
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '', code = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
    if (ch === '`') code = !code;
    if (ch === '|' && !code) { cells.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells.map((c) => c.replace(/<br\s*\/?>/gi, '\n'));
}

/** A paragraph: lifts block-level atoms (images, file/database links) out of the inline flow. */
function paragraphFrom(src: string): PMNode[] {
  const trimmed = src.trim();
  const special = /^\[(📎|🗃️?)\s*((?:\\.|[^\]])*)\]\(monolith:\/\/(file|database)\/([^)?\s]+)(?:\?([^)\s]*))?\)$/u.exec(trimmed);
  if (special) {
    if (special[3] === 'database') return [{ type: 'databaseEmbed', attrs: { pageId: special[4] } }];
    const q = new URLSearchParams(special[5] ?? '');
    return [{
      type: 'fileAttachment',
      attrs: { assetId: special[4], name: special[2]!.replace(/\\(.)/g, '$1'), size: q.get('size') ? Number(q.get('size')) : null, mime: q.get('mime') },
    }];
  }
  const inline = parseInline(src);
  const out: PMNode[] = [];
  let cur: PMNode[] = [];
  const flush = () => {
    while (cur.length && cur[cur.length - 1]!.type === 'hardBreak') cur.pop();
    while (cur.length && cur[0]!.type === 'hardBreak') cur.shift();
    const f = cur[0], l = cur[cur.length - 1];
    if (f?.type === 'text') { f.text = f.text!.replace(/^\s+/, ''); if (!f.text) cur.shift(); }
    if (l?.type === 'text' && cur.length) { l.text = l.text!.replace(/\s+$/, ''); if (!l.text) cur.pop(); }
    if (cur.length && !(cur.length === 1 && cur[0]!.type === 'text' && !cur[0]!.text!.trim())) out.push({ type: 'paragraph', content: cur });
    cur = [];
  };
  for (const n of inline) {
    if (n.type === 'image') { flush(); out.push(n); } else cur.push(n);
  }
  flush();
  return out;
}

interface ListItemRaw { task: boolean | null; ordered: boolean; num: number; lines: string[] }

function parseList(lines: string[], start: number): { nodes: PMNode[]; next: number } {
  const first = RE.list.exec(lines[start]!)!;
  const baseIndent = first[1]!.length;
  const items: ListItemRaw[] = [];
  let i = start;
  while (i < lines.length) {
    const m = RE.list.exec(lines[i]!);
    if (!m || m[1]!.length !== baseIndent || (!m[3] && !isBlank(m[4] ?? ''))) break;
    const ordered = /\d/.test(m[2]!);
    const contentIndent = baseIndent + m[2]!.length + Math.min(4, m[3]?.length ?? 1);
    let text = m[4] ?? '';
    let task: boolean | null = null;
    const tm = /^\[([ xX])\](?:\s+|$)(.*)$/.exec(text);
    if (tm) { task = tm[1] !== ' '; text = tm[2]!; }
    const body: string[] = [text];
    i++;
    while (i < lines.length) {
      const l = lines[i]!;
      if (isBlank(l)) {
        let j = i + 1;
        while (j < lines.length && isBlank(lines[j])) j++;
        if (j < lines.length && leadingSpaces(lines[j]!) > baseIndent) { while (i < j) { body.push(''); i++; } continue; }
        break;
      }
      const ind = leadingSpaces(l);
      if (ind > baseIndent) { body.push(l.slice(Math.min(ind, contentIndent))); i++; continue; }
      // lazy continuation of the first paragraph
      if (ind <= baseIndent && !startsBlock(l, lines[i + 1]) && !RE.list.test(l) && body.every((b) => b !== '') && body.length >= 1 && !RE.list.test(body[body.length - 1]!)) {
        body.push(l.trim()); i++; continue;
      }
      break;
    }
    items.push({ task, ordered, num: parseInt(m[2]!, 10) || 1, lines: body });
    // skip blank lines between items of the same list
    let j = i;
    while (j < lines.length && isBlank(lines[j])) j++;
    if (j > i && j < lines.length) {
      const nm = RE.list.exec(lines[j]!);
      if (nm && nm[1]!.length === baseIndent && /\d/.test(nm[2]!) === ordered) { i = j; continue; }
    }
  }
  // group consecutive items of the same kind
  const nodes: PMNode[] = [];
  let k = 0;
  while (k < items.length) {
    const it = items[k]!;
    const kind = it.task !== null ? 'taskList' : it.ordered ? 'orderedList' : 'bulletList';
    const group: ListItemRaw[] = [];
    while (k < items.length) {
      const x = items[k]!;
      const xk = x.task !== null ? 'taskList' : x.ordered ? 'orderedList' : 'bulletList';
      if (xk !== kind) break;
      group.push(x); k++;
    }
    const content = group.map((g) => {
      const blocks = parseBlocks(g.lines);
      if (!blocks.length || blocks[0]!.type !== 'paragraph') blocks.unshift({ type: 'paragraph' });
      return kind === 'taskList'
        ? { type: 'taskItem', attrs: { checked: !!g.task }, content: blocks }
        : { type: 'listItem', content: blocks };
    });
    const node: PMNode = { type: kind, content };
    if (kind === 'orderedList') node.attrs = { start: group[0]!.num };
    nodes.push(node);
  }
  return { nodes, next: i };
}

// ── inline parsing (CommonMark-lite delimiter algorithm) ────────────────────
type Tok =
  | { k: 'text'; text: string }
  | { k: 'delim'; ch: string; count: number; orig: number; canOpen: boolean; canClose: boolean }
  | { k: 'node'; node: PMNode }
  | { k: 'code'; text: string }
  | { k: 'group'; mark: PMMark; children: Tok[] };

const PUNCT = /[!-/:-@[-`{-~\p{P}\p{S}]/u;
const WS = /\s/;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function parseInline(src: string): PMNode[] {
  const toks = processEmphasis(tokenize(src));
  return mergeText(flatten(toks, []));
}

function findBracketClose(s: string, from: number, open = '[', close = ']'): number {
  let depth = 0;
  for (let j = from; j < s.length; j++) {
    const ch = s[j]!;
    if (ch === '\\') { j++; continue; }
    if (ch === '`') {
      const run = /^`+/.exec(s.slice(j))![0];
      const end = s.indexOf(run, j + run.length);
      if (end > 0) { j = end + run.length - 1; continue; }
    }
    if (ch === open) depth++;
    else if (ch === close) { depth--; if (depth === 0) return j; }
  }
  return -1;
}

/** Parses `(href "title")` at s[from] === '('. */
function parseDest(s: string, from: number): { href: string; title: string | null; end: number } | null {
  if (s[from] !== '(') return null;
  let j = from + 1;
  while (s[j] === ' ') j++;
  let href = '';
  if (s[j] === '<') {
    const e = s.indexOf('>', j);
    if (e < 0) return null;
    href = s.slice(j + 1, e); j = e + 1;
  } else {
    let depth = 0;
    while (j < s.length) {
      const ch = s[j]!;
      if (ch === '\\' && j + 1 < s.length) { href += s[j + 1]; j += 2; continue; }
      if (ch === ' ' || ch === '\n') break;
      if (ch === '(') depth++;
      if (ch === ')') { if (depth === 0) break; depth--; }
      href += ch; j++;
    }
  }
  while (s[j] === ' ') j++;
  let title: string | null = null;
  if (s[j] === '"' || s[j] === "'") {
    const q = s[j]!;
    let t = '';
    j++;
    while (j < s.length && s[j] !== q) { if (s[j] === '\\') j++; t += s[j] ?? ''; j++; }
    title = t; j++;
    while (s[j] === ' ') j++;
  }
  if (s[j] !== ')') return null;
  return { href, title, end: j + 1 };
}

const HTML_MARKS: Record<string, (attrs: string) => PMMark> = {
  u: () => ({ type: 'underline' }),
  ins: () => ({ type: 'underline' }),
  sub: () => ({ type: 'subscript' }),
  sup: () => ({ type: 'superscript' }),
  b: () => ({ type: 'bold' }),
  strong: () => ({ type: 'bold' }),
  i: () => ({ type: 'italic' }),
  em: () => ({ type: 'italic' }),
  s: () => ({ type: 'strike' }),
  del: () => ({ type: 'strike' }),
  mark: (a) => ({ type: 'highlight', attrs: { color: /data-color="([^"]*)"/.exec(a)?.[1] ?? null } }),
  span: (a) => ({ type: 'textColor', attrs: { color: /data-color="([^"]*)"/.exec(a)?.[1] ?? 'default' } }),
};

function tokenize(s: string): Tok[] {
  const toks: Tok[] = [];
  let buf = '';
  const flush = () => { if (buf) { toks.push({ k: 'text', text: buf }); buf = ''; } };
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    const prev = i > 0 ? s[i - 1]! : '';

    if (ch === '\\') {
      const nx = s[i + 1];
      if (nx === '\n') { flush(); toks.push({ k: 'node', node: { type: 'hardBreak' } }); i += 2; continue; }
      if (nx !== undefined && /[!-/:-@[-`{-~]/.test(nx)) { buf += nx; i += 2; continue; }
      buf += ch; i++; continue;
    }
    if (ch === '\n') {
      buf = buf.replace(/ +$/, '');
      flush(); toks.push({ k: 'node', node: { type: 'hardBreak' } }); i++;
      while (s[i] === ' ') i++;
      continue;
    }
    if (ch === '`') {
      const run = /^`+/.exec(s.slice(i))![0];
      let j = i + run.length, end = -1;
      while (j < s.length) {
        const k = s.indexOf(run, j);
        if (k < 0) break;
        if (s[k + run.length] !== '`' && s[k - 1] !== '`') { end = k; break; }
        j = k + /^`+/.exec(s.slice(k))![0].length;
      }
      if (end >= 0) {
        let text = s.slice(i + run.length, end).replace(/\n/g, ' ');
        if (text.length > 2 && text.startsWith(' ') && text.endsWith(' ') && text.trim()) text = text.slice(1, -1);
        flush(); toks.push({ k: 'code', text });
        i = end + run.length; continue;
      }
      buf += run; i += run.length; continue;
    }
    if (ch === '$' && s[i + 1] !== '$' && s[i + 1] !== undefined && !WS.test(s[i + 1]!)) {
      let j = i + 1, end = -1;
      while (j < s.length) {
        if (s[j] === '\\') { j += 2; continue; }
        if (s[j] === '\n' && s[j + 1] === '\n') break;
        if (s[j] === '$') { if (!WS.test(s[j - 1]!) && !/\d/.test(s[j + 1] ?? '')) end = j; break; }
        j++;
      }
      if (end > i + 1) {
        flush(); toks.push({ k: 'node', node: { type: 'inlineMath', attrs: { latex: s.slice(i + 1, end) } } });
        i = end + 1; continue;
      }
    }
    if (ch === '$' && s[i + 1] === '$') {
      const end = s.indexOf('$$', i + 2);
      if (end > i + 2) {
        flush(); toks.push({ k: 'node', node: { type: 'inlineMath', attrs: { latex: s.slice(i + 2, end).trim() } } });
        i = end + 2; continue;
      }
    }
    if (ch === '*' || ch === '_' || ch === '~' || ch === '=') {
      const run = new RegExp(`^\\${ch}+`).exec(s.slice(i))![0];
      const before = prev || ' ';
      const after = s[i + run.length] ?? ' ';
      const left = !WS.test(after) && (!PUNCT.test(after) || WS.test(before) || PUNCT.test(before));
      const right = !WS.test(before) && (!PUNCT.test(before) || WS.test(after) || PUNCT.test(after));
      let canOpen = left, canClose = right;
      if (ch === '_') { canOpen = left && (!right || PUNCT.test(before)); canClose = right && (!left || PUNCT.test(after)); }
      if ((ch === '~' || ch === '=') && run.length !== 2) { buf += run; i += run.length; continue; }
      flush(); toks.push({ k: 'delim', ch, count: run.length, orig: run.length, canOpen, canClose });
      i += run.length; continue;
    }
    if (ch === '[' && s[i + 1] === '[') {
      const end = s.indexOf(']]', i + 2);
      if (end > i + 2 && !s.slice(i + 2, end).includes('\n')) {
        const title = s.slice(i + 2, end);
        let id: string | null = null;
        let j = end + 2;
        const dm = /^\(monolith:\/\/page\/([^)\s]+)\)/.exec(s.slice(j));
        if (dm) { id = dm[1]!; j += dm[0].length; }
        flush(); toks.push({ k: 'node', node: { type: 'pageMention', attrs: { id, title } } });
        i = j; continue;
      }
    }
    if (ch === '[' || (ch === '!' && s[i + 1] === '[')) {
      const img = ch === '!';
      const ob = img ? i + 1 : i;
      const cb = findBracketClose(s, ob);
      const dest = cb > 0 ? parseDest(s, cb + 1) : null;
      if (dest) {
        const text = s.slice(ob + 1, cb);
        flush();
        if (img) toks.push({ k: 'node', node: imageNode(text, dest.href, dest.title) });
        else {
          const dm = /^monolith:\/\/date\/(\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?)$/.exec(dest.href);
          if (dm) toks.push({ k: 'node', node: { type: 'dateMention', attrs: { date: dm[1] } } });
          else {
            const pm = /^monolith:\/\/page\/(.+)$/.exec(dest.href);
            if (pm) toks.push({ k: 'node', node: { type: 'pageMention', attrs: { id: pm[1], title: text.replace(/\\(.)/g, '$1') } } });
            else toks.push({ k: 'group', mark: { type: 'link', attrs: { href: dest.href } }, children: processEmphasis(tokenize(text)) });
          }
        }
        i = dest.end; continue;
      }
    }
    if (ch === '<') {
      const auto = /^<((?:https?|mailto|monolith):[^\s<>]+)>/i.exec(s.slice(i));
      if (auto) {
        flush(); toks.push({ k: 'group', mark: { type: 'link', attrs: { href: auto[1] } }, children: [{ k: 'text', text: auto[1]! }] });
        i += auto[0].length; continue;
      }
      if (/^<br\s*\/?>/i.test(s.slice(i))) {
        flush(); toks.push({ k: 'node', node: { type: 'hardBreak' } });
        i += /^<br\s*\/?>/i.exec(s.slice(i))![0].length; continue;
      }
      const tm = /^<(u|ins|sub|sup|mark|span|b|strong|i|em|s|del)(\s[^>]*)?>/i.exec(s.slice(i));
      if (tm) {
        const tag = tm[1]!.toLowerCase();
        const openRe = new RegExp(`<${tag}(\\s[^>]*)?>`, 'gi');
        const closeTag = `</${tag}>`;
        let depth = 1, j = i + tm[0].length, end = -1;
        while (j < s.length) {
          const lower = s.slice(j).toLowerCase();
          if (lower.startsWith(closeTag)) { depth--; if (depth === 0) { end = j; break; } j += closeTag.length; continue; }
          openRe.lastIndex = 0;
          const om = openRe.exec(s.slice(j));
          if (om && om.index === 0) { depth++; j += om[0].length; continue; }
          j++;
        }
        if (end >= 0) {
          flush();
          toks.push({ k: 'group', mark: HTML_MARKS[tag]!(tm[2] ?? ''), children: processEmphasis(tokenize(s.slice(i + tm[0].length, end))) });
          i = end + closeTag.length; continue;
        }
      }
    }
    if (ch === '&') {
      const em = /^&(#\d+|#x[0-9a-f]+|[a-z]+);/i.exec(s.slice(i));
      if (em) {
        const e = em[1]!;
        const val = e.startsWith('#x') || e.startsWith('#X') ? String.fromCodePoint(parseInt(e.slice(2), 16)) : e.startsWith('#') ? String.fromCodePoint(parseInt(e.slice(1), 10)) : ENTITIES[e.toLowerCase()];
        if (val !== undefined) { buf += val; i += em[0].length; continue; }
      }
    }
    if ((ch === 'h' || ch === 'H') && !/[\p{L}\p{N}]/u.test(prev)) {
      const um = /^https?:\/\/[^\s<]+/i.exec(s.slice(i));
      if (um) {
        let url = um[0];
        while (/[.,;:!?'"*_~]$/.test(url) || (url.endsWith(')') && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0))) url = url.slice(0, -1);
        flush(); toks.push({ k: 'group', mark: { type: 'link', attrs: { href: url } }, children: [{ k: 'text', text: url }] });
        i += url.length; continue;
      }
    }
    buf += ch; i++;
  }
  flush();
  return toks;
}

function imageNode(alt: string, href: string, title: string | null): PMNode {
  const [base, frag = ''] = href.split('#');
  const q = new URLSearchParams(frag);
  const am = /^monolith:\/\/asset\/([^?#\s]+)/.exec(base!);
  const width = q.get('w') ? Number(q.get('w')) : null;
  return {
    type: 'image',
    attrs: {
      src: am ? null : base,
      assetId: am ? am[1] : null,
      alt: alt.replace(/\\(.)/g, '$1') || null,
      title,
      width: width && Number.isFinite(width) ? width : null,
      align: q.get('align') ?? 'center',
    },
  };
}

function processEmphasis(toks: Tok[]): Tok[] {
  let i = 0;
  while (i < toks.length) {
    const t = toks[i]!;
    if (t.k !== 'delim' || !t.canClose || t.count <= 0) { i++; continue; }
    let found = false;
    for (let j = i - 1; j >= 0; j--) {
      const o = toks[j]!;
      if (o.k !== 'delim' || o.ch !== t.ch || !o.canOpen || o.count <= 0) continue;
      if ((t.ch === '*' || t.ch === '_') && (o.canClose || t.canOpen) && (o.orig + t.orig) % 3 === 0 && !(o.orig % 3 === 0 && t.orig % 3 === 0)) continue;
      let use: number;
      let mark: PMMark;
      if (t.ch === '~' || t.ch === '=') {
        if (o.count < 2 || t.count < 2) continue;
        use = 2;
        mark = t.ch === '~' ? { type: 'strike' } : { type: 'highlight', attrs: { color: null } };
      } else {
        use = o.count >= 2 && t.count >= 2 ? 2 : 1;
        mark = { type: use === 2 ? 'bold' : 'italic' };
      }
      const inner = toks.slice(j + 1, i);
      o.count -= use; t.count -= use;
      toks.splice(j + 1, i - j - 1, { k: 'group', mark, children: inner });
      i = j + 2;
      found = true;
      break;
    }
    if (!found) i++;
  }
  return toks;
}

function flatten(toks: Tok[], marks: PMMark[]): PMNode[] {
  const out: PMNode[] = [];
  const withMarks = (n: PMNode, extra: PMMark[] = []): PMNode => {
    const all = [...marks, ...extra];
    return all.length ? { ...n, marks: all } : n;
  };
  for (const t of toks) {
    switch (t.k) {
      case 'text': if (t.text) out.push(withMarks({ type: 'text', text: t.text })); break;
      case 'delim': if (t.count > 0) out.push(withMarks({ type: 'text', text: t.ch.repeat(t.count) })); break;
      case 'code': if (t.text) out.push(withMarks({ type: 'text', text: t.text }, [{ type: 'code' }])); break;
      case 'node': out.push(t.node); break;
      case 'group': {
        const has = marks.some((m) => m.type === t.mark.type && t.mark.type !== 'textColor' && t.mark.type !== 'highlight');
        out.push(...flatten(t.children, has ? marks : [...marks.filter((m) => m.type !== t.mark.type), t.mark]));
        break;
      }
    }
  }
  return out;
}

function mergeText(nodes: PMNode[]): PMNode[] {
  const out: PMNode[] = [];
  for (const n of nodes) {
    const last = out[out.length - 1];
    if (n.type === 'text' && last?.type === 'text' && marksEq(last.marks, n.marks)) last.text += n.text ?? '';
    else out.push(n.type === 'text' ? { ...n } : n);
  }
  return out;
}

function marksEq(a: PMMark[] | undefined, b: PMMark[] | undefined) {
  const ka = (a ?? []).map(markKey).sort().join('|');
  const kb = (b ?? []).map(markKey).sort().join('|');
  return ka === kb;
}

// ═════════════════════════════════════════════════════════════════════════════
// Helpers used by MCP tools, search, previews
// ═════════════════════════════════════════════════════════════════════════════

/** Plain text of a PM doc (for snippets / word counts). */
export function pmToPlainText(doc: unknown): string {
  const parts: string[] = [];
  const walk = (n: PMNode | undefined) => {
    if (!n) return;
    if (n.type === 'text') parts.push(n.text ?? '');
    else if (n.type === 'hardBreak') parts.push('\n');
    else if (n.type === 'pageMention') parts.push(String(n.attrs?.title ?? ''));
    else if (n.type === 'dateMention') parts.push(formatDateLabel(String(n.attrs?.date ?? '')));
    else if (n.type === 'inlineMath' || n.type === 'blockMath') parts.push(String(n.attrs?.latex ?? ''));
    n.content?.forEach(walk);
    if (n.content && n.type !== 'doc' && !['text', 'hardBreak'].includes(n.type) && n.content.some((c) => c.type === 'text')) parts.push('\n');
  };
  walk(doc as PMNode);
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim();
}

/** Visit every node (depth-first). Return false to skip children. */
export function walkPm(doc: unknown, fn: (n: PMNode, parent: PMNode | null) => void | false): void {
  const rec = (n: PMNode, p: PMNode | null) => {
    if (fn(n, p) === false) return;
    n.content?.forEach((c) => rec(c, n));
  };
  if (doc && typeof doc === 'object') rec(doc as PMNode, null);
}

/** Aliases used by the editor contract (`@/editor`) and the shell's lazy loader. */
export const editorToMarkdown = (json: unknown): string => pmToMarkdown(json);
export const markdownToEditor = (md: string): PMDoc => markdownToPm(md);
