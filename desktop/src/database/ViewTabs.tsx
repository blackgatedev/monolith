import { memo, useState } from 'react';
import { motion } from 'motion/react';
import type { ViewDef, ViewType } from '@monolith/shared';
import { useMenu, type MenuItem } from '@/ui/Popover';
import { addView, deleteView, duplicateView, setActiveView, updateView } from './model';
import { EASE, Lucide, useDb } from './primitives';

export const VIEW_ICON: Record<ViewType, string> = { table: 'Table2', board: 'SquareKanban', calendar: 'CalendarDays', list: 'List', gallery: 'LayoutGrid', timeline: 'ChartGantt' };
export const VIEW_LABEL: Record<ViewType, string> = { table: 'Table', board: 'Board', calendar: 'Calendar', list: 'List', gallery: 'Gallery', timeline: 'Timeline' };
const ADDABLE: ViewType[] = ['table', 'board', 'calendar', 'list', 'gallery'];

export const ViewTabs = memo(function ViewTabs() {
  const { db, schema, readOnly } = useDb();
  const [renaming, setRenaming] = useState<string | null>(null);
  const addMenu = useMenu();
  const viewMenu = useMenu();
  const [menuView, setMenuView] = useState<ViewDef | null>(null);

  const viewItems = (v: ViewDef): MenuItem[] => [
    { id: 'rename', label: 'Rename', icon: () => <Lucide name="PenLine" size={15} />, onSelect: () => setRenaming(v.id) },
    { id: 'layout', label: 'Layout', icon: () => <Lucide name={VIEW_ICON[v.type]} size={15} />, submenu: ADDABLE.map((t) => ({
      id: t, label: VIEW_LABEL[t], icon: () => <Lucide name={VIEW_ICON[t]} size={15} />, checked: v.type === t,
      onSelect: () => {
        const patch: Partial<ViewDef> = { type: t };
        if (t === 'board' && !v.groupBy) patch.groupBy = (schema.properties.find((p) => p.role === 'status') ?? schema.properties.find((p) => p.type === 'status' || p.type === 'select'))?.id ?? null;
        if (t === 'calendar' && !v.dateProperty) patch.dateProperty = (schema.properties.find((p) => p.role === 'due') ?? schema.properties.find((p) => p.type === 'date'))?.id ?? null;
        updateView(db.id, v.id, patch);
      },
    })) },
    { id: 'dup', label: 'Duplicate view', icon: () => <Lucide name="Copy" size={15} />, onSelect: () => duplicateView(db.id, v.id) },
    { id: 'del', label: 'Delete view', icon: () => <Lucide name="Trash" size={15} />, danger: true, disabled: schema.views.length <= 1, separatorBefore: true, onSelect: () => deleteView(db.id, v.id) },
  ];

  return (
    <div className="db-tabs" role="tablist">
      {schema.views.map((v) => {
        const active = v.id === schema.activeViewId;
        return (
          <div key={v.id} className={`db-tab ${active ? 'active' : ''}`} role="tab" aria-selected={active}
            onClick={() => !active && setActiveView(db.id, v.id)}
            onDoubleClick={() => !readOnly && setRenaming(v.id)}
            onContextMenu={(e) => { if (readOnly) return; e.preventDefault(); setMenuView(v); viewMenu.open(new DOMRect(e.clientX, e.clientY, 0, 0)); }}
          >
            <Lucide name={VIEW_ICON[v.type]} size={14} />
            {renaming === v.id
              ? <RenameInput initial={v.name} onDone={(name) => { if (name && name !== v.name) updateView(db.id, v.id, { name }); setRenaming(null); }} />
              : <span className="db-tab-name">{v.name}</span>}
            {active && !readOnly && renaming !== v.id && (
              <button className="db-tab-more" aria-label="View options" onClick={(e) => { e.stopPropagation(); setMenuView(v); viewMenu.open(e.currentTarget); }}>
                <Lucide name="ChevronDown" size={12} />
              </button>
            )}
            {active && <motion.span layoutId={`db-tab-ul-${db.id}`} className="db-tab-ul" transition={{ duration: 0.26, ease: EASE }} />}
          </div>
        );
      })}
      {!readOnly && (
        <button className="db-iconbtn db-tab-add" title="Add view" onClick={(e) => addMenu.open(e.currentTarget)}><Lucide name="Plus" size={15} /></button>
      )}
      {addMenu.render(ADDABLE.map((t) => ({ id: t, label: VIEW_LABEL[t], icon: () => <Lucide name={VIEW_ICON[t]} size={15} />, onSelect: () => addView(db.id, t) })))}
      {menuView && viewMenu.render(viewItems(menuView))}
    </div>
  );
});

function RenameInput({ initial, onDone }: { initial: string; onDone: (v: string) => void }) {
  const [v, setV] = useState(initial);
  return (
    <input className="db-tab-input" autoFocus value={v} size={Math.max(4, v.length)} onChange={(e) => setV(e.target.value)}
      onFocus={(e) => e.currentTarget.select()} onBlur={() => onDone(v.trim())} onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') onDone(v.trim()); if (e.key === 'Escape') onDone(initial); }} />
  );
}
