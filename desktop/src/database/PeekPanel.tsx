// Side peek: slides in from the right with the row's properties and body editor.
import { Component, lazy, Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import type { ID, PageRecord } from '@monolith/shared';
import { navigate, updatePage, usePage } from '@/store';
import { IconView } from '@/ui/IconView';
import { RowProperties } from './RowProperties';
import { contentPreview } from './views/ListGallery';
import { EASE, Lucide } from './primitives';
import { keys, usePhone } from '@/lib/platform';

const editorMods = import.meta.glob(['../editor/index.ts', '../editor/index.tsx']);
const editorLoader = Object.values(editorMods)[0];
type EditorProps = { page: PageRecord; readOnly?: boolean };
const PageEditor: ComponentType<EditorProps> | null = editorLoader
  ? lazy(async () => {
    const m = (await editorLoader()) as { PageEditor?: ComponentType<EditorProps> };
    return { default: m.PageEditor ?? EditorFallback };
  })
  : null;

function EditorFallback({ page }: EditorProps) {
  const text = contentPreview(page.content, 2000);
  return <div className="db-peek-fallback">{text ? <p className="selectable">{text}</p> : <p className="db-empty-val">This page is empty.</p>}</div>;
}

class Boundary extends Component<{ children: ReactNode; fallback: ReactNode }, { err: boolean }> {
  state = { err: false };
  static getDerivedStateFromError() { return { err: true }; }
  render() { return this.state.err ? this.props.fallback : this.props.children; }
}

export function PeekPanel({ rowId, rowIds, onClose, onNavigate, readOnly }: { rowId: ID | null; rowIds: ID[]; onClose: () => void; onNavigate: (id: ID) => void; readOnly?: boolean }) {
  useEffect(() => {
    if (!rowId) return;
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t.closest('input,textarea,[contenteditable="true"]');
      if (e.key === 'Escape' && !document.querySelector('.mono-popover')) { if (typing) (t as HTMLElement).blur(); else onClose(); }
      if (!typing && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && (e.ctrlKey || e.metaKey)) {
        const i = rowIds.indexOf(rowId); const n = rowIds[i + (e.key === 'ArrowDown' ? 1 : -1)];
        if (n) { e.preventDefault(); onNavigate(n); }
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [rowId, rowIds, onClose, onNavigate]);

  return createPortal(
    <AnimatePresence>
      {rowId && (
        <>
          <motion.div key="scrim" className="db-peek-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} onPointerDown={onClose} />
          <motion.aside key="panel" className="db-peek" role="dialog" aria-label="Row preview"
            initial={{ transform: 'translateX(100%)' }} animate={{ transform: 'translateX(0%)' }} exit={{ transform: 'translateX(100%)', transition: { duration: 0.22, ease: EASE } }}
            transition={{ duration: 0.32, ease: EASE }}>
            <PeekContent rowId={rowId} rowIds={rowIds} onClose={onClose} onNavigate={onNavigate} readOnly={readOnly} />
          </motion.aside>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
}

function PeekContent({ rowId, rowIds, onClose, onNavigate, readOnly }: { rowId: ID; rowIds: ID[]; onClose: () => void; onNavigate: (id: ID) => void; readOnly?: boolean }) {
  const row = usePage(rowId);
  const i = rowIds.indexOf(rowId);
  // Phone: the row fills the screen, so leaving it is "back", not "push the panel aside".
  const phone = usePhone();
  if (!row) return null;
  return (
    <>
      <div className="db-peek-bar">
        <button className="db-iconbtn" title={phone ? 'Back' : 'Close (Esc)'} aria-label={phone ? 'Back' : 'Close'} onClick={onClose}><Lucide name={phone ? 'ChevronLeft' : 'ChevronsRight'} size={phone ? 22 : 16} /></button>
        <button className="db-iconbtn" title="Open as full page" onClick={() => { onClose(); navigate({ name: 'page', id: row.id }); }}><Lucide name="Maximize2" size={14} /></button>
        <span className="db-peek-spacer" />
        <button className="db-iconbtn" title={keys('Previous (Ctrl+↑)')} disabled={i <= 0} onClick={() => i > 0 && onNavigate(rowIds[i - 1]!)}><Lucide name="ChevronUp" size={16} /></button>
        <button className="db-iconbtn" title={keys('Next (Ctrl+↓)')} disabled={i < 0 || i >= rowIds.length - 1} onClick={() => i >= 0 && i < rowIds.length - 1 && onNavigate(rowIds[i + 1]!)}><Lucide name="ChevronDown" size={16} /></button>
      </div>
      <div className="db-peek-scroll">
        <div className="db-peek-inner">
          {row.icon && <div className="db-peek-icon"><IconView icon={row.icon} size={40} /></div>}
          <TitleInput key={`t-${row.id}`} row={row} readOnly={readOnly} />
          <RowProperties page={row} readOnly={readOnly} />
          <div className="db-peek-divider" />
          <Boundary key={`e-${row.id}`} fallback={<EditorFallback page={row} />}>
            {PageEditor
              ? <Suspense fallback={<div className="db-peek-loading"><span /><span /><span /></div>}><PageEditor key={row.id} page={row} readOnly={readOnly} /></Suspense>
              : <EditorFallback page={row} />}
          </Boundary>
        </div>
      </div>
    </>
  );
}

function TitleInput({ row, readOnly }: { row: PageRecord; readOnly?: boolean }) {
  const [v, setV] = useState(row.title);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setV(row.title); }, [row.title]);
  const save = (t: string) => { if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => updatePage(row, { title: t }), 300); };
  return (
    <textarea className="db-peek-title" rows={1} value={v} placeholder="Untitled" readOnly={readOnly} autoFocus={!row.title}
      onFocus={() => { focused.current = true; }} onBlur={() => { focused.current = false; if (timer.current) { clearTimeout(timer.current); if (v !== row.title) updatePage(row, { title: v }); } }}
      onChange={(e) => { const t = e.target.value.replace(/\n/g, ''); setV(t); save(t); }}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); } }}
      ref={(el) => { if (el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`; } }} />
  );
}
