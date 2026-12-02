// Property panel shown above a row's body (full page and peek).
import { memo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { PageRecord, PropertyDef } from '@monolith/shared';
import { getValue, isEmptyValue } from '@monolith/shared';
import { usePage } from '@/store';
import { Popover, useMenu } from '@/ui/Popover';
import { Field } from './Field';
import { addProperty } from './model';
import { usePeople, type Person } from './people';
import { PropertyEditor, newPropertyItems } from './PropertyEditor';
import { EASE, Lucide, PropIcon } from './primitives';
import './db.css';

export function RowProperties({ page, readOnly = false }: { page: PageRecord; readOnly?: boolean }) {
  const db = usePage(page.parentId);
  const people = usePeople(page.spaceId);
  const key = `db.hideEmpty.${page.parentId}`;
  const [hideEmpty, setHideEmptyState] = useState(() => { try { return localStorage.getItem(key) === '1'; } catch { return false; } });
  const setHideEmpty = (v: boolean) => { setHideEmptyState(v); try { localStorage.setItem(key, v ? '1' : '0'); } catch { /* */ } };
  const addMenu = useMenu();
  if (!db?.database) return null;
  const props = db.database.properties.filter((p) => p.type !== 'title');
  const empty = props.filter((p) => isEmptyValue(getValue(page, p)) && p.type !== 'checkbox');
  const shown = hideEmpty ? props.filter((p) => !empty.includes(p)) : props;

  return (
    <div className="db-rowprops">
      <AnimatePresence initial={false}>
        {shown.map((p) => (
          <motion.div key={p.id} layout="position" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.12 } }} transition={{ duration: 0.2, ease: EASE }}>
            <PropRow dbId={db.id} page={page} prop={p} people={people} readOnly={readOnly} />
          </motion.div>
        ))}
      </AnimatePresence>
      <div className="db-rowprops-foot">
        {!readOnly && <button className="db-rowprops-btn" onClick={(e) => addMenu.open(e.currentTarget)}><Lucide name="Plus" size={14} /> Add property</button>}
        {empty.length > 0 && (
          <button className="db-rowprops-btn" onClick={() => setHideEmpty(!hideEmpty)}>
            <Lucide name={hideEmpty ? 'Eye' : 'EyeOff'} size={14} /> {hideEmpty ? `Show ${empty.length} empty ${empty.length === 1 ? 'property' : 'properties'}` : 'Hide empty'}
          </button>
        )}
      </div>
      {addMenu.render(newPropertyItems((t) => addProperty(db.id, t)))}
    </div>
  );
}

const PropRow = memo(function PropRow({ dbId, page, prop, people, readOnly }: { dbId: string; page: PageRecord; prop: PropertyDef; people: Person[]; readOnly: boolean }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <div className="db-proprow">
      <button className="db-proprow-name" onClick={(e) => !readOnly && setAnchor(e.currentTarget)} title={prop.role ? `${prop.name} · ${prop.role} role` : prop.name}>
        <PropIcon prop={prop} size={14} /><span>{prop.name}</span>
      </button>
      <div className="db-proprow-val">
        <Field dbId={dbId} rowId={page.id} spaceId={page.spaceId} prop={prop} value={getValue(page, prop)} people={people} variant="panel" placeholder="Empty" readOnly={readOnly} />
      </div>
      {anchor && (
        <Popover open anchor={anchor} onClose={() => setAnchor(null)} width={290}>
          <PropertyEditor dbId={dbId} prop={prop} onClose={() => setAnchor(null)} />
        </Popover>
      )}
    </div>
  );
});
