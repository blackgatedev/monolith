// The New gallery: categories rail · searchable card grid · live preview.
// Mount <TemplateGallery/> once; open it with openTemplateGallery({spaceId?, parentId?, initialCategory?}).
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { icons, LayoutTemplate, Search, User, Building2, X, CornerDownLeft, FileText, Table2, Sparkles, CalendarPlus, Cloud } from 'lucide-react';
import type { PageRecord, TemplateEntry, TemplateOutput } from '@monolith/shared';
import { TEMPLATE_CATEGORIES, instantiate, listTemplates, searchTemplates, templateDef } from '@monolith/shared';
import { selectActiveWorkspaceId, useStore } from '@/store';
import { IconView } from '@/ui/IconView';
import { Switch } from '@/ui/Switch';
import { toast } from '@/ui/Toast';
import { TemplatePreview, Thumb, structureOf } from './Preview';
import { SaveAsTemplateDialog } from './SaveAsTemplate';
import { openIcsImport } from '@/integrations/ics/ImportDialog';
import { isWeb } from '@/lib/bridge';
import { openOneDriveBrowser } from '@/integrations/onedrive/state';
import { closeTemplateGallery, createFromEntry, useTemplatesUi, type GalleryOpts } from './store';
import { CAN, IS_TOUCH } from '@/lib/platform';
import './templates.css';

const EASE = [0.22, 1, 0.36, 1] as const;
const COLS = 2;
const PREVIEW_CTX = { spaceId: 'preview', userId: 'preview' };

type Cat = 'all' | 'your' | 'workspace' | (typeof TEMPLATE_CATEGORIES)[number]['id'];

const lucideOf = (name: string) => (icons as Record<string, React.ComponentType<{ size?: number; strokeWidth?: number }>>)[name] ?? LayoutTemplate;

/** Build cache for previews/thumbs: built-ins are pure functions of (id, samples, day). */
const buildCache = new Map<string, TemplateOutput>();
function buildEntry(e: TemplateEntry, withSamples: boolean, records: Map<string, unknown>): TemplateOutput | null {
  if (e.source !== 'builtin') {
    const page = records.get(e.pageId!) as PageRecord | undefined;
    return page ? instantiate(page, records.values() as Iterable<never>, { ...PREVIEW_CTX }) : null;
  }
  const key = `${e.id}|${withSamples ? 1 : 0}|${new Date().toDateString()}`;
  let out = buildCache.get(key);
  if (!out) { out = templateDef(e.id)!.build({ ...PREVIEW_CTX }, { withSamples }); buildCache.set(key, out); }
  return out;
}

export function TemplateGallery() {
  const opts = useTemplatesUi((s) => s.gallery);
  return (
    <>
      {createPortal(<AnimatePresence>{opts && <Gallery key={opts.at} opts={opts} />}</AnimatePresence>, document.body)}
      <SaveAsTemplateDialog />
    </>
  );
}

function Gallery({ opts }: { opts: GalleryOpts }) {
  const records = useStore((s) => s.records);
  const wsId = useStore(selectActiveWorkspaceId);
  const [cat, setCat] = useState<Cat>((opts.initialCategory as Cat) ?? 'all');
  const [query, setQuery] = useState('');
  const [samples, setSamples] = useState(true);
  const [sel, setSel] = useState<string>('blank-page');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);

  const entries = useMemo(() => listTemplates(records.values(), { workspaceId: wsId }), [records, wsId]);
  const basics = useMemo(() => entries.filter((e) => e.category === 'basic'), [entries]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: entries.filter((e) => e.source === 'builtin' && e.category !== 'basic').length, your: 0, workspace: 0 };
    for (const e of entries) {
      if (e.source === 'personal') c.your = (c.your ?? 0) + 1;
      else if (e.source === 'workspace') c.workspace = (c.workspace ?? 0) + 1;
      else c[e.category] = (c[e.category] ?? 0) + 1;
    }
    return c;
  }, [entries]);

  const list = useMemo(() => {
    const rest = entries.filter((e) => e.category !== 'basic');
    const q = query.trim();
    const filtered = q ? searchTemplates(rest, q) : cat === 'all' ? rest.filter((e) => e.source === 'builtin') : searchTemplates(rest, '', cat).filter((e) => e.category !== 'basic');
    return q ? filtered : [...basics, ...filtered];
  }, [entries, basics, cat, query]);

  // keep a valid selection; switching category/search lands on its first real template
  useEffect(() => { setSel((cur) => (cat === 'all' && !query ? cur : (list.find((e) => e.category !== 'basic') ?? list[0])?.id ?? cur)); }, [cat, query]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!list.some((e) => e.id === sel)) setSel(list[0]?.id ?? ''); }, [list, sel]);
  const selected = list.find((e) => e.id === sel) ?? list[0];

  const preview = useMemo(() => (selected ? buildEntry(selected, samples, records) : null), [selected, samples, records]);
  const isBlank = selected?.category === 'basic';

  const use = useCallback(async (e: TemplateEntry | undefined = selected) => {
    if (!e || busy) return;
    setBusy(true);
    try {
      await createFromEntry(e, { spaceId: opts.spaceId, parentId: opts.parentId ?? null, withSamples: samples });
      closeTemplateGallery();
    } catch (err) {
      console.error(err);
      toast.error('Could not create from template');
      setBusy(false);
    }
  }, [selected, busy, opts, samples]);

  // keyboard: arrows move, Enter uses, typing searches, Esc clears then closes
  const onKey = (ev: React.KeyboardEvent) => {
    const idx = list.findIndex((e) => e.id === selected?.id);
    const inInput = ev.target === input.current;
    const move = (d: number) => { ev.preventDefault(); const n = Math.max(0, Math.min(list.length - 1, idx + d)); if (list[n]) setSel(list[n]!.id); };
    if (ev.key === 'ArrowDown') move(COLS);
    else if (ev.key === 'ArrowUp') move(-COLS);
    else if (ev.key === 'ArrowRight' && (!inInput || !query)) move(1);
    else if (ev.key === 'ArrowLeft' && (!inInput || !query)) move(-1);
    else if (ev.key === 'Enter' && !(ev.target as HTMLElement).closest('.tg-close, .tg-clear, .tg-rail-item, .tg-use, [role=switch]')) { ev.preventDefault(); void use(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); if (query) setQuery(''); else closeTemplateGallery(); }
    else if (!inInput && ev.key.length === 1 && !ev.metaKey && !ev.ctrlKey && !ev.altKey) input.current?.focus();
  };

  // With a finger, focusing the field would raise the keyboard over the gallery before it was seen.
  useEffect(() => {
    if (IS_TOUCH || (isWeb && matchMedia('(max-width: 760px)').matches)) return;
    const frame = requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);
  useLayoutEffect(() => {
    grid.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(selected?.id ?? '')}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selected?.id]);

  const railItem = (id: Cat, label: string, Icon: React.ComponentType<{ size?: number; strokeWidth?: number }>) => (
    <button key={id} className={`tg-rail-item ${!query && cat === id ? 'on' : ''}`} onClick={() => { setCat(id); setQuery(''); if (!IS_TOUCH && (!isWeb || !matchMedia('(max-width: 760px)').matches)) input.current?.focus(); }}>
      <Icon size={15} strokeWidth={1.6} /><span>{label}</span><em>{counts[id] ?? 0}</em>
    </button>
  );

  const heading = query.trim() ? `Results for “${query.trim()}”` : cat === 'all' ? 'All templates' : cat === 'your' ? 'Your templates' : cat === 'workspace' ? 'Workspace templates' : TEMPLATE_CATEGORIES.find((c) => c.id === cat)?.name ?? '';
  const blurb = query.trim() ? `${list.length} ${list.length === 1 ? 'match' : 'matches'}` : cat === 'your' ? 'Saved from your Personal spaces.' : cat === 'workspace' ? 'Shared with everyone in this workspace.' : cat === 'all' ? 'Start blank, or from something already shaped.' : TEMPLATE_CATEGORIES.find((c) => c.id === cat)?.blurb ?? '';
  const savedEmpty = !query && (cat === 'your' || cat === 'workspace') && list.length === basics.length;

  return (
    <motion.div className="tg-root" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.22 } }} transition={{ duration: 0.2 }}>
      <div className="tg-overlay" onPointerDown={IS_TOUCH ? undefined : () => closeTemplateGallery()} onClick={IS_TOUCH ? () => closeTemplateGallery() : undefined} />
      <motion.div
        role="dialog" aria-modal="true" aria-label="New from template" className="tg-panel" onKeyDown={onKey}
        initial={{ opacity: 0, scale: 0.97, y: 10 }} animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={busy ? { opacity: 0, scale: 1.02, filter: 'blur(6px)', transition: { duration: 0.24, ease: EASE } } : { opacity: 0, scale: 0.98, y: 6, transition: { duration: 0.16 } }}
        transition={{ duration: 0.3, ease: EASE }}
      >
        <aside className="tg-rail">
          <div className="tg-rail-title"><Sparkles size={14} strokeWidth={1.7} />New</div>
          <nav className="tg-rail-group">
            {railItem('all', 'All templates', LayoutTemplate)}
            {TEMPLATE_CATEGORIES.map((c) => railItem(c.id, c.name, lucideOf(c.icon)))}
          </nav>
          <div className="tg-rail-sep" />
          <nav className="tg-rail-group">
            {railItem('your', 'Your templates', User)}
            {(counts.workspace ?? 0) > 0 || wsId ? railItem('workspace', 'Workspace templates', Building2) : null}
          </nav>
          <div className="tg-rail-sep" />
          <nav className="tg-rail-group">
            <button className="tg-rail-item" onClick={() => { closeTemplateGallery(); openIcsImport({ spaceId: opts.spaceId ?? null }); }} title="Subscribe to or import an iCal / ICS / webcal link">
              <CalendarPlus size={15} strokeWidth={1.6} /><span>Import calendar URL…</span>
            </button>
            {CAN.onedrive && (
              <button className="tg-rail-item" onClick={() => { closeTemplateGallery(); openOneDriveBrowser({ spaceId: opts.spaceId, parentId: opts.parentId ?? null }); }} title="Open a Markdown or Word file from OneDrive or SharePoint">
                <Cloud size={15} strokeWidth={1.6} /><span>Open from OneDrive…</span>
              </button>
            )}
          </nav>
          <div className="tg-rail-foot"><span><kbd>↑</kbd><kbd>↓</kbd> Browse</span><span><kbd>↵</kbd> Use</span><span><kbd>esc</kbd> Close</span></div>
        </aside>

        <section className="tg-main">
          <div className="tg-search">
            <Search size={15} strokeWidth={1.7} />
            <input ref={input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search templates" spellCheck={false} aria-label="Search templates" />
            {query && <button className="tg-clear" onClick={() => { setQuery(''); input.current?.focus(); }} aria-label="Clear search"><X size={13} /></button>}
          </div>
          <div className="tg-grid-head"><h2>{heading}</h2><p>{blurb}</p></div>
          <div className="tg-grid" ref={grid} role="listbox" aria-label="Templates">
            {list.map((e) => <Card key={e.id} e={e} on={e.id === selected?.id} records={records} onPick={() => setSel(e.id)} onUse={() => void use(e)} />)}
            {savedEmpty && (
              <div className="tg-empty">
                <LayoutTemplate size={22} strokeWidth={1.4} />
                <strong>{cat === 'your' ? 'No saved templates yet' : 'No workspace templates yet'}</strong>
                <span>Open any page’s ••• menu and choose <b>Save as template</b>. It shows up here, ready to reuse.</span>
              </div>
            )}
            {!list.length && (
              <div className="tg-empty">
                <Search size={22} strokeWidth={1.4} />
                <strong>Nothing matches “{query.trim()}”</strong>
                <span>Try a broader word like “tasks”, “notes” or “tracker”.</span>
              </div>
            )}
          </div>
        </section>

        <section className="tg-preview">
          <button className="tg-close" onClick={() => closeTemplateGallery()} aria-label="Close"><X size={15} strokeWidth={1.7} /></button>
          {selected && (
            <>
              <div className="tg-pv-meta">
                <div className="tg-pv-kicker">
                  <span className="tg-badge">{selected.kind === 'database' ? <Table2 size={11} /> : <FileText size={11} />}{selected.kind === 'database' ? 'Database' : 'Page'}</span>
                  {selected.source !== 'builtin' && <span className="tg-badge ghost">{selected.source === 'personal' ? 'Yours' : 'Workspace'}</span>}
                </div>
                <h3>{selected.name}</h3>
                <p>{selected.description || 'A saved template.'}</p>
              </div>
              <div className="tg-sheet-wrap">
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.div key={`${selected.id}|${samples}`} className="tg-sheet" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.08 } }} transition={{ duration: 0.2, ease: EASE }}>
                    {preview ? <TemplatePreview out={preview} /> : null}
                  </motion.div>
                </AnimatePresence>
              </div>
              <div className="tg-pv-foot">
                {selected.source === 'builtin' && !isBlank
                  ? <label className="tg-switch"><Switch checked={samples} onChange={setSamples} label="Include example content" /><span>Example content</span></label>
                  : <span className="tg-foot-note">{isBlank ? 'Starts empty.' : 'Copies everything in the template.'}</span>}
                <button className="tg-use" onClick={() => void use()} disabled={busy}>
                  {busy ? 'Creating…' : 'Use template'}<kbd><CornerDownLeft size={11} strokeWidth={2} /></kbd>
                </button>
              </div>
            </>
          )}
        </section>
      </motion.div>
    </motion.div>
  );
}

const Card = memo(function Card({ e, on, records, onPick, onUse }: { e: TemplateEntry; on: boolean; records: Map<string, unknown>; onPick: () => void; onUse: () => void }) {
  const s = useMemo(() => { const out = buildEntry(e, true, records); return out ? structureOf(out) : null; }, [e, records]);
  return (
    <button
      data-id={e.id} role="option" aria-selected={on} className={`tg-card ${on ? 'on' : ''} ${e.category === 'basic' ? 'basic' : ''}`}
      onClick={onPick} onDoubleClick={onUse} tabIndex={-1}
    >
      <div className="tg-thumb">
        {s && <Thumb s={s} />}
      </div>
      <div className="tg-card-body">
        <div className="tg-card-name"><IconView icon={e.icon} size={14} strokeWidth={1.7} /><span>{e.name}</span></div>
        <div className="tg-card-desc"><span>{e.description || (e.source === 'personal' ? 'Your template' : 'Workspace template')}</span><small className="tg-kind">{e.kind === 'database' ? 'Database' : 'Page'}</small></div>
      </div>
    </button>
  );
});
