// Read-only value renderers (memoized; used by table cells, cards, lists, RowProperties).
import { memo } from 'react';
import type { DateValue, PropertyDef, PropertyValue } from '@monolith/shared';
import { formatDateValue, formatNumber, getOption, isDateValue } from '@monolith/shared';
import { useStore } from '@/store';
import { bridge } from '@/lib/bridge';
import { useAssetUrl } from '@/ui/IconView';
import { Avatar, Checkbox, Lucide, Tag } from './primitives';
import { personName, usePerson } from './people';

export const ValueView = memo(function ValueView({ prop, value, wrap, onToggle, placeholder }: {
  prop: PropertyDef; value: PropertyValue; wrap?: boolean; onToggle?: (v: boolean) => void; placeholder?: string;
}) {
  const empty = <span className="db-empty-val">{placeholder ?? ''}</span>;
  switch (prop.type) {
    case 'title': case 'text':
      return typeof value === 'string' && value ? <span className={`db-text ${wrap ? 'wrap' : ''}`}>{value}</span> : empty;
    case 'number':
      return typeof value === 'number' ? <span className="db-num">{formatNumber(value, prop.numberFormat)}</span> : empty;
    case 'checkbox':
      return <Checkbox checked={value === true} onChange={onToggle} disabled={!onToggle} />;
    case 'select': case 'status': {
      const o = getOption(prop, value);
      return o ? <Tag color={o.color} dot={prop.type === 'status'} className={prop.type === 'status' ? 'status' : ''}>{o.name}</Tag> : empty;
    }
    case 'multiSelect': {
      const ids = Array.isArray(value) ? value : [];
      const opts = ids.map((id) => getOption(prop, id)).filter((o) => !!o);
      return opts.length ? <span className={`db-tags ${wrap ? 'wrap' : ''}`}>{opts.map((o) => <Tag key={o.id} color={o.color}>{o.name}</Tag>)}</span> : empty;
    }
    case 'person': case 'createdBy': case 'updatedBy': {
      const ids = Array.isArray(value) ? value : [];
      return ids.length ? <span className={`db-people ${wrap ? 'wrap' : ''}`}>{ids.map((id) => <PersonChip key={id} id={id} />)}</span> : empty;
    }
    case 'date': case 'createdTime': case 'updatedTime':
      return isDateValue(value) ? <DateText value={value} prop={prop} /> : empty;
    case 'url':
      return typeof value === 'string' && value ? <a className="db-link" href={value} onClick={(e) => { e.preventDefault(); e.stopPropagation(); bridge.win.openExternal(/^https?:/.test(value) ? value : `https://${value}`); }}>{value.replace(/^https?:\/\/(www\.)?/, '')}</a> : empty;
    case 'email':
      return typeof value === 'string' && value ? <a className="db-link" href={`mailto:${value}`} onClick={(e) => e.stopPropagation()}>{value}</a> : empty;
    case 'phone':
      return typeof value === 'string' && value ? <a className="db-link" href={`tel:${value}`} onClick={(e) => e.stopPropagation()}>{value}</a> : empty;
    case 'relation': {
      const ids = Array.isArray(value) ? value : [];
      return ids.length ? <span className={`db-tags ${wrap ? 'wrap' : ''}`}>{ids.map((id) => <RelationChip key={id} id={id} />)}</span> : empty;
    }
    case 'files': {
      const ids = Array.isArray(value) ? value : [];
      return ids.length ? <span className={`db-files ${wrap ? 'wrap' : ''}`}>{ids.map((id) => <FileChip key={id} id={id} />)}</span> : empty;
    }
  }
});

export function DateText({ value, prop }: { value: DateValue; prop: PropertyDef }) {
  const overdue = prop.role === 'due' && !value.allDay ? value.start < Date.now() : prop.role === 'due' && (value.end ?? value.start) < new Date().setHours(0, 0, 0, 0);
  return <span className={`db-date ${overdue ? 'overdue' : ''}`}>{formatDateValue(value, prop)}</span>;
}

export function PersonChip({ id, showName = true }: { id: string; showName?: boolean }) {
  const person = usePerson(id); // fetched on demand: implicit workspace members render even if never loaded
  const name = person?.name ?? personName(id);
  return <span className="db-person"><Avatar person={{ id, name, avatarAssetId: person?.avatarAssetId ?? null }} size={18} />{showName && <span>{name}</span>}</span>;
}

function RelationChip({ id }: { id: string }) {
  const title = useStore((s) => { const r = s.records.get(id); return r && r.type === 'page' && !r.deleted ? r.title || 'Untitled' : null; });
  if (title === null) return null;
  return <span className="db-relchip"><Lucide name="ArrowUpRight" size={12} />{title}</span>;
}

function FileChip({ id }: { id: string }) {
  const rec = useStore((s) => s.records.get(id));
  const url = useAssetUrl(id);
  const isImg = rec?.type === 'asset' && rec.mime.startsWith('image/');
  if (isImg) return <img className="db-filethumb" src={url} alt={rec.name} draggable={false} />;
  return <span className="db-filechip"><Lucide name="Paperclip" size={11} />{rec?.type === 'asset' ? rec.name : 'File'}</span>;
}
