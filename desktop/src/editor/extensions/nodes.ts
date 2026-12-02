// Custom Monolith nodes & marks. Names/attrs MUST match packages/shared/src/markdown.ts.
import { Extension, InputRule, Mark, mergeAttributes, Node } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import { Fragment, Slice } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import Image from '@tiptap/extension-image';
import Highlight from '@tiptap/extension-highlight';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { CALLOUT_ICONS, type CalloutVariant } from '@monolith/shared';
import { CalloutView } from '../views/CalloutView';
import { MathView } from '../views/MathView';
import { PageMentionView, DateMentionView } from '../views/MentionViews';
import { ImageView } from '../views/ImageView';
import { CodeBlockView } from '../views/CodeBlockView';
import { FileView } from '../views/FileView';
import { DatabaseEmbedView } from '../views/DatabaseEmbedView';
import { TocView } from '../views/TocView';
import { createToggleView } from '../views/toggleView';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    callout: { setCallout: (attrs?: { variant?: CalloutVariant; icon?: string }) => ReturnType };
    toggle: { setToggle: () => ReturnType };
    columns: { insertColumns: (count: 2 | 3) => ReturnType };
    monolithBlocks: {
      insertBlockAtom: (type: string, attrs?: Record<string, unknown>) => ReturnType;
      setTextColor: (color: string | null) => ReturnType;
    };
  }
}

export const BLOCK_COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'] as const;

// ── Block color (global attribute) ──────────────────────────────────────────
export const BlockColor = Extension.create({
  name: 'blockColor',
  addGlobalAttributes() {
    return [{
      types: ['paragraph', 'heading', 'blockquote', 'callout', 'toggle', 'listItem', 'taskItem'],
      attributes: {
        blockColor: {
          default: null,
          parseHTML: (el) => el.getAttribute('data-block-color'),
          renderHTML: (a) => (a.blockColor ? { 'data-block-color': a.blockColor } : {}),
        },
      },
    }];
  },
});

// ── Marks ───────────────────────────────────────────────────────────────────
export const TextColor = Mark.create({
  name: 'textColor',
  addAttributes() {
    return { color: { default: 'default', parseHTML: (el) => el.getAttribute('data-color'), renderHTML: (a) => ({ 'data-color': a.color }) } };
  },
  parseHTML() { return [{ tag: 'span[data-color]' }]; },
  renderHTML({ HTMLAttributes }) { return ['span', mergeAttributes({ class: 'mn-tc' }, HTMLAttributes), 0]; },
  addCommands() {
    return {
      setTextColor: (color) => ({ commands }) => (color ? commands.setMark(this.name, { color }) : commands.unsetMark(this.name)),
    };
  },
});

export const HighlightX = Highlight.extend({
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-color'),
        renderHTML: (a) => (a.color ? { 'data-color': a.color } : {}),
      },
    };
  },
}).configure({ multicolor: true });

// ── Callout ─────────────────────────────────────────────────────────────────
export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      variant: { default: 'default', parseHTML: (el) => el.getAttribute('data-variant') ?? 'default' },
      icon: { default: CALLOUT_ICONS.default, parseHTML: (el) => el.getAttribute('data-icon') },
    };
  },
  parseHTML() { return [{ tag: 'div[data-type="callout"]' }]; },
  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'callout', 'data-variant': node.attrs.variant, 'data-icon': node.attrs.icon }), 0];
  },
  addNodeView() { return ReactNodeViewRenderer(CalloutView); },
  addCommands() {
    return {
      setCallout: (attrs = {}) => ({ commands }) => {
        const variant = attrs.variant ?? 'default';
        return commands.wrapIn(this.name, { variant, icon: attrs.icon ?? CALLOUT_ICONS[variant] });
      },
    };
  },
  addInputRules() {
    // "> [!tip] " inside a fresh blockquote turns it into a callout
    return [new InputRule({
      find: /^\[!(note|tip|important|warning|caution|callout|info)\]\s$/i,
      handler: ({ state, range, match }) => {
        const $from = state.doc.resolve(range.from);
        const quoteDepth = $from.depth - 1;
        if (quoteDepth < 1 || $from.node(quoteDepth).type.name !== 'blockquote') return null;
        const key = match[1]!.toLowerCase();
        const variant = (key === 'callout' ? 'default' : key === 'info' ? 'note' : key) as CalloutVariant;
        const tr = state.tr.delete(range.from, range.to);
        tr.setNodeMarkup(tr.mapping.map($from.before(quoteDepth)), this.type, { variant, icon: CALLOUT_ICONS[variant] });
      },
    })];
  },
});

// ── Toggle ──────────────────────────────────────────────────────────────────
export const ToggleSummary = Node.create({
  name: 'toggleSummary',
  content: 'inline*',
  defining: true,
  selectable: false,
  parseHTML() { return [{ tag: 'div[data-type="toggle-summary"]' }, { tag: 'summary' }]; },
  renderHTML({ HTMLAttributes }) { return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'toggle-summary', class: 'mn-toggle-summary' }), 0]; },
});

export const ToggleBody = Node.create({
  name: 'toggleBody',
  content: 'block+',
  defining: true,
  selectable: false,
  parseHTML() { return [{ tag: 'div[data-type="toggle-body"]' }]; },
  renderHTML({ HTMLAttributes }) { return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'toggle-body', class: 'mn-toggle-body' }), 0]; },
});

export const Toggle = Node.create({
  name: 'toggle',
  group: 'block',
  content: 'toggleSummary toggleBody',
  defining: true,
  addAttributes() {
    return { open: { default: true, parseHTML: (el) => el.hasAttribute('open') || el.getAttribute('data-open') === 'true' } };
  },
  parseHTML() { return [{ tag: 'div[data-type="toggle"]' }, { tag: 'details' }]; },
  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'toggle', 'data-open': String(node.attrs.open) }), 0];
  },
  addNodeView() { return createToggleView(); },
  addCommands() {
    return {
      setToggle: () => ({ state, tr, dispatch }) => {
        const { $from } = state.selection;
        const para = $from.parent;
        if (!para.isTextblock) return false;
        const S = state.schema.nodes;
        const start = $from.before(), end = $from.after();
        const node = this.type.create({ open: true }, [
          S.toggleSummary!.create(null, para.content),
          S.toggleBody!.create(null, S.paragraph!.create()),
        ]);
        if (dispatch) {
          tr.replaceWith(start, end, node);
          tr.setSelection(TextSelection.create(tr.doc, start + 2 + para.content.size));
        }
        return true;
      },
    };
  },
  addInputRules() {
    return [new InputRule({
      find: /^>>\s$/,
      handler: ({ chain, range }) => { chain().deleteRange(range).setToggle().run(); },
    })];
  },
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { state } = editor;
        const { $from, empty } = state.selection;
        if (!empty || $from.parent.type.name !== 'toggleSummary') return false;
        const d = $from.depth;
        const togglePos = $from.before(d - 1);
        const toggle = $from.node(d - 1);
        const after = $from.parent.content.cut($from.parentOffset);
        const tr = state.tr.delete($from.pos, $from.end());
        const bodyStart = tr.mapping.map($from.after(d)) + 1;
        tr.insert(bodyStart, state.schema.nodes.paragraph!.create(null, after));
        tr.setSelection(TextSelection.create(tr.doc, bodyStart + 1));
        if (!toggle.attrs.open) tr.setNodeMarkup(togglePos, undefined, { ...toggle.attrs, open: true });
        editor.view.dispatch(tr.scrollIntoView());
        return true;
      },
      Backspace: ({ editor }) => {
        const { state } = editor;
        const { $from, empty } = state.selection;
        if (!empty || $from.parentOffset !== 0) return false;
        const S = state.schema.nodes;
        // start of summary → unwrap toggle into paragraphs
        if ($from.parent.type.name === 'toggleSummary') {
          const d = $from.depth - 1;
          const pos = $from.before(d);
          const toggle = $from.node(d);
          const body = toggle.child(1);
          const nodes = [S.paragraph!.create(null, $from.parent.content)];
          body.forEach((n) => { if (!(n.type.name === 'paragraph' && n.content.size === 0 && body.childCount === 1)) nodes.push(n); });
          const tr = state.tr.replaceWith(pos, pos + toggle.nodeSize, nodes);
          tr.setSelection(TextSelection.create(tr.doc, pos + 1));
          editor.view.dispatch(tr);
          return true;
        }
        // start of first block in body → jump to end of summary
        const d = $from.depth;
        if (d >= 2 && $from.node(d - 1).type.name === 'toggleBody' && $from.index(d - 1) === 0) {
          const bodyPos = $from.before(d - 1);
          const body = $from.node(d - 1);
          const tr = state.tr;
          if (body.childCount > 1 && $from.parent.content.size === 0) tr.delete($from.before(d), $from.after(d));
          tr.setSelection(TextSelection.create(tr.doc, bodyPos - 1));
          editor.view.dispatch(tr);
          return true;
        }
        return false;
      },
    };
  },
});

// ── Columns ─────────────────────────────────────────────────────────────────
export const Column = Node.create({
  name: 'column',
  content: 'block+',
  isolating: true,
  selectable: false,
  parseHTML() { return [{ tag: 'div[data-type="column"]' }]; },
  renderHTML({ HTMLAttributes }) { return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'column', class: 'mn-column' }), 0]; },
});

export const Columns = Node.create({
  name: 'columns',
  group: 'block',
  content: 'column{2,4}',
  isolating: true,
  defining: true,
  addAttributes() { return { count: { default: 2 } }; },
  parseHTML() { return [{ tag: 'div[data-type="columns"]' }]; },
  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'columns', class: 'mn-columns', style: `--cols:${node.childCount || node.attrs.count}` }), 0];
  },
  addCommands() {
    return {
      insertColumns: (count) => ({ state, tr, dispatch }) => {
        const S = state.schema.nodes;
        const node = this.type.create({ count }, Array.from({ length: count }, () => S.column!.create(null, S.paragraph!.create())));
        const { $from } = state.selection;
        const emptyPara = $from.parent.type.name === 'paragraph' && $from.parent.content.size === 0 && $from.depth === 1;
        if (dispatch) {
          const at = emptyPara ? $from.before() : $from.after(1);
          if (emptyPara) tr.replaceWith(at, $from.after(), node); else tr.insert(at, node);
          tr.setSelection(TextSelection.create(tr.doc, at + 3));
        }
        return true;
      },
    };
  },
});

// ── Atoms ───────────────────────────────────────────────────────────────────
export const TableOfContents = Node.create({
  name: 'tableOfContents',
  group: 'block',
  atom: true,
  draggable: true,
  parseHTML() { return [{ tag: 'div[data-type="toc"]' }]; },
  renderHTML({ HTMLAttributes }) { return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'toc' })]; },
  addNodeView() { return ReactNodeViewRenderer(TocView); },
});

export const DatabaseEmbed = Node.create({
  name: 'databaseEmbed',
  group: 'block',
  atom: true,
  draggable: true,
  isolating: true,
  addAttributes() { return { pageId: { default: null, parseHTML: (el) => el.getAttribute('data-page-id') } }; },
  parseHTML() { return [{ tag: 'div[data-type="database-embed"]' }]; },
  renderHTML({ node, HTMLAttributes }) { return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'database-embed', 'data-page-id': node.attrs.pageId })]; },
  addNodeView() { return ReactNodeViewRenderer(DatabaseEmbedView, { stopEvent: ({ event }) => !(event.type === 'dragstart' || event.type === 'drop'), ignoreMutation: () => true }); },
});

export const FileAttachment = Node.create({
  name: 'fileAttachment',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return { assetId: { default: null }, name: { default: 'file' }, size: { default: null }, mime: { default: null } };
  },
  parseHTML() { return [{ tag: 'div[data-type="file"]', getAttrs: (el) => ({ assetId: el.getAttribute('data-asset-id'), name: el.getAttribute('data-name') }) }]; },
  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'file', 'data-asset-id': node.attrs.assetId, 'data-name': node.attrs.name })];
  },
  addNodeView() { return ReactNodeViewRenderer(FileView); },
});

export const PageMention = Node.create({
  name: 'pageMention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { id: { default: null, parseHTML: (el) => el.getAttribute('data-id') }, title: { default: '', parseHTML: (el) => el.textContent } };
  },
  parseHTML() { return [{ tag: 'span[data-type="page-mention"]' }]; },
  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-type': 'page-mention', 'data-id': node.attrs.id }), node.attrs.title || 'Untitled'];
  },
  renderText({ node }) { return `[[${node.attrs.title || 'Untitled'}]]`; },
  addNodeView() { return ReactNodeViewRenderer(PageMentionView, { as: 'span', className: 'mn-inline-view' }); },
});

export const DateMention = Node.create({
  name: 'dateMention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() { return { date: { default: null, parseHTML: (el) => el.getAttribute('data-date') } }; },
  parseHTML() { return [{ tag: 'span[data-type="date-mention"]' }]; },
  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-type': 'date-mention', 'data-date': node.attrs.date }), `@${node.attrs.date}`];
  },
  renderText({ node }) { return `@${node.attrs.date}`; },
  addNodeView() { return ReactNodeViewRenderer(DateMentionView, { as: 'span', className: 'mn-inline-view' }); },
});

export const InlineMath = Node.create({
  name: 'inlineMath',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() { return { latex: { default: '', parseHTML: (el) => el.getAttribute('data-latex') ?? '' } }; },
  parseHTML() { return [{ tag: 'span[data-type="inline-math"]' }]; },
  renderHTML({ node, HTMLAttributes }) { return ['span', mergeAttributes(HTMLAttributes, { 'data-type': 'inline-math', 'data-latex': node.attrs.latex }), `$${node.attrs.latex}$`]; },
  renderText({ node }) { return `$${node.attrs.latex}$`; },
  addNodeView() { return ReactNodeViewRenderer(MathView, { as: 'span', className: 'mn-inline-view' }); },
  addInputRules() {
    return [new InputRule({
      find: /(?<![$\\\w])\$([^$\s](?:[^$]*[^$\s])?)\$$/,
      handler: ({ state, range, match }) => {
        state.tr.replaceWith(range.from, range.to, this.type.create({ latex: match[1] }));
      },
    })];
  },
});

export const BlockMath = Node.create({
  name: 'blockMath',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() { return { latex: { default: '', parseHTML: (el) => el.getAttribute('data-latex') ?? '' } }; },
  parseHTML() { return [{ tag: 'div[data-type="block-math"]' }]; },
  renderHTML({ node, HTMLAttributes }) { return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'block-math', 'data-latex': node.attrs.latex })]; },
  addNodeView() { return ReactNodeViewRenderer(MathView); },
  addInputRules() {
    const toBlock = (latex: string) => new InputRule({
      find: latex ? /^\$\$([^$]+)\$\$$/ : /^\$\$\s$/,
      handler: ({ state, range, match }) => {
        const $from = state.doc.resolve(range.from);
        const node = this.type.create({ latex: latex ? match[1]!.trim() : '' });
        const tr = state.tr;
        if ($from.parent.content.size === range.to - range.from && $from.depth >= 1) tr.replaceWith($from.before(), $from.after(), node);
        else tr.replaceWith(range.from, range.to, node);
      },
    });
    return [toBlock(''), toBlock('x')];
  },
});

// ── Image / code with React views ───────────────────────────────────────────
export const ImageX = Image.extend({
  draggable: true,
  addAttributes() {
    return {
      ...this.parent?.(),
      assetId: { default: null, parseHTML: (el) => el.getAttribute('data-asset-id') },
      width: { default: null, parseHTML: (el) => { const w = el.getAttribute('width'); return w ? Number(w) : null; } },
      align: { default: 'center', parseHTML: (el) => el.getAttribute('data-align') ?? 'center' },
    };
  },
  addNodeView() { return ReactNodeViewRenderer(ImageView); },
}).configure({ inline: false, allowBase64: true });

export const CodeBlockX = CodeBlockLowlight.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      wrap: { default: false, rendered: false },
    };
  },
  addNodeView() { return ReactNodeViewRenderer(CodeBlockView); },
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      Tab: ({ editor }) => {
        if (!editor.isActive('codeBlock')) return false;
        editor.commands.insertContent('  ');
        return true;
      },
      'Shift-Tab': ({ editor }) => {
        if (!editor.isActive('codeBlock')) return false;
        const { state } = editor;
        const { $from } = state.selection;
        const text = $from.parent.textContent;
        const lineStart = text.lastIndexOf('\n', $from.parentOffset - 1) + 1;
        const n = /^ {1,2}/.exec(text.slice(lineStart))?.[0].length ?? 0;
        if (n) editor.view.dispatch(state.tr.delete($from.start() + lineStart, $from.start() + lineStart + n));
        return true;
      },
    };
  },
});

// ── Inline markdown helpers ─────────────────────────────────────────────────
/** `[text](url)` → link. */
export const MarkdownLinkRule = Extension.create({
  name: 'markdownLinkRule',
  addInputRules() {
    return [new InputRule({
      find: /(?<!!)\[([^\]]+)\]\(([^)\s]+)\)$/,
      handler: ({ state, range, match }) => {
        const link = state.schema.marks.link;
        if (!link) return null;
        const text = match[1]!;
        const tr = state.tr.replaceWith(range.from, range.to, state.schema.text(text, [link.create({ href: match[2] })]));
        tr.removeStoredMark(link);
      },
    })];
  },
});

/** Insert any atom (and a trailing paragraph when inserted at the end). */
export const BlockAtomCommands = Extension.create({
  name: 'monolithBlocks',
  addCommands() {
    return {
      insertBlockAtom: (type, attrs = {}) => ({ state, tr, dispatch }) => {
        const nt = state.schema.nodes[type];
        if (!nt) return false;
        const node = nt.create(attrs);
        const { $from } = state.selection;
        if (!dispatch) return true;
        const emptyPara = $from.parent.type.name === 'paragraph' && $from.parent.content.size === 0;
        if (emptyPara) {
          tr.replaceWith($from.before(), $from.after(), node);
        } else {
          tr.replaceSelection(new Slice(Fragment.from(node), 0, 0));
        }
        return true;
      },
    };
  },
});
