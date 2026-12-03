// TipTap/ProseMirror JSON → static, print-ready HTML (the PDF export renders this into a print-only container).
// Pure: no DOM. Syntax highlighting and math are injected by the caller (lowlight / katex are lazy there).
import type { PMMark, PMNode } from '@monolith/shared';
import { CALLOUT_ICONS, formatDateLabel } from '@monolith/shared';

export interface ExportTable { title: string; columns: string[]; rows: string[][] }

export interface HtmlOptions {
  assetUrl(id: string): string;
  resolveTitle?(pageId: string): string | undefined;
  /** Highlighted HTML for a code block, or null for plain text. */
  highlight?(code: string, language: string | null): string | null;
  /** Rendered math HTML, or null to show the LaTeX source. */
  math?(latex: string, display: boolean): string | null;
  /** Inline database embeds, by database page id. */
  databases?: Record<string, ExportTable>;
}

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'];
const color = (c: unknown) => (typeof c === 'string' && COLORS.includes(c) ? c : null);
const safeHref = (h: unknown) => {
  const s = String(h ?? '');
  return /^(https?:|mailto:|tel:|#)/i.test(s) ? s : null;
};

export function pmToHtml(doc: unknown, o: HtmlOptions): string {
  const root = doc as PMNode | null;
  if (!root || typeof root !== 'object') return '';
  return blocks(root.type === 'doc' ? root.content ?? [] : [root], o);
}

function blocks(nodes: PMNode[], o: HtmlOptions): string {
  return nodes.map((n) => block(n, o)).join('');
}

function blockAttrs(n: PMNode): string {
  const a = n.attrs ?? {};
  const out: string[] = [];
  const bc = color(a.blockColor);
  if (bc) out.push(`data-color="${bc}"`);
  if (typeof a.textAlign === 'string' && ['center', 'right', 'justify'].includes(a.textAlign)) out.push(`style="text-align:${a.textAlign}"`);
  return out.length ? ' ' + out.join(' ') : '';
}

export function tableHtml(t: ExportTable, withTitle: boolean): string {
  const head = `<thead><tr>${t.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>`;
  const body = t.rows.length
    ? t.rows.map((r) => `<tr>${t.columns.map((_, i) => `<td>${esc(r[i] ?? '')}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${Math.max(1, t.columns.length)}" class="mx-empty">No rows</td></tr>`;
  return `${withTitle ? `<div class="mx-db-title">${esc(t.title)}</div>` : ''}<table class="mx-table mx-db"><colgroup>${t.columns.map(() => '<col>').join('')}</colgroup>${head}<tbody>${body}</tbody></table>`;
}

function block(n: PMNode, o: HtmlOptions): string {
  const a = n.attrs ?? {};
  const c = n.content ?? [];
  switch (n.type) {
    case 'paragraph': return `<p${blockAttrs(n)}>${inline(c, o) || '<br>'}</p>`;
    case 'heading': {
      const l = Math.min(4, Math.max(1, Number(a.level) || 1)) + 1; // page title is the h1
      return `<h${l}${blockAttrs(n)}>${inline(c, o)}</h${l}>`;
    }
    case 'blockquote': return `<blockquote>${blocks(c, o)}</blockquote>`;
    case 'callout': {
      const v = typeof a.variant === 'string' ? a.variant : 'default';
      const icon = typeof a.icon === 'string' && a.icon ? a.icon : CALLOUT_ICONS[v as keyof typeof CALLOUT_ICONS] ?? '💡';
      return `<div class="mx-callout" data-variant="${esc(v)}"><span class="mx-callout-icon">${esc(icon)}</span><div class="mx-callout-body">${blocks(c, o)}</div></div>`;
    }
    case 'bulletList': return `<ul>${c.map((li) => block(li, o)).join('')}</ul>`;
    case 'orderedList': return `<ol${Number(a.start) > 1 ? ` start="${Number(a.start)}"` : ''}>${c.map((li) => block(li, o)).join('')}</ol>`;
    case 'taskList': return `<ul class="mx-tasks">${c.map((li) => block(li, o)).join('')}</ul>`;
    case 'listItem': return `<li>${blocks(c, o)}</li>`;
    case 'taskItem': return `<li class="mx-task${a.checked ? ' done' : ''}"><span class="mx-check">${a.checked ? '✓' : ''}</span><div>${blocks(c, o)}</div></li>`;
    case 'horizontalRule': return '<hr>';
    case 'codeBlock': {
      const code = c.map((t) => t.text ?? '').join('');
      const lang = typeof a.language === 'string' && a.language ? a.language : null;
      const hl = o.highlight?.(code, lang);
      return `<pre class="mx-code">${lang ? `<span class="mx-lang">${esc(lang)}</span>` : ''}<code>${hl ?? esc(code)}</code></pre>`;
    }
    case 'blockMath': {
      const latex = String(a.latex ?? '');
      return `<div class="mx-math">${o.math?.(latex, true) ?? `<code>${esc(latex)}</code>`}</div>`;
    }
    case 'image': return imageHtml(a, o, true);
    case 'table': {
      const rows = c.map((r) => `<tr>${(r.content ?? []).map((cell) => {
        const tag = cell.type === 'tableHeader' ? 'th' : 'td';
        const ca = cell.attrs ?? {};
        const span = `${Number(ca.colspan) > 1 ? ` colspan="${Number(ca.colspan)}"` : ''}${Number(ca.rowspan) > 1 ? ` rowspan="${Number(ca.rowspan)}"` : ''}`;
        return `<${tag}${span}>${blocks(cell.content ?? [], o)}</${tag}>`;
      }).join('')}</tr>`).join('');
      return `<table class="mx-table"><tbody>${rows}</tbody></table>`;
    }
    case 'toggle': {
      const summary = c.find((x) => x.type === 'toggleSummary');
      const body = c.find((x) => x.type === 'toggleBody');
      return `<div class="mx-toggle"><div class="mx-toggle-summary">${inline(summary?.content ?? [], o)}</div><div class="mx-toggle-body">${blocks(body?.content ?? [], o)}</div></div>`;
    }
    case 'columns': return `<div class="mx-columns">${c.map((col) => `<div class="mx-column">${blocks(col.content ?? [], o)}</div>`).join('')}</div>`;
    case 'column': return blocks(c, o);
    case 'fileAttachment': return `<p class="mx-file">📎 ${esc(a.name ?? 'File')}</p>`;
    case 'databaseEmbed': {
      const t = typeof a.pageId === 'string' ? o.databases?.[a.pageId] : undefined;
      if (t) return `<div class="mx-db-embed">${tableHtml(t, true)}</div>`;
      const title = (typeof a.pageId === 'string' && o.resolveTitle?.(a.pageId)) || 'Database';
      return `<p class="mx-file">🗃 ${esc(title)}</p>`;
    }
    case 'tableOfContents': return '';
    default:
      return c.length ? (c.some((x) => x.type === 'text') ? `<p>${inline(c, o)}</p>` : blocks(c, o)) : '';
  }
}

function imageHtml(a: Record<string, unknown>, o: HtmlOptions, isBlock: boolean): string {
  const src = typeof a.assetId === 'string' && a.assetId ? o.assetUrl(a.assetId) : typeof a.src === 'string' ? a.src : '';
  if (!src) return '';
  const w = Number(a.width);
  const style = w > 0 ? ` style="width:${Math.round(w)}px"` : '';
  const img = `<img src="${esc(src)}" alt="${esc(a.alt ?? '')}"${style}>`;
  if (!isBlock) return img;
  const align = a.align === 'left' || a.align === 'right' ? a.align : 'center';
  const cap = typeof a.title === 'string' && a.title ? `<figcaption>${esc(a.title)}</figcaption>` : '';
  return `<figure class="mx-figure" data-align="${align}">${img}${cap}</figure>`;
}

function inline(nodes: PMNode[], o: HtmlOptions): string {
  return nodes.map((n) => {
    switch (n.type) {
      case 'text': return wrapMarks(esc(n.text ?? ''), n.marks ?? []);
      case 'hardBreak': return '<br>';
      case 'inlineMath': {
        const latex = String(n.attrs?.latex ?? '');
        return o.math?.(latex, false) ?? `<code>${esc(latex)}</code>`;
      }
      case 'pageMention': {
        const id = typeof n.attrs?.id === 'string' ? n.attrs.id : '';
        const title = (id && o.resolveTitle?.(id)) || String(n.attrs?.title ?? '') || 'Untitled';
        return `<span class="mx-mention">${esc(title)}</span>`;
      }
      case 'dateMention': return `<span class="mx-mention">${esc(formatDateLabel(String(n.attrs?.date ?? '')))}</span>`;
      case 'image': return imageHtml(n.attrs ?? {}, o, false);
      default: return n.content ? inline(n.content, o) : n.text ? esc(n.text) : '';
    }
  }).join('');
}

function wrapMarks(html: string, marks: PMMark[]): string {
  let out = html;
  // links outermost so the underline spans the styled text
  const order = [...marks].sort((x, y) => (x.type === 'link' ? 1 : 0) - (y.type === 'link' ? 1 : 0));
  for (const m of order) {
    const a = m.attrs ?? {};
    switch (m.type) {
      case 'bold': out = `<strong>${out}</strong>`; break;
      case 'italic': out = `<em>${out}</em>`; break;
      case 'underline': out = `<u>${out}</u>`; break;
      case 'strike': out = `<s>${out}</s>`; break;
      case 'code': out = `<code>${out}</code>`; break;
      case 'subscript': out = `<sub>${out}</sub>`; break;
      case 'superscript': out = `<sup>${out}</sup>`; break;
      case 'highlight': out = `<mark data-color="${color(a.color) ?? 'yellow'}">${out}</mark>`; break;
      case 'textColor': { const c = color(a.color); if (c) out = `<span class="mx-tc" data-color="${c}">${out}</span>`; break; }
      case 'link': { const h = safeHref(a.href); out = h ? `<a href="${esc(h)}">${out}</a>` : out; break; }
    }
  }
  return out;
}
