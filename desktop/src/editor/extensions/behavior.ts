// Keyboard behavior, Markdown clipboard, file paste/drop and find & replace.
import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { Slice, type Node as PMNode, type Schema } from '@tiptap/pm/model';
import { markdownToPm, pmToMarkdown, type PMNode as JNode } from '@monolith/shared';
import { duplicateBlock, moveBlock } from '../lib/blocks';
import { fileToInput, filesToNodes } from '../lib/context';

// ── keymaps ─────────────────────────────────────────────────────────────────
export const BlockKeymap = Extension.create({
  name: 'blockKeymap',
  priority: 200,
  addKeyboardShortcuts() {
    return {
      'Mod-d': ({ editor }) => duplicateBlock(editor.view),
      'Alt-ArrowUp': ({ editor }) => moveBlock(editor.view, -1),
      'Alt-ArrowDown': ({ editor }) => moveBlock(editor.view, 1),
      'Mod-Enter': ({ editor }) => {
        const { $from } = editor.state.selection;
        for (let d = $from.depth; d > 0; d--) {
          const n = $from.node(d);
          if (n.type.name === 'taskItem') {
            editor.view.dispatch(editor.state.tr.setNodeMarkup($from.before(d), undefined, { ...n.attrs, checked: !n.attrs.checked }));
            return true;
          }
        }
        return false;
      },
      // Keep focus in the editor: Tab nests lists (handled by list keymaps first), otherwise swallow.
      Tab: ({ editor }) => {
        if (editor.isActive('listItem')) return editor.commands.sinkListItem('listItem') || true;
        if (editor.isActive('taskItem')) return editor.commands.sinkListItem('taskItem') || true;
        if (editor.isActive('table')) return editor.commands.goToNextCell() || editor.commands.addRowAfter();
        return true;
      },
      'Shift-Tab': ({ editor }) => {
        if (editor.isActive('listItem')) return editor.commands.liftListItem('listItem') || true;
        if (editor.isActive('taskItem')) return editor.commands.liftListItem('taskItem') || true;
        if (editor.isActive('table')) return editor.commands.goToPreviousCell();
        return true;
      },
      // "| a | b |" + Enter → table with that header row
      Enter: ({ editor }) => {
        const { $from, empty } = editor.state.selection;
        if (!empty || $from.parent.type.name !== 'paragraph' || $from.depth !== 1) return false;
        const text = $from.parent.textContent;
        if ($from.parentOffset !== text.length || !/^\|(.+\|)+\s*$/.test(text)) return false;
        const cells = text.trim().slice(1, -1).split('|').map((s) => s.trim());
        if (cells.length < 2) return false;
        const S = editor.schema.nodes;
        const row = (type: 'tableHeader' | 'tableCell', vals: string[]) => S.tableRow!.create(null, vals.map((v) => S[type]!.create(null, S.paragraph!.create(null, v ? editor.schema.text(v) : undefined))));
        const table = S.table!.create(null, [row('tableHeader', cells), row('tableCell', cells.map(() => ''))]);
        const start = $from.before();
        const tr = editor.state.tr.replaceWith(start, $from.after(), table);
        // caret into first body cell
        const firstBodyCell = start + 1 + table.child(0).nodeSize + 1 + 1;
        tr.setSelection(TextSelection.create(tr.doc, firstBodyCell + 1));
        editor.view.dispatch(tr.scrollIntoView());
        return true;
      },
    };
  },
});

// ── markdown clipboard ──────────────────────────────────────────────────────
const MD_SIGNALS = [
  /^#{1,6}\s+\S/m, /^\s*[-*+]\s+\[[ xX]\]\s/m, /^\s*([-*+]|\d+\.)\s+\S/m, /^```/m, /^>\s/m, /^\|.*\|\s*$/m,
  /\*\*[^*\n]+\*\*/, /(^|[^*])\*[^*\s][^*\n]*\*/, /`[^`\n]+`/, /\[[^\]\n]+\]\([^)\s]+\)/, /^\$\$/m, /==[^=\n]+==/, /~~[^~\n]+~~/, /^---\s*$/m,
];
export function looksLikeMarkdown(text: string): boolean {
  if (text.length < 3) return false;
  let hits = 0;
  for (const r of MD_SIGNALS) if (r.test(text)) hits++;
  // a single strong block signal is enough when multi-line; inline-only needs two hints
  return hits >= 2 || (hits === 1 && /\n/.test(text) && MD_SIGNALS.slice(0, 6).some((r) => r.test(text)));
}

function sliceFromMarkdown(schema: Schema, md: string): Slice | null {
  try {
    const json = markdownToPm(md);
    const doc = schema.nodeFromJSON(json as unknown as Record<string, unknown>);
    // single paragraph → inline paste (open slice) so it merges into the current line
    if (doc.childCount === 1 && doc.firstChild!.type.name === 'paragraph') return new Slice(doc.content, 1, 1);
    return new Slice(doc.content, 0, 0);
  } catch (e) {
    console.warn('[editor] markdown paste failed', e);
    return null;
  }
}

export const MarkdownClipboard = Extension.create({
  name: 'markdownClipboard',
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [new Plugin({
      key: new PluginKey('mdClipboard'),
      props: {
        clipboardTextSerializer: (slice) => {
          const content = slice.content.toJSON() as JNode[] | null;
          if (!content) return '';
          // inline-only selection: serialize as a paragraph, drop the trailing newline
          return pmToMarkdown({ type: 'doc', content }).replace(/\n$/, '');
        },
        handlePaste: (view, event) => {
          const dt = event.clipboardData;
          if (!dt || dt.files.length) return false;
          if (editor.isActive('codeBlock')) return false;
          const text = dt.getData('text/plain');
          const html = dt.getData('text/html');
          if (!text) return false;
          const fromPM = html.includes('data-pm-slice');
          const fromCodeEditor = dt.types.includes('vscode-editor-data') || /<meta[^>]+charset[^>]*>\s*<div[^>]+style="[^"]*font-family:[^"]*monospace/i.test(html);
          if (fromPM) return false;
          if (html && !fromCodeEditor && !looksLikeMarkdown(text)) return false;
          if (!looksLikeMarkdown(text)) return false;
          const slice = sliceFromMarkdown(view.state.schema, text);
          if (!slice) return false;
          view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'));
          return true;
        },
      },
    })];
  },
});

// ── file paste / drop ───────────────────────────────────────────────────────
export const FileDrop = Extension.create({
  name: 'fileDrop',
  addProseMirrorPlugins() {
    const editor = this.editor;
    const insert = async (files: File[], at: number | null) => {
      const nodes = await filesToNodes(editor, await Promise.all(files.map(fileToInput)));
      if (!nodes.length) return;
      if (at === null) editor.chain().focus().insertContent(nodes).run();
      else editor.chain().focus().insertContentAt(at, nodes).run();
    };
    return [new Plugin({
      key: new PluginKey('fileDrop'),
      props: {
        handlePaste: (_view, event) => {
          const files = [...(event.clipboardData?.files ?? [])];
          if (!files.length || !editor.isEditable) return false;
          event.preventDefault();
          void insert(files, null);
          return true;
        },
        handleDrop: (view, event, _slice, moved) => {
          if (moved || !editor.isEditable) return false;
          const files = [...(event.dataTransfer?.files ?? [])];
          if (!files.length) return false;
          event.preventDefault();
          const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
          let at: number | null = null;
          if (coords) {
            const $p = view.state.doc.resolve(coords.pos);
            at = $p.depth >= 1 ? $p.after(1) : coords.pos;
          }
          void insert(files, at);
          return true;
        },
      },
    })];
  },
});

// ── find & replace ──────────────────────────────────────────────────────────
export interface FindState { query: string; caseSensitive: boolean; matches: { from: number; to: number }[]; index: number; deco: DecorationSet }
export const findKey = new PluginKey<FindState>('find');

function search(doc: PMNode, query: string, cs: boolean) {
  const out: { from: number; to: number }[] = [];
  if (!query) return out;
  const needle = cs ? query : query.toLowerCase();
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let text = '';
    node.forEach((child) => { text += child.isText ? child.text! : '￼'.repeat(child.nodeSize); });
    const hay = cs ? text : text.toLowerCase();
    let i = hay.indexOf(needle);
    while (i >= 0 && out.length < 5000) { out.push({ from: pos + 1 + i, to: pos + 1 + i + needle.length }); i = hay.indexOf(needle, i + Math.max(1, needle.length)); }
    return false;
  });
  return out;
}

function decorate(doc: PMNode, matches: FindState['matches'], index: number) {
  return DecorationSet.create(doc, matches.map((m, i) => Decoration.inline(m.from, m.to, { class: i === index ? 'mn-find-hit is-current' : 'mn-find-hit' })));
}

export const FindReplace = Extension.create({
  name: 'findReplace',
  addProseMirrorPlugins() {
    return [new Plugin<FindState>({
      key: findKey,
      state: {
        init: () => ({ query: '', caseSensitive: false, matches: [], index: 0, deco: DecorationSet.empty }),
        apply(tr, prev, _old, state) {
          const meta = tr.getMeta(findKey) as Partial<FindState> | undefined;
          if (!meta && !(tr.docChanged && prev.query)) return prev;
          const query = meta?.query ?? prev.query;
          const cs = meta?.caseSensitive ?? prev.caseSensitive;
          const matches = meta?.query !== undefined || meta?.caseSensitive !== undefined || tr.docChanged ? search(state.doc, query, cs) : prev.matches;
          let index = meta?.index ?? prev.index;
          if (index >= matches.length) index = matches.length ? matches.length - 1 : 0;
          if (index < 0) index = 0;
          return { query, caseSensitive: cs, matches, index, deco: decorate(state.doc, matches, index) };
        },
      },
      props: { decorations: (state) => findKey.getState(state)?.deco },
    })];
  },
});

export const findApi = {
  state: (editor: Editor) => findKey.getState(editor.state) as FindState | undefined,
  set(editor: Editor, patch: Partial<Pick<FindState, 'query' | 'caseSensitive' | 'index'>>) {
    editor.view.dispatch(editor.state.tr.setMeta(findKey, patch).setMeta('addToHistory', false));
  },
  go(editor: Editor, dir: 1 | -1) {
    const s = findApi.state(editor);
    if (!s?.matches.length) return;
    const index = (s.index + dir + s.matches.length) % s.matches.length;
    findApi.set(editor, { index });
    findApi.reveal(editor);
  },
  reveal(editor: Editor) {
    const s = findApi.state(editor);
    const m = s?.matches[s.index];
    if (!m) return;
    requestAnimationFrame(() => {
      const el = editor.view.dom.querySelector('.mn-find-hit.is-current') as HTMLElement | null;
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  },
  replace(editor: Editor, text: string) {
    const s = findApi.state(editor);
    const m = s?.matches[s.index];
    if (!m) return;
    editor.view.dispatch(editor.state.tr.insertText(text, m.from, m.to));
    findApi.reveal(editor);
  },
  replaceAll(editor: Editor, text: string) {
    const s = findApi.state(editor);
    if (!s?.matches.length) return 0;
    const tr = editor.state.tr;
    for (let i = s.matches.length - 1; i >= 0; i--) { const m = s.matches[i]!; tr.insertText(text, m.from, m.to); }
    editor.view.dispatch(tr);
    return s.matches.length;
  },
  clear(editor: Editor) { if (!editor.isDestroyed) findApi.set(editor, { query: '', index: 0 }); },
};

// ── placeholder (O(depth), only the caret's textblock) ──────────────────────
function placeholderText(node: PMNode, parent: string): string {
  const name = node.type.name;
  if (name === 'heading') return `Heading ${node.attrs.level}`;
  if (name === 'toggleSummary') return 'Toggle';
  if (name !== 'paragraph') return '';
  if (parent === 'taskItem') return 'To-do';
  if (parent === 'listItem') return 'List';
  if (parent === 'tableCell' || parent === 'tableHeader') return '';
  if (parent === 'blockquote') return 'Empty quote';
  if (parent === 'callout') return 'Type something…';
  return "Type '/' for commands…";
}

export const SmartPlaceholder = Extension.create({
  name: 'smartPlaceholder',
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [new Plugin({
      key: new PluginKey('smartPlaceholder'),
      props: {
        decorations: (state) => {
          if (!editor.isEditable) return null;
          const doc = state.doc;
          const decos: Decoration[] = [];
          const first = doc.firstChild;
          const emptyDoc = doc.childCount === 1 && !!first && first.isTextblock && first.content.size === 0;
          if (emptyDoc) decos.push(Decoration.node(0, first.nodeSize, { class: 'is-empty is-editor-empty', 'data-placeholder': placeholderText(first, 'doc') }));
          const { $anchor, empty } = state.selection;
          const node = $anchor.parent;
          if (!emptyDoc && empty && node.isTextblock && node.content.size === 0 && $anchor.depth > 0) {
            const text = placeholderText(node, $anchor.depth > 1 ? $anchor.node(-1).type.name : 'doc');
            if (text) decos.push(Decoration.node($anchor.before(), $anchor.after(), { class: 'is-empty', 'data-placeholder': text }));
          }
          return decos.length ? DecorationSet.create(doc, decos) : null;
        },
      },
    })];
  },
});
