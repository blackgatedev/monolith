// Popover editors for complex property types.
import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  addMonths, eachDayOfInterval, endOfMonth, endOfWeek, format, isSameDay, isSameMonth, isToday, startOfMonth, startOfWeek,
} from 'date-fns';
import type { Color, DateValue, ID, PageRecord, PropertyDef, PropertyValue, SelectOption } from '@monolith/shared';
import { newId, nextColor, OPTION_COLORS } from '@monolith/shared';
import { useStore } from '@/store';
import { bridge } from '@/lib/bridge';
import { Popover } from '@/ui/Popover';
import { useAssetUrl } from '@/ui/IconView';
import { updateProperty } from './model';
import { Avatar, EASE, Lucide, RowIcon, Tag } from './primitives';
import type { Person } from './people';

const GROUP_LABEL = { todo: 'To-do', inProgress: 'In progress', complete: 'Complete' } as const;

// ── Option picker (select / multiSelect / status) ───────────────────────────
export function OptionPicker({ dbId, prop, value, onChange, onClose }: {
  dbId: ID; prop: PropertyDef; value: PropertyValue; onChange: (v: PropertyValue) => void; onClose: () => void;
}) {
  const multi = prop.type === 'multiSelect';
  const selected = multi ? (Array.isArray(value) ? value : []) : typeof value === 'string' && value ? [value] : [];
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const [editing, setEditing] = useState<{ opt: SelectOption; el: HTMLElement } | null>(null);
  const options = prop.options ?? [];
  const filtered = options.filter((o) => o.name.toLowerCase().includes(q.trim().toLowerCase()));
  const exact = options.some((o) => o.name.toLowerCase() === q.trim().toLowerCase());
  const canCreate = q.trim() !== '' && !exact;
  const items: ({ kind: 'opt'; opt: SelectOption } | { kind: 'create' })[] = [...filtered.map((opt) => ({ kind: 'opt' as const, opt })), ...(canCreate ? [{ kind: 'create' as const }] : [])];

  const pick = (id: ID) => {
    if (multi) onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
    else { onChange(selected[0] === id ? null : id); onClose(); }
    setQ('');
  };
  const create = () => {
    const opt: SelectOption = { id: newId(6), name: q.trim(), color: nextColor(options.length), ...(prop.type === 'status' ? { group: 'todo' as const } : {}) };
    updateProperty(dbId, prop.id, { options: [...options, opt] });
    if (multi) onChange([...selected, opt.id]); else { onChange(opt.id); onClose(); }
    setQ('');
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(items.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); const it = items[active]; if (!it) return; it.kind === 'create' ? create() : pick(it.opt.id); }
    else if (e.key === 'Backspace' && !q && selected.length && multi) onChange(selected.slice(0, -1));
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
  };
  useEffect(() => setActive(0), [q]);

  const renderOpt = (opt: SelectOption) => {
    const i = items.findIndex((it) => it.kind === 'opt' && it.opt.id === opt.id);
    return (
      <div key={opt.id} className={`db-opt ${i === active ? 'active' : ''}`} onPointerEnter={() => setActive(i)} onClick={() => pick(opt.id)}>
        <Tag color={opt.color} dot={prop.type === 'status'}>{opt.name}</Tag>
        <span className="db-opt-spacer" />
        {selected.includes(opt.id) && <Lucide name="Check" size={14} />}
        <button className="db-opt-more" title="Edit option" onClick={(e) => { e.stopPropagation(); setEditing({ opt, el: e.currentTarget }); }}><Lucide name="Ellipsis" size={14} /></button>
      </div>
    );
  };

  return (
    <div className="db-picker" onKeyDown={onKey}>
      <div className="db-picker-head">
        {multi && selected.map((id) => { const o = options.find((x) => x.id === id); return o ? <Tag key={id} color={o.color} onRemove={() => onChange(selected.filter((x) => x !== id))}>{o.name}</Tag> : null; })}
        <input autoFocus className="db-picker-input" placeholder={options.length ? 'Search or create…' : 'Type to create an option'} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="db-picker-list">
        {prop.type === 'status'
          ? (['todo', 'inProgress', 'complete'] as const).map((g) => {
            const os = filtered.filter((o) => (o.group ?? 'todo') === g);
            return os.length ? <div key={g}><div className="db-picker-section">{GROUP_LABEL[g]}</div>{os.map(renderOpt)}</div> : null;
          })
          : <>{options.length > 0 && <div className="db-picker-section">{multi ? 'Select one or more' : 'Select an option'}</div>}{filtered.map(renderOpt)}</>}
        {canCreate && (
          <div className={`db-opt ${active === items.length - 1 ? 'active' : ''}`} onPointerEnter={() => setActive(items.length - 1)} onClick={create}>
            <span className="db-opt-create">Create</span><Tag color={nextColor(options.length)}>{q.trim()}</Tag>
          </div>
        )}
        {!filtered.length && !canCreate && <div className="db-picker-none">No options yet</div>}
      </div>
      {editing && (
        <Popover open anchor={editing.el} placement="right-start" onClose={() => setEditing(null)}>
          <OptionEditor dbId={dbId} prop={prop} opt={editing.opt} onDone={() => setEditing(null)} />
        </Popover>
      )}
    </div>
  );
}

export function OptionEditor({ dbId, prop, opt, onDone }: { dbId: ID; prop: PropertyDef; opt: SelectOption; onDone: () => void }) {
  const [name, setName] = useState(opt.name);
  const live = prop.options?.find((o) => o.id === opt.id) ?? opt;
  const patch = (p: Partial<SelectOption>) => updateProperty(dbId, prop.id, { options: (prop.options ?? []).map((o) => (o.id === opt.id ? { ...o, ...p } : o)) });
  return (
    <div className="db-optedit">
      <input className="db-input" autoFocus value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== opt.name && patch({ name: name.trim() })}
        onKeyDown={(e) => { if (e.key === 'Enter') { if (name.trim()) patch({ name: name.trim() }); onDone(); } }} />
      {prop.type === 'status' && (
        <>
          <div className="db-picker-section">Group</div>
          <div className="db-seg">
            {(['todo', 'inProgress', 'complete'] as const).map((g) => <button key={g} className={live.group === g ? 'on' : ''} onClick={() => patch({ group: g })}>{GROUP_LABEL[g]}</button>)}
          </div>
        </>
      )}
      <div className="db-picker-section">Color</div>
      <div className="db-colors">
        {OPTION_COLORS.map((c) => (
          <button key={c} className={`db-color ${live.color === c ? 'on' : ''}`} title={c} onClick={() => patch({ color: c as Color })}>
            <span style={{ background: `var(--tag-${c}-bg)`, borderColor: `var(--tag-${c}-fg)` }} />
          </button>
        ))}
      </div>
      <button className="db-menu-btn danger" onClick={() => { updateProperty(dbId, prop.id, { options: (prop.options ?? []).filter((o) => o.id !== opt.id) }); onDone(); }}>
        <Lucide name="Trash" size={14} /> Delete option
      </button>
    </div>
  );
}

// ── Date picker ─────────────────────────────────────────────────────────────
export function DatePicker({ value, onChange, includeTimeDefault }: { value: DateValue | null; onChange: (v: DateValue | null) => void; includeTimeDefault?: boolean }) {
  const [month, setMonth] = useState(() => startOfMonth(value?.start ?? Date.now()));
  const [dir, setDir] = useState(0);
  const [range, setRange] = useState(!!value?.end);
  const [time, setTime] = useState(value ? !value.allDay : !!includeTimeDefault);
  const [picking, setPicking] = useState<'start' | 'end'>('start');
  const days = useMemo(() => eachDayOfInterval({ start: startOfWeek(month, { weekStartsOn: 1 }), end: endOfWeek(endOfMonth(month), { weekStartsOn: 1 }) }), [month]);

  const keepTime = (day: Date, from: number | undefined) => {
    const d = new Date(day);
    if (time && from) { const f = new Date(from); d.setHours(f.getHours(), f.getMinutes(), 0, 0); } else if (time) d.setHours(9, 0, 0, 0);
    return d.getTime();
  };
  const clickDay = (day: Date) => {
    if (!range || picking === 'start') {
      const start = keepTime(day, value?.start);
      const end = range && value?.end && value.end >= start ? value.end : range ? null : undefined;
      onChange({ start, end: end ?? null, allDay: !time });
      if (range) setPicking('end');
    } else {
      let end = keepTime(day, value?.end ?? value?.start);
      let start = value?.start ?? end;
      if (end < start) [start, end] = [end, start];
      onChange({ start, end, allDay: !time });
      setPicking('start');
    }
  };
  const nav = (n: number) => { setDir(n); setMonth((m) => addMonths(m, n)); };
  const setClock = (which: 'start' | 'end', hhmm: string) => {
    if (!value) return;
    const [h, m] = hhmm.split(':').map(Number);
    const d = new Date(which === 'start' ? value.start : value.end ?? value.start);
    d.setHours(h ?? 0, m ?? 0, 0, 0);
    onChange({ ...value, [which]: d.getTime() });
  };
  const inRange = (d: Date) => !!value?.end && d.getTime() >= new Date(value.start).setHours(0, 0, 0, 0) && d.getTime() <= value.end;

  return (
    <div className="db-datepicker">
      <div className="db-dp-fields">
        <button className={`db-dp-field ${picking === 'start' ? 'on' : ''}`} onClick={() => setPicking('start')}>
          {value ? format(value.start, time ? 'MMM d, yyyy  HH:mm' : 'MMM d, yyyy') : <span className="db-empty-val">Start date</span>}
        </button>
        {range && (
          <button className={`db-dp-field ${picking === 'end' ? 'on' : ''}`} onClick={() => setPicking('end')}>
            {value?.end ? format(value.end, time ? 'MMM d, yyyy  HH:mm' : 'MMM d, yyyy') : <span className="db-empty-val">End date</span>}
          </button>
        )}
      </div>
      <div className="db-dp-head">
        <span className="db-dp-month">{format(month, 'MMMM yyyy')}</span>
        <button className="db-dp-today" onClick={() => { setDir(0); setMonth(startOfMonth(Date.now())); }}>Today</button>
        <button className="db-iconbtn" onClick={() => nav(-1)} aria-label="Previous month"><Lucide name="ChevronLeft" size={15} /></button>
        <button className="db-iconbtn" onClick={() => nav(1)} aria-label="Next month"><Lucide name="ChevronRight" size={15} /></button>
      </div>
      <div className="db-dp-grid db-dp-dow">{['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => <span key={d}>{d}</span>)}</div>
      <div className="db-dp-clip">
        <AnimatePresence mode="popLayout" initial={false} custom={dir}>
          <motion.div
            key={month.getTime()}
            className="db-dp-grid"
            custom={dir}
            initial={{ opacity: 0, transform: `translateX(${dir * 16}px)` }}
            animate={{ opacity: 1, transform: 'translateX(0px)' }}
            exit={{ opacity: 0, transform: `translateX(${dir * -16}px)` }}
            transition={{ duration: 0.2, ease: EASE }}
          >
            {days.map((d) => {
              const sel = value && (isSameDay(d, value.start) || (value.end && isSameDay(d, value.end)));
              return (
                <button key={d.getTime()} onClick={() => clickDay(d)}
                  className={`db-dp-day ${isSameMonth(d, month) ? '' : 'out'} ${isToday(d) ? 'today' : ''} ${sel ? 'sel' : ''} ${inRange(d) && !sel ? 'range' : ''}`}>
                  {d.getDate()}
                </button>
              );
            })}
          </motion.div>
        </AnimatePresence>
      </div>
      <div className="db-dp-opts">
        <label className="db-switchrow"><span>End date</span><Switch on={range} onChange={(v) => { setRange(v); if (!v && value) onChange({ ...value, end: null }); setPicking(v ? 'end' : 'start'); }} /></label>
        <label className="db-switchrow"><span>Include time</span><Switch on={time} onChange={(v) => { setTime(v); if (value) onChange({ ...value, allDay: !v }); }} /></label>
        {time && value && (
          <div className="db-dp-times">
            <input type="time" className="db-input" value={format(value.start, 'HH:mm')} onChange={(e) => setClock('start', e.target.value)} />
            {range && value.end && <><Lucide name="ArrowRight" size={12} /><input type="time" className="db-input" value={format(value.end, 'HH:mm')} onChange={(e) => setClock('end', e.target.value)} /></>}
          </div>
        )}
        <button className="db-menu-btn" onClick={() => onChange(null)}><Lucide name="Eraser" size={14} /> Clear</button>
      </div>
    </div>
  );
}

export function Switch({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} className={`db-switch ${on ? 'on' : ''}`} onClick={(e) => { e.preventDefault(); onChange(!on); }}>
      <span />
    </button>
  );
}

// ── Person picker ───────────────────────────────────────────────────────────
export function PersonPicker({ people, value, onChange }: { people: Person[]; value: PropertyValue; onChange: (v: PropertyValue) => void }) {
  const sel = Array.isArray(value) ? value : [];
  const [q, setQ] = useState('');
  const list = people.filter((p) => p.name.toLowerCase().includes(q.toLowerCase()) || p.username?.includes(q.toLowerCase()));
  return (
    <div className="db-picker">
      <div className="db-picker-head"><input autoFocus className="db-picker-input" placeholder="Search people…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="db-picker-list">
        <div className="db-picker-section">Members</div>
        {list.map((p) => (
          <div key={p.id} className="db-opt" onClick={() => onChange(sel.includes(p.id) ? sel.filter((x) => x !== p.id) : [...sel, p.id])}>
            <Avatar person={p} size={20} /><span className="db-opt-name">{p.name}</span>
            {p.username && <span className="db-opt-meta">@{p.username}</span>}
            <span className="db-opt-spacer" />{sel.includes(p.id) && <Lucide name="Check" size={14} />}
          </div>
        ))}
        {people.length <= 1 && <div className="db-picker-none">Share this space to assign teammates.</div>}
      </div>
    </div>
  );
}

// ── Relation picker ─────────────────────────────────────────────────────────
export function RelationPicker({ targetDbId, value, onChange }: { targetDbId: ID | undefined; value: PropertyValue; onChange: (v: PropertyValue) => void }) {
  const sel = Array.isArray(value) ? value : [];
  const [q, setQ] = useState('');
  const records = useStore((s) => s.records);
  const rows = useMemo(() => {
    const out: PageRecord[] = [];
    for (const r of records.values()) if (r.type === 'page' && !r.deleted && r.parentId === targetDbId) out.push(r);
    return out.sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));
  }, [records, targetDbId]);
  if (!targetDbId) return <div className="db-picker"><div className="db-picker-none">Choose a related database in the property settings first.</div></div>;
  const list = rows.filter((r) => (r.title || 'Untitled').toLowerCase().includes(q.toLowerCase())).slice(0, 200);
  return (
    <div className="db-picker">
      <div className="db-picker-head"><input autoFocus className="db-picker-input" placeholder="Link a page…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="db-picker-list">
        {list.map((r) => (
          <div key={r.id} className="db-opt" onClick={() => onChange(sel.includes(r.id) ? sel.filter((x) => x !== r.id) : [...sel, r.id])}>
            <RowIcon row={r} /><span className="db-opt-name">{r.title || 'Untitled'}</span><span className="db-opt-spacer" />
            {sel.includes(r.id) && <Lucide name="Check" size={14} />}
          </div>
        ))}
        {!list.length && <div className="db-picker-none">No pages</div>}
      </div>
    </div>
  );
}

// ── Files ───────────────────────────────────────────────────────────────────
export function FilesEditor({ spaceId, value, onChange }: { spaceId: string; value: PropertyValue; onChange: (v: PropertyValue) => void }) {
  const ids = Array.isArray(value) ? value : [];
  const [busy, setBusy] = useState(false);
  const upload = async () => {
    const files = await bridge.win.pickFile({ accept: ['*/*'], multiple: true });
    if (!files.length) return;
    setBusy(true);
    try {
      const recs = await Promise.all(files.map((f) => bridge.assets.put({ spaceId, name: f.name, mime: f.mime, bytes: f.bytes })));
      onChange([...ids, ...recs.map((r) => r.id)]);
    } finally { setBusy(false); }
  };
  return (
    <div className="db-picker db-files-ed">
      <div className="db-picker-list">
        {ids.map((id) => <FileRow key={id} id={id} onRemove={() => onChange(ids.filter((x) => x !== id))} />)}
        {!ids.length && <div className="db-picker-none">No files yet</div>}
      </div>
      <button className="db-menu-btn" onClick={upload} disabled={busy}><Lucide name={busy ? 'LoaderCircle' : 'Upload'} size={14} className={busy ? 'db-spin' : ''} /> {busy ? 'Uploading…' : 'Upload files'}</button>
    </div>
  );
}

function FileRow({ id, onRemove }: { id: ID; onRemove: () => void }) {
  const rec = useStore((s) => s.records.get(id));
  const url = useAssetUrl(id);
  const name = rec?.type === 'asset' ? rec.name : 'File';
  const img = rec?.type === 'asset' && rec.mime.startsWith('image/');
  return (
    <div className="db-opt" onClick={() => bridge.win.openExternal(url)}>
      {img ? <img src={url} className="db-filethumb" alt="" /> : <Lucide name="FileText" size={15} />}
      <span className="db-opt-name">{name}</span><span className="db-opt-spacer" />
      <button className="db-opt-more" title="Remove" onClick={(e) => { e.stopPropagation(); onRemove(); }}><Lucide name="X" size={13} /></button>
    </div>
  );
}

/** Mini icon picker (emoji or lucide). Used by property and option editors. */
export const QUICK_ICONS = ['Type', 'TextAlignStart', 'Hash', 'Calendar', 'CalendarClock', 'Clock', 'Flag', 'Star', 'Tags', 'Tag', 'UserRound', 'Users', 'CircleDashed', 'CircleCheckBig',
  'Link', 'AtSign', 'Phone', 'Paperclip', 'MapPin', 'Bug', 'Siren', 'Flame', 'Zap', 'Gauge', 'DollarSign', 'Percent', 'Heart', 'Bookmark', 'Folder', 'Layers', 'Briefcase',
  'GraduationCap', 'Plane', 'ListMusic', 'Camera', 'Code', 'Globe', 'Lightbulb', 'Target', 'Trophy', 'Rocket', 'Sparkles'];

export function IconGrid({ onPick }: { onPick: (name: string | null) => void }) {
  const [emoji, setEmoji] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="db-icongrid-wrap">
      <div className="db-icongrid">
        {QUICK_ICONS.map((n) => <button key={n} className="db-iconbtn" title={n} onClick={() => onPick(n)}><Lucide name={n} size={15} /></button>)}
      </div>
      <div className="db-icongrid-foot">
        <input ref={ref} className="db-input" placeholder="Emoji" value={emoji} maxLength={4} onChange={(e) => setEmoji(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && emoji.trim()) onPick(`emoji:${emoji.trim()}`); }} />
        <button className="db-menu-btn" onClick={() => onPick(null)}>Reset</button>
      </div>
    </div>
  );
}
