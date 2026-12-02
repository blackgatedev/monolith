// Inline database: renders <DatabaseView page inline /> from @/database (lazy; graceful fallback).
import { Component, lazy, Suspense, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { ArrowUpRight, Database, Plus, Table2 } from 'lucide-react';
import type { PageRecord } from '@monolith/shared';
import { navigate, usePage, useStore } from '@/store';
import { useShallow } from 'zustand/react/shallow';
import { IconView } from '@/ui/IconView';
import { getCtx } from '../lib/context';

type DbModule = {
  DatabaseView?: ComponentType<{ page: PageRecord; inline?: boolean }>;
  createDatabaseFromTemplate?: (spaceId: string, template: 'blank', parentId?: string | null) => Promise<PageRecord>;
};
const glob = import.meta.glob('/src/database/index.{ts,tsx}');
let modP: Promise<DbModule | null> | null = null;
export function loadDatabaseModule(): Promise<DbModule | null> {
  const l = Object.values(glob)[0];
  return (modP ??= l ? (l() as Promise<DbModule>).catch(() => null) : Promise.resolve(null));
}

const LazyView = lazy(async () => {
  const m = await loadDatabaseModule();
  const C = m?.DatabaseView;
  return { default: (C ?? Unavailable) as ComponentType<{ page: PageRecord; inline?: boolean }> };
});

function Unavailable({ page }: { page: PageRecord }) {
  return (
    <div className="mn-db-unavailable">
      <Table2 size={16} /> Database views are loading in another window…
      <button type="button" onClick={() => navigate({ name: 'page', id: page.id })}>Open {page.title || 'database'}</button>
    </div>
  );
}

class Boundary extends Component<{ children: ReactNode; fallback: ReactNode }, { err: boolean }> {
  state = { err: false };
  static getDerivedStateFromError() { return { err: true }; }
  render() { return this.state.err ? this.props.fallback : this.props.children; }
}

export function DatabaseEmbedView({ node, updateAttributes, editor, selected }: ReactNodeViewProps) {
  const id = node.attrs.pageId as string | null;
  const db = usePage(id);
  if (!id || !db || db.deleted || db.kind !== 'database') return <NodeViewWrapper className="mn-db-embed"><Picker onPick={(pid) => updateAttributes({ pageId: pid })} editor={editor} missing={!!id} /></NodeViewWrapper>;
  return (
    <NodeViewWrapper className={`mn-db-embed ${selected ? 'is-selected' : ''}`}>
      <div className="mn-db-head" contentEditable={false} data-drag-handle="">
        <IconView icon={db.icon} size={16} fallback={Database} />
        <span className="mn-db-title">{db.title || 'Untitled database'}</span>
        <button type="button" className="mn-db-open" onClick={() => navigate({ name: 'page', id: db.id })}><ArrowUpRight size={14} /> Open</button>
      </div>
      <div className="mn-db-body" contentEditable={false}>
        <Boundary fallback={<Unavailable page={db} />}>
          <Suspense fallback={<div className="mn-db-loading" />}>
            <LazyView page={db} inline />
          </Suspense>
        </Boundary>
      </div>
    </NodeViewWrapper>
  );
}

function Picker({ onPick, editor, missing }: { onPick: (id: string) => void; editor: ReactNodeViewProps['editor']; missing: boolean }) {
  const { spaceId, pageId } = getCtx(editor);
  const [q, setQ] = useState('');
  const dbs = useStore(useShallow((s) => [...s.records.values()].filter((r): r is PageRecord => r.type === 'page' && !r.deleted && r.kind === 'database' && r.spaceId === spaceId)));
  const list = useMemo(() => dbs.filter((d) => d.title.toLowerCase().includes(q.toLowerCase())).slice(0, 8), [dbs, q]);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      const m = await loadDatabaseModule();
      if (m?.createDatabaseFromTemplate) { const p = await m.createDatabaseFromTemplate(spaceId, 'blank', pageId); onPick(p.id); }
    } finally { setBusy(false); }
  };
  if (!editor.isEditable) return <div className="mn-db-picker" contentEditable={false}><div className="mn-db-unavailable"><Table2 size={16} /> Database not available</div></div>;
  return (
    <div className="mn-db-picker" contentEditable={false}>
      <div className="mn-db-picker-head"><Table2 size={15} /> {missing ? 'Database was removed — pick another' : 'Link a database'}</div>
      <input autoFocus placeholder="Search databases…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && list[0]) onPick(list[0].id); }} />
      <div className="mn-db-picker-list">
        {list.map((d) => (
          <button type="button" key={d.id} onClick={() => onPick(d.id)}><IconView icon={d.icon} size={15} fallback={Database} />{d.title || 'Untitled database'}</button>
        ))}
        {!list.length && <div className="mn-db-picker-empty">No databases in this space yet.</div>}
        <button type="button" className="mn-db-picker-new" disabled={busy} onClick={create}><Plus size={15} /> New inline database</button>
      </div>
    </div>
  );
}
