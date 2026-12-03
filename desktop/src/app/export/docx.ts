// TipTap/ProseMirror JSON → Word (.docx) with the `docx` package. Lazy-loaded (only on "Export as Word"),
// pure (no DOM): images come from the caller's `resolveImage`, already in a format Word embeds.
import {
  AlignmentType, BorderStyle, Document, ExternalHyperlink, HeadingLevel, ImageRun, LevelFormat, Packer, Paragraph,
  ShadingType, Table, TableCell, TableRow, TextRun, WidthType,
  type IParagraphOptions, type IRunOptions, type ParagraphChild,
} from 'docx';
import type { PMMark, PMNode } from '@monolith/shared';
import { CALLOUT_ICONS, formatDateLabel } from '@monolith/shared';
import type { ExportTable } from './html';

export interface DocxImage { data: Uint8Array; type: 'png' | 'jpg' | 'gif' | 'bmp'; width: number; height: number }

export interface DocxInput {
  title: string;
  /** Emoji shown before the title. */
  icon?: string | null;
  body: unknown;
  /** Database page: its rows as a table (below the title, before any body). */
  database?: ExportTable | null;
  /** Inline database embeds, by database page id. */
  databases?: Record<string, ExportTable>;
  resolveImage(attrs: { assetId: string | null; src: string | null }): Promise<DocxImage | null>;
  resolveTitle?(pageId: string): string | undefined;
  creator?: string;
}

const FONT = 'Calibri';
const MONO = 'Consolas';
const TEXT = '1F1F1F';
const MUTED = '6B6B6B';
const LINE = 'DADADA';
const CODE_BG = 'F4F4F2';
const MAX_W = 624; // px at 96 dpi = 6.5in (Letter, 1in margins)
const HEX: Record<string, string> = {
  gray: '787774', brown: '9F6B53', orange: 'D9730D', yellow: 'CB912F', green: '448361', blue: '337EA9', purple: '9065B0', pink: 'C14C8A', red: 'D44C47',
};
const BG: Record<string, string> = {
  gray: 'EBECED', brown: 'E9E5E3', orange: 'FAEBDD', yellow: 'FBF3DB', green: 'DDEDEA', blue: 'DDEBF1', purple: 'EAE4F2', pink: 'F4DFEB', red: 'FBE4E4',
};
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];

type Block = Paragraph | Table;
interface Ctx {
  input: DocxInput;
  images: Map<string, DocxImage | null>;
  /** numbering instance counter per ordered-list reference */
  instance: number;
  starts: Set<number>;
}
interface Scope {
  /** list nesting level (0-based) for paragraphs inside list items, -1 outside lists */
  level: number;
  indent: number; // twips
  quote: boolean;
  shade?: string;
  border?: string;
}
const TOP: Scope = { level: -1, indent: 0, quote: false };

/** Build the .docx bytes. */
export async function buildDocx(input: DocxInput): Promise<Uint8Array> {
  const ctx: Ctx = { input, images: new Map(), instance: 0, starts: new Set([1]) };
  await preloadImages(input.body, ctx);
  const children: Block[] = [];
  children.push(new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: (input.icon ? input.icon + ' ' : '') + (input.title || 'Untitled') })] }));
  if (input.database) children.push(dbTable(input.database));
  const root = input.body as PMNode | null;
  if (root && typeof root === 'object') children.push(...blocks(root.type === 'doc' ? root.content ?? [] : [root], ctx, TOP));
  // Word requires a paragraph after a trailing table.
  if (!children.length || children[children.length - 1] instanceof Table) children.push(new Paragraph({}));

  const doc = new Document({
    creator: input.creator ?? 'Monolith',
    title: input.title || 'Untitled',
    styles: {
      default: {
        document: { run: { font: FONT, size: 22, color: TEXT }, paragraph: { spacing: { after: 120, line: 288 } } },
        title: { run: { font: FONT, size: 52, bold: true, color: '111111' }, paragraph: { spacing: { after: 240 } } },
        heading1: { run: { font: FONT, size: 36, bold: true, color: '111111' }, paragraph: { spacing: { before: 360, after: 120 } } },
        heading2: { run: { font: FONT, size: 30, bold: true, color: '111111' }, paragraph: { spacing: { before: 280, after: 100 } } },
        heading3: { run: { font: FONT, size: 26, bold: true, color: '111111' }, paragraph: { spacing: { before: 240, after: 80 } } },
        heading4: { run: { font: FONT, size: 23, bold: true, color: '111111' }, paragraph: { spacing: { before: 200, after: 80 } } },
        hyperlink: { run: { color: '2F6FEB', underline: { type: 'single', color: '2F6FEB' } } },
      },
    },
    numbering: {
      config: [...ctx.starts].map((start) => ({
        reference: `ol-${start}`,
        levels: Array.from({ length: 9 }, (_, level) => ({
          level,
          format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][level % 3]!,
          text: `%${level + 1}.`,
          alignment: AlignmentType.START,
          start: level === 0 ? start : 1,
          style: { paragraph: { indent: { left: 360 * (level + 1) + 360, hanging: 360 } } },
        })),
      })),
    },
    sections: [{ properties: { page: { margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } }, children }],
  });
  return new Uint8Array(await Packer.toArrayBuffer(doc));
}

async function preloadImages(body: unknown, ctx: Ctx) {
  const jobs: Promise<void>[] = [];
  const visit = (n: PMNode) => {
    if (n.type === 'image') {
      const assetId = typeof n.attrs?.assetId === 'string' ? n.attrs.assetId : null;
      const src = typeof n.attrs?.src === 'string' ? n.attrs.src : null;
      const key = assetId ?? src;
      if (key && !ctx.images.has(key)) {
        ctx.images.set(key, null);
        jobs.push(ctx.input.resolveImage({ assetId, src }).then((img) => { ctx.images.set(key, img); }, () => {}));
      }
    }
    n.content?.forEach(visit);
  };
  if (body && typeof body === 'object') visit(body as PMNode);
  await Promise.all(jobs);
}

function blocks(nodes: PMNode[], ctx: Ctx, s: Scope): Block[] {
  return nodes.flatMap((n) => block(n, ctx, s));
}

function para(s: Scope, children: ParagraphChild[], extra: Partial<IParagraphOptions> = {}): Paragraph {
  const border = s.border ? { left: { style: BorderStyle.SINGLE, size: 18, color: s.border, space: 10 } } : undefined;
  return new Paragraph({
    children,
    indent: s.indent ? { left: s.indent } : undefined,
    shading: s.shade ? { type: ShadingType.CLEAR, color: 'auto', fill: s.shade } : undefined,
    border,
    ...extra,
  });
}

function align(a: Record<string, unknown>): IParagraphOptions['alignment'] {
  return a.textAlign === 'center' ? AlignmentType.CENTER : a.textAlign === 'right' ? AlignmentType.RIGHT : a.textAlign === 'justify' ? AlignmentType.JUSTIFIED : undefined;
}

function block(n: PMNode, ctx: Ctx, s: Scope): Block[] {
  const a = n.attrs ?? {};
  const c = n.content ?? [];
  const base: Partial<IRunOptions> = { ...(s.quote ? { italics: true, color: '3A3A3A' } : {}), ...(typeof a.blockColor === 'string' && HEX[a.blockColor] ? { color: HEX[a.blockColor] } : {}) };
  switch (n.type) {
    case 'paragraph':
      return [para(s, runs(c, ctx, base), { alignment: align(a) })];
    case 'heading': {
      const lvl = Math.min(6, Math.max(1, Number(a.level) || 1));
      return [para(s, runs(c, ctx, base), { heading: HEADINGS[lvl - 1], alignment: align(a) })];
    }
    case 'blockquote':
      return blocks(c, ctx, { ...s, quote: true, border: 'BDBDBD', indent: s.indent + 120 });
    case 'callout': {
      const v = typeof a.variant === 'string' ? a.variant : 'default';
      const icon = typeof a.icon === 'string' && a.icon ? a.icon : CALLOUT_ICONS[v as keyof typeof CALLOUT_ICONS] ?? '💡';
      // Adjacent paragraphs with identical shading/border render as one box in Word; the icon heads it.
      const boxed: Scope = { ...s, shade: 'F3F3F1', border: 'C9C9C4' };
      return [para(boxed, [new TextRun({ text: icon })], { spacing: { after: 0 } }), ...blocks(c, ctx, boxed)];
    }
    case 'bulletList':
    case 'orderedList':
    case 'taskList': {
      const ordered = n.type === 'orderedList';
      const start = Math.max(1, Number(a.start) || 1);
      if (ordered) ctx.starts.add(start);
      const instance = ordered ? ++ctx.instance : 0;
      const level = s.level + 1;
      return c.flatMap((item) => listItem(item, ctx, s, level, n.type === 'taskList' || item.type === 'taskItem' ? 'task' : ordered ? { ref: `ol-${start}`, instance } : 'bullet'));
    }
    case 'listItem':
    case 'taskItem':
      return listItem(n, ctx, s, s.level + 1, n.type === 'taskItem' ? 'task' : 'bullet');
    case 'horizontalRule':
      return [new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: LINE, space: 1 } }, spacing: { after: 200 } })];
    case 'codeBlock': {
      const lines = c.map((t) => t.text ?? '').join('').split('\n');
      const children = lines.map((l, i) => new TextRun({ text: l || ' ', font: MONO, size: 19, break: i ? 1 : undefined }));
      return [new Paragraph({
        children,
        indent: s.indent ? { left: s.indent } : undefined,
        shading: { type: ShadingType.CLEAR, color: 'auto', fill: CODE_BG },
        border: { top: box(), bottom: box(), left: box(), right: box() },
        spacing: { before: 120, after: 160, line: 260 },
      })];
    }
    case 'blockMath':
      return [para(s, [new TextRun({ text: String(a.latex ?? ''), font: 'Cambria Math', italics: true })], { alignment: AlignmentType.CENTER })];
    case 'image': {
      const run = imageRun(a, ctx);
      if (!run) return [para(s, [new TextRun({ text: `[${String(a.alt || 'image')}]`, italics: true, color: MUTED })])];
      const out: Block[] = [para(s, [run], { alignment: a.align === 'left' ? AlignmentType.LEFT : a.align === 'right' ? AlignmentType.RIGHT : AlignmentType.CENTER })];
      if (typeof a.title === 'string' && a.title) out.push(para(s, [new TextRun({ text: a.title, italics: true, size: 18, color: MUTED })], { alignment: AlignmentType.CENTER }));
      return out;
    }
    case 'table':
      return [pmTable(n, ctx), new Paragraph({ spacing: { after: 60 } })];
    case 'toggle': {
      const summary = c.find((x) => x.type === 'toggleSummary');
      const body = c.find((x) => x.type === 'toggleBody');
      return [para(s, [new TextRun({ text: '▸ ' }), ...runs(summary?.content ?? [], ctx, { bold: true })]), ...blocks(body?.content ?? [], ctx, { ...s, indent: s.indent + 360 })];
    }
    case 'columns': {
      const cols = c.filter((x) => x.type === 'column');
      if (!cols.length) return [];
      return [new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: noBorders(),
        rows: [new TableRow({ children: cols.map((col) => new TableCell({ width: { size: Math.floor(100 / cols.length), type: WidthType.PERCENTAGE }, borders: noBorders(), children: cellBlocks(col.content ?? [], ctx) })) })],
      }), new Paragraph({ spacing: { after: 0 } })];
    }
    case 'column':
      return blocks(c, ctx, s);
    case 'fileAttachment':
      return [para(s, [new TextRun({ text: `📎 ${String(a.name ?? 'File')}`, color: MUTED })])];
    case 'databaseEmbed': {
      const t = typeof a.pageId === 'string' ? ctx.input.databases?.[a.pageId] : undefined;
      if (t) return [para(s, [new TextRun({ text: t.title || 'Database', bold: true })], { spacing: { before: 200, after: 80 } }), dbTable(t), new Paragraph({ spacing: { after: 60 } })];
      const title = (typeof a.pageId === 'string' && ctx.input.resolveTitle?.(a.pageId)) || 'Database';
      return [para(s, [new TextRun({ text: `🗃 ${title}`, color: MUTED })])];
    }
    case 'tableOfContents':
      return [];
    default:
      if (!c.length) return [];
      return c.some((x) => x.type === 'text') ? [para(s, runs(c, ctx, base))] : blocks(c, ctx, s);
  }
}

function box() { return { style: BorderStyle.SINGLE, size: 4, color: 'E3E3E0', space: 6 }; }
function noBorders() {
  const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  return { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none };
}

type ListKind = 'bullet' | 'task' | { ref: string; instance: number };

function listItem(item: PMNode, ctx: Ctx, s: Scope, level: number, kind: ListKind): Block[] {
  const content = item.content ?? [];
  const inner: Scope = { ...s, level, indent: 0 };
  const out: Block[] = [];
  let first = true;
  for (const child of content) {
    if (first && (child.type === 'paragraph' || child.type === 'heading')) {
      first = false;
      const lvl = Math.min(8, level);
      if (kind === 'task') {
        const checked = !!item.attrs?.checked;
        out.push(para({ ...s, indent: s.indent + 360 * lvl + 360 }, [
          new TextRun({ text: checked ? '☑  ' : '☐  ', font: 'Segoe UI Symbol' }),
          ...runs(child.content ?? [], ctx, checked ? { strike: true, color: MUTED } : {}),
        ], { indent: { left: s.indent + 360 * lvl + 360, hanging: 300 } }));
      } else if (kind === 'bullet') {
        out.push(new Paragraph({ children: runs(child.content ?? [], ctx, {}), bullet: { level: lvl }, spacing: { after: 60 } }));
      } else {
        out.push(new Paragraph({ children: runs(child.content ?? [], ctx, {}), numbering: { reference: kind.ref, level: lvl, instance: kind.instance }, spacing: { after: 60 } }));
      }
      continue;
    }
    first = false;
    if (['bulletList', 'orderedList', 'taskList'].includes(child.type)) out.push(...block(child, ctx, inner));
    else out.push(...block(child, ctx, { ...s, level, indent: s.indent + 360 * (Math.min(8, level) + 1) + 360 }));
  }
  if (first) out.push(new Paragraph({ children: [], bullet: kind === 'bullet' ? { level: Math.min(8, level) } : undefined }));
  return out;
}

function cellBlocks(nodes: PMNode[], ctx: Ctx): Paragraph[] {
  // Cells hold paragraphs (and nested tables, which Word handles, but keep it flat for robustness).
  const out = blocks(nodes, ctx, TOP).map((b) => (b instanceof Table ? new Paragraph({ children: [new TextRun({ text: '[table]', color: MUTED })] }) : b));
  return out.length ? out : [new Paragraph({})];
}

function pmTable(n: PMNode, ctx: Ctx): Table {
  const rows = (n.content ?? []).filter((r) => r.type === 'tableRow');
  const cols = Math.max(1, ...rows.map((r) => (r.content ?? []).reduce((k, c) => k + Math.max(1, Number(c.attrs?.colspan) || 1), 0)));
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    columnWidths: Array(cols).fill(Math.floor(9360 / cols)),
    rows: rows.map((r) => new TableRow({
      children: (r.content ?? []).map((cell) => new TableCell({
        columnSpan: Number(cell.attrs?.colspan) > 1 ? Number(cell.attrs?.colspan) : undefined,
        rowSpan: Number(cell.attrs?.rowspan) > 1 ? Number(cell.attrs?.rowspan) : undefined,
        shading: cell.type === 'tableHeader' ? { type: ShadingType.CLEAR, color: 'auto', fill: 'F2F2F0' } : undefined,
        margins: { top: 60, bottom: 60, left: 100, right: 100 },
        borders: cellBorders(),
        children: cell.type === 'tableHeader'
          ? (cell.content ?? []).map((p) => new Paragraph({ children: runs(p.content ?? [], ctx, { bold: true }) }))
          : cellBlocks(cell.content ?? [], ctx),
      })),
    })),
  });
}

function cellBorders() {
  const b = { style: BorderStyle.SINGLE, size: 4, color: LINE };
  return { top: b, bottom: b, left: b, right: b };
}

function dbTable(t: ExportTable): Table {
  const cols = Math.max(1, t.columns.length);
  const header = new TableRow({
    tableHeader: true,
    children: t.columns.map((c) => new TableCell({
      shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'F2F2F0' }, borders: cellBorders(), margins: { top: 60, bottom: 60, left: 100, right: 100 },
      children: [new Paragraph({ children: [new TextRun({ text: c, bold: true, size: 20 })] })],
    })),
  });
  const body = t.rows.length
    ? t.rows.map((r) => new TableRow({
      children: t.columns.map((_, i) => new TableCell({
        borders: cellBorders(), margins: { top: 60, bottom: 60, left: 100, right: 100 },
        children: [new Paragraph({ children: [new TextRun({ text: r[i] ?? '', size: 20 })] })],
      })),
    }))
    : [new TableRow({ children: [new TableCell({ columnSpan: cols, borders: cellBorders(), children: [new Paragraph({ children: [new TextRun({ text: 'No rows', color: MUTED, italics: true })] })] })] })];
  return new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, columnWidths: Array(cols).fill(Math.floor(9360 / cols)), rows: [header, ...body] });
}

function imageRun(a: Record<string, unknown>, ctx: Ctx): ImageRun | null {
  const key = (typeof a.assetId === 'string' && a.assetId) || (typeof a.src === 'string' && a.src) || '';
  const img = key ? ctx.images.get(key) : null;
  if (!img || !img.width || !img.height) return null;
  const want = Number(a.width) > 0 ? Number(a.width) : img.width;
  const w = Math.min(MAX_W, want);
  const h = Math.round((img.height / img.width) * w);
  return new ImageRun({ type: img.type, data: img.data, transformation: { width: Math.round(w), height: h }, altText: { name: String(a.alt || 'image'), description: String(a.alt || ''), title: String(a.title || '') } });
}

function runs(nodes: PMNode[], ctx: Ctx, base: Partial<IRunOptions>): ParagraphChild[] {
  const out: ParagraphChild[] = [];
  for (const n of nodes) {
    switch (n.type) {
      case 'text': {
        const marks = n.marks ?? [];
        const run = new TextRun({ ...base, ...markOpts(marks), text: n.text ?? '' });
        const link = marks.find((m) => m.type === 'link');
        const href = typeof link?.attrs?.href === 'string' ? link.attrs.href : '';
        if (href && /^(https?:|mailto:|tel:)/i.test(href)) {
          out.push(new ExternalHyperlink({ link: href, children: [new TextRun({ ...base, ...markOpts(marks), text: n.text ?? '', style: 'Hyperlink' })] }));
        } else out.push(run);
        break;
      }
      case 'hardBreak': out.push(new TextRun({ break: 1 })); break;
      case 'inlineMath': out.push(new TextRun({ ...base, text: String(n.attrs?.latex ?? ''), font: 'Cambria Math', italics: true })); break;
      case 'pageMention': {
        const id = typeof n.attrs?.id === 'string' ? n.attrs.id : '';
        const title = (id && ctx.input.resolveTitle?.(id)) || String(n.attrs?.title ?? '') || 'Untitled';
        out.push(new TextRun({ ...base, text: title, underline: { color: 'A0A0A0' } }));
        break;
      }
      case 'dateMention': out.push(new TextRun({ ...base, text: formatDateLabel(String(n.attrs?.date ?? '')), color: MUTED })); break;
      case 'image': { const r = imageRun(n.attrs ?? {}, ctx); if (r) out.push(r); break; }
      default:
        if (n.content) out.push(...runs(n.content, ctx, base));
        else if (n.text) out.push(new TextRun({ ...base, text: n.text }));
    }
  }
  return out;
}

function markOpts(marks: PMMark[]): Partial<IRunOptions> {
  const o: Record<string, unknown> = {};
  for (const m of marks) {
    const a = m.attrs ?? {};
    switch (m.type) {
      case 'bold': o.bold = true; break;
      case 'italic': o.italics = true; break;
      case 'underline': o.underline = {}; break;
      case 'strike': o.strike = true; break;
      case 'code': o.font = MONO; o.size = 20; o.shading = { type: ShadingType.CLEAR, color: 'auto', fill: CODE_BG }; break;
      case 'subscript': o.subScript = true; break;
      case 'superscript': o.superScript = true; break;
      case 'highlight': o.shading = { type: ShadingType.CLEAR, color: 'auto', fill: BG[String(a.color)] ?? 'FBF3DB' }; break;
      case 'textColor': if (HEX[String(a.color)]) o.color = HEX[String(a.color)]; break;
    }
  }
  return o as Partial<IRunOptions>;
}
