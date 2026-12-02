import { useRef, useState } from 'react';
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { CalendarDays, FileText, FileX } from 'lucide-react';
import { navigate, usePage } from '@/store';
import { IconView } from '@/ui/IconView';
import { Popover } from '@/ui/Popover';
import { dateLabel, fromIsoDate, toIsoDate } from '../lib/dates';

export function PageMentionView({ node, selected }: ReactNodeViewProps) {
  const id = node.attrs.id as string | null;
  const page = usePage(id);
  const missing = !page || page.deleted;
  const title = (page && !page.deleted ? page.title : node.attrs.title) || 'Untitled';
  return (
    <NodeViewWrapper
      as="span"
      className={`mn-mention ${missing ? 'is-missing' : ''} ${selected ? 'is-selected' : ''}`}
      contentEditable={false}
      onClick={(e: React.MouseEvent) => {
        e.preventDefault();
        if (id && !missing) navigate({ name: 'page', id });
      }}
      title={missing ? 'Page not found' : `Open ${title}`}
    >
      <span className="mn-mention-icon">
        {missing ? <FileX size={14} strokeWidth={1.7} /> : <IconView icon={page.icon} size={14} fallback={FileText} />}
      </span>
      <span className="mn-mention-title">{title}</span>
    </NodeViewWrapper>
  );
}

export function DateMentionView({ node, updateAttributes, selected, editor }: ReactNodeViewProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const iso = String(node.attrs.date ?? toIsoDate(new Date()));
  const d = fromIsoDate(iso);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const past = d.getTime() < today.getTime();
  return (
    <NodeViewWrapper
      as="span"
      className={`mn-date ${past ? 'is-past' : ''} ${selected ? 'is-selected' : ''}`}
      contentEditable={false}
      onClick={() => editor.isEditable && setOpen(true)}
    >
      <span ref={ref} className="mn-date-inner">
        <CalendarDays size={13} strokeWidth={1.8} />
        <span>{dateLabel(iso)}</span>
      </span>
      <Popover open={open} anchor={ref.current} onClose={() => setOpen(false)}>
        <div className="mn-date-pop" onClick={(e) => e.stopPropagation()}>
          <input
            type="date"
            autoFocus
            defaultValue={iso}
            onChange={(e) => { if (e.target.value) updateAttributes({ date: e.target.value }); }}
            onKeyDown={(e) => { if (e.key === 'Enter') setOpen(false); }}
          />
          <div className="mn-date-quick">
            {[['Today', 0], ['Tomorrow', 1], ['Next week', 7]].map(([l, n]) => (
              <button key={l} type="button" onClick={() => { const x = new Date(); x.setDate(x.getDate() + Number(n)); updateAttributes({ date: toIsoDate(x) }); setOpen(false); }}>{l}</button>
            ))}
          </div>
        </div>
      </Popover>
    </NodeViewWrapper>
  );
}
