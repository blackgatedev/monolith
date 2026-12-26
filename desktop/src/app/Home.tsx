// Home: hero banner + editable eyebrow/title, quick actions, and a customizable two-column widget grid.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, LayoutGroup, AnimatePresence } from 'motion/react';
import {
  FileText, Table2, CalendarDays, SquareKanban, ListTodo, Bug, NotebookPen, FileUp, MoreHorizontal, LayoutTemplate, Pencil, Check, ImageIcon, Move, Plus, GripVertical, X, ChevronDown, RotateCcw,
} from 'lucide-react';
import type { Banner, HomeConfig, HomeWidget, QuickAction, WidgetType } from '@monolith/shared';
import { defaultHome, newId } from '@monolith/shared';
import { defaultHomeWithAi, getState, selectActiveWorkspaceId, setHomeConfig, setUi, useActiveWorkspace, useHome, useSession, useUi } from '@/store';
import type { WorkspaceRecord } from '@monolith/shared';
import { BannerView } from '@/ui/Banner';
import { BannerPickerPopover } from '@/ui/BannerPicker';
import { useMenu, type MenuItem } from '@/ui/Popover';
import { Tooltip } from '@/ui/Tooltip';
import { Button } from '@/ui/Button';
import { createDatabase, newPage, openNew } from './actions';
import { interpolate } from './format';
import { WIDGETS } from './HomeWidgets';
import { useSyncStore } from '@/lib/sync';
import { Spark } from '@/ui/Spark';

/** First login on a new device: a calm progress state instead of an empty workspace. */
function InitialSync() {
  const p = useSyncStore((s) => s.initialPull);
  return (
    <AnimatePresence>
      {p && (
        <motion.div className="initial-sync" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.32, ease: EASE }}>
          <Spark size={12} spin pulse />
          <span>{p.received ? `Syncing ${p.received.toLocaleString()} items…` : 'Bringing your workspace to this device…'}</span>
          <span className="initial-sync-bar"><span /></span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

const EASE = [0.22, 1, 0.36, 1] as const;

export const QUICK_ACTIONS: Record<QuickAction, { label: string; icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; run: () => unknown }> = {
  blank: { label: 'Blank page', icon: FileText, run: () => openNew() },
  database: { label: 'Database', icon: Table2, run: () => openNew() },
  calendar: { label: 'Calendar', icon: CalendarDays, run: () => createDatabase('calendar') },
  board: { label: 'Board', icon: SquareKanban, run: () => createDatabase('board') },
  todo: { label: 'Todo list', icon: ListTodo, run: () => createDatabase('todo') },
  bugs: { label: 'Bug tracker', icon: Bug, run: () => createDatabase('bugs') },
  journal: { label: 'Journal', icon: NotebookPen, run: () => createDatabase('journal') },
  import: { label: 'Import', icon: FileUp, run: () => importMarkdown() },
};

async function importMarkdown() {
  const { bridge } = await import('@/lib/bridge');
  const f = (await bridge.win.pickFile({ accept: ['.md', '.markdown', '.txt', 'text/markdown', 'text/plain'] }))[0];
  if (!f) return;
  const text = new TextDecoder().decode(f.bytes);
  const { loadEditor, loadMarkdown } = await import('./external');
  const conv = (await loadEditor())?.markdownToEditor ?? (await loadMarkdown())?.markdownToEditor;
  const title = (text.match(/^#\s+(.+)$/m)?.[1] ?? f.name.replace(/\.(md|markdown|txt)$/i, '')).trim();
  const body = text.replace(/^#\s+.+\n?/, '');
  const content = conv ? conv(body) : { type: 'doc', content: body.split(/\n{2,}/).map((p) => ({ type: 'paragraph', content: p ? [{ type: 'text', text: p }] : undefined })) };
  const page = await newPage({ title, open: false });
  const { updatePage, navigate } = await import('@/store');
  await updatePage(page, { content });
  navigate({ name: 'page', id: page.id });
}

export const WIDGET_LABEL: Record<WidgetType, string> = {
  pinned: 'Pinned', recent: 'Recent', today: 'Today', quickCapture: 'Quick Capture', upcoming: 'Upcoming', spaces: 'Spaces', clock: 'Clock', stats: 'Stats',
  aiActivity: 'AI activity', roblox: 'Roblox game',
};

export function Home() {
  const home = useHome();
  const ws = useActiveWorkspace();
  const editing = useUi((u) => u.homeEditing);
  const setHome = useCallback((patch: Partial<HomeConfig>) => { void setHomeConfig(patch); }, []);

  useEffect(() => () => setUi({ homeEditing: false }), []);

  return (
    <div className={`home scroll ${editing ? 'editing' : ''}`} key={ws?.id ?? 'personal'}>
      <InitialSync />
      <Hero home={home} setHome={setHome} editing={editing} />
      <div className="home-body">
        <QuickActions home={home} setHome={setHome} />
        <WidgetGrid home={home} setHome={setHome} editing={editing} />
      </div>
      {editing && <EditBar home={home} setHome={setHome} />}
    </div>
  );
}

const reveal = (i: number) => ({
  initial: { opacity: 0, transform: 'translateY(14px)' },
  animate: { opacity: 1, transform: 'translateY(0px)' },
  transition: { duration: 0.56, ease: EASE, delay: 0.08 + i * 0.06 },
});

// ── Hero ────────────────────────────────────────────────────────────────────
function Hero({ home, setHome, editing }: { home: HomeConfig; setHome: (p: Partial<HomeConfig>) => void; editing: boolean }) {
  const name = useSession()?.user.name ?? '';
  const uid = useSession()?.user.id ?? 'local';
  const [picker, setPicker] = useState<HTMLElement | null>(null);
  const [repositioning, setRepositioning] = useState(false);
  return (
    <section className="hero">
      <motion.div
        className={`hero-art ${repositioning ? 'repositioning' : ''}`}
        initial={{ opacity: 0, scale: 1.04 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 1.1, ease: EASE }}
      >
        {repositioning && home.banner?.type === 'image'
          ? <Reposition banner={home.banner} onDone={(offsetY) => { setRepositioning(false); setHome({ banner: { ...home.banner as Extract<Banner, { type: 'image' }>, offsetY } }); }} />
          : <BannerView banner={home.banner} animated />}
      </motion.div>
      <div className="hero-text">
        <motion.div {...reveal(0)}>
          <InlineText className="hero-eyebrow" value={home.eyebrow} display={interpolate(home.eyebrow, name)} placeholder="Add an eyebrow" onChange={(eyebrow) => setHome({ eyebrow })} hint="Tokens: {timeOfDay}, {firstName}" />
        </motion.div>
        <motion.div {...reveal(1)}>
          <InlineText className="hero-title" value={home.title} display={home.title} placeholder="Your workspace." onChange={(title) => setHome({ title })} />
        </motion.div>
      </div>
      <div className={`hero-tools ${editing ? 'show' : ''}`}>
        {editing && (
          <>
            <Button size="sm" variant="secondary" icon={ImageIcon} onClick={(e) => setPicker(e.currentTarget)}>Change banner</Button>
            {home.banner?.type === 'image' && <Button size="sm" variant="secondary" icon={Move} onClick={() => setRepositioning(true)}>Reposition</Button>}
          </>
        )}
        {!editing && (
          <Tooltip content="Customize home">
            <button className="hero-edit" onClick={() => setUi({ homeEditing: true })}><Pencil size={13} strokeWidth={1.8} /> Edit home</button>
          </Tooltip>
        )}
      </div>
      <BannerPickerPopover open={!!picker} anchor={picker} onClose={() => setPicker(null)} placement="bottom-end" value={home.banner} spaceId={`user:${uid}`} onChange={(banner) => setHome({ banner })} />
    </section>
  );
}

/** Drag an image banner vertically to set its focal point. */
export function Reposition({ banner, onDone }: { banner: Extract<Banner, { type: 'image' }>; onDone: (offsetY: number) => void }) {
  const [y, setY] = useState(banner.offsetY);
  const yRef = useRef(y);
  yRef.current = y;
  const onPointerDown = (e: React.PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const start = e.clientY, startY = yRef.current;
    const h = el.getBoundingClientRect().height;
    const move = (ev: PointerEvent) => setY(Math.min(100, Math.max(0, startY - ((ev.clientY - start) / h) * 100)));
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
  };
  return (
    <div className="reposition" onPointerDown={onPointerDown}>
      <BannerView banner={{ ...banner, offsetY: y }} />
      <div className="reposition-hint"><Move size={13} /> Drag to reposition</div>
      <div className="reposition-actions">
        <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); onDone(banner.offsetY); }} onPointerDown={(e) => e.stopPropagation()}>Cancel</Button>
        <Button size="sm" variant="primary" onClick={(e) => { e.stopPropagation(); onDone(Math.round(y)); }} onPointerDown={(e) => e.stopPropagation()}>Save position</Button>
      </div>
    </div>
  );
}

/** Text that shows `display` and edits `value` in place. */
export function InlineText({ value, display, onChange, className, placeholder, hint }: {
  value: string; display: string; onChange: (v: string) => void; className?: string; placeholder?: string; hint?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { if (editing) { ref.current?.focus(); ref.current?.select(); } }, [editing]);
  useEffect(() => { if (!editing) setV(value); }, [value, editing]);
  const commit = () => { setEditing(false); if (v.trim() !== value) onChange(v.trim()); };
  if (editing) {
    return (
      <span className={`inline-edit ${className ?? ''}`}>
        <input
          ref={ref} value={v} placeholder={placeholder} size={Math.max(4, v.length + 1)}
          onChange={(e) => setV(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { setV(value); setEditing(false); } }}
        />
        {hint && <span className="inline-hint">{hint}</span>}
      </span>
    );
  }
  return (
    <button className={`inline-text ${className ?? ''} ${display ? '' : 'empty'}`} onClick={() => setEditing(true)} title="Click to edit">
      {display || placeholder}
    </button>
  );
}

// ── Quick actions ───────────────────────────────────────────────────────────
function QuickActions({ home, setHome }: { home: HomeConfig; setHome: (p: Partial<HomeConfig>) => void }) {
  const menu = useMenu();
  const more = useRef<HTMLButtonElement>(null);
  const toggle = (a: QuickAction) => {
    const has = home.quickActions.includes(a);
    const order = Object.keys(QUICK_ACTIONS) as QuickAction[];
    const next = has ? home.quickActions.filter((x) => x !== a) : order.filter((x) => x === a || home.quickActions.includes(x));
    setHome({ quickActions: next });
  };
  const items: MenuItem[] = [
    { id: 'gallery', label: 'Browse all templates', icon: LayoutTemplate, onSelect: () => void openNew() },
    ...(Object.keys(QUICK_ACTIONS) as QuickAction[]).map((a, i) => ({
      id: a, label: QUICK_ACTIONS[a].label, icon: QUICK_ACTIONS[a].icon, checked: home.quickActions.includes(a), section: i === 0 ? 'Show on home' : undefined,
      separatorBefore: i === 0, onSelect: () => toggle(a),
    })),
  ];
  return (
    <div className="quick-actions">
      {home.quickActions.map((a, i) => {
        const q = QUICK_ACTIONS[a];
        if (!q) return null;
        return (
          <motion.button key={a} className="qa" onClick={() => void q.run()} {...reveal(2 + i * 0.5)}>
            <q.icon size={18} strokeWidth={1.5} />
            <span>{q.label}</span>
          </motion.button>
        );
      })}
      <Tooltip content="Customize actions">
        <motion.button ref={more} className="qa qa-more" aria-label="Customize actions" onClick={() => more.current && menu.open(more.current)} {...reveal(2 + home.quickActions.length * 0.5)}>
          <MoreHorizontal size={18} strokeWidth={1.6} />
        </motion.button>
      </Tooltip>
      {menu.render(items)}
    </div>
  );
}

// ── Widgets ─────────────────────────────────────────────────────────────────
interface DragInfo { id: string; x: number; y: number; offX: number; offY: number; w: number; h: number }

function WidgetGrid({ home, setHome, editing }: { home: HomeConfig; setHome: (p: Partial<HomeConfig>) => void; editing: boolean }) {
  const [local, setLocal] = useState<HomeWidget[] | null>(null);
  const [drag, setDrag] = useState<DragInfo | null>(null);
  const widgets = local ?? home.widgets;
  const widgetsRef = useRef(widgets);
  widgetsRef.current = widgets;
  const grid = useRef<HTMLDivElement>(null);

  const main = widgets.filter((w) => w.column === 'main');
  const side = widgets.filter((w) => w.column === 'side');

  const startDrag = (e: React.PointerEvent, w: HomeWidget) => {
    const el = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-widget-id]');
    if (!el) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    setLocal(widgetsRef.current);
    setDrag({ id: w.id, x: e.clientX, y: e.clientY, offX: e.clientX - r.left, offY: e.clientY - r.top, w: r.width, h: r.height });
    document.body.classList.add('widget-dragging');
    const move = (ev: PointerEvent) => {
      setDrag((d) => (d ? { ...d, x: ev.clientX, y: ev.clientY } : d));
      const cols = grid.current?.querySelectorAll<HTMLElement>('[data-col]');
      if (!cols) return;
      let col: 'main' | 'side' | null = null;
      cols.forEach((c) => { const cr = c.getBoundingClientRect(); if (ev.clientX >= cr.left - 40 && ev.clientX <= cr.right + 40) col = c.dataset.col as 'main' | 'side'; });
      if (!col) return;
      const colEl = grid.current!.querySelector<HTMLElement>(`[data-col="${col}"]`)!;
      const others = [...colEl.querySelectorAll<HTMLElement>('[data-widget-id]')].filter((n) => n.dataset.widgetId !== w.id);
      let index = others.length;
      for (let i = 0; i < others.length; i++) {
        const or = others[i]!.getBoundingClientRect();
        if (ev.clientY < or.top + or.height / 2) { index = i; break; }
      }
      const cur = widgetsRef.current;
      const me = cur.find((x) => x.id === w.id)!;
      const rest = cur.filter((x) => x.id !== w.id);
      const colItems = rest.filter((x) => x.column === col);
      const anchor = colItems[index];
      const moved = { ...me, column: col as 'main' | 'side' };
      const next = anchor ? rest.flatMap((x) => (x.id === anchor.id ? [moved, x] : [x])) : [...rest, moved];
      if (next.map((x) => x.id + x.column).join() !== cur.map((x) => x.id + x.column).join()) setLocal(next);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      document.body.classList.remove('widget-dragging');
      setDrag(null);
      setHome({ widgets: widgetsRef.current });
      setTimeout(() => setLocal(null), 50);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    // Touch: the system may take the gesture away (the header has touch-action none, so it rarely does).
    window.addEventListener('pointercancel', up);
  };

  const update = (id: string, patch: Partial<HomeWidget> | null) => {
    const next = patch ? widgets.map((w) => (w.id === id ? { ...w, ...patch } : w)) : widgets.filter((w) => w.id !== id);
    setHome({ widgets: next });
  };

  const renderCol = (col: 'main' | 'side', list: HomeWidget[], base: number) => (
    <div className={`widget-col col-${col}`} data-col={col}>
      {list.map((w, i) => (
        <WidgetFrame
          key={w.id} widget={w} index={base + i} editing={editing} placeholder={drag?.id === w.id ? drag.h : null}
          onGrab={(e) => startDrag(e, w)} onUpdate={(p) => update(w.id, p)}
        />
      ))}
      {editing && !list.length && <div className="widget-drop-empty">Drop widgets here</div>}
    </div>
  );

  const dragged = drag ? widgets.find((w) => w.id === drag.id) : null;
  return (
    <LayoutGroup>
      <div className="widget-grid" ref={grid}>
        {renderCol('main', main, 0)}
        {renderCol('side', side, main.length)}
      </div>
      {drag && dragged && createPortal(
        <div className="widget-float" style={{ width: drag.w, transform: `translate(${drag.x - drag.offX}px, ${drag.y - drag.offY}px) rotate(0.6deg)` }}>
          <div className={`widget col-${dragged.column} floating`}>
            <WidgetHeader widget={dragged} editing />
            <div className="widget-float-fade" />
          </div>
        </div>,
        document.body,
      )}
    </LayoutGroup>
  );
}

const WidgetFrame = memo(function WidgetFrame({ widget, index, editing, placeholder, onGrab, onUpdate }: {
  widget: HomeWidget; index: number; editing: boolean; placeholder: number | null;
  onGrab: (e: React.PointerEvent) => void; onUpdate: (p: Partial<HomeWidget> | null) => void;
}) {
  const def = WIDGETS[widget.type];
  if (!def) return null;
  const Body = def.Body;
  if (placeholder !== null) {
    return <motion.div layout="position" data-widget-id={widget.id} className="widget-placeholder" style={{ height: placeholder }} transition={{ duration: 0.28, ease: EASE }} />;
  }
  return (
    <motion.section
      layout="position"
      data-widget-id={widget.id}
      className={`widget col-${widget.column} w-${widget.type} ${editing ? 'editing' : ''}`}
      initial={{ opacity: 0, transform: 'translateY(16px)' }}
      animate={{ opacity: 1, transform: 'translateY(0px)' }}
      transition={{ duration: 0.56, ease: EASE, delay: 0.2 + index * 0.06, layout: { duration: 0.28, ease: EASE } }}
    >
      <WidgetHeader widget={widget} editing={editing} onGrab={onGrab} onUpdate={onUpdate} />
      {!widget.collapsed && <Body column={widget.column} />}
    </motion.section>
  );
});

function WidgetHeader({ widget, editing, onGrab, onUpdate }: { widget: HomeWidget; editing: boolean; onGrab?: (e: React.PointerEvent) => void; onUpdate?: (p: Partial<HomeWidget> | null) => void }) {
  const def = WIDGETS[widget.type];
  const I = def.icon;
  return (
    <header className="widget-head" onPointerDown={editing ? onGrab : undefined}>
      {editing && <GripVertical size={14} className="widget-grip" />}
      <I size={18} strokeWidth={1.6} />
      <h3>{WIDGET_LABEL[widget.type]}</h3>
      <span className="widget-head-fill" />
      {def.Action && !editing && <def.Action />}
      {editing && onUpdate && (
        <span className="widget-tools" onPointerDown={(e) => e.stopPropagation()}>
          <Tooltip content={widget.collapsed ? 'Expand' : 'Collapse'}>
            <button className="mono-iconbtn xs" onClick={() => onUpdate({ collapsed: !widget.collapsed })}><ChevronDown size={14} style={{ transform: widget.collapsed ? 'rotate(-90deg)' : undefined, transition: 'transform 200ms var(--ease-out)' }} /></button>
          </Tooltip>
          <Tooltip content={`Move to ${widget.column === 'main' ? 'side' : 'main'} column`}>
            <button className="mono-iconbtn xs" onClick={() => onUpdate({ column: widget.column === 'main' ? 'side' : 'main' })}><Move size={13} /></button>
          </Tooltip>
          <Tooltip content="Remove widget">
            <button className="mono-iconbtn xs" onClick={() => onUpdate(null)}><X size={14} /></button>
          </Tooltip>
        </span>
      )}
    </header>
  );
}

function EditBar({ home, setHome }: { home: HomeConfig; setHome: (p: Partial<HomeConfig>) => void }) {
  const menu = useMenu();
  const add = useRef<HTMLButtonElement>(null);
  const present = useMemo(() => new Set(home.widgets.map((w) => w.type)), [home.widgets]);
  const items: MenuItem[] = (Object.keys(WIDGETS) as WidgetType[]).map((t) => ({
    id: t, label: WIDGET_LABEL[t], icon: WIDGETS[t].icon, checked: present.has(t),
    onSelect: () => setHome({
      widgets: present.has(t) ? home.widgets.filter((w) => w.type !== t) : [...home.widgets, { id: `w-${newId(8)}`, type: t, column: WIDGETS[t].defaultColumn }],
    }),
  }));
  return createPortal(
    <motion.div className="edit-bar" initial={{ opacity: 0, y: 16, x: '-50%' }} animate={{ opacity: 1, y: 0, x: '-50%' }} transition={{ duration: 0.32, ease: EASE }}>
      <span className="edit-bar-label">Editing home</span>
      <span className="edit-bar-sep" />
      <button ref={add} className="edit-bar-btn" onClick={() => add.current && menu.open(add.current)}><Plus size={14} /> Widgets</button>
      <button className="edit-bar-btn" onClick={() => { const d = getState().records.get(selectActiveWorkspaceId(getState()) ?? '') ? (getState().records.get(selectActiveWorkspaceId(getState())!) as WorkspaceRecord).defaultHome ?? defaultHomeWithAi() : defaultHomeWithAi(); setHome({ widgets: d.widgets, quickActions: d.quickActions }); }}><RotateCcw size={13} /> Reset layout</button>
      <button className="edit-bar-done" onClick={() => setUi({ homeEditing: false })}><Check size={14} /> Done</button>
      {menu.render(items, 'top-start')}
    </motion.div>,
    document.body,
  );
}
