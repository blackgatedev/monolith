// The editor's toolbar under a finger. On touch there is no hover to raise the block handle, and a
// bubble over the selection would sit exactly where iOS puts its own Copy / Paste callout. So the same
// commands live in one bar that rides on top of the on-screen keyboard while the page is being edited:
// insert a block, turn the block into something else, marks, lists and indent, block actions, undo.
import { memo, useEffect, useRef, useState } from 'react';
import { useEditorState, type Editor } from '@tiptap/react';
import {
  ArrowDown, ArrowUp, Bold, Code, CopyPlus, IndentDecrease, IndentIncrease, Italic, KeyboardOff, List, ListTodo, MoreHorizontal, Plus,
  Redo2, Strikethrough, Trash2, Type, Undo2,
} from 'lucide-react';
import { Menu, Popover, type MenuItem } from '@/ui/Popover';
import { currentBlock, currentKind, deleteBlock, duplicateBlock, moveBlock, turnInto, type TurnInto } from '../lib/blocks';
import { KIND_LABEL, TURN_INTO_ORDER } from './BubbleBar';

/** What a non-text inline node (a mention, an inline equation) counts as when reading the text before the caret. */
const ATOM = String.fromCharCode(0xfffc);

interface BarState { focused: boolean; bold: boolean; italic: boolean; strike: boolean; code: boolean; kind: TurnInto; inList: boolean; canUndo: boolean; canRedo: boolean }

const same = (a: BarState | null, b: BarState | null) => !!a && !!b && (Object.keys(a) as (keyof BarState)[]).every((k) => a[k] === b[k]);

/**
 * A bar button. The command runs on mousedown with the default prevented: that is what keeps the
 * caret (and with it the keyboard) where it is. Browsers that deliver only a click still work.
 */
function Btn({ label, on, disabled, onPress, children }: { label: string; on?: boolean; disabled?: boolean; onPress: () => void; children: React.ReactNode }) {
  // True between a mousedown that ran the command and the click that belongs to the same press.
  const ranOnDown = useRef(false);
  return (
    <button
      type="button" className={`mn-tb-btn${on ? ' is-on' : ''}`} aria-label={label} aria-pressed={on} disabled={disabled}
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => { e.preventDefault(); if (!disabled) { ranOnDown.current = true; onPress(); } }}
      onClick={() => { if (ranOnDown.current) ranOnDown.current = false; else if (!disabled) onPress(); }}
    >
      {children}
    </button>
  );
}

export const TouchBar = memo(function TouchBar({ editor }: { editor: Editor }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }): BarState | null => {
      if (!e) return null;
      return {
        focused: e.isFocused,
        bold: e.isActive('bold'), italic: e.isActive('italic'), strike: e.isActive('strike'), code: e.isActive('code'),
        kind: currentKind(e),
        inList: e.isActive('listItem') || e.isActive('taskItem'),
        canUndo: e.can().undo?.() ?? false, canRedo: e.can().redo?.() ?? false,
      };
    },
    equalityFn: same,
  });
  const [sheet, setSheet] = useState<null | 'turn' | 'block'>(null);
  const bar = useRef<HTMLDivElement>(null);
  // A sheet takes focus for a moment: the bar stays until the sheet is done with the editor.
  const shown = !!s?.focused || sheet !== null;

  // The page keeps its last lines clear of the bar while it is up.
  useEffect(() => {
    const root = document.documentElement;
    if (shown) root.dataset.editing = ''; else delete root.dataset.editing;
    return () => { delete root.dataset.editing; };
  }, [shown]);

  if (!s || !shown) return null;
  const chain = () => editor.chain().focus();
  const listItem = editor.isActive('taskItem') ? 'taskItem' : 'listItem';
  const block = () => currentBlock(editor.state);
  // Leaving a sheet, by a choice or by dismissing it, goes back to the caret (and the keyboard).
  const close = () => { setSheet(null); editor.commands.focus(); };

  // The menu only opens for a "/" that starts a line or follows a space (so "and/or" stays text):
  // pressed right after a word, the button brings that space along.
  const insertSlash = () => {
    const { $from } = editor.state.selection;
    const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 1), $from.parentOffset, undefined, ATOM);
    chain().insertContent(before && !/\s/.test(before) ? ' /' : '/').run();
  };

  const turnItems: MenuItem[] = TURN_INTO_ORDER.map((k) => ({ id: k, label: KIND_LABEL[k], checked: s.kind === k, onSelect: () => { editor.commands.focus(); turnInto(editor, k); } }));
  const blockItems: MenuItem[] = [
    { id: 'dup', label: 'Duplicate block', icon: CopyPlus, onSelect: () => { duplicateBlock(editor.view, block()); editor.commands.focus(); } },
    { id: 'up', label: 'Move up', icon: ArrowUp, onSelect: () => { moveBlock(editor.view, -1, block()); editor.commands.focus(); } },
    { id: 'down', label: 'Move down', icon: ArrowDown, onSelect: () => { moveBlock(editor.view, 1, block()); editor.commands.focus(); } },
    { id: 'del', label: 'Delete block', icon: Trash2, danger: true, separatorBefore: true, onSelect: () => { deleteBlock(editor.view, block()); editor.commands.focus(); } },
  ];

  return (
    <>
      <div className="mn-touchbar" ref={bar} role="toolbar" aria-label="Formatting">
        <div className="mn-tb-scroll">
          {/* "/" at the caret opens the same block menu a keyboard user gets by typing it. */}
          <Btn label="Insert a block" onPress={insertSlash}><Plus size={20} strokeWidth={1.8} /></Btn>
          <Btn label={`Turn into (now: ${KIND_LABEL[s.kind]})`} onPress={() => setSheet('turn')}><Type size={19} strokeWidth={1.7} /></Btn>
          <span className="mn-tb-sep" />
          <Btn label="Bold" on={s.bold} onPress={() => chain().toggleBold().run()}><Bold size={19} strokeWidth={2} /></Btn>
          <Btn label="Italic" on={s.italic} onPress={() => chain().toggleItalic().run()}><Italic size={19} strokeWidth={1.8} /></Btn>
          <Btn label="Strikethrough" on={s.strike} onPress={() => chain().toggleStrike().run()}><Strikethrough size={19} strokeWidth={1.8} /></Btn>
          <Btn label="Code" on={s.code} onPress={() => chain().toggleCode().run()}><Code size={19} strokeWidth={1.8} /></Btn>
          <span className="mn-tb-sep" />
          <Btn label="To-do list" on={s.kind === 'taskList'} onPress={() => turnInto(editor, s.kind === 'taskList' ? 'paragraph' : 'taskList')}><ListTodo size={19} strokeWidth={1.7} /></Btn>
          <Btn label="Bulleted list" on={s.kind === 'bulletList'} onPress={() => turnInto(editor, s.kind === 'bulletList' ? 'paragraph' : 'bulletList')}><List size={19} strokeWidth={1.7} /></Btn>
          <Btn label="Indent" disabled={!s.inList} onPress={() => chain().sinkListItem(listItem).run()}><IndentIncrease size={19} strokeWidth={1.7} /></Btn>
          <Btn label="Outdent" disabled={!s.inList} onPress={() => chain().liftListItem(listItem).run()}><IndentDecrease size={19} strokeWidth={1.7} /></Btn>
          <span className="mn-tb-sep" />
          <Btn label="Block actions" onPress={() => setSheet('block')}><MoreHorizontal size={20} strokeWidth={1.8} /></Btn>
          <Btn label="Undo" disabled={!s.canUndo} onPress={() => chain().undo().run()}><Undo2 size={19} strokeWidth={1.7} /></Btn>
          <Btn label="Redo" disabled={!s.canRedo} onPress={() => chain().redo().run()}><Redo2 size={19} strokeWidth={1.7} /></Btn>
        </div>
        <span className="mn-tb-end">
          <Btn label="Hide keyboard" onPress={() => { editor.commands.blur(); (document.activeElement as HTMLElement | null)?.blur?.(); }}><KeyboardOff size={19} strokeWidth={1.7} /></Btn>
        </span>
      </div>
      <Popover open={sheet === 'turn'} anchor={bar.current} onClose={close} placement="top-start">
        <Menu items={turnItems} onClose={close} />
      </Popover>
      <Popover open={sheet === 'block'} anchor={bar.current} onClose={close} placement="top-start">
        <Menu items={blockItems} onClose={close} />
      </Popover>
    </>
  );
});
