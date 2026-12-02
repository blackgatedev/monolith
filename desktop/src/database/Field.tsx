// One editable property value. Display via ValueView; editing inline (text-ish)
// or in a popover (select/date/person/relation/files). Writes via setCell.
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { DateValue, ID, PropertyDef, PropertyValue } from '@monolith/shared';
import { isComputed, isDateValue } from '@monolith/shared';
import { Popover } from '@/ui/Popover';
import { ValueView } from './cells';
import { DatePicker, FilesEditor, OptionPicker, PersonPicker, RelationPicker } from './editors';
import { setCell } from './model';
import type { Person } from './people';

export const INLINE_TYPES = new Set(['title', 'text', 'number', 'url', 'email', 'phone']);
export const isEditable = (p: PropertyDef) => !isComputed(p);

export interface FieldProps {
  dbId: ID;
  rowId: ID;
  spaceId: string;
  prop: PropertyDef;
  value: PropertyValue;
  people: Person[];
  variant: 'table' | 'panel' | 'card';
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  /** first keystroke that started editing (table type-to-edit) */
  seed?: string;
  placeholder?: string;
  readOnly?: boolean;
}

export const Field = memo(function Field(p: FieldProps) {
  const { prop, value, variant } = p;
  const [localEditing, setLocalEditing] = useState(false);
  const editing = p.editing ?? localEditing;
  const setEditing = useCallback((v: boolean) => { if (p.onEditingChange) p.onEditingChange(v); else setLocalEditing(v); }, [p.onEditingChange]);
  const ref = useRef<HTMLDivElement>(null);
  const commit = useCallback((v: PropertyValue) => setCell(p.rowId, prop.id, v), [p.rowId, prop.id]);
  const ro = p.readOnly || !isEditable(prop);

  if (prop.type === 'checkbox') {
    return <div className={`db-field ${variant}`} ref={ref}><ValueView prop={prop} value={value} onToggle={ro ? undefined : (v) => commit(v)} /></div>;
  }

  const inline = INLINE_TYPES.has(prop.type);
  return (
    <div
      ref={ref}
      className={`db-field ${variant} ${editing ? 'editing' : ''} ${ro ? 'ro' : ''}`}
      onClick={variant !== 'table' && !ro && !editing ? (e) => { e.stopPropagation(); setEditing(true); } : undefined}
    >
      {editing && inline && !ro
        ? <InlineInput prop={prop} value={value} seed={p.seed} variant={variant} onCommit={(v) => { if (v !== value) commit(v); }} onDone={() => setEditing(false)} />
        : <ValueView prop={prop} value={value} wrap={variant !== 'table'} placeholder={p.placeholder} />}
      {editing && !inline && !ro && (
        <Popover open anchor={ref.current} onClose={() => setEditing(false)} placement="bottom-start" width={prop.type === 'date' ? 268 : 280}>
          {(prop.type === 'select' || prop.type === 'multiSelect' || prop.type === 'status') && (
            <OptionPicker dbId={p.dbId} prop={prop} value={value} onChange={commit} onClose={() => setEditing(false)} />
          )}
          {prop.type === 'date' && <DatePicker value={isDateValue(value) ? (value as DateValue) : null} onChange={commit} includeTimeDefault={prop.includeTime} />}
          {prop.type === 'person' && <PersonPicker people={p.people} value={value} onChange={commit} />}
          {prop.type === 'relation' && <RelationPicker targetDbId={prop.relationDatabaseId} value={value} onChange={commit} />}
          {prop.type === 'files' && <FilesEditor spaceId={p.spaceId} value={value} onChange={commit} />}
        </Popover>
      )}
    </div>
  );
});

function InlineInput({ prop, value, seed, variant, onCommit, onDone }: {
  prop: PropertyDef; value: PropertyValue; seed?: string; variant: FieldProps['variant']; onCommit: (v: PropertyValue) => void; onDone: () => void;
}) {
  const initial = seed ?? (value === null || value === undefined ? '' : String(value));
  const [text, setText] = useState(initial);
  const ref = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const done = useRef(false);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    el.focus();
    const n = el.value.length; el.setSelectionRange(n, n);
  }, []);
  const parse = (s: string): PropertyValue => {
    if (prop.type === 'number') { const n = parseFloat(s.replace(/[^0-9.eE+-]/g, '')); return s.trim() === '' || !Number.isFinite(n) ? null : n; }
    if (prop.type === 'title') return s;
    return s.trim() === '' ? null : s;
  };
  const finish = (save: boolean) => {
    if (done.current) return; done.current = true;
    if (save) onCommit(parse(text));
    onDone();
  };
  const onKey = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !(prop.type === 'text' && e.shiftKey)) { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    else if (e.key === 'Tab') { finish(true); }
  };
  const common = {
    className: `db-inline-input ${variant}`, value: text, spellCheck: prop.type === 'text' || prop.type === 'title',
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setText(e.target.value),
    onBlur: () => finish(true), onKeyDown: onKey,
    onClick: (e: React.MouseEvent) => e.stopPropagation(),
    placeholder: prop.type === 'title' ? 'Untitled' : '',
  };
  if (prop.type === 'text' && variant !== 'table') return <textarea ref={ref as React.RefObject<HTMLTextAreaElement>} rows={Math.min(8, Math.max(1, text.split('\n').length))} {...common} />;
  return <input ref={ref as React.RefObject<HTMLInputElement>} inputMode={prop.type === 'number' ? 'decimal' : undefined} type={prop.type === 'email' ? 'email' : 'text'} {...common} />;
}
