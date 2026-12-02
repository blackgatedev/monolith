// Property settings popover: name, icon, type (with conversion), role, options, formats, actions.
import { useMemo, useRef, useState } from 'react';
import type { ID, PropertyDef, PropertyRole, PropertyType, SelectOption } from '@monolith/shared';
import { newId, nextColor } from '@monolith/shared';
import { useStore } from '@/store';
import { Menu, Popover, type MenuItem } from '@/ui/Popover';
import { IconView } from '@/ui/IconView';
import {
  changePropertyType, deleteProperty, duplicateProperty, PROPERTY_TYPES, typeIconName, typeLabel, updateProperty, updateView,
} from './model';
import { IconGrid, OptionEditor, Switch } from './editors';
import { reorder, useReorder } from './dnd';
import { Lucide, PropIcon, Tag } from './primitives';

const ROLES: { role: PropertyRole; label: string; types: PropertyType[]; hint: string }[] = [
  { role: 'due', label: 'Due date', types: ['date'], hint: 'Shows in Today, Upcoming and Google Calendar' },
  { role: 'status', label: 'Status', types: ['status', 'select'], hint: 'Task progress' },
  { role: 'done', label: 'Done', types: ['checkbox', 'status'], hint: 'Marks a task complete' },
  { role: 'assignee', label: 'Assignee', types: ['person'], hint: 'Who owns the task' },
  { role: 'priority', label: 'Priority', types: ['select'], hint: 'Sorts urgent work first' },
  { role: 'labels', label: 'Labels', types: ['multiSelect'], hint: 'Tags for tasks' },
];

export function PropertyEditor({ dbId, prop, viewId, onClose }: { dbId: ID; prop: PropertyDef; viewId?: ID; onClose: () => void }) {
  const [name, setName] = useState(prop.name);
  const [sub, setSub] = useState<{ kind: 'type' | 'icon' | 'role' | 'relation' | 'option'; el: HTMLElement; opt?: SelectOption } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const spaceId = useStore((s) => s.records.get(dbId)?.spaceId);
  const records = useStore((s) => s.records);
  const dbList = useMemo(() => {
    const out: { id: ID; title: string; icon: PropertyDef['icon'] }[] = [];
    for (const r of records.values()) if (r.type === 'page' && r.kind === 'database' && !r.deleted && r.spaceId === spaceId) out.push({ id: r.id, title: r.title || 'Untitled', icon: r.icon ?? undefined });
    return out;
  }, [records, spaceId]);
  const isTitle = prop.type === 'title';
  const hasOptions = prop.type === 'select' || prop.type === 'multiSelect' || prop.type === 'status';

  const saveName = () => { const n = name.trim(); if (n && n !== prop.name) updateProperty(dbId, prop.id, { name: n }); };

  const typeItems: MenuItem[] = PROPERTY_TYPES.map((t) => ({
    id: t.type, label: t.label, icon: () => <Lucide name={t.icon} size={15} />, checked: t.type === prop.type,
    separatorBefore: t.type === 'createdTime', section: t.type === 'text' ? 'Basic' : t.type === 'createdTime' ? 'Automatic' : undefined,
    onSelect: () => changePropertyType(dbId, prop.id, t.type),
  }));
  const roleItems: MenuItem[] = [
    { id: 'none', label: 'No role', checked: !prop.role, onSelect: () => updateProperty(dbId, prop.id, { role: undefined }) },
    ...ROLES.filter((r) => r.types.includes(prop.type)).map((r) => ({ id: r.role, label: r.label, hint: r.hint, checked: prop.role === r.role, onSelect: () => updateProperty(dbId, prop.id, { role: r.role }) })),
  ];

  return (
    <div className="db-propedit" onKeyDown={(e) => e.stopPropagation()}>
      <div className="db-propedit-name">
        <button className="db-iconbtn" title="Change icon" onClick={(e) => setSub({ kind: 'icon', el: e.currentTarget })}><PropIcon prop={prop} size={15} /></button>
        <input className="db-input" autoFocus value={name} onChange={(e) => setName(e.target.value)} onBlur={saveName} onKeyDown={(e) => { if (e.key === 'Enter') { saveName(); onClose(); } }} />
      </div>

      {!isTitle && (
        <button className="db-menu-row" onClick={(e) => setSub({ kind: 'type', el: e.currentTarget })}>
          <span className="db-menu-row-label">Type</span>
          <span className="db-menu-row-value"><Lucide name={typeIconName(prop.type)} size={13} /> {typeLabel(prop.type)}</span>
          <Lucide name="ChevronRight" size={14} className="db-muted" />
        </button>
      )}
      {!isTitle && ROLES.some((r) => r.types.includes(prop.type)) && (
        <button className="db-menu-row" onClick={(e) => setSub({ kind: 'role', el: e.currentTarget })}>
          <span className="db-menu-row-label">Role</span>
          <span className="db-menu-row-value">{ROLES.find((r) => r.role === prop.role)?.label ?? 'None'}</span>
          <Lucide name="ChevronRight" size={14} className="db-muted" />
        </button>
      )}

      {prop.type === 'number' && (
        <div className="db-propedit-sec">
          <div className="db-picker-section">Format</div>
          <div className="db-seg">
            {(['number', 'percent', 'dollar', 'euro'] as const).map((f) => <button key={f} className={(prop.numberFormat ?? 'number') === f ? 'on' : ''} onClick={() => updateProperty(dbId, prop.id, { numberFormat: f })}>{f === 'number' ? '123' : f === 'percent' ? '%' : f === 'dollar' ? '$' : '€'}</button>)}
          </div>
        </div>
      )}
      {(prop.type === 'date' || prop.type === 'createdTime' || prop.type === 'updatedTime') && (
        <div className="db-propedit-sec">
          <div className="db-picker-section">Date format</div>
          <div className="db-seg">
            {(['relative', 'short', 'long', 'iso'] as const).map((f) => <button key={f} className={(prop.dateFormat ?? 'short') === f ? 'on' : ''} onClick={() => updateProperty(dbId, prop.id, { dateFormat: f })}>{f === 'relative' ? 'Relative' : f === 'short' ? 'Short' : f === 'long' ? 'Long' : 'ISO'}</button>)}
          </div>
          {prop.type === 'date' && <label className="db-switchrow"><span>Include time by default</span><Switch on={!!prop.includeTime} onChange={(v) => updateProperty(dbId, prop.id, { includeTime: v })} /></label>}
        </div>
      )}
      {prop.type === 'relation' && (
        <button className="db-menu-row" onClick={(e) => setSub({ kind: 'relation', el: e.currentTarget })}>
          <span className="db-menu-row-label">Related to</span>
          <span className="db-menu-row-value">{dbList.find((d) => d.id === prop.relationDatabaseId)?.title ?? 'Choose…'}</span>
          <Lucide name="ChevronRight" size={14} className="db-muted" />
        </button>
      )}

      {hasOptions && (
        <div className="db-propedit-sec">
          {prop.type === 'status'
            ? (['todo', 'inProgress', 'complete'] as const).map((g) => (
              <OptionSection key={g} dbId={dbId} prop={prop} group={g} label={GROUP_LABEL[g]} onEdit={(el, opt) => setSub({ kind: 'option', el, opt })} />
            ))
            : <OptionSection dbId={dbId} prop={prop} label="Options" onEdit={(el, opt) => setSub({ kind: 'option', el, opt })} />}
        </div>
      )}

      <div className="mono-menu-sep" />
      {viewId && (
        <>
          <button className="db-menu-btn" onClick={() => { updateView(dbId, viewId, { sorts: [{ propertyId: prop.id, dir: 'asc' }] }); onClose(); }}><Lucide name="ArrowUpNarrowWide" size={14} /> Sort ascending</button>
          <button className="db-menu-btn" onClick={() => { updateView(dbId, viewId, { sorts: [{ propertyId: prop.id, dir: 'desc' }] }); onClose(); }}><Lucide name="ArrowDownWideNarrow" size={14} /> Sort descending</button>
          {!isTitle && <button className="db-menu-btn" onClick={() => { updateView(dbId, viewId, (v) => ({ columns: (v.columns ?? []).some((c) => c.propertyId === prop.id) ? v.columns!.map((c) => (c.propertyId === prop.id ? { ...c, hidden: true } : c)) : [...(v.columns ?? []), { propertyId: prop.id, width: 160, hidden: true }] })); onClose(); }}><Lucide name="EyeOff" size={14} /> Hide in view</button>}
        </>
      )}
      {!isTitle && <button className="db-menu-btn" onClick={() => { duplicateProperty(dbId, prop.id); onClose(); }}><Lucide name="Copy" size={14} /> Duplicate property</button>}
      {!isTitle && (
        <button className="db-menu-btn danger" onClick={() => { if (!confirm) { setConfirm(true); return; } deleteProperty(dbId, prop.id); onClose(); }}>
          <Lucide name="Trash" size={14} /> {confirm ? 'Click again to delete' : 'Delete property'}
        </button>
      )}

      {sub?.kind === 'type' && <Popover open anchor={sub.el} placement="right-start" onClose={() => setSub(null)}><Menu items={typeItems} onClose={() => setSub(null)} /></Popover>}
      {sub?.kind === 'role' && <Popover open anchor={sub.el} placement="right-start" onClose={() => setSub(null)}><Menu items={roleItems} onClose={() => setSub(null)} /></Popover>}
      {sub?.kind === 'relation' && (
        <Popover open anchor={sub.el} placement="right-start" onClose={() => setSub(null)}>
          <Menu items={dbList.map((d) => ({ id: d.id, label: d.title, icon: d.icon ?? (() => <Lucide name="Table2" size={15} />), checked: prop.relationDatabaseId === d.id, onSelect: () => updateProperty(dbId, prop.id, { relationDatabaseId: d.id }) }))} onClose={() => setSub(null)} />
        </Popover>
      )}
      {sub?.kind === 'icon' && (
        <Popover open anchor={sub.el} placement="bottom-start" onClose={() => setSub(null)}>
          <IconGrid onPick={(n) => { updateProperty(dbId, prop.id, { icon: n === null ? undefined : n.startsWith('emoji:') ? { type: 'emoji', value: n.slice(6) } : { type: 'lucide', name: n } }); setSub(null); }} />
        </Popover>
      )}
      {sub?.kind === 'option' && sub.opt && (
        <Popover open anchor={sub.el} placement="right-start" onClose={() => setSub(null)}>
          <OptionEditor dbId={dbId} prop={prop} opt={sub.opt} onDone={() => setSub(null)} />
        </Popover>
      )}
    </div>
  );
}

const GROUP_LABEL = { todo: 'To-do', inProgress: 'In progress', complete: 'Complete' } as const;
type Group = keyof typeof GROUP_LABEL;

/** One reorderable option list (a status group, or all options of a select) with an inline "+ Add option". */
function OptionSection({ dbId, prop, group, label, onEdit }: { dbId: ID; prop: PropertyDef; group?: Group; label: string; onEdit: (el: HTMLElement, opt: SelectOption) => void }) {
  const all = prop.options ?? [];
  const mine = group ? all.filter((o) => (o.group ?? 'todo') === group) : all;
  const ref = useRef<HTMLDivElement>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const write = (list: SelectOption[]) => {
    if (!group) return updateProperty(dbId, prop.id, { options: list });
    // keep the canonical To-do → In progress → Complete order
    const by = (g: Group) => (g === group ? list : all.filter((o) => (o.group ?? 'todo') === g));
    updateProperty(dbId, prop.id, { options: [...by('todo'), ...by('inProgress'), ...by('complete')] });
  };
  const r = useReorder('y', (from, to) => write(reorder(mine, from, to)));
  const commit = () => {
    const n = draft.trim();
    if (n) write([...mine, { id: newId(6), name: n, color: nextColor(all.length), ...(group ? { group } : {}) }]);
    setDraft(''); setAdding(false);
  };
  return (
    <div className="db-optsec">
      <div className="db-picker-section">{label}{group && <span className="db-count-plain"> {mine.length}</span>}</div>
      <div className="db-optlist" ref={ref} data-reorder-root>
        {mine.map((o, i) => (
          <div key={o.id} data-reorder className="db-optlist-item" style={r.getStyle(i)}>
            <span className="db-grip" onPointerDown={(e) => r.start(e, i, ref.current)}><Lucide name="GripVertical" size={13} /></span>
            <button className="db-optlist-tag" onClick={(e) => onEdit(e.currentTarget, o)}>
              <Tag color={o.color} dot={!!group}>{o.name}</Tag>
              <Lucide name="ChevronRight" size={13} className="db-muted" />
            </button>
          </div>
        ))}
      </div>
      {adding
        ? <input className="db-input db-optadd-input" autoFocus placeholder={group ? `New ${label.toLowerCase()} option` : 'Option name'} value={draft}
          onChange={(e) => setDraft(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { commit(); setAdding(true); } if (e.key === 'Escape') { setDraft(''); setAdding(false); } }} />
        : <button className="db-optadd" onClick={() => setAdding(true)}><Lucide name="Plus" size={13} /> Add option</button>}
    </div>
  );
}

/** Menu of property types for "+ Add property". */
export function newPropertyItems(onPick: (t: PropertyType) => void): MenuItem[] {
  return PROPERTY_TYPES.map((t) => ({ id: t.type, label: t.label, icon: () => <Lucide name={t.icon} size={15} />, separatorBefore: t.type === 'createdTime', onSelect: () => onPick(t.type) }));
}

