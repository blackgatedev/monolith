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
import {
  BlockAtomCommands, BlockColor, BlockMath, Callout, CodeBlockX, Column, Columns, DatabaseEmbed, DateMention, FileAttachment,
  HighlightX, ImageX, InlineMath, MarkdownLinkRule, PageMention, TableOfContents, TextColor, Toggle, ToggleBody, ToggleSummary,
} from './nodes';
import { BlockKeymap, FileDrop, FindReplace, MarkdownClipboard, SmartPlaceholder } from './behavior';
import { EmojiSuggest, Mentions, SlashCommand } from '../menus/suggestions';
import { MonolithContext } from '../lib/context';

export const lowlight = createLowlight(common);

export function buildExtensions(opts: { pageId: string; spaceId: string }): AnyExtension[] {
  return [
    MonolithContext.configure(opts),
    StarterKit.configure({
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
