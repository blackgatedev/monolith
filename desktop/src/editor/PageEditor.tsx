// <PageEditor page readOnly? /> — the document surface.
// Perf: the editor never re-renders React on transactions (shouldRerenderOnTransaction:false);
// menus subscribe to exactly the state they need. Persistence is debounced (300 ms) and flushed on
// blur / unmount / page switch / tab hide. External changes (sync, MCP) are merged as a minimal diff
// so the caret survives.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { PageRecord } from '@monolith/shared';
import { updatePage, useStore } from '@/store';
import { buildExtensions } from './extensions';
import { BubbleBar } from './menus/BubbleBar';
import { BlockHandle } from './menus/BlockHandle';
import { FindBar } from './menus/FindBar';
import './editor.css';

const SAVE_DELAY = 300;
const EMPTY_DOC = { type: 'doc', content: [{ type: 'paragraph' }] };

export function PageEditor({ page, readOnly = false }: { page: PageRecord; readOnly?: boolean }) {
  return (
    <EditorInner
      key={page.id}
      pageId={page.id}
      spaceId={page.spaceId}
      readOnly={readOnly}
      font={page.font ?? 'sans'}
      fullWidth={!!page.fullWidth}
    />
  );
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return a == null && b == null ? true : false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  const ka = Object.keys(a as object).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b as object).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
}

function validContent(c: unknown) {
  return c && typeof c === 'object' && (c as { type?: string }).type === 'doc' ? c : EMPTY_DOC;
}

/** Replace only the changed range so the selection maps through untouched regions. */
function applyExternal(editor: Editor, json: unknown) {
  let next: PMNode;
  try { next = editor.schema.nodeFromJSON(validContent(json) as Record<string, unknown>); }
  catch (e) { console.warn('[editor] could not apply external content', e); return; }
  const cur = editor.state.doc;
  const start = cur.content.findDiffStart(next.content);
  if (start == null) return;
  const end = cur.content.findDiffEnd(next.content);
  if (!end) return;
  let { a: endA, b: endB } = end;
  const overlap = start - Math.min(endA, endB);
  if (overlap > 0) { endA += overlap; endB += overlap; }
  const tr = editor.state.tr.replace(start, endA, next.slice(start, endB));
  tr.setMeta('addToHistory', false).setMeta('mn-external', true).setMeta('preventUpdate', false);
  editor.view.dispatch(tr);
}

const EditorInner = memo(function EditorInner({ pageId, spaceId, readOnly, font, fullWidth }: {
  pageId: string; spaceId: string; readOnly: boolean; font: string; fullWidth: boolean;
}) {
  const initial = useMemo(() => {
    const rec = useStore.getState().records.get(pageId);
    return rec && rec.type === 'page' ? rec.content : null;
  }, [pageId]);

  const pending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSaved = useRef<unknown>(initial);
  const lastSeen = useRef<unknown>(initial);
  const latestDoc = useRef<PMNode | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [findOpen, setFindOpen] = useState(false);

  /** Our own recent saves: an echo of an older save (arriving after a newer flush) must not revert the doc. */
  const recentSaves = useRef<{ json: unknown; at: number }[]>([]);

  /** Writes pending edits into the store synchronously; returns the persistence promise (if any). */
  const flush = useCallback((): Promise<unknown> | undefined => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (!pending.current || !latestDoc.current) return;
    pending.current = false;
    const json = latestDoc.current.toJSON();
    lastSaved.current = json;
    lastSeen.current = json;
    const now = Date.now();
    recentSaves.current = [{ json, at: now }, ...recentSaves.current.filter((x) => now - x.at < 10_000)].slice(0, 4);
    const rec = useStore.getState().records.get(pageId);
    if (rec && rec.type === 'page' && !rec.deleted) {
      const p = updatePage(rec, { content: json });
      p.catch((e) => console.warn('[editor] save failed', e));
      return p;
    }
  }, [pageId]);

  const extensions = useMemo(() => buildExtensions({ pageId, spaceId }), [pageId, spaceId]);

  const editor = useEditor({
    extensions,
    content: validContent(initial),
    editable: !readOnly,
    shouldRerenderOnTransaction: false,
    immediatelyRender: true,
    editorProps: {
      attributes: { class: 'mn-prose', spellcheck: 'true', 'aria-label': 'Page content', 'data-page-id': pageId },
    },
    onCreate: ({ editor: e }) => { latestDoc.current = e.state.doc; },
    onUpdate: ({ editor: e, transaction }) => {
      latestDoc.current = e.state.doc;
      if (transaction.getMeta('mn-external') || readOnly) return;
      pending.current = true;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, SAVE_DELAY);
    },
    onBlur: () => { flush(); },
  }, [extensions]);

  // keep editable in sync with readOnly
  useEffect(() => { if (editor && editor.isEditable === readOnly) editor.setEditable(!readOnly, false); }, [editor, readOnly]);

  // external changes (sync / MCP / other windows)
  useEffect(() => {
    if (!editor) return;
    return useStore.subscribe((s) => {
      const rec = s.records.get(pageId);
      if (!rec || rec.type !== 'page') return;
      const content = rec.content;
      if (content === lastSeen.current) return;
      lastSeen.current = content;
      if (deepEqual(content, lastSaved.current)) return;
      // stale echo of one of our own earlier saves (the newer save's echo is still in flight)
      const now = Date.now();
      if (recentSaves.current.some((x) => now - x.at < 10_000 && deepEqual(content, x.json))) return;
      if (pending.current && editor.isFocused) return; // local edits win; our flush will follow
      lastSaved.current = content;
      if (!editor.isDestroyed) applyExternal(editor, content);
    });
  }, [editor, pageId]);

  // flush on unmount / tab hide / window close / app update restart
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
    const onUnload = () => { flush(); };
    // capture phase: runs before the sync engine's (bubble) listener drains the outbox
    const onBeforeUpdate = (e: Event) => {
      const p = flush();
      if (p) (e as CustomEvent<{ waitUntil?: (p: Promise<unknown>) => void } | null>).detail?.waitUntil?.(p.catch(() => {}));
    };
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('monolith:before-update', onBeforeUpdate, true);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('monolith:before-update', onBeforeUpdate, true);
      document.removeEventListener('visibilitychange', onHide);
      flush();
    };
  }, [flush]);

  // Ctrl/Cmd+F → find in page; clicks on links open them (Ctrl/Cmd-click while editing)
  const onKeyDownCapture = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      e.stopPropagation();
      setFindOpen(true);
    }
  };
  const onClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest?.('a[href]') as HTMLAnchorElement | null;
    if (!a || !wrap.current?.contains(a)) return;
    if (readOnly || e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const href = a.getAttribute('href') ?? '';
      const m = /^monolith:\/\/page\/([^/?#]+)/.exec(href);
      if (m) void import('@/store').then((s) => s.navigate({ name: 'page', id: m[1]! }));
      else void import('@/lib/bridge').then(({ bridge }) => bridge.win.openExternal(href));
    }
  };

  // clicking the empty area below the last block focuses the end
  const onPadClick = (e: React.MouseEvent) => {
    if (!editor || readOnly || e.target !== e.currentTarget) return;
    const last = editor.state.doc.lastChild;
    if (last && !(last.type.name === 'paragraph' && last.content.size === 0)) {
      editor.chain().insertContentAt(editor.state.doc.content.size, { type: 'paragraph' }).focus('end').run();
    } else editor.commands.focus('end');
  };

  if (!editor) return null;
  return (
    <div
      ref={wrap}
      className={`mn-editor ${fullWidth ? 'is-full' : ''} ${readOnly ? 'is-readonly' : ''}`}
      data-font={font}
      onKeyDownCapture={onKeyDownCapture}
      onClick={onClick}
    >
      {findOpen && <div className="mn-find-dock"><FindBar editor={editor} onClose={() => setFindOpen(false)} /></div>}
      <EditorContent editor={editor} className="mn-editor-content" />
      {!readOnly && <BubbleBar editor={editor} />}
      {!readOnly && <BlockHandle editor={editor} wrap={wrap} />}
      <div className="mn-editor-pad" onClick={onPadClick} />
      <Stats editor={editor} />
    </div>
  );
});

/** Subtle word / character count. Computed lazily after typing pauses. */
const Stats = memo(function Stats({ editor }: { editor: Editor }) {
  const [s, setS] = useState({ words: 0, chars: 0, sel: 0 });
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const compute = () => {
      if (editor.isDestroyed) return;
      const { doc, selection } = editor.state;
      const text = doc.textBetween(0, doc.content.size, ' ', ' ');
      const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) ?? []).length;
      const selText = selection.empty ? '' : doc.textBetween(selection.from, selection.to, ' ', ' ');
      const sel = selText ? (selText.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) ?? []).length : 0;
      setS((p) => (p.words === words && p.chars === text.length && p.sel === sel ? p : { words, chars: text.length, sel }));
    };
    const schedule = () => { if (t) clearTimeout(t); t = setTimeout(compute, 400); };
    compute();
    editor.on('update', schedule);
    editor.on('selectionUpdate', schedule);
    return () => { editor.off('update', schedule); editor.off('selectionUpdate', schedule); if (t) clearTimeout(t); };
  }, [editor]);
  const fmt = (n: number) => n.toLocaleString();
  return (
    <div className="mn-stats" aria-live="polite">
      {s.sel ? <span>{fmt(s.sel)} of {fmt(s.words)} words selected</span> : <span>{fmt(s.words)} {s.words === 1 ? 'word' : 'words'}</span>}
      <span className="mn-stats-dot" />
      <span>{fmt(s.chars)} characters</span>
    </div>
  );
});
