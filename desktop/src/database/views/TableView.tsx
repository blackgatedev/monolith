// Table view: virtualized rows, sticky header + title column, resizable/reorderable
// columns, keyboard navigation, inline editors, grouping, selection + bulk actions, calc footer.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createStore, useStore as useZ, type StoreApi } from 'zustand';
import { AnimatePresence, motion } from 'motion/react';
import type { CalcFn, ID, PageRecord, PropertyDef, PropertyValue, RowGroup, ViewDef } from '@monolith/shared';
import { CALC_LABEL, calcsFor, computeCalc, getValue, isComputed, NO_GROUP } from '@monolith/shared';
import { Menu, Popover, useMenu, type MenuItem } from '@/ui/Popover';
import { Field, INLINE_TYPES } from '../Field';
import { addProperty, defaultWidth, deleteRows, duplicateRows, moveRow, setCell, setCells, updateView } from '../model';
import { reorder, useReorder } from '../dnd';
import { visibleProps } from '../Toolbar';
import { PropertyEditor, newPropertyItems } from '../PropertyEditor';
import { Checkbox, EASE, Lucide, PropIcon, RowIcon, Tag, useDb } from '../primitives';
import type { Person } from '../people';
import { useAiOnPage } from '@/store/ai';
import { AiRowPresence } from '@/ui/AiHistory';
import { keys } from '@/lib/platform';


const ROW_H = 34;
const GROUP_H = 44;
const GUTTER = 34;
const VIRTUAL_MIN = 60;

/** The element that scrolls this table vertically: the page (or peek / inline host), never the table itself. */
function scrollParent(el: HTMLElement | null): HTMLElement {
  for (let n = el?.parentElement; n; n = n.parentElement) {
    if (/(auto|scroll|overlay)/.test(getComputedStyle(n).overflowY)) return n;
  }
  return (document.scrollingElement as HTMLElement) ?? document.documentElement;
}

type ViewWithCalcs = ViewDef & { calcs?: Record<ID, CalcFn> };

interface FocusState { rowId: ID | null; colId: ID | null; editing: boolean; seed?: string }
interface SelState { sel: Set<ID> }

type Item =
  | { kind: 'row'; row: PageRecord; group?: string }
  | { kind: 'group'; group: RowGroup; collapsed: boolean }
  | { kind: 'add'; group?: RowGroup };

export interface TableViewProps {
  rows: PageRecord[];
  groups: RowGroup[] | null;
  onNew: (init?: { group?: RowGroup; focus?: boolean }) => PageRecord | undefined;
  inline?: boolean;
}

export function TableView({ rows, groups, onNew, inline }: TableViewProps) {
  const { db, schema, view, people, readOnly, openRow } = useDb();
  const v = view as ViewWithCalcs;
  const cols = useMemo(() => visibleProps(view, schema.properties), [view, schema.properties]);
  const widthOf = useCallback((p: PropertyDef) => view.columns?.find((c) => c.propertyId === p.id)?.width ?? defaultWidth(p.type), [view.columns]);
  const template = `${GUTTER}px ${cols.map((p) => `${widthOf(p)}px`).join(' ')} minmax(120px, 1fr)`;

  const focus = useMemo(() => createStore<FocusState>(() => ({ rowId: null, colId: null, editing: false })), []);
  const selection = useMemo(() => createStore<SelState>(() => ({ sel: new Set() })), []);
  const rootRef = useRef<HTMLDivElement>(null);
  // One vertical scroll surface: rows scroll with the page. The table only scrolls horizontally (scrollRef);
  // the sticky header lives outside it (headScrollRef) and mirrors its scrollLeft, so it can stick to the page.
  const scrollRef = useRef<HTMLDivElement>(null);
  const headScrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const syncHeader = useCallback(() => { const h = headScrollRef.current, b = scrollRef.current; if (h && b && h.scrollLeft !== b.scrollLeft) h.scrollLeft = b.scrollLeft; }, []);

  // collapsed groups (per view, per device)
  const ckey = `db.collapsed.${view.id}`;
  const [collapsed, setCollapsed] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem(ckey) ?? '[]')); } catch { return new Set(); } });
  const toggleGroup = (k: string) => setCollapsed((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); try { localStorage.setItem(ckey, JSON.stringify([...n])); } catch { /* */ } return n; });

  const items: Item[] = useMemo(() => {
    if (!groups) return [...rows.map((row) => ({ kind: 'row' as const, row })), ...(readOnly ? [] : [{ kind: 'add' as const }])];
    const out: Item[] = [];
    for (const g of groups) {
      if (g.key === NO_GROUP && g.rows.length === 0) continue;
      const c = collapsed.has(g.key);
      out.push({ kind: 'group', group: g, collapsed: c });
      if (!c) { for (const row of g.rows) out.push({ kind: 'row', row, group: g.key }); if (!readOnly) out.push({ kind: 'add', group: g }); }
    }
    return out;
  }, [rows, groups, collapsed, readOnly]);
  const flatRows = useMemo(() => items.filter((i): i is Extract<Item, { kind: 'row' }> => i.kind === 'row').map((i) => i.row), [items]);

  // ── virtualization ────────────────────────────────────────────────────────
  const offsets = useMemo(() => { const o = [0]; for (const it of items) o.push(o[o.length - 1]! + (it.kind === 'group' ? GROUP_H : ROW_H)); return o; }, [items]);
  const virtual = items.length > VIRTUAL_MIN;
  const [range, setRange] = useState<[number, number]>([0, Math.min(items.length, 60)]);
  useLayoutEffect(() => {
    if (!virtual) return;
    const el = scrollParent(rootRef.current);
    const calc = () => {
      const body = bodyRef.current; if (!body) return;
      // visible window in body coordinates (offsets[] start at the body's top edge)
      const top = el.getBoundingClientRect().top - body.getBoundingClientRect().top;
      const bottom = top + el.clientHeight;
      let s = 0; while (s < items.length && offsets[s + 1]! < top) s++;
      let e = s; while (e < items.length && offsets[e]! < bottom) e++;
      const ns = Math.max(0, s - 8), ne = Math.min(items.length, e + 8);
      setRange((r) => (r[0] === ns && r[1] === ne ? r : [ns, ne]));
    };
    calc();
    el.addEventListener('scroll', calc, { passive: true });
    const ro = new ResizeObserver(calc); ro.observe(el);
    return () => { el.removeEventListener('scroll', calc); ro.disconnect(); };
  }, [virtual, items, offsets]);
  const [start, end] = virtual ? range : [0, items.length];

  // ── row reorder (manual order only) ───────────────────────────────────────
  const canReorder = !readOnly && !virtual && !groups && view.sorts.length === 0;
  const rowDnD = useReorder('y', (from, to) => {
    const moved = flatRows[from]; if (!moved) return;
    const next = reorder(flatRows, from, to);
    const i = next.indexOf(moved);
    moveRow(moved.id, next[i - 1]?.id ?? null, next[i + 1]?.id ?? null);
  });

  // ── column reorder / resize ───────────────────────────────────────────────
  const commitColumns = (ordered: PropertyDef[], widths?: Record<ID, number>) => {
    updateView(db.id, view.id, (vv) => {
      const prev = vv.columns ?? [];
      const hidden = prev.filter((c) => c.hidden && !ordered.some((p) => p.id === c.propertyId));
      return { columns: [...ordered.map((p) => ({ propertyId: p.id, width: widths?.[p.id] ?? widthOf(p) })), ...hidden] };
    });
  };
  const colDnD = useReorder('x', (from, to) => {
    // index 0 is title (not draggable): reorder among the rest
    const rest = cols.slice(1);
    commitColumns([cols[0]!, ...reorder(rest, from, to)]);
  });
  const startResize = (e: React.PointerEvent, p: PropertyDef) => {
    e.preventDefault(); e.stopPropagation();
    const sx = e.clientX, w0 = widthOf(p);
    const root = rootRef.current!;
    const widths: Record<ID, number> = Object.fromEntries(cols.map((c) => [c.id, widthOf(c)]));
    const apply = () => root.style.setProperty('--db-cols', `${GUTTER}px ${cols.map((c) => `${widths[c.id]}px`).join(' ')} minmax(120px, 1fr)`);
    const move = (ev: PointerEvent) => { widths[p.id] = Math.max(p.type === 'checkbox' ? 60 : 90, Math.round(w0 + ev.clientX - sx)); apply(); };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      document.body.classList.remove('db-resizing');
      commitColumns(cols, widths);
    };
    document.body.classList.add('db-resizing');
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };

  // ── keyboard navigation ───────────────────────────────────────────────────
  const scrollToRow = useCallback((rowId: ID, colId: ID | null) => {
    const cell = scrollRef.current?.querySelector<HTMLElement>(`[data-row="${rowId}"]${colId ? ` [data-col="${colId}"]` : ''}`);
    if (cell) { cell.scrollIntoView({ block: 'nearest', inline: 'nearest' }); return; }
    const idx = items.findIndex((i) => i.kind === 'row' && i.row.id === rowId);
    const body = bodyRef.current;
    if (idx < 0 || !body) return;
    const sc = scrollParent(rootRef.current);
    sc.scrollTop += body.getBoundingClientRect().top - sc.getBoundingClientRect().top + offsets[idx]! - sc.clientHeight / 2;
  }, [items, offsets]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const s = focus.getState();
    if (s.editing) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !readOnly) {
      e.preventDefault(); selection.setState({ sel: new Set(flatRows.map((r) => r.id)) }); return;
    }
    if (!s.rowId || !s.colId) {
      if (e.key.startsWith('Arrow') && flatRows[0]) { e.preventDefault(); focus.setState({ rowId: flatRows[0].id, colId: cols[0]!.id }); }
      if (e.key === 'Escape') selection.setState({ sel: new Set() });
      return;
    }
    const ri = flatRows.findIndex((r) => r.id === s.rowId), ci = cols.findIndex((c) => c.id === s.colId);
    const move = (dr: number, dc: number) => {
      e.preventDefault();
      const nr = flatRows[Math.max(0, Math.min(flatRows.length - 1, ri + dr))], nc = cols[Math.max(0, Math.min(cols.length - 1, ci + dc))];
      if (nr && nc) { focus.setState({ rowId: nr.id, colId: nc.id }); scrollToRow(nr.id, nc.id); }
    };
    const prop = cols[ci]; const row = flatRows[ri];
    switch (e.key) {
      case 'ArrowUp': return move(-1, 0);
      case 'ArrowDown': return move(1, 0);
      case 'ArrowLeft': return move(0, -1);
      case 'ArrowRight': return move(0, 1);
      case 'Tab': return move(0, e.shiftKey ? -1 : 1);
      case 'Escape': focus.setState({ rowId: null, colId: null }); selection.setState({ sel: new Set() }); return;
      case 'Enter': case 'F2':
        e.preventDefault();
        if (!prop || !row || readOnly || isComputed(prop)) return;
        if (prop.type === 'checkbox') { setCell(row.id, prop.id, getValue(row, prop) !== true); return; }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { openRow(row.id, 'peek'); return; }
        focus.setState({ editing: true, seed: undefined });
        return;
      case ' ':
        if (prop?.type === 'title' && row) { e.preventDefault(); openRow(row.id, 'peek'); }
        else if (prop?.type === 'checkbox' && row && !readOnly) { e.preventDefault(); setCell(row.id, prop.id, getValue(row, prop) !== true); }
        return;
      case 'Backspace': case 'Delete':
        if (prop && row && !readOnly && !isComputed(prop)) { e.preventDefault(); setCell(row.id, prop.id, prop.type === 'title' ? '' : prop.type === 'checkbox' ? false : null); }
        return;
    }
    if (prop && row && !readOnly && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && INLINE_TYPES.has(prop.type)) {
      e.preventDefault(); focus.setState({ editing: true, seed: e.key });
    }
  };
  const refocus = useCallback(() => { requestAnimationFrame(() => { if (!rootRef.current?.contains(document.activeElement) || document.activeElement === document.body) rootRef.current?.focus({ preventScroll: true }); }); }, []);

  const addRow = (group?: RowGroup) => {
    const r = onNew({ group });
    if (r) { focus.setState({ rowId: r.id, colId: 'title', editing: true, seed: undefined }); requestAnimationFrame(() => scrollToRow(r.id, 'title')); }
  };

  // clear focus when clicking outside the table
  useEffect(() => {
    const h = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (rootRef.current?.contains(t) || t.closest?.('.mono-popover')) return;
      if (focus.getState().rowId && !focus.getState().editing) focus.setState({ rowId: null, colId: null });
    };
    window.addEventListener('pointerdown', h, true);
    return () => window.removeEventListener('pointerdown', h, true);
  }, [focus]);

  const totalW = GUTTER + cols.reduce((a, p) => a + widthOf(p), 0) + 120;
  const [headMenu, setHeadMenu] = useState<{ prop: PropertyDef; el: HTMLElement } | null>(null);
  const addPropMenu = useMenu();
  const allSel = useZ(selection, (s) => s.sel.size > 0 && s.sel.size === flatRows.length);
  const someSel = useZ(selection, (s) => s.sel.size > 0);

  return (
    <div className={`db-table-root ${inline ? 'inline' : ''}`} ref={rootRef} tabIndex={0} onKeyDown={onKeyDown} style={{ ['--db-cols' as string]: template }}>
      {/* header: sticky to the page's scroll surface, horizontally mirrored from the body */}
      <div className="db-thead-scroll" ref={headScrollRef}>
        <div className="db-table" style={{ minWidth: totalW }}>
          <div className="db-thead db-grid" ref={headRef} data-reorder-root>
            <div className="db-th db-gutter">
              {!readOnly && <span className={`db-gutter-check ${someSel ? 'show' : ''}`}><Checkbox checked={allSel} size={14} onChange={(on) => selection.setState({ sel: on ? new Set(flatRows.map((r) => r.id)) : new Set() })} /></span>}
            </div>
            {cols.map((p, i) => (
              <div key={p.id} className={`db-th ${p.type === 'title' ? 'db-sticky-title' : ''}`} data-reorder={p.type === 'title' ? undefined : ''} style={p.type === 'title' ? undefined : colDnD.getStyle(i - 1)}
                onPointerDown={p.type === 'title' || readOnly ? undefined : (e) => { if ((e.target as HTMLElement).closest('.db-resize')) return; colDnD.start(e, i - 1, headRef.current); }}
                onClick={(e) => !readOnly && setHeadMenu({ prop: p, el: e.currentTarget })}>
                <PropIcon prop={p} size={13} />
                <span className="db-th-name">{p.name}</span>
                {view.sorts.find((s) => s.propertyId === p.id) && <Lucide name={view.sorts.find((s) => s.propertyId === p.id)!.dir === 'asc' ? 'ArrowUp' : 'ArrowDown'} size={12} className="db-muted" />}
                {!readOnly && <span className="db-resize" onPointerDown={(e) => startResize(e, p)} onClick={(e) => e.stopPropagation()} />}
              </div>
            ))}
            <div className="db-th db-th-add">
              {!readOnly && <button className="db-iconbtn" title="Add property" onClick={(e) => addPropMenu.open(e.currentTarget)}><Lucide name="Plus" size={15} /></button>}
            </div>
          </div>
        </div>
      </div>
      <div className="db-table-scroll" ref={scrollRef} onScroll={syncHeader}>
        <div className="db-table" style={{ minWidth: totalW }}>
          {/* body */}
          <div className="db-tbody" ref={bodyRef} data-reorder-root style={virtual ? { paddingTop: offsets[start], paddingBottom: offsets[items.length]! - offsets[end]! } : undefined}>
            {items.slice(start, end).map((it, k) => {
              const idx = start + k;
              if (it.kind === 'group') return <GroupHeader key={`g-${it.group.key}`} group={it.group} collapsed={it.collapsed} onToggle={() => toggleGroup(it.group.key)} onAdd={readOnly ? undefined : () => addRow(it.group)} />;
              if (it.kind === 'add') return (
                <button key={`a-${it.group?.key ?? ''}`} className="db-addrow" onClick={() => addRow(it.group)}>
                  <Lucide name="Plus" size={14} /> New
                </button>
              );
              const ri = canReorder ? flatRows.indexOf(it.row) : -1;
              return (
                <TableRow key={it.row.id} row={it.row} cols={cols} dbId={db.id} people={people} focus={focus} selection={selection} readOnly={readOnly}
                  openRow={openRow} onEditDone={refocus} dragStyle={canReorder ? rowDnD.getStyle(ri) : undefined}
                  onDragStart={canReorder ? (e) => rowDnD.start(e, ri, bodyRef.current) : undefined} index={idx} />
              );
            })}
            {items.length === 0 && <div className="db-table-empty">No rows match this view.</div>}
          </div>

          {/* calculation footer */}
          <div className="db-tfoot db-grid">
            <div className="db-td db-gutter" />
            {cols.map((p) => <CalcCell key={p.id} prop={p} rows={rows} fn={v.calcs?.[p.id] ?? (p.type === 'title' ? 'count' : 'none')} onSet={(fn) => updateView(db.id, view.id, (vv) => ({ calcs: { ...(vv as ViewWithCalcs).calcs, [p.id]: fn } } as Partial<ViewDef>))} readOnly={readOnly} />)}
            <div className="db-td" />
          </div>
        </div>
      </div>

      <BulkBar selection={selection} />
      {headMenu && (
        <Popover open anchor={headMenu.el} onClose={() => { setHeadMenu(null); refocus(); }} width={290}>
          <PropertyEditor dbId={db.id} prop={schema.properties.find((p) => p.id === headMenu.prop.id) ?? headMenu.prop} viewId={view.id} onClose={() => setHeadMenu(null)} />
        </Popover>
      )}
      {addPropMenu.render(newPropertyItems((t) => addProperty(db.id, t, undefined, cols[cols.length - 1]?.id)), 'bottom-end')}
    </div>
  );
}

// ── Row ─────────────────────────────────────────────────────────────────────
interface RowProps {
  row: PageRecord; cols: PropertyDef[]; dbId: ID; people: Person[]; readOnly: boolean; index: number;
  focus: StoreApi<FocusState>; selection: StoreApi<SelState>;
  openRow: (id: ID, how?: 'peek' | 'page') => void; onEditDone: () => void;
  dragStyle?: React.CSSProperties; onDragStart?: (e: React.PointerEvent) => void;
}

const TableRow = memo(function TableRow(p: RowProps) {
  const { row } = p;
  const selected = useZ(p.selection, (s) => s.sel.has(row.id));
  const toggleSel = (on: boolean) => { const s = new Set(p.selection.getState().sel); on ? s.add(row.id) : s.delete(row.id); p.selection.setState({ sel: s }); };
  const ai = useAiOnPage(row.id);
  return (
    <div className={`db-tr db-grid ${selected ? 'selected' : ''} ${ai ? 'ai-active' : ''}`} data-row={row.id} data-reorder="" style={p.dragStyle}>
      {ai && <span key={ai.id} className="ai-row-sweep" aria-hidden />}
      <div className="db-td db-gutter">
        {p.onDragStart && <span className="db-grip" title="Drag to reorder" onPointerDown={p.onDragStart}><Lucide name="GripVertical" size={13} /></span>}
        {!p.readOnly && <span className={`db-gutter-check ${selected ? 'show' : ''}`}><Checkbox checked={selected} size={14} onChange={toggleSel} /></span>}
      </div>
      {p.cols.map((prop) => (
        <TableCell key={prop.id} row={row} prop={prop} value={getValue(row, prop)} dbId={p.dbId} people={p.people} focus={p.focus} readOnly={p.readOnly} openRow={p.openRow} onEditDone={p.onEditDone} />
      ))}
      <div className="db-td" />
    </div>
  );
});

const TableCell = memo(function TableCell({ row, prop, value, dbId, people, focus, readOnly, openRow, onEditDone }: {
  row: PageRecord; prop: PropertyDef; value: PropertyValue; dbId: ID; people: Person[]; focus: StoreApi<FocusState>; readOnly: boolean;
  openRow: (id: ID, how?: 'peek' | 'page') => void; onEditDone: () => void;
}) {
  const focused = useZ(focus, (s) => s.rowId === row.id && s.colId === prop.id);
  const editing = useZ(focus, (s) => s.rowId === row.id && s.colId === prop.id && s.editing);
  const seed = useZ(focus, (s) => (s.rowId === row.id && s.colId === prop.id ? s.seed : undefined));
  const isTitle = prop.type === 'title';
  const onEditingChange = useCallback((on: boolean) => {
    focus.setState({ rowId: row.id, colId: prop.id, editing: on, seed: undefined });
    if (!on) onEditDone();
  }, [focus, row.id, prop.id, onEditDone]);
  const onClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('a,.db-open,.db-check')) return;
    const s = focus.getState();
    const already = s.rowId === row.id && s.colId === prop.id;
    focus.setState({ rowId: row.id, colId: prop.id, editing: !readOnly && !isComputed(prop) && prop.type !== 'checkbox' && (already || !INLINE_TYPES.has(prop.type) || isTitle), seed: undefined });
  };
  return (
    <div className={`db-td ${isTitle ? 'db-sticky-title db-title-cell' : ''} ${focused ? 'focused' : ''} ${editing ? 'editing' : ''}`} data-col={prop.id} onClick={onClick}
      onDoubleClick={() => !readOnly && !isComputed(prop) && prop.type !== 'checkbox' && focus.setState({ editing: true })}>
      {isTitle && row.icon && <RowIcon row={row} size={15} />}
      <Field dbId={dbId} rowId={row.id} spaceId={row.spaceId} prop={prop} value={value} people={people} variant="table" editing={editing} onEditingChange={onEditingChange} seed={seed} readOnly={readOnly} placeholder={isTitle ? 'Untitled' : undefined} />
      {isTitle && !editing && <AiRowPresence pageId={row.id} />}
      {isTitle && !editing && (
        <button className="db-open" title={keys('Open in side peek (Ctrl+click: full page)')} onClick={(e) => { e.stopPropagation(); openRow(row.id, e.ctrlKey || e.metaKey ? 'page' : 'peek'); }}>
          <Lucide name="PanelRightOpen" size={13} /> Open
        </button>
      )}
    </div>
  );
});

function GroupHeader({ group, collapsed, onToggle, onAdd }: { group: RowGroup; collapsed: boolean; onToggle: () => void; onAdd?: () => void }) {
  return (
    <div className="db-group-head">
      <button className="db-iconbtn" onClick={onToggle} aria-label={collapsed ? 'Expand group' : 'Collapse group'}>
        <motion.span animate={{ rotate: collapsed ? -90 : 0 }} transition={{ duration: 0.2, ease: EASE }} style={{ display: 'inline-flex' }}><Lucide name="ChevronDown" size={14} /></motion.span>
      </button>
      <Tag color={group.color} dot={!!group.option?.group}>{group.label}</Tag>
      <span className="db-count-plain">{group.rows.length}</span>
      {onAdd && <button className="db-iconbtn db-group-add" title="Add row to group" onClick={onAdd}><Lucide name="Plus" size={14} /></button>}
    </div>
  );
}

function CalcCell({ prop, rows, fn, onSet, readOnly }: { prop: PropertyDef; rows: PageRecord[]; fn: CalcFn; onSet: (fn: CalcFn) => void; readOnly: boolean }) {
  const menu = useMenu();
  const val = useMemo(() => computeCalc(rows, prop, fn), [rows, prop, fn]);
  return (
    <div className={`db-td db-calc ${prop.type === 'title' ? 'db-sticky-title' : ''}`}>
      <button className={`db-calc-btn ${fn === 'none' ? 'empty' : ''}`} disabled={readOnly} onClick={(e) => menu.open(e.currentTarget)}>
        {fn === 'none' ? <>Calculate <Lucide name="ChevronDown" size={11} /></> : <><span className="db-calc-label">{CALC_LABEL[fn]}</span><span className="db-calc-val">{val}</span></>}
      </button>
      {menu.render(calcsFor(prop.type).map((c): MenuItem => ({ id: c, label: CALC_LABEL[c], checked: c === fn, onSelect: () => onSet(c) })), 'top-start')}
    </div>
  );
}

function BulkBar({ selection }: { selection: StoreApi<SelState> }) {
  const { schema } = useDb();
  const count = useZ(selection, (s) => s.sel.size);
  const [setMenu, setSetMenu] = useState<HTMLElement | null>(null);
  const ids = () => [...selection.getState().sel];
  const clear = () => selection.setState({ sel: new Set() });
  const editable = schema.properties.filter((p) => p.type === 'select' || p.type === 'status' || p.type === 'checkbox' || p.type === 'multiSelect');
  const items: MenuItem[] = editable.map((p) => ({
    id: p.id, label: p.name, icon: () => <PropIcon prop={p} size={15} />,
    submenu: p.type === 'checkbox'
      ? [{ id: 'on', label: 'Checked', onSelect: () => setCells(ids(), p.id, true) }, { id: 'off', label: 'Unchecked', onSelect: () => setCells(ids(), p.id, false) }]
      : [...(p.options ?? []).map((o) => ({ id: o.id, label: o.name, onSelect: () => setCells(ids(), p.id, p.type === 'multiSelect' ? [o.id] : o.id) })), { id: 'clear', label: 'Clear', separatorBefore: true, onSelect: () => setCells(ids(), p.id, null) }],
  }));
  return (
    <AnimatePresence>
      {count > 0 && (
        <motion.div className="db-bulkbar" initial={{ opacity: 0, transform: 'translate(-50%, 12px)' }} animate={{ opacity: 1, transform: 'translate(-50%, 0px)' }} exit={{ opacity: 0, transform: 'translate(-50%, 8px)', transition: { duration: 0.14 } }} transition={{ duration: 0.22, ease: EASE }}>
          <span className="db-bulk-count">{count} selected</span>
          <span className="db-bulk-sep" />
          {editable.length > 0 && <button className="db-bulk-btn" onClick={(e) => setSetMenu(e.currentTarget)}><Lucide name="PenLine" size={14} /> Edit</button>}
          <button className="db-bulk-btn" onClick={() => { duplicateRows(ids()); clear(); }}><Lucide name="Copy" size={14} /> Duplicate</button>
          <button className="db-bulk-btn danger" onClick={() => { deleteRows(ids()); clear(); }}><Lucide name="Trash" size={14} /> Delete</button>
          <button className="db-iconbtn" title="Clear selection (Esc)" onClick={clear}><Lucide name="X" size={14} /></button>
          {setMenu && <Popover open anchor={setMenu} placement="top-start" onClose={() => setSetMenu(null)}><Menu items={items} onClose={() => setSetMenu(null)} /></Popover>}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
