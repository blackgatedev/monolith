// Suggestion-driven menus: "/" slash commands, "@" / "[[" mentions, ":" emoji.
import { Extension, InputRule, type Editor, type Range } from '@tiptap/core';
import { ReactRenderer } from '@tiptap/react';
import Suggestion, { type SuggestionOptions, type SuggestionProps } from '@tiptap/suggestion';
import { PluginKey } from '@tiptap/pm/state';
import {
  AlertCircle, AtSign, Calendar, CalendarPlus, ChevronRight, CheckSquare, Code2, Columns2, Columns3, Database, FileText,
  Heading1, Heading2, Heading3, Heading4, Heading5, Heading6, Image as ImageIcon, List, ListOrdered, ListTree, Minus, Paperclip,
  Pilcrow, Plus, Quote, Sigma, Smile, SquareFunction, Table,
} from 'lucide-react';
import type { PageRecord } from '@monolith/shared';
import { createPage, useStore, selectSettings } from '@/store';
import { IconView } from '@/ui/IconView';
import { SuggestionList, type SuggestItem, type SuggestListHandle, type SuggestListProps } from './SuggestionList';
import { searchEmoji, emojiByName } from '../lib/emoji';
import { parseNaturalDate, toIsoDate, dateLabel } from '../lib/dates';
import { getCtx, pickAndInsert } from '../lib/context';
import { loadDatabaseModule } from '../views/DatabaseEmbedView';

// ── shared renderer ─────────────────────────────────────────────────────────
interface RawItem extends Omit<SuggestItem, 'run' | 'icon'> { icon?: React.ReactNode; exec: (editor: Editor, range: Range) => void }

function renderer(variant: SuggestListProps['variant'], empty: string, hideWhenEmpty = false): SuggestionOptions<RawItem, RawItem>['render'] {
  return () => {
    let r: ReactRenderer<SuggestListHandle, SuggestListProps> | null = null;
    let unmount: (() => void) | null = null;
    const toProps = (p: SuggestionProps<RawItem, RawItem>): SuggestListProps => ({
      variant, empty, query: p.query,
      items: p.items.map((it) => ({ ...it, run: () => p.command(it) })),
    });
    const sync = (p: SuggestionProps<RawItem, RawItem>) => {
      if (r) r.element.style.display = hideWhenEmpty && !p.items.length ? 'none' : '';
    };
    return {
      onStart: (p) => {
        r = new ReactRenderer(SuggestionList, { editor: p.editor, props: toProps(p), className: 'mn-suggest-root' });
        sync(p);
        unmount = p.mount(r.element);
      },
      onUpdate: (p) => { r?.updateProps(toProps(p)); sync(p); },
      onKeyDown: ({ event }) => {
        if (event.key === 'Escape') return false;
        if (hideWhenEmpty && r?.element.style.display === 'none') return false;
        return r?.ref?.onKeyDown(event) ?? false;
      },
      onExit: () => { unmount?.(); unmount = null; r?.destroy(); r = null; },
    };
  };
}

const notInCode = ({ editor }: { editor: Editor }) => !editor.isActive('codeBlock');

// ── fuzzy scoring ───────────────────────────────────────────────────────────
export function fuzzyScore(q: string, text: string): number {
  const s = text.toLowerCase();
  if (!q) return 1;
  const compact = s.replace(/[^\p{L}\p{N}]+/gu, '');
  if (compact.startsWith(q.replace(/[^\p{L}\p{N}]+/gu, ''))) return 95 - s.length * 0.1;
  if (s.startsWith(q)) return 100 - s.length * 0.1;
  const wi = s.split(/[\s/-]+/).findIndex((w) => w.startsWith(q));
  if (wi >= 0) return 70 - wi;
  if (s.includes(q)) return 50;
  let i = 0, gaps = 0, last = -1;
  for (const ch of s) {
    if (ch === q[i]) { if (last >= 0) gaps += s.indexOf(ch, last) - last - 1; last = s.indexOf(ch, last + 1); i++; if (i === q.length) break; }
  }
  return i === q.length ? Math.max(1, 30 - gaps) : 0;
}

// ── slash commands ──────────────────────────────────────────────────────────
interface SlashDef {
  id: string; title: string; description: string; icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
  group: string; hint?: string; keywords?: string; run: (editor: Editor) => void;
}

const c = (e: Editor) => e.chain().focus();
export const SLASH: SlashDef[] = [
  { id: 'text', title: 'Text', description: 'Plain paragraph', icon: Pilcrow, group: 'Basic blocks', keywords: 'paragraph p', run: (e) => c(e).setParagraph().run() },
  { id: 'h1', title: 'Heading 1', description: 'Big section heading', icon: Heading1, group: 'Basic blocks', hint: '#', keywords: 'title h1', run: (e) => c(e).setHeading({ level: 1 }).run() },
  { id: 'h2', title: 'Heading 2', description: 'Medium section heading', icon: Heading2, group: 'Basic blocks', hint: '##', keywords: 'subtitle h2', run: (e) => c(e).setHeading({ level: 2 }).run() },
  { id: 'h3', title: 'Heading 3', description: 'Small section heading', icon: Heading3, group: 'Basic blocks', hint: '###', keywords: 'h3', run: (e) => c(e).setHeading({ level: 3 }).run() },
  { id: 'todo', title: 'To-do list', description: 'Track tasks with checkboxes', icon: CheckSquare, group: 'Basic blocks', hint: '[]', keywords: 'task checkbox check', run: (e) => c(e).toggleTaskList().run() },
  { id: 'bullet', title: 'Bulleted list', description: 'A simple bulleted list', icon: List, group: 'Basic blocks', hint: '-', keywords: 'ul unordered', run: (e) => c(e).toggleBulletList().run() },
  { id: 'number', title: 'Numbered list', description: 'A list with numbering', icon: ListOrdered, group: 'Basic blocks', hint: '1.', keywords: 'ol ordered', run: (e) => c(e).toggleOrderedList().run() },
  { id: 'toggle', title: 'Toggle', description: 'Collapsible section', icon: ChevronRight, group: 'Basic blocks', hint: '>>', keywords: 'collapse details expand', run: (e) => c(e).setToggle().run() },
  { id: 'quote', title: 'Quote', description: 'Capture a quotation', icon: Quote, group: 'Basic blocks', hint: '>', keywords: 'blockquote', run: (e) => c(e).toggleBlockquote().run() },
  { id: 'callout', title: 'Callout', description: 'Make writing stand out', icon: AlertCircle, group: 'Basic blocks', keywords: 'note tip warning info admonition', run: (e) => c(e).setCallout({}).run() },
  { id: 'divider', title: 'Divider', description: 'Visually divide blocks', icon: Minus, group: 'Basic blocks', hint: '---', keywords: 'hr rule line separator', run: (e) => c(e).setHorizontalRule().run() },
  { id: 'code', title: 'Code', description: 'Code with syntax highlighting', icon: Code2, group: 'Advanced', hint: '```', keywords: 'snippet pre', run: (e) => c(e).setCodeBlock().run() },
  { id: 'table', title: 'Table', description: 'Simple grid of cells', icon: Table, group: 'Advanced', hint: '|', keywords: 'grid', run: (e) => c(e).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { id: 'math', title: 'Block equation', description: 'TeX math display', icon: Sigma, group: 'Advanced', hint: '$$', keywords: 'latex katex formula equation', run: (e) => c(e).insertBlockAtom('blockMath', { latex: '' }).run() },
  { id: 'cols2', title: '2 columns', description: 'Side-by-side layout', icon: Columns2, group: 'Advanced', keywords: 'layout columns', run: (e) => c(e).insertColumns(2).run() },
  { id: 'cols3', title: '3 columns', description: 'Three column layout', icon: Columns3, group: 'Advanced', keywords: 'layout columns', run: (e) => c(e).insertColumns(3).run() },
  { id: 'toc', title: 'Table of contents', description: 'Outline of headings', icon: ListTree, group: 'Advanced', keywords: 'toc outline', run: (e) => c(e).insertBlockAtom('tableOfContents').run() },
  { id: 'h4', title: 'Heading 4', description: 'Tiny heading', icon: Heading4, group: 'Advanced', hint: '####', run: (e) => c(e).setHeading({ level: 4 }).run() },
  { id: 'h5', title: 'Heading 5', description: 'Tiny heading', icon: Heading5, group: 'Advanced', hint: '#####', run: (e) => c(e).setHeading({ level: 5 }).run() },
  { id: 'h6', title: 'Heading 6', description: 'Tiny heading', icon: Heading6, group: 'Advanced', hint: '######', run: (e) => c(e).setHeading({ level: 6 }).run() },
  { id: 'image', title: 'Image', description: 'Upload or paste an image', icon: ImageIcon, group: 'Media', keywords: 'picture photo upload', run: (e) => { void pickAndInsert(e, 'image'); } },
  { id: 'file', title: 'File', description: 'Attach any file', icon: Paperclip, group: 'Media', keywords: 'attachment upload pdf', run: (e) => { void pickAndInsert(e, 'file'); } },
  { id: 'db-inline', title: 'Database', description: 'Embed a database inline', icon: Database, group: 'Database', keywords: 'table board inline view', run: (e) => c(e).insertBlockAtom('databaseEmbed', { pageId: null }).run() },
  { id: 'db-new', title: 'New inline database', description: 'Create a database in this page', icon: Plus, group: 'Database', keywords: 'create table', run: (e) => {
    const { spaceId, pageId } = getCtx(e);
    void loadDatabaseModule().then(async (m) => {
      const p = m?.createDatabaseFromTemplate ? await m.createDatabaseFromTemplate(spaceId, 'blank', pageId) : null;
      c(e).insertBlockAtom('databaseEmbed', { pageId: p?.id ?? null }).run();
    });
  } },
  { id: 'mention', title: 'Mention a page', description: 'Link to another page', icon: AtSign, group: 'Inline', hint: '@', keywords: 'link page reference', run: (e) => c(e).insertContent('@').run() },
  { id: 'date', title: 'Date', description: 'Insert today’s date', icon: Calendar, group: 'Inline', hint: '@today', keywords: 'today time', run: (e) => c(e).insertContent([{ type: 'dateMention', attrs: { date: toIsoDate(new Date()) } }, { type: 'text', text: ' ' }]).run() },
  { id: 'imath', title: 'Inline equation', description: 'TeX math in a line', icon: SquareFunction, group: 'Inline', hint: '$x$', keywords: 'latex katex formula', run: (e) => c(e).insertContent({ type: 'inlineMath', attrs: { latex: '' } }).run() },
  { id: 'emoji', title: 'Emoji', description: 'Search emoji by name', icon: Smile, group: 'Inline', hint: ':', keywords: 'emoticon smiley', run: (e) => c(e).insertContent(':').run() },
];

const RECENT_KEY = 'mn.slash.recent';
function readRecent(): string[] {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as string[]; } catch { return []; }
}
function pushRecent(id: string) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...readRecent().filter((x) => x !== id)].slice(0, 5))); } catch { /* storage unavailable */ }
}

function slashItems(query: string): RawItem[] {
  const q = query.toLowerCase().trim();
  const mk = (d: SlashDef, group: string): RawItem => ({
    id: `${group}:${d.id}`, title: d.title, description: d.description, hint: d.hint, group,
    icon: <d.icon size={18} strokeWidth={1.6} />,
    exec: (editor, range) => { editor.chain().focus().deleteRange(range).run(); pushRecent(d.id); d.run(editor); },
  });
  if (!q) {
    const recent = readRecent().map((id) => SLASH.find((d) => d.id === id)).filter((d): d is SlashDef => !!d);
    return [...recent.map((d) => mk(d, 'Recent')), ...SLASH.map((d) => mk(d, d.group))];
  }
  return SLASH
    .map((d) => ({ d, s: Math.max(fuzzyScore(q, d.title), fuzzyScore(q, d.keywords ?? '') * 0.8, d.hint === q ? 120 : 0) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 12)
    .map(({ d }) => mk(d, 'Results'));
}

export const SlashCommand = Extension.create({
  name: 'slashCommand',
  addProseMirrorPlugins() {
    return [Suggestion<RawItem, RawItem>({
      editor: this.editor,
      pluginKey: new PluginKey('slash'),
      char: '/',
      allowSpaces: false,
      startOfLine: false,
      allow: notInCode,
      items: ({ query }) => slashItems(query),
      command: ({ editor, range, props }) => props.exec(editor, range),
      render: renderer('slash', 'No matching blocks'),
      placement: 'bottom-start',
      offset: { mainAxis: 6 },
    })];
  },
});

// ── mentions ────────────────────────────────────────────────────────────────
function pageItems(editor: Editor, query: string, limit: number): RawItem[] {
  const st = useStore.getState();
  const { pageId, spaceId } = getCtx(editor);
  const q = query.toLowerCase().trim();
  const recent = new Map((selectSettings(st)?.recent ?? []).map((r, i) => [r.id, i]));
  const pages: { p: PageRecord; s: number }[] = [];
  for (const r of st.records.values()) {
    if (r.type !== 'page' || r.deleted || r.id === pageId) continue;
    const s = fuzzyScore(q, r.title || 'untitled');
    if (s <= 0) continue;
    const boost = (recent.has(r.id) ? 20 - (recent.get(r.id) ?? 0) * 0.3 : 0) + (r.spaceId === spaceId ? 5 : 0);
    pages.push({ p: r, s: (q ? s : 0) + boost + r.updatedAt / 1e14 });
  }
  pages.sort((a, b) => b.s - a.s);
  const parentTitle = (p: PageRecord) => {
    const par = p.parentId ? st.records.get(p.parentId) : null;
    return par && par.type === 'page' ? par.title || 'Untitled' : undefined;
  };
  return pages.slice(0, limit).map(({ p }) => ({
    id: `page:${p.id}`, title: p.title || 'Untitled', group: 'Pages', hint: parentTitle(p),
    icon: <IconView icon={p.icon} size={16} fallback={p.kind === 'database' ? Database : FileText} />,
    exec: (ed, range) => {
      ed.chain().focus().deleteRange(range).insertContent([{ type: 'pageMention', attrs: { id: p.id, title: p.title } }, { type: 'text', text: ' ' }]).run();
    },
  }));
}

function createItem(query: string): RawItem[] {
  const t = query.trim();
  if (!t) return [];
  return [{
    id: 'create', title: `New page “${t}”`, group: 'Create', icon: <Plus size={16} />,
    exec: (ed, range) => {
      const { spaceId, pageId } = getCtx(ed);
      ed.chain().focus().deleteRange(range).run();
      void createPage({ spaceId, parentId: pageId, title: t }).then((p) => {
        ed.chain().focus().insertContent([{ type: 'pageMention', attrs: { id: p.id, title: p.title } }, { type: 'text', text: ' ' }]).run();
      });
    },
  }];
}

function dateItems(query: string): RawItem[] {
  const q = query.trim();
  const cands: Date[] = [];
  if (!q) { const t = new Date(); cands.push(t, new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1)); }
  else { const d = parseNaturalDate(q); if (d) cands.push(d); }
  return cands.map((d) => {
    const iso = toIsoDate(d);
    return {
      id: `date:${iso}`, title: dateLabel(iso), hint: iso, group: 'Date', icon: <CalendarPlus size={16} strokeWidth={1.7} />,
      exec: (ed, range) => { ed.chain().focus().deleteRange(range).insertContent([{ type: 'dateMention', attrs: { date: iso } }, { type: 'text', text: ' ' }]).run(); },
    };
  });
}

export const Mentions = Extension.create({
  name: 'mentionsSuggest',
  addProseMirrorPlugins() {
    return [
      Suggestion<RawItem, RawItem>({
        editor: this.editor,
        pluginKey: new PluginKey('mention-at'),
        char: '@',
        allowSpaces: true,
        allow: notInCode,
        items: ({ query, editor }) => {
          if (query.length > 40 || /\s{2}/.test(query)) return [];
          return [...dateItems(query), ...pageItems(editor, query, 6), ...createItem(query)];
        },
        command: ({ editor, range, props }) => props.exec(editor, range),
        render: renderer('compact', 'No pages', true),
        placement: 'bottom-start',
        offset: { mainAxis: 6 },
      }),
      Suggestion<RawItem, RawItem>({
        editor: this.editor,
        pluginKey: new PluginKey('mention-bracket'),
        char: '[[',
        allowSpaces: true,
        allowedPrefixes: null,
        allow: notInCode,
        items: ({ query, editor }) => [...pageItems(editor, query.replace(/\]+$/, ''), 8), ...createItem(query.replace(/\]+$/, ''))],
        command: ({ editor, range, props }) => props.exec(editor, range),
        render: renderer('compact', 'No pages'),
        placement: 'bottom-start',
        offset: { mainAxis: 6 },
      }),
    ];
  },
});

// ── emoji ───────────────────────────────────────────────────────────────────
export const EmojiSuggest = Extension.create({
  name: 'emojiSuggest',
  addProseMirrorPlugins() {
    return [Suggestion<RawItem, RawItem>({
      editor: this.editor,
      pluginKey: new PluginKey('emoji'),
      char: ':',
      allow: notInCode,
      items: ({ query }) => {
        if (!/^[a-z0-9_+-]{1,30}$/i.test(query)) return [];
        return searchEmoji(query, 8).map((e) => ({
          id: e.name, title: `:${e.name}:`, icon: <span className="mn-emoji">{e.emoji}</span>,
          exec: (ed, range) => { ed.chain().focus().deleteRange(range).insertContent(e.emoji).run(); },
        }));
      },
      command: ({ editor, range, props }) => props.exec(editor, range),
      render: renderer('compact', '', true),
      placement: 'bottom-start',
      offset: { mainAxis: 6 },
    })];
  },
  addInputRules() {
    return [new InputRule({
      find: /:([a-z0-9_+-]{2,30}):$/i,
      handler: ({ state, range, match }) => {
        const e = emojiByName(match[1]!);
        if (!e) return null;
        state.tr.insertText(e, range.from, range.to);
      },
    })];
  },
});
