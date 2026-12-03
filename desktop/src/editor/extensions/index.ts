import type { AnyExtension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import TextAlign from '@tiptap/extension-text-align';
import Typography from '@tiptap/extension-typography';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import { createLowlight, common } from 'lowlight';
import { loadExtraGrammars, registerSyntax } from '@/lib/syntax';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import type * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import { Y_FIELD } from '@monolith/shared';
import {
  BlockAtomCommands, BlockColor, BlockMath, Callout, CodeBlockX, Column, Columns, DatabaseEmbed, DateMention, FileAttachment,
  HighlightX, ImageX, InlineMath, MarkdownLinkRule, PageMention, TableOfContents, TextColor, Toggle, ToggleBody, ToggleSummary,
} from './nodes';
import { BlockKeymap, FileDrop, FindReplace, MarkdownClipboard, SmartPlaceholder } from './behavior';
import { EmojiSuggest, Mentions, SlashCommand } from '../menus/suggestions';
import { MonolithContext } from '../lib/context';

export const lowlight = createLowlight(common);
// Luau (Roblox) + tsx/jsx/… aliases now (tiny); PowerShell, Dockerfile & co. shortly after (lazy chunks).
registerSyntax(lowlight);
void loadExtraGrammars(lowlight);

export interface CollabOptions {
  doc: Y.Doc;
  awareness: Awareness;
  user: { id: string; name: string; color: string };
  /** Builds a remote caret (name label + color); see PageEditor. */
  renderCaret: (user: { name: string; color: string; cid?: number }) => HTMLElement;
  /** The shared body holds content this editor can't show (kept untouched; editing is paused). */
  onInvalidContent?: (error: Error) => void;
}

export function buildExtensions(opts: { pageId: string; spaceId: string; collab?: CollabOptions }): AnyExtension[] {
  const { collab, ...ctx } = opts;
  return [
    MonolithContext.configure(ctx),
    ...(collab ? [
      // The Y.Doc is the body's source of truth; Yjs UndoManager = per-user undo (only my own changes).
      // onInvalidContent switches y-tiptap to its safe mode: Y content this schema can't represent (a node from
      // a newer version, or a structure that doesn't fit) is kept and editing pauses, instead of the binding
      // deleting it from the shared document for every device.
      Collaboration.configure({
        document: collab.doc, field: Y_FIELD,
        ySyncOptions: { onInvalidContent: (error: Error) => { console.warn('[collab] page content does not fit this editor version; editing paused', error); collab.onInvalidContent?.(error); } },
      }),
      CollaborationCaret.configure({
        provider: { awareness: collab.awareness },
        user: { ...collab.user, cid: collab.doc.clientID },
        render: (u: Record<string, unknown>) => collab.renderCaret(u as { name: string; color: string; cid?: number }),
        selectionRender: (u: Record<string, unknown>) => ({ class: 'mn-collab-selection', style: `--mn-collab: ${String(u.color)}` }),
      }),
    ] : []),
    StarterKit.configure({
      // collaboration brings its own (per-user) history; a trailing-node plugin would make every client
      // append its own empty paragraph to the shared doc on open
      ...(collab ? { undoRedo: false, trailingNode: false } : {}),
      codeBlock: false,
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      link: { openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: 'https', HTMLAttributes: { rel: 'noopener noreferrer', target: null } },
      dropcursor: { color: 'var(--accent)', width: 2, class: 'mn-dropcursor' },
    }),
    SmartPlaceholder,
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: true, cellMinWidth: 72, lastColumnResizable: true, allowTableNodeSelection: true } }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    Typography.configure({ oneHalf: false, oneQuarter: false, threeQuarters: false, plusMinus: false, notEqual: false, laquo: false, raquo: false }),
    Subscript,
    Superscript,
    HighlightX,
    TextColor,
    BlockColor,
    CodeBlockX.configure({ lowlight, defaultLanguage: null, enableTabIndentation: false }),
    ImageX,
    Callout,
    Toggle, ToggleSummary, ToggleBody,
    Columns, Column,
    TableOfContents,
    DatabaseEmbed,
    FileAttachment,
    PageMention,
    DateMention,
    InlineMath,
    BlockMath,
    MarkdownLinkRule,
    BlockAtomCommands,
    BlockKeymap,
    MarkdownClipboard,
    FileDrop,
    FindReplace,
    SlashCommand,
    Mentions,
    EmojiSuggest,
  ];
}
