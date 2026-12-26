// View toolbar: filter, sort, group, properties, search, New (split, row templates).
import { memo, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { FilterRule, ID, PropertyDef, SortRule, ViewDef } from '@monolith/shared';
import {
  FILTER_OP_LABEL, filterOpsFor, getOption, groupableTypes, opNeedsValue, RELATIVE_DATE_TOKENS,
} from '@monolith/shared';
import { Popover, useMenu, type MenuItem } from '@/ui/Popover';
import { IconView } from '@/ui/IconView';
import { addProperty, updateView } from './model';
import { reorder, useReorder } from './dnd';
import { Avatar, EASE, Lucide, PropIcon, Tag, useDb } from './primitives';
import { Switch } from './editors';
import { newPropertyItems } from './PropertyEditor';
import { keys } from '@/lib/platform';

export interface ToolbarProps { search: string; onSearch: (s: string) => void; onNew: (templateId?: ID) => void }

export const Toolbar = memo(function Toolbar({ search, onSearch, onNew }: ToolbarProps) {
  const { db, schema, view, readOnly } = useDb();
  const [open, setOpen] = useState<{ kind: 'filter' | 'sort' | 'props' | 'group'; el: HTMLElement } | null>(null);
  const [searchOpen, setSearchOpen] = useState(!!search);
  const searchRef = useRef<HTMLInputElement>(null);
  const newMenu = useMenu();
  const templates = schema.rowTemplates ?? [];
  const canGroup = view.type === 'board' || view.type === 'table' || view.type === 'list';
  const groupProp = schema.properties.find((p) => p.id === view.groupBy);
  useEffect(() => { if (searchOpen) searchRef.current?.focus(); }, [searchOpen]);

  const toggle = (kind: NonNullable<typeof open>['kind']) => (e: React.MouseEvent<HTMLButtonElement>) =>
    setOpen((o) => (o?.kind === kind ? null : { kind, el: e.currentTarget }));

  return (
    <div className="db-toolbar">
      <ToolBtn icon="ListFilter" label="Filter" active={view.filters.length > 0} count={view.filters.length} onClick={toggle('filter')} />
      <ToolBtn icon="ArrowUpDown" label="Sort" active={view.sorts.length > 0} count={view.sorts.length} onClick={toggle('sort')} />
      {canGroup && <ToolBtn icon="Group" label={groupProp ? `Group: ${groupProp.name}` : 'Group'} active={!!groupProp} onClick={toggle('group')} />}
      <ToolBtn icon="SlidersHorizontal" label="Properties" onClick={toggle('props')} />
      <div className={`db-search ${searchOpen ? 'open' : ''}`}>
        <button className="db-iconbtn" title={keys('Search (Ctrl+F)')} onClick={() => setSearchOpen((s) => !s || !!search)}><Lucide name="Search" size={15} /></button>
        <input ref={searchRef} className="db-search-input" placeholder="Search…" value={search} tabIndex={searchOpen ? 0 : -1}
          onChange={(e) => onSearch(e.target.value)} onBlur={() => !search && setSearchOpen(false)}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') { onSearch(''); setSearchOpen(false); } }} />
      </div>
      {!readOnly && (
        <div className="db-newbtn">
          <button className="db-newbtn-main" onClick={() => onNew()}><Lucide name="Plus" size={14} strokeWidth={2} />New</button>
          <button className="db-newbtn-more" aria-label="New from template" onClick={(e) => newMenu.open(e.currentTarget)}><Lucide name="ChevronDown" size={13} strokeWidth={2} /></button>
        </div>
      )}
      {newMenu.render([
        { id: 'blank', label: 'Empty row', icon: () => <Lucide name="File" size={15} />, onSelect: () => onNew() },
        ...templates.map((t, i): MenuItem => ({ id: t.id, label: t.name, icon: t.icon ?? (() => <Lucide name="FileText" size={15} />), section: i === 0 ? 'Templates' : undefined, separatorBefore: i === 0, onSelect: () => onNew(t.id) })),
        { id: 'ics-import', label: 'Import calendar URL…', icon: () => <Lucide name="CalendarPlus" size={15} />, separatorBefore: true, onSelect: () => { void import('@/integrations/ics').then((m) => m.openIcsImport({ databaseId: db.id, spaceId: db.spaceId })); } },
      ], 'bottom-end')}

      <Popover open={open?.kind === 'filter'} anchor={open?.el ?? null} onClose={() => setOpen(null)} placement="bottom-end" width={460}>
        <FilterBuilder dbId={db.id} view={view} properties={schema.properties} />
      </Popover>
      <Popover open={open?.kind === 'sort'} anchor={open?.el ?? null} onClose={() => setOpen(null)} placement="bottom-end" width={340}>
        <SortBuilder dbId={db.id} view={view} properties={schema.properties} />
      </Popover>
      <Popover open={open?.kind === 'group'} anchor={open?.el ?? null} onClose={() => setOpen(null)} placement="bottom-end" width={240}>
        <GroupPicker dbId={db.id} view={view} properties={schema.properties} onClose={() => setOpen(null)} />
      </Popover>
      <Popover open={open?.kind === 'props'} anchor={open?.el ?? null} onClose={() => setOpen(null)} placement="bottom-end" width={280}>
        <PropertyVisibility dbId={db.id} view={view} properties={schema.properties} />
      </Popover>
    </div>
  );
});

function ToolBtn({ icon, label, active, count, onClick }: { icon: string; label: string; active?: boolean; count?: number; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <button className={`db-toolbtn ${active ? 'active' : ''}`} onClick={onClick} title={label}>
      <Lucide name={icon} size={14} />
      <span className="db-toolbtn-label">{label}</span>
      <AnimatePresence initial={false}>
        {!!count && <motion.span className="db-count" initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }} transition={{ duration: 0.16, ease: EASE }}>{count}</motion.span>}
      </AnimatePresence>
    </button>
  );
}

/** Chips row shown under the toolbar when filters/sorts are active. */
export function FilterChips() {
  const { db, schema, view, people } = useDb();
  const [open, setOpen] = useState<{ kind: 'filter' | 'sort'; el: HTMLElement } | null>(null);
  if (!view.filters.length && !view.sorts.length) return null;
  const desc = (f: FilterRule) => {
    const p = schema.properties.find((x) => x.id === f.propertyId);
    if (!p) return null;
    let val = '';
    if (opNeedsValue(f.op)) {
      const vals = Array.isArray(f.value) ? f.value : [f.value];
      val = vals.map((v) => {
        if (v === undefined || v === null || v === '') return '…';
        if (typeof v === 'string' && v.startsWith('group:')) return v.slice(6).replace('inProgress', 'in progress');
        if (p.options) return getOption(p, v)?.name ?? '…';
        if (v === 'me') return 'Me';
        if (p.type === 'person') return people.find((x) => x.id === v)?.name ?? '…';
        const tok = RELATIVE_DATE_TOKENS.find((t) => t.id === v);
        if (tok) return tok.label.toLowerCase();
        if (typeof v === 'number' && (p.type === 'date' || p.type === 'createdTime' || p.type === 'updatedTime')) return new Date(v).toLocaleDateString();
        return String(v);
      }).join(', ');
    }
    return { p, text: `${FILTER_OP_LABEL[f.op]}${val ? ` ${val}` : ''}` };
  };
  return (
    <motion.div className="db-chips" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2, ease: EASE }}>
      {view.sorts.length > 0 && (
        <button className="db-chip" onClick={(e) => setOpen({ kind: 'sort', el: e.currentTarget })}>
          <Lucide name="ArrowUpDown" size={12} />
          {view.sorts.length === 1 ? `${schema.properties.find((p) => p.id === view.sorts[0]!.propertyId)?.name ?? ''} ${view.sorts[0]!.dir === 'asc' ? '↑' : '↓'}` : `${view.sorts.length} sorts`}
          <Lucide name="ChevronDown" size={11} />
        </button>
      )}
      {view.sorts.length > 0 && view.filters.length > 0 && <span className="db-chips-sep" />}
      {view.filters.map((f, i) => {
        const d = desc(f); if (!d) return null;
        return (
          <button key={i} className="db-chip active" onClick={(e) => setOpen({ kind: 'filter', el: e.currentTarget })}>
            <PropIcon prop={d.p} size={12} /><b>{d.p.name}</b> <span>{d.text}</span><Lucide name="ChevronDown" size={11} />
          </button>
        );
      })}
      {view.filters.length > 1 && <span className="db-chips-mode">{view.filterMode === 'and' ? 'All match' : 'Any match'}</span>}
      <Popover open={open?.kind === 'filter'} anchor={open?.el ?? null} onClose={() => setOpen(null)} width={460}>
        <FilterBuilder dbId={db.id} view={view} properties={schema.properties} />
      </Popover>
      <Popover open={open?.kind === 'sort'} anchor={open?.el ?? null} onClose={() => setOpen(null)} width={340}>
        <SortBuilder dbId={db.id} view={view} properties={schema.properties} />
      </Popover>
    </motion.div>
  );
}

// ── Filter builder ──────────────────────────────────────────────────────────
function FilterBuilder({ dbId, view, properties }: { dbId: ID; view: ViewDef; properties: PropertyDef[] }) {
  const set = (filters: FilterRule[], filterMode = view.filterMode) => updateView(dbId, view.id, { filters, filterMode });
  const add = () => { const p = properties[0]!; set([...view.filters, { propertyId: p.id, op: filterOpsFor(p.type)[0]! }]); };
  return (
    <div className="db-builder">
      {view.filters.length === 0 && <div className="db-builder-empty"><Lucide name="ListFilter" size={16} /> No filters. Narrow this view to what matters.</div>}
      {view.filters.map((f, i) => {
        const p = properties.find((x) => x.id === f.propertyId);
        return (
          <div className="db-builder-row" key={i}>
            <span className="db-builder-conj">
              {i === 0 ? 'Where' : i === 1
                ? <select className="db-select" value={view.filterMode} onChange={(e) => set(view.filters, e.target.value as 'and' | 'or')}><option value="and">And</option><option value="or">Or</option></select>
                : view.filterMode === 'and' ? 'And' : 'Or'}
            </span>
            <select className="db-select" value={f.propertyId} onChange={(e) => {
              const np = properties.find((x) => x.id === e.target.value)!;
              set(view.filters.map((x, j) => (j === i ? { propertyId: np.id, op: filterOpsFor(np.type)[0]! } : x)));
            }}>
              {properties.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
            {p && (
              <select className="db-select" value={f.op} onChange={(e) => set(view.filters.map((x, j) => (j === i ? { ...x, op: e.target.value as FilterRule['op'] } : x)))}>
                {filterOpsFor(p.type).map((op) => <option key={op} value={op}>{FILTER_OP_LABEL[op]}</option>)}
              </select>
            )}
            {p && opNeedsValue(f.op) ? <FilterValue prop={p} rule={f} onChange={(value) => set(view.filters.map((x, j) => (j === i ? { ...x, value } : x)))} /> : <span className="db-builder-fill" />}
            <button className="db-iconbtn" title="Remove filter" onClick={() => set(view.filters.filter((_, j) => j !== i))}><Lucide name="X" size={14} /></button>
          </div>
        );
      })}
      <div className="db-builder-foot">
        <button className="db-menu-btn" onClick={add}><Lucide name="Plus" size={14} /> Add filter</button>
        {view.filters.length > 0 && <button className="db-menu-btn danger" onClick={() => set([])}><Lucide name="Trash" size={14} /> Clear</button>}
      </div>
    </div>
  );
}

function FilterValue({ prop, rule, onChange }: { prop: PropertyDef; rule: FilterRule; onChange: (v: unknown) => void }) {
  const { people } = useDb();
  const v = rule.value;
  switch (prop.type) {
    case 'select': case 'status': case 'multiSelect': {
      const opts = prop.options ?? [];
      return (
        <select className="db-select grow" value={typeof v === 'string' ? v : ''} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">Select…</option>
          {prop.type === 'status' && <optgroup label="Groups"><option value="group:todo">To-do</option><option value="group:inProgress">In progress</option><option value="group:complete">Complete</option></optgroup>}
          <optgroup label="Options">{opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</optgroup>
        </select>
      );
    }
    case 'person': case 'createdBy': case 'updatedBy':
      return (
        <select className="db-select grow" value={typeof v === 'string' ? v : ''} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">Select…</option><option value="me">Me</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      );
    case 'date': case 'createdTime': case 'updatedTime': {
      const isTok = typeof v === 'string' && RELATIVE_DATE_TOKENS.some((t) => t.id === v);
      return (
        <span className="db-builder-date grow">
          <select className="db-select" value={isTok ? (v as string) : typeof v === 'number' ? 'exact' : ''} onChange={(e) => onChange(e.target.value === 'exact' ? new Date().setHours(0, 0, 0, 0) : e.target.value || undefined)}>
            <option value="">Select…</option>
            {RELATIVE_DATE_TOKENS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            <option value="exact">Exact date</option>
          </select>
          {typeof v === 'number' && <input type="date" className="db-input" value={toDateInput(v)} onChange={(e) => e.target.value && onChange(new Date(`${e.target.value}T00:00`).getTime())} />}
        </span>
      );
    }
    case 'number':
      return <input className="db-input grow" type="number" value={typeof v === 'number' || typeof v === 'string' ? String(v) : ''} onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} placeholder="Value" />;
    case 'relation':
      return <input className="db-input grow" disabled placeholder="Use search for relations" />;
    default:
      return <input className="db-input grow" value={typeof v === 'string' ? v : ''} onChange={(e) => onChange(e.target.value)} placeholder="Value" onKeyDown={(e) => e.stopPropagation()} />;
  }
}

function toDateInput(t: number) { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }

// ── Sort builder ────────────────────────────────────────────────────────────
function SortBuilder({ dbId, view, properties }: { dbId: ID; view: ViewDef; properties: PropertyDef[] }) {
  const set = (sorts: SortRule[]) => updateView(dbId, view.id, { sorts });
  const ref = useRef<HTMLDivElement>(null);
  const r = useReorder('y', (from, to) => set(reorder(view.sorts, from, to)));
  const unused = properties.filter((p) => !view.sorts.some((s) => s.propertyId === p.id));
  return (
    <div className="db-builder">
      {view.sorts.length === 0 && <div className="db-builder-empty"><Lucide name="ArrowUpDown" size={16} /> Rows follow manual order. Add a sort to order them by a property.</div>}
      <div ref={ref} data-reorder-root>
        {view.sorts.map((s, i) => (
          <div className="db-builder-row" key={s.propertyId} data-reorder style={r.getStyle(i)}>
            <span className="db-grip" onPointerDown={(e) => r.start(e, i, ref.current)}><Lucide name="GripVertical" size={13} /></span>
            <select className="db-select grow" value={s.propertyId} onChange={(e) => set(view.sorts.map((x, j) => (j === i ? { ...x, propertyId: e.target.value } : x)))}>
              {properties.filter((p) => p.id === s.propertyId || !view.sorts.some((x) => x.propertyId === p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select className="db-select" value={s.dir} onChange={(e) => set(view.sorts.map((x, j) => (j === i ? { ...x, dir: e.target.value as 'asc' | 'desc' } : x)))}>
              <option value="asc">Ascending</option><option value="desc">Descending</option>
            </select>
            <button className="db-iconbtn" title="Remove sort" onClick={() => set(view.sorts.filter((_, j) => j !== i))}><Lucide name="X" size={14} /></button>
          </div>
        ))}
      </div>
      <div className="db-builder-foot">
        {unused.length > 0 && <button className="db-menu-btn" onClick={() => set([...view.sorts, { propertyId: unused[0]!.id, dir: 'asc' }])}><Lucide name="Plus" size={14} /> Add sort</button>}
        {view.sorts.length > 0 && <button className="db-menu-btn danger" onClick={() => set([])}><Lucide name="Trash" size={14} /> Clear</button>}
      </div>
    </div>
  );
}

// ── Group by ────────────────────────────────────────────────────────────────
function GroupPicker({ dbId, view, properties, onClose }: { dbId: ID; view: ViewDef; properties: PropertyDef[]; onClose: () => void }) {
  const cands = properties.filter((p) => groupableTypes.includes(p.type));
  return (
    <div className="mono-menu">
      <div className="mono-menu-section">Group by</div>
      {view.type !== 'board' && (
        <button className={`mono-menu-item ${!view.groupBy ? 'active' : ''}`} onClick={() => { updateView(dbId, view.id, { groupBy: null }); onClose(); }}>
          <span className="mono-menu-icon"><Lucide name="Ban" size={15} /></span><span className="mono-menu-label">None</span>{!view.groupBy && <Lucide name="Check" size={14} />}
        </button>
      )}
      {cands.map((p) => (
        <button key={p.id} className="mono-menu-item" onClick={() => { updateView(dbId, view.id, { groupBy: p.id }); onClose(); }}>
          <span className="mono-menu-icon"><PropIcon prop={p} size={15} /></span><span className="mono-menu-label">{p.name}</span>{view.groupBy === p.id && <Lucide name="Check" size={14} />}
        </button>
      ))}
      {!cands.length && <div className="db-picker-none">Add a select, status or person property to group by.</div>}
    </div>
  );
}

// ── Property visibility ─────────────────────────────────────────────────────
export function visibleProps(view: ViewDef, properties: PropertyDef[]): PropertyDef[] {
  if (view.type === 'table') {
    const cols = view.columns ?? [];
    const ordered = [...cols.map((c) => properties.find((p) => p.id === c.propertyId)).filter((p): p is PropertyDef => !!p), ...properties.filter((p) => !cols.some((c) => c.propertyId === p.id))];
    const title = ordered.find((p) => p.type === 'title');
    return [...(title ? [title] : []), ...ordered.filter((p) => p.type !== 'title' && !cols.find((c) => c.propertyId === p.id)?.hidden)];
  }
  const ids = view.cardProperties ?? [];
  return ids.map((id) => properties.find((p) => p.id === id)).filter((p): p is PropertyDef => !!p && p.type !== 'title');
}

function PropertyVisibility({ dbId, view, properties }: { dbId: ID; view: ViewDef; properties: PropertyDef[] }) {
  const [q, setQ] = useState('');
  const addMenu = useMenu();
  const isTable = view.type === 'table';
  const shown = new Set(visibleProps(view, properties).map((p) => p.id));
  const toggle = (p: PropertyDef) => {
    if (isTable) {
      updateView(dbId, view.id, (v) => {
        const cols = v.columns ?? [];
        return { columns: cols.some((c) => c.propertyId === p.id) ? cols.map((c) => (c.propertyId === p.id ? { ...c, hidden: shown.has(p.id) } : c)) : [...cols, { propertyId: p.id, width: 160, hidden: shown.has(p.id) }] };
      });
    } else {
      updateView(dbId, view.id, (v) => ({ cardProperties: shown.has(p.id) ? (v.cardProperties ?? []).filter((x) => x !== p.id) : [...(v.cardProperties ?? []), p.id] }));
    }
  };
  const list = properties.filter((p) => p.type !== 'title' && p.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="db-builder">
      <input className="db-input" placeholder="Search properties…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} autoFocus />
      <div className="db-picker-section db-row-between">
        {isTable ? 'Shown in table' : 'Shown on cards'}
        <button className="db-linkbtn" onClick={() => list.forEach((p) => shown.has(p.id) && toggle(p))}>Hide all</button>
      </div>
      {list.map((p) => (
        <label key={p.id} className="db-switchrow">
          <span className="db-switchrow-l"><PropIcon prop={p} />{p.name}</span>
          <Switch on={shown.has(p.id)} onChange={() => toggle(p)} />
        </label>
      ))}
      {view.type === 'gallery' && (
        <>
          <div className="db-picker-section">Card preview</div>
          <div className="db-seg">
            {(['banner', 'content', 'none'] as const).map((c) => <button key={c} className={(view.cover ?? 'banner') === c ? 'on' : ''} onClick={() => updateView(dbId, view.id, { cover: c })}>{c === 'banner' ? 'Cover' : c === 'content' ? 'Content' : 'None'}</button>)}
          </div>
        </>
      )}
      <button className="db-menu-btn" onClick={(e) => addMenu.open(e.currentTarget)}><Lucide name="Plus" size={14} /> New property</button>
      {addMenu.render(newPropertyItems((t) => { const p = addProperty(dbId, t); if (!isTable) updateView(dbId, view.id, (v) => ({ cardProperties: [...(v.cardProperties ?? []), p.id] })); }), 'right-start')}
    </div>
  );
}

