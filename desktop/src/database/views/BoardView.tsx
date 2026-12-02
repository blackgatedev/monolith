// Kanban board: columns from groupBy (select/status/person/multiSelect/checkbox),
// pointer drag between/within columns with layout animation + drop indicator.
import { memo, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LayoutGroup, motion } from 'motion/react';
import type { ID, PageRecord, PropertyDef, PropertyValue, RowGroup } from '@monolith/shared';
import { getValue, isEmptyValue, NO_GROUP } from '@monolith/shared';
import { Popover, useMenu } from '@/ui/Popover';
import { OptionEditor } from '../editors';
import { ValueView } from '../cells';
import { Field } from '../Field';
import { latest, moveRow, rowsOf, updateProperty, updateView } from '../model';
import { useFreeDrag, type DragSession } from '../dnd';
import { visibleProps } from '../Toolbar';
import { EASE, Empty, Lucide, PropIcon, RowIcon, Tag, useDb } from '../primitives';
import { useAiOnPage } from '@/store/ai';
import { AiRowIndicator, ShimmerText } from '@/ui/AiPresence';
import { AiRowPresence } from '@/ui/AiHistory';

interface Props { groups: RowGroup[] | null; onNew: (init?: { group?: RowGroup; focus?: boolean }) => PageRecord | undefined }
interface Payload { rowId: ID; from: string }
interface Target { group: string; index: number }

export function BoardView({ groups, onNew }: Props) {
  const { db, schema, view, readOnly } = useDb();
  const groupProp = schema.properties.find((p) => p.id === view.groupBy);
  const cardProps = useMemo(() => visibleProps(view, schema.properties).filter((p) => p.id !== view.groupBy), [view, schema.properties]);
  const [target, setTarget] = useState<Target | null>(null);
  const [editingId, setEditingId] = useState<ID | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const ckey = `db.board.collapsed.${view.id}`;
  const [collapsed, setCollapsed] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem(ckey) ?? '[]')); } catch { return new Set(); } });
  const ekey = `db.board.showEmpty.${view.id}`;
  const [showEmpty, setShowEmptyState] = useState(() => { try { return localStorage.getItem(ekey) === '1'; } catch { return false; } });
  const setShowEmpty = (v: boolean) => { setShowEmptyState(v); try { localStorage.setItem(ekey, v ? '1' : '0'); } catch { /* */ } };
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const toggle = (k: string) => setCollapsed((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); try { localStorage.setItem(ckey, JSON.stringify([...n])); } catch { /* */ } return n; });

  const computeTarget = (s: DragSession<Payload>): Target | null => {
    const el = document.elementFromPoint(s.x, s.y) as HTMLElement | null;
    const col = el?.closest<HTMLElement>('[data-col-key]');
    if (!col) return null;
    const key = col.dataset.colKey!;
    const cards = [...col.querySelectorAll<HTMLElement>('[data-card]')].filter((c) => c.dataset.card !== s.payload.rowId);
    let index = cards.length;
    for (let i = 0; i < cards.length; i++) { const r = cards[i]!.getBoundingClientRect(); if (s.y < r.top + r.height / 2) { index = i; break; } }
    return { group: key, index };
  };

  const drag = useFreeDrag<Payload>({
    onMove: (s) => {
      const t = computeTarget(s);
      setTarget((p) => (p?.group === t?.group && p?.index === t?.index ? p : t));
      // edge auto-scroll
      const b = boardRef.current; if (b) { const r = b.getBoundingClientRect(); if (s.x > r.right - 60) b.scrollLeft += 14; else if (s.x < r.left + 60) b.scrollLeft -= 14; }
    },
    onDrop: (s) => {
      const t = computeTarget(s); setTarget(null);
      if (!t || !groups || !groupProp) return;
      const g = groups.find((x) => x.key === t.group); if (!g) return;
      const row = latest(s.payload.rowId); if (!row) return;
      const list = g.rows.filter((r) => r.id !== row.id);
      const patch: Partial<PageRecord> = {};
      if (t.group !== s.payload.from) {
        const v = nextGroupValue(groupProp, getValue(row, groupProp), s.payload.from, t.group);
        if (v === undefined) return;
        patch.props = { ...row.props, [groupProp.id]: v };
      }
      if (view.sorts.length) { if (patch.props) moveRow(row.id, null, null, patch); return; }
      // translate the column neighbours into base-order neighbours
      const prev = list[t.index - 1] ?? null, next = list[t.index] ?? null;
      const base = rowsOf(db.id).filter((r) => r.id !== row.id);
      const prevId = prev?.id ?? (next ? base[base.findIndex((r) => r.id === next.id) - 1]?.id ?? null : base[base.length - 1]?.id ?? null);
      const nextId = prev ? base[base.findIndex((r) => r.id === prev.id) + 1]?.id ?? null : next?.id ?? null;
      moveRow(row.id, prevId, nextId, patch);
    },
    onCancel: () => setTarget(null),
  });

  if (!groupProp || !groups) {
    return <Empty icon="SquareKanban" title="Choose how to group this board" hint="Pick a select, status or person property under Group." />;
  }
  const candidates = groups.filter((g) => g.key !== NO_GROUP || g.rows.length > 0 || groupProp.type === 'person');
  const anyRows = candidates.some((g) => g.rows.length > 0);
  // Empty groups tuck away behind "Hidden groups" so long status lists stay calm.
  const visible = showEmpty || !anyRows ? candidates : candidates.filter((g) => g.rows.length > 0);
  const hidden = candidates.filter((g) => !visible.includes(g));
  const dragging = drag.session?.payload.rowId;
  const draggedRow = dragging ? groups.flatMap((g) => g.rows).find((r) => r.id === dragging) : undefined;

  return (
    <LayoutGroup id={`board-${view.id}`}>
      <div className="db-board" ref={boardRef}>
        {visible.map((g) => collapsed.has(g.key) ? (
          <button key={g.key} className="db-col-collapsed" data-col-key={g.key} onClick={() => toggle(g.key)} title={`Expand ${g.label}`}>
            <Lucide name="ChevronsLeftRight" size={13} />
            <span className="db-col-vlabel"><Tag color={g.color} dot={!!g.option?.group}>{g.label}</Tag></span>
            <span className="db-count-plain">{g.rows.length}</span>
          </button>
        ) : (
          <Column key={g.key} group={g} groupProp={groupProp} cardProps={cardProps} readOnly={readOnly} dbId={db.id}
            target={target?.group === g.key ? target.index : null} dragging={dragging ?? null}
            onDragStart={(e, row, el) => drag.start(e, { rowId: row.id, from: g.key }, el)}
            onCollapse={() => toggle(g.key)} editingId={editingId} setEditingId={setEditingId}
            onAdd={() => { const r = onNew({ group: g }); if (r) setEditingId(r.id); }}
            onHide={() => updateView(db.id, view.id, {})} />
        ))}
        {(hidden.length > 0 || (showEmpty && anyRows)) && (
          <div className="db-hidden-groups">
            {hidden.length > 0 ? (
              <>
                <button className="db-hidden-head" onClick={() => setHiddenOpen((o) => !o)} aria-expanded={hiddenOpen}>
                  <Lucide name="EyeOff" size={13} /><span>Hidden groups</span><span className="db-count-plain">{hidden.length}</span>
                  <motion.span animate={{ rotate: hiddenOpen ? 180 : 0 }} transition={{ duration: 0.2, ease: EASE }} style={{ display: 'inline-flex', marginLeft: 'auto' }}><Lucide name="ChevronDown" size={13} /></motion.span>
                </button>
                {(hiddenOpen || !!dragging) && (
                  <motion.div className="db-hidden-list" initial={{ opacity: 0, transform: 'translateY(-4px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} transition={{ duration: 0.18, ease: EASE }}>
                    {hidden.map((g) => (
                      <div key={g.key} className={`db-hidden-item ${target?.group === g.key ? 'drop' : ''}`} data-col-key={g.key} title={dragging ? `Drop to move to ${g.label}` : undefined}>
                        <Tag color={g.color} dot={!!g.option?.group}>{g.label}</Tag><span className="db-count-plain">0</span>
                      </div>
                    ))}
                    <button className="db-optadd" onClick={() => setShowEmpty(true)}><Lucide name="Eye" size={13} /> Show all columns</button>
                  </motion.div>
                )}
              </>
            ) : <button className="db-optadd" onClick={() => setShowEmpty(false)}><Lucide name="EyeOff" size={13} /> Hide empty groups</button>}
          </div>
        )}
        {!readOnly && (groupProp.type === 'select' || groupProp.type === 'status' || groupProp.type === 'multiSelect') && <AddGroup prop={groupProp} dbId={db.id} />}
      </div>
      {drag.session && draggedRow && createPortal(
        <div className="db-card-ghost" style={{ width: drag.session.width, transform: `translate(${drag.session.x - drag.session.offsetX}px, ${drag.session.y - drag.session.offsetY}px) rotate(1.5deg)` }}>
          <CardBody row={draggedRow} cardProps={cardProps} />
        </div>, document.body)}
    </LayoutGroup>
  );
}

/** New group-property value when a card moves from one column to another (undefined = not allowed). */
function nextGroupValue(prop: PropertyDef, cur: PropertyValue, from: string, to: string): PropertyValue | undefined {
  switch (prop.type) {
    case 'select': case 'status': return to === NO_GROUP ? null : to;
    case 'person': return to === NO_GROUP ? [] : [to];
    case 'checkbox': return to === 'true';
    case 'multiSelect': {
      const arr = Array.isArray(cur) ? cur.filter((x) => x !== from) : [];
      return to === NO_GROUP ? [] : [...new Set([...arr, to])];
    }
    default: return undefined;
  }
}

const Column = memo(function Column({ group, groupProp, cardProps, readOnly, dbId, target, dragging, onDragStart, onCollapse, onAdd, editingId, setEditingId }: {
  group: RowGroup; groupProp: PropertyDef; cardProps: PropertyDef[]; readOnly: boolean; dbId: ID; target: number | null; dragging: ID | null;
  onDragStart: (e: React.PointerEvent, row: PageRecord, el: HTMLElement) => void; onCollapse: () => void; onAdd: () => void; onHide: () => void;
  editingId: ID | null; setEditingId: (id: ID | null) => void;
}) {
  const { openRow } = useDb();
  const menu = useMenu();
  const headRef = useRef<HTMLDivElement>(null);
  const [editOpt, setEditOpt] = useState(false);
  const visibleRows = group.rows;
  let ti = 0; // index among non-dragged cards, for indicator placement
  return (
    <div className={`db-col ${target !== null ? 'drop' : ''}`} data-col-key={group.key}>
      <div className="db-col-head" ref={headRef}>
        <Tag color={group.color} dot={!!group.option?.group}>{group.label}</Tag>
        <span className="db-count-plain">{group.rows.length}</span>
        <span className="db-col-spacer" />
        <button className="db-iconbtn" title="Collapse column" onClick={onCollapse}><Lucide name="ChevronsRightLeft" size={13} /></button>
        {!readOnly && group.option && <button className="db-iconbtn" title="Column options" onClick={(e) => menu.open(e.currentTarget)}><Lucide name="Ellipsis" size={14} /></button>}
        {!readOnly && <button className="db-iconbtn" title="Add card" onClick={onAdd}><Lucide name="Plus" size={14} /></button>}
      </div>
      <div className="db-col-body">
        {visibleRows.map((row) => {
          const isDragged = row.id === dragging;
          const showLine = !isDragged && target === ti;
          if (!isDragged) ti++;
          return (
            <div key={row.id} className="db-card-slot">
              {showLine && <motion.div className="db-drop-line" layoutId={`drop-${dbId}`} transition={{ duration: 0.14, ease: EASE }} />}
              <Card row={row} cardProps={cardProps} dbId={dbId} placeholder={isDragged} readOnly={readOnly}
                editing={editingId === row.id} onEditDone={() => setEditingId(null)}
                onOpen={() => openRow(row.id, 'peek')} onDragStart={readOnly ? undefined : onDragStart} />
            </div>
          );
        })}
        {target !== null && target >= ti && <motion.div className="db-drop-line" layoutId={`drop-${dbId}`} transition={{ duration: 0.14, ease: EASE }} />}
        {!readOnly && <button className="db-col-add" onClick={onAdd}><Lucide name="Plus" size={14} /> New</button>}
      </div>
      {group.option && menu.render([
        { id: 'rename', label: 'Edit option', icon: () => <Lucide name="PenLine" size={15} />, onSelect: () => setTimeout(() => setEditOpt(true), 0) },
        { id: 'collapse', label: 'Collapse', icon: () => <Lucide name="ChevronsRightLeft" size={15} />, onSelect: onCollapse },
        { id: 'delete', label: 'Delete option', danger: true, separatorBefore: true, icon: () => <Lucide name="Trash" size={15} />, onSelect: () => updateProperty(dbId, groupProp.id, { options: (groupProp.options ?? []).filter((o) => o.id !== group.key) }) },
      ])}
      {editOpt && group.option && (
        <Popover open anchor={headRef.current} onClose={() => setEditOpt(false)}>
          <OptionEditor dbId={dbId} prop={groupProp} opt={group.option} onDone={() => setEditOpt(false)} />
        </Popover>
      )}
    </div>
  );
});

const Card = memo(function Card({ row, cardProps, dbId, placeholder, readOnly, editing, onEditDone, onOpen, onDragStart }: {
  row: PageRecord; cardProps: PropertyDef[]; dbId: ID; placeholder: boolean; readOnly: boolean; editing: boolean; onEditDone: () => void;
  onOpen: () => void; onDragStart?: (e: React.PointerEvent, row: PageRecord, el: HTMLElement) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { people } = useDb();
  const ai = useAiOnPage(placeholder ? null : row.id);
  return (
    <motion.div
      ref={ref}
      layoutId={`card-${row.id}`}
      layout="position"
      transition={{ duration: 0.26, ease: EASE }}
      className={`db-card ${placeholder ? 'placeholder' : ''} ${ai ? 'ai-active' : ''}`}
      data-card={row.id}
      onPointerDown={(e) => { if (editing || (e.target as HTMLElement).closest('input,textarea,button,a')) return; onDragStart?.(e, row, ref.current!); }}
      onClick={() => !editing && onOpen()}
    >
      {editing
        ? <div className="db-card-title"><Field dbId={dbId} rowId={row.id} spaceId={row.spaceId} prop={{ id: 'title', name: 'Name', type: 'title' }} value={row.title} people={people} variant="card" editing onEditingChange={(v) => !v && onEditDone()} readOnly={readOnly} /></div>
        : <CardBody row={row} cardProps={cardProps} />}
      {ai && !editing && (
        <>
          <span className="ai-sweep-border" aria-hidden />
          <div className="ai-mini-status"><AiRowIndicator s={ai} /><ShimmerText text={ai.status || ai.task} /></div>
        </>
      )}
      {!ai && !editing && !placeholder && <span className="ai-card-hist"><AiRowPresence pageId={row.id} /></span>}
    </motion.div>
  );
});

function CardBody({ row, cardProps }: { row: PageRecord; cardProps: PropertyDef[] }) {
  return (
    <>
      <div className="db-card-title">{row.icon && <RowIcon row={row} size={15} />}<span className={row.title ? '' : 'db-empty-val'}>{row.title || 'Untitled'}</span></div>
      {cardProps.some((p) => !isEmptyValue(getValue(row, p))) && (
        <div className="db-card-props">
          {cardProps.map((p) => { const v = getValue(row, p); return isEmptyValue(v) ? null : <div key={p.id} className="db-card-prop" title={p.name}><ValueView prop={p} value={v} wrap /></div>; })}
        </div>
      )}
    </>
  );
}

function AddGroup({ prop, dbId }: { prop: PropertyDef; dbId: ID }) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const submit = () => {
    const n = name.trim(); setAdding(false); setName('');
    if (!n) return;
    const colors = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'] as const;
    updateProperty(dbId, prop.id, { options: [...(prop.options ?? []), { id: Math.random().toString(36).slice(2, 8), name: n, color: colors[(prop.options?.length ?? 0) % colors.length]!, ...(prop.type === 'status' ? { group: 'todo' as const } : {}) }] });
  };
  return adding
    ? <div className="db-col db-col-new"><input className="db-input" autoFocus placeholder="Group name" value={name} onChange={(e) => setName(e.target.value)} onBlur={submit} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') submit(); if (e.key === 'Escape') { setName(''); setAdding(false); } }} /></div>
    : <button className="db-col-addgroup" onClick={() => setAdding(true)}><Lucide name="Plus" size={14} /> Add group</button>;
}

