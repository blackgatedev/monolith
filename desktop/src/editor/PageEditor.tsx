// <PageEditor page readOnly? /> — the document surface.
// The body is the page's Y.Doc (lib/collab.ts): TipTap Collaboration binds the editor to it, so remote and
// AI edits merge character by character, undo is per user (Yjs UndoManager) and other people's carets show
// via awareness. Persistence (Y updates → local store, server) and the JSON snapshot in `page.content` are
// handled by lib/collab.ts, outside React.
// Perf: the editor never re-renders React on transactions (shouldRerenderOnTransaction:false); menus
// subscribe to exactly the state they need.
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import type { PageRecord } from '@monolith/shared';
import type { Awareness } from 'y-protocols/awareness';
import { acquireDoc, collabEpoch, localUser, onCollabEpoch, type CollabHandle } from '@/lib/collab';
import { useStore } from '@/store';
import { Avatar } from '@/ui/Avatar';
import { Tooltip } from '@/ui/Tooltip';
import { toast } from '@/ui/Toast';
import { buildExtensions } from './extensions';
import { BubbleBar } from './menus/BubbleBar';
import { BlockHandle } from './menus/BlockHandle';
import { FindBar } from './menus/FindBar';
import { TouchBar } from './menus/TouchBar';
import { IS_TOUCH } from '@/lib/platform';
import './editor.css';

export function PageEditor({ page, readOnly = false }: { page: PageRecord; readOnly?: boolean }) {
  const epoch = useSyncExternalStore(onCollabEpoch, collabEpoch);
  return (
    <CollabGate
      key={`${page.id}:${epoch}`}
      pageId={page.id}
      spaceId={page.spaceId}
      readOnly={readOnly}
      font={page.font ?? 'sans'}
      fullWidth={!!page.fullWidth}
    />
  );
}

interface Props { pageId: string; spaceId: string; readOnly: boolean; font: string; fullWidth: boolean }

/** Opens the page's Y.Doc and mounts the editor once its local state (or the server's) is loaded. */
const CollabGate = memo(function CollabGate(props: Props) {
  const [handle, setHandle] = useState<CollabHandle | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const h = acquireDoc(props.pageId);
    setHandle(h);
    setReady(h.isReady());
    let alive = true;
    void h.ready.then(() => { if (alive) setReady(true); });
    return () => { alive = false; h.release(); };
  }, [props.pageId]);
  if (!handle || !ready) {
    return <div className={`mn-editor is-loading ${props.fullWidth ? 'is-full' : ''}`} data-font={props.font} aria-busy="true"><div className="mn-editor-skeleton" /></div>;
  }
  return <EditorInner {...props} handle={handle} />;
});

/** Remote caret activity: labels show while a collaborator types/moves, then fade. */
const ACTIVE_MS = 2600;
function useCaretRenderer(awareness: Awareness, wrap: React.RefObject<HTMLDivElement | null>) {
  const lastActive = useRef(new Map<number, number>());
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const mark = (cid: number) => {
      lastActive.current.set(cid, Date.now());
      wrap.current?.querySelectorAll<HTMLElement>(`.mn-caret[data-cid="${cid}"]`).forEach((el) => el.classList.add('is-active'));
      const prev = timers.current.get(cid);
      if (prev) clearTimeout(prev);
      timers.current.set(cid, setTimeout(() => {
        timers.current.delete(cid);
        wrap.current?.querySelectorAll<HTMLElement>(`.mn-caret[data-cid="${cid}"]`).forEach((el) => el.classList.remove('is-active'));
      }, ACTIVE_MS));
    };
    const onChange = ({ added, updated }: { added: number[]; updated: number[]; removed: number[] }) => {
      for (const id of [...added, ...updated]) if (id !== awareness.clientID) mark(id);
    };
    awareness.on('change', onChange);
    const t = timers.current;
    return () => { awareness.off('change', onChange); for (const x of t.values()) clearTimeout(x); t.clear(); };
  }, [awareness, wrap]);
  return useMemo(() => (user: { name: string; color: string; cid?: number }) => {
    const caret = document.createElement('span');
    caret.className = 'mn-caret';
    caret.style.setProperty('--mn-collab', user.color);
    if (user.cid !== undefined) {
      caret.dataset.cid = String(user.cid);
      if (Date.now() - (lastActive.current.get(user.cid) ?? 0) < ACTIVE_MS) caret.classList.add('is-active');
    }
    const label = document.createElement('span');
    label.className = 'mn-caret-label';
    label.textContent = user.name;
    caret.append('⁠', label, '⁠');
    return caret;
  }, []);
}

const EditorInner = memo(function EditorInner({ pageId, spaceId, readOnly, font, fullWidth, handle }: Props & { handle: CollabHandle }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [findOpen, setFindOpen] = useState(false);
  const status = useSyncExternalStore(handle.subscribe, () => `${handle.role() ?? ''}|${handle.waiting() ? 1 : 0}`);
  const locked = readOnly || status.startsWith('viewer|') || status.endsWith('|1');
  const user = useMemo(() => {
    const u = localUser();
    const avatarAssetId = useStore.getState().session?.user.avatarAssetId ?? null;
    return { ...u, avatarAssetId };
  }, []);
  const renderCaret = useCaretRenderer(handle.awareness, wrap);

  // My presence on this page (CollaborationCaret only patches fields of an existing state).
  useEffect(() => {
    handle.awareness.setLocalState({ user: { ...user, cid: handle.doc.clientID } });
    return () => { handle.awareness.setLocalState(null); };
  }, [handle, user]);

  const extensions = useMemo(
    () => buildExtensions({
      pageId, spaceId,
      collab: {
        doc: handle.doc, awareness: handle.awareness, user, renderCaret,
        onInvalidContent: () => toast.error('This page has content from a newer version of Monolith. Editing is paused so nothing is lost; update to edit it.'),
      },
    }),
    [pageId, spaceId, handle, user, renderCaret],
  );

  const editor = useEditor({
    extensions,
    editable: !locked,
    shouldRerenderOnTransaction: false,
    immediatelyRender: true,
    editorProps: {
      attributes: { class: 'mn-prose', spellcheck: 'true', 'aria-label': 'Page content', 'data-page-id': pageId },
    },
  }, [extensions]);

  // keep editable in sync with readOnly / viewer role / waiting for the body
  useEffect(() => { if (editor && editor.isEditable === locked) editor.setEditable(!locked, false); }, [editor, locked]);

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
    if (locked || e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const href = a.getAttribute('href') ?? '';
      const m = /^monolith:\/\/page\/([^/?#]+)/.exec(href);
      if (m) void import('@/store').then((s) => s.navigate({ name: 'page', id: m[1]! }));
      else void import('@/lib/bridge').then(({ bridge }) => bridge.win.openExternal(href));
    }
  };

  // clicking the empty area below the last block focuses the end
  const onPadClick = (e: React.MouseEvent) => {
    if (!editor || locked || e.target !== e.currentTarget) return;
    const last = editor.state.doc.lastChild;
    if (last && !(last.type.name === 'paragraph' && last.content.size === 0)) {
      editor.chain().insertContentAt(editor.state.doc.content.size, { type: 'paragraph' }).focus('end').run();
    } else editor.commands.focus('end');
  };

  if (!editor) return null;
  return (
    <div
      ref={wrap}
      className={`mn-editor ${fullWidth ? 'is-full' : ''} ${locked ? 'is-readonly' : ''}`}
      data-font={font}
      onKeyDownCapture={onKeyDownCapture}
      onClick={onClick}
    >
      <Peers awareness={handle.awareness} me={user.id} waiting={status.endsWith('|1')} />
      {findOpen && <div className="mn-find-dock"><FindBar editor={editor} onClose={() => setFindOpen(false)} /></div>}
      <EditorContent editor={editor} className="mn-editor-content" />
      {/* Under a finger the same commands sit in one bar above the keyboard (see TouchBar): there is no
          hover for the block handle, and a selection bubble would cover the system's own callout. */}
      {!locked && (IS_TOUCH ? <TouchBar editor={editor} /> : <BubbleBar editor={editor} />)}
      {!locked && !IS_TOUCH && <BlockHandle editor={editor} wrap={wrap} />}
      <div className="mn-editor-pad" onClick={onPadClick} />
      <Stats editor={editor} />
    </div>
  );
});

interface Peer { key: string; id: string; name: string; color: string; avatarAssetId: string | null }

/** "Who's here": everyone else with this page open (from awareness), ringed in their caret color. */
const Peers = memo(function Peers({ awareness, me, waiting }: { awareness: Awareness; me: string; waiting: boolean }) {
  const [peers, setPeers] = useState<Peer[]>([]);
  useEffect(() => {
    const read = () => {
      const byUser = new Map<string, Peer>();
      awareness.getStates().forEach((st, cid) => {
        const u = (st as { user?: { id?: string; name?: string; color?: string; avatarAssetId?: string | null } }).user;
        if (cid === awareness.clientID || !u?.id || u.id === me || byUser.has(u.id)) return;
        byUser.set(u.id, { key: u.id, id: u.id, name: u.name || 'Someone', color: u.color || '#8e8c99', avatarAssetId: u.avatarAssetId ?? null });
      });
      const next = [...byUser.values()].sort((a, b) => a.name.localeCompare(b.name));
      setPeers((prev) => (prev.length === next.length && prev.every((p, i) => p.key === next[i]!.key && p.name === next[i]!.name) ? prev : next));
    };
    read();
    awareness.on('change', read);
    return () => { awareness.off('change', read); };
  }, [awareness, me]);
  if (!peers.length && !waiting) return null;
  const shown = peers.slice(0, 4);
  return (
    <div className="mn-peers" aria-label="People on this page">
      {waiting && <span className="mn-peers-wait">Syncing from another device…</span>}
      {!!peers.length && (
        <Tooltip content={`${peers.map((p) => p.name).join(', ')} ${peers.length === 1 ? 'is' : 'are'} here`}>
          <span className="mn-peers-stack">
            {shown.map((p) => (
              <span key={p.key} className="mn-peer" style={{ '--mn-collab': p.color } as React.CSSProperties}>
                <Avatar userId={p.id} name={p.name} assetId={p.avatarAssetId} size={22} />
              </span>
            ))}
            {peers.length > shown.length && <span className="mn-peer mn-peer-more">+{peers.length - shown.length}</span>}
          </span>
        </Tooltip>
      )}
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
