// Hover affordances: ⋮⋮ drag handle + "+" inserter on the left of each block, a block menu,
// and add-row / add-column bars on tables. Pure overlay: never re-renders the document.
import { memo, useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Editor } from '@tiptap/react';
import type { EditorEvents } from '@tiptap/core';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import {
  ArrowDown, ArrowUp, Copy, CopyPlus, FileDown, GripVertical, Link2, Palette, Plus, Repeat2, Rows3, Columns3, Trash2, TableProperties,
} from 'lucide-react';
import { pmToMarkdown, type PMNode as JNode } from '@monolith/shared';
import { Popover, Menu, type MenuItem } from '@/ui/Popover';
import { Tooltip } from '@/ui/Tooltip';
import { blockAt, blockAtPos, deleteBlock, duplicateBlock, focusBlock, moveBlock, setBlockColor, turnInto, type BlockRef } from '../lib/blocks';
import { getCtx } from '../lib/context';
import { BLOCK_COLORS } from '../extensions/nodes';
import { KIND_LABEL, TURN_INTO_ORDER } from './BubbleBar';

interface Hover { pos: number; type: string; top: number; left: number; table?: { right: number; bottom: number; top: number; left: number; width: number; height: number } }

const TURNABLE = new Set(['paragraph', 'heading', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'codeBlock', 'listItem', 'taskItem', 'callout', 'toggle']);

function cellPositions(table: PMNode, tablePos: number): number[][] {
  const rows: number[][] = [];
  table.forEach((row, rowOff) => {
    const cells: number[] = [];
    row.forEach((_cell, cellOff) => cells.push(tablePos + 1 + rowOff + 1 + cellOff));
    rows.push(cells);
  });
  return rows;
}

export const BlockHandle = memo(function BlockHandle({ editor, wrap }: { editor: Editor; wrap: RefObject<HTMLDivElement | null> }) {
  const [hover, setHover] = useState<Hover | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const menuRef = useRef<BlockRef | null>(null);
  const hoverRef = useRef<Hover | null>(null);
  const frozen = useRef(false);
  const handleEl = useRef<HTMLDivElement>(null);

  const set = useCallback((h: Hover | null) => {
    const p = hoverRef.current;
    if (p === h || (p && h && p.pos === h.pos && Math.abs(p.top - h.top) < 0.5 && p.left === h.left && p.table?.height === h.table?.height && p.table?.width === h.table?.width)) return;
    hoverRef.current = h;
    setHover(h);
  }, []);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    let raf = 0;
    let last: MouseEvent | null = null;
    const compute = () => {
      raf = 0;
      if (!last || frozen.current || editor.isDestroyed || !editor.isEditable) return;
      const view = editor.view;
      const content = view.dom.getBoundingClientRect();
      if (last.clientY < content.top - 4 || last.clientY > content.bottom + 4) { set(null); return; }
      if (handleEl.current?.contains(last.target as Node)) return;
      const x = Math.min(Math.max(last.clientX, content.left + 24), content.right - 8);
      const r = view.posAtCoords({ left: x, top: last.clientY });
      if (!r) return;
      let ref: BlockRef | null = null;
      if (r.inside >= 0) {
        const n = view.state.doc.nodeAt(r.inside);
        if (n && n.isAtom && n.isBlock) ref = blockAtPos(view.state, r.inside);
      }
      if (!ref) ref = blockAt(view.state.doc.resolve(r.pos));
      if (!ref) { set(null); return; }
      const dom = view.nodeDOM(ref.pos) as HTMLElement | null;
      if (!dom || !(dom instanceof HTMLElement)) return;
      const wr = el.getBoundingClientRect();
      const br = dom.getBoundingClientRect();
      const first = (ref.node.isTextblock ? dom : dom.querySelector('p, h1, h2, h3, h4, h5, h6, pre, .mn-toggle-summary')) as HTMLElement | null;
      const lh = first ? parseFloat(getComputedStyle(first).lineHeight) || 24 : 24;
      const firstTop = first ? first.getBoundingClientRect().top : br.top;
      const lineMid = ref.node.isAtom || ref.node.type.name === 'table' ? Math.min(br.height, 30) / 2 : (firstTop - br.top) + Math.min(lh, br.height) / 2;
      const isItem = ref.node.type.name === 'listItem' || ref.node.type.name === 'taskItem';
      const h: Hover = {
        pos: ref.pos,
        type: ref.node.type.name,
        top: br.top - wr.top + lineMid - 12,
        left: br.left - wr.left - (isItem ? 70 : 50),
      };
      if (ref.node.type.name === 'table') {
        const t = (dom.querySelector('table') ?? dom).getBoundingClientRect();
        h.table = { top: t.top - wr.top, left: t.left - wr.left, right: t.right - wr.left, bottom: t.bottom - wr.top, width: t.width, height: t.height };
      }
      set(h);
    };
    const onMove = (e: MouseEvent) => { last = e; if (!raf) raf = requestAnimationFrame(compute); };
    const onLeave = () => { if (!frozen.current) set(null); };
    const onUpdate = ({ transaction }: EditorEvents['transaction']) => {
      if (transaction.docChanged && !frozen.current && !transaction.getMeta('mn-external')) set(null);
    };
    el.addEventListener('mousemove', onMove);
    el.addEventListener('mouseleave', onLeave);
    editor.on('transaction', onUpdate);
    return () => {
      el.removeEventListener('mousemove', onMove);
      el.removeEventListener('mouseleave', onLeave);
      editor.off('transaction', onUpdate);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [editor, wrap, set]);

  const refNow = (): BlockRef | null => (hoverRef.current ? blockAtPos(editor.state, hoverRef.current.pos) : null);

  const onDragStart = (e: React.DragEvent) => {
    const ref = refNow();
    if (!ref || !e.dataTransfer) return;
    const view = editor.view;
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, ref.pos)));
    const slice = view.state.selection.content();
    const dom = view.nodeDOM(ref.pos) as HTMLElement | null;
    e.dataTransfer.clearData();
    e.dataTransfer.setData('text/html', dom?.outerHTML ?? '');
    e.dataTransfer.setData('text/plain', pmToMarkdown({ type: 'doc', content: slice.content.toJSON() as JNode[] }));
    e.dataTransfer.effectAllowed = 'copyMove';
    if (dom) e.dataTransfer.setDragImage(dom, 0, 0);
    (view as unknown as { dragging: unknown }).dragging = { slice, move: true };
    view.dom.classList.add('is-dragging');
    frozen.current = true;
  };
  const onDragEnd = () => {
    frozen.current = false;
    editor.view.dom.classList.remove('is-dragging');
    (editor.view as unknown as { dragging: unknown }).dragging = null;
    set(null);
  };

  const openMenu = (anchor: HTMLElement) => {
    const ref = refNow();
    if (!ref) return;
    menuRef.current = ref;
    frozen.current = true;
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, ref.pos)));
    setMenuAnchor(anchor);
  };
  const closeMenu = useCallback(() => { setMenuAnchor(null); frozen.current = false; }, []);

  const insertBelow = () => {
    const ref = refNow();
    if (!ref) return;
    const end = ref.pos + ref.node.nodeSize;
    const isItem = ref.node.type.name === 'listItem' || ref.node.type.name === 'taskItem';
    const S = editor.schema.nodes;
    const node = isItem ? ref.node.type.create(ref.node.type.name === 'taskItem' ? { checked: false } : null, S.paragraph!.create()) : S.paragraph!.create();
    const tr = editor.state.tr.insert(end, node);
    tr.setSelection(TextSelection.create(tr.doc, end + (isItem ? 2 : 1)));
    editor.view.dispatch(tr.scrollIntoView());
    editor.view.focus();
    if (!isItem) editor.commands.insertContent('/');
  };

  const tableOp = (op: 'row' | 'col') => {
    const ref = refNow();
    if (!ref || ref.node.type.name !== 'table') return;
    const cells = cellPositions(ref.node, ref.pos);
    const target = op === 'row' ? cells[cells.length - 1]?.[0] : cells[0]?.[cells[0].length - 1];
    if (target === undefined) return;
    editor.chain().focus().setTextSelection(target + 1)[op === 'row' ? 'addRowAfter' : 'addColumnAfter']().run();
  };

  const items = (): MenuItem[] => {
    const ref = menuRef.current;
    if (!ref) return [];
    const view = editor.view;
    const name = ref.node.type.name;
    const list: MenuItem[] = [];
    if (TURNABLE.has(name)) {
      list.push({
        id: 'turn', label: 'Turn into', icon: Repeat2,
        submenu: TURN_INTO_ORDER.map((k) => ({ id: k, label: KIND_LABEL[k], onSelect: () => { focusBlock(editor, ref); turnInto(editor, k); } })),
      });
    }
    if ('blockColor' in ref.node.attrs) {
      list.push({
        id: 'color', label: 'Color', icon: Palette,
        submenu: [
          { id: 'c-none', label: 'Default', section: 'Text', checked: !ref.node.attrs.blockColor, icon: () => <span className="mn-swatch-text">A</span>, onSelect: () => setBlockColor(view, ref, null) },
          ...BLOCK_COLORS.map((c): MenuItem => ({ id: `c-${c}`, label: c[0]!.toUpperCase() + c.slice(1), checked: ref.node.attrs.blockColor === c, icon: () => <span className="mn-swatch-text" data-color={c}>A</span>, onSelect: () => setBlockColor(view, ref, c) })),
          ...BLOCK_COLORS.map((c, i): MenuItem => ({ id: `b-${c}`, label: `${c[0]!.toUpperCase() + c.slice(1)} background`, section: i === 0 ? 'Background' : undefined, checked: ref.node.attrs.blockColor === `${c}-bg`, icon: () => <span className="mn-swatch-bg" data-bg={c}>A</span>, onSelect: () => setBlockColor(view, ref, `${c}-bg`) })),
        ],
      });
    }
    if (name === 'table') {
      list.push(
        { id: 't-row', label: 'Add row', icon: Rows3, separatorBefore: true, onSelect: () => tableOp('row') },
        { id: 't-col', label: 'Add column', icon: Columns3, onSelect: () => tableOp('col') },
        { id: 't-head', label: 'Toggle header row', icon: TableProperties, onSelect: () => { const c = cellPositions(ref.node, ref.pos)[0]?.[0]; if (c !== undefined) editor.chain().focus().setTextSelection(c + 1).toggleHeaderRow().run(); } },
      );
    }
    list.push(
      { id: 'dup', label: 'Duplicate', icon: CopyPlus, hint: 'Ctrl+D', separatorBefore: true, onSelect: () => duplicateBlock(view, ref) },
      { id: 'up', label: 'Move up', icon: ArrowUp, hint: 'Alt+↑', onSelect: () => moveBlock(view, -1, ref) },
      { id: 'down', label: 'Move down', icon: ArrowDown, hint: 'Alt+↓', onSelect: () => moveBlock(view, 1, ref) },
      { id: 'md', label: 'Copy as Markdown', icon: FileDown, separatorBefore: true, onSelect: () => { void navigator.clipboard?.writeText(pmToMarkdown({ type: 'doc', content: [ref.node.toJSON() as JNode] })); } },
      { id: 'link', label: 'Copy link', icon: Link2, onSelect: () => { void navigator.clipboard?.writeText(`monolith://page/${getCtx(editor).pageId}`); } },
      { id: 'copy', label: 'Copy text', icon: Copy, onSelect: () => { void navigator.clipboard?.writeText(ref.node.textContent); } },
      { id: 'del', label: 'Delete', icon: Trash2, hint: 'Del', danger: true, separatorBefore: true, onSelect: () => deleteBlock(view, ref) },
    );
    return list;
  };

  const visible = !!hover || !!menuAnchor;
  return (
    <>
      <div
        ref={handleEl}
        className={`mn-handle ${visible ? 'is-visible' : ''}`}
        style={{ transform: hover ? `translate(${hover.left}px, ${hover.top}px)` : undefined }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <Tooltip content="Add block below" side="top">
          <button type="button" className="mn-handle-btn" onClick={insertBelow} aria-label="Add block"><Plus size={16} strokeWidth={1.8} /></button>
        </Tooltip>
        <Tooltip content={<span>Drag to move<br /><span className="mn-dim">Click for options</span></span>} side="top">
          <div
            className="mn-handle-btn mn-handle-grip"
            draggable
            role="button"
            tabIndex={-1}
            aria-label="Drag block or open menu"
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onClick={(e) => openMenu(e.currentTarget)}
          >
            <GripVertical size={16} strokeWidth={1.8} />
          </div>
        </Tooltip>
      </div>
      {hover?.table && (
        <>
          <button type="button" className="mn-table-add mn-table-add-row" style={{ transform: `translate(${hover.table.left}px, ${hover.table.bottom + 2}px)`, width: hover.table.width }} onClick={() => tableOp('row')} aria-label="Add row">
            <Plus size={13} />
          </button>
          <button type="button" className="mn-table-add mn-table-add-col" style={{ transform: `translate(${hover.table.right + 2}px, ${hover.table.top}px)`, height: hover.table.height }} onClick={() => tableOp('col')} aria-label="Add column">
            <Plus size={13} />
          </button>
        </>
      )}
      <Popover open={!!menuAnchor} anchor={menuAnchor} onClose={closeMenu} placement="bottom-start">
        <Menu items={menuAnchor ? items() : []} onClose={closeMenu} />
      </Popover>
    </>
  );
});
