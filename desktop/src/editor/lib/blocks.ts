// Block-level operations shared by keyboard shortcuts, the block handle and menus.
import type { Editor } from '@tiptap/react';
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model';
import { NodeSelection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

export interface BlockRef { pos: number; node: PMNode; depth: number }

const ITEM_TYPES = new Set(['listItem', 'taskItem']);
const CONTAINERS = new Set(['doc', 'column', 'toggleBody', 'callout', 'blockquote']);

/** The "draggable block" for a resolved position: deepest list item, else the child of the nearest container. */
export function blockAt($pos: ResolvedPos): BlockRef | null {
  for (let d = $pos.depth; d > 0; d--) {
    const n = $pos.node(d);
    if (ITEM_TYPES.has(n.type.name)) return { pos: $pos.before(d), node: n, depth: d };
  }
  // child of doc or column (callouts/quotes/toggles move as a whole)
  for (let d = $pos.depth; d > 0; d--) {
    const parent = $pos.node(d - 1).type.name;
    if (parent === 'doc' || parent === 'column') return { pos: $pos.before(d), node: $pos.node(d), depth: d };
  }
  // NodeSelection of a top-level atom: $pos is at depth 0 before the node
  const after = $pos.nodeAfter;
  if ($pos.depth === 0 && after) return { pos: $pos.pos, node: after, depth: 1 };
  return null;
}

export function currentBlock(state: EditorState): BlockRef | null {
  const sel = state.selection;
  if (sel instanceof NodeSelection && (CONTAINERS.has(sel.$from.parent.type.name) || ITEM_TYPES.has(sel.node.type.name))) {
    return { pos: sel.from, node: sel.node, depth: sel.$from.depth + 1 };
  }
  return blockAt(sel.$from);
}

export function blockAtPos(state: EditorState, pos: number): BlockRef | null {
  const node = state.doc.nodeAt(pos);
  if (!node) return null;
  const $pos = state.doc.resolve(pos);
  return { pos, node, depth: $pos.depth + 1 };
}

function shiftSelection(tr: Transaction, state: EditorState, delta: number) {
  const sel = state.selection;
  try {
    if (sel instanceof NodeSelection) tr.setSelection(NodeSelection.create(tr.doc, sel.from + delta));
    else tr.setSelection(TextSelection.create(tr.doc, sel.from + delta, sel.to + delta));
  } catch { /* selection may be invalid after structure change */ }
}

export function duplicateBlock(view: EditorView, ref?: BlockRef | null): boolean {
  const { state } = view;
  const b = ref ?? currentBlock(state);
  if (!b) return false;
  const tr = state.tr.insert(b.pos + b.node.nodeSize, b.node.copy(b.node.content));
  const inside = state.selection.from >= b.pos && state.selection.to <= b.pos + b.node.nodeSize;
  if (inside) shiftSelection(tr, state, b.node.nodeSize);
  view.dispatch(tr.scrollIntoView());
  return true;
}

export function moveBlock(view: EditorView, dir: -1 | 1, ref?: BlockRef | null): boolean {
  const { state } = view;
  const b = ref ?? currentBlock(state);
  if (!b) return false;
  const $pos = state.doc.resolve(b.pos);
  const parent = $pos.parent;
  const index = $pos.index();
  const end = b.pos + b.node.nodeSize;
  const tr = state.tr;
  if (dir === -1) {
    if (index === 0) return false;
    const prev = parent.child(index - 1);
    tr.delete(b.pos, end).insert(b.pos - prev.nodeSize, b.node);
    shiftSelection(tr, state, -prev.nodeSize);
  } else {
    if (index >= parent.childCount - 1) return false;
    const next = parent.child(index + 1);
    tr.delete(end, end + next.nodeSize).insert(b.pos, next);
    shiftSelection(tr, state, next.nodeSize);
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}

export function deleteBlock(view: EditorView, ref?: BlockRef | null): boolean {
  const { state } = view;
  const b = ref ?? currentBlock(state);
  if (!b) return false;
  const tr = state.tr.delete(b.pos, b.pos + b.node.nodeSize);
  if (tr.doc.childCount === 0) tr.insert(0, state.schema.nodes.paragraph!.create());
  view.dispatch(tr);
  return true;
}

/** Put a caret inside the block (first textblock), so mark/type commands apply to it. */
export function focusBlock(editor: Editor, ref: BlockRef) {
  let target = -1;
  ref.node.descendants((n, p) => {
    if (target >= 0) return false;
    if (n.isTextblock) { target = ref.pos + 1 + p + 1; return false; }
    return true;
  });
  if (ref.node.isTextblock) target = ref.pos + 1;
  if (target < 0) { editor.chain().focus().setNodeSelection(ref.pos).run(); return; }
  editor.chain().focus().setTextSelection(target).run();
}

export function setBlockColor(view: EditorView, ref: BlockRef, color: string | null) {
  const node = ref.node;
  if (!('blockColor' in node.attrs)) return;
  view.dispatch(view.state.tr.setNodeMarkup(ref.pos, undefined, { ...node.attrs, blockColor: color }));
}

export type TurnInto =
  | 'paragraph' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'bulletList' | 'orderedList' | 'taskList'
  | 'blockquote' | 'callout' | 'toggle' | 'codeBlock';

/** Convert the block(s) at the current selection. */
export function turnInto(editor: Editor, kind: TurnInto) {
  const c = editor.chain().focus();
  // unwrap list/quote/callout first so conversions compose
  const lift = () => {
    if (editor.isActive('bulletList')) c.toggleBulletList();
    else if (editor.isActive('orderedList')) c.toggleOrderedList();
    else if (editor.isActive('taskList')) c.toggleTaskList();
  };
  switch (kind) {
    case 'paragraph': lift(); c.setParagraph(); break;
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
      lift(); c.setHeading({ level: Number(kind[1]) as 1 | 2 | 3 | 4 | 5 | 6 }); break;
    case 'bulletList': if (!editor.isActive('bulletList')) { c.setParagraph(); c.toggleBulletList(); } break;
    case 'orderedList': if (!editor.isActive('orderedList')) { c.setParagraph(); c.toggleOrderedList(); } break;
    case 'taskList': if (!editor.isActive('taskList')) { c.setParagraph(); c.toggleTaskList(); } break;
    case 'blockquote': lift(); c.setParagraph(); if (!editor.isActive('blockquote')) c.toggleBlockquote(); break;
    case 'callout': lift(); c.setParagraph(); c.setCallout({}); break;
    case 'toggle': lift(); c.setParagraph(); c.setToggle(); break;
    case 'codeBlock': lift(); c.setCodeBlock(); break;
  }
  c.run();
}

/** Block types that can be the target of "turn into", for showing the current one. */
export function currentKind(editor: Editor): TurnInto {
  if (editor.isActive('codeBlock')) return 'codeBlock';
  if (editor.isActive('taskList')) return 'taskList';
  if (editor.isActive('orderedList')) return 'orderedList';
  if (editor.isActive('bulletList')) return 'bulletList';
  for (const l of [1, 2, 3, 4, 5, 6] as const) if (editor.isActive('heading', { level: l })) return `h${l}` as TurnInto;
  if (editor.isActive('toggle')) return 'toggle';
  if (editor.isActive('callout')) return 'callout';
  if (editor.isActive('blockquote')) return 'blockquote';
  return 'paragraph';
}
