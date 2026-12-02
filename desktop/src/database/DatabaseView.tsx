import { useCallback, useDeferredValue, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import type { DatabaseSchema, FilterRule, ID, PageRecord, PropertyDef, PropertyValue, QueryContext, RowGroup, ViewDef } from '@monolith/shared';
import { applyView, NO_GROUP, resolveDateToken } from '@monolith/shared';
import { navigate, updatePage, useRows, useStore } from '@/store';
import { IconView } from '@/ui/IconView';
import { createRow } from './model';
import { personName, usePeople } from './people';
import { DatabaseContext, EASE, Empty, Lucide, type DbCtx } from './primitives';
import { ViewTabs } from './ViewTabs';
import { FilterChips, Toolbar } from './Toolbar';
import { TableView } from './views/TableView';
import { BoardView } from './views/BoardView';
import { CalendarView } from './views/CalendarView';
import { GalleryView, ListView } from './views/ListGallery';
import { PeekPanel } from './PeekPanel';
import './db.css';
import { useAiPageIds } from '@/store/ai';
import { Spark } from '@/ui/Spark';

export function DatabaseView({ page, inline = false, readOnly = false }: { page: PageRecord; inline?: boolean; readOnly?: boolean }) {
  const schema = page.database;
  const rows = useRows(page.id);
  const people = usePeople(page.spaceId);
  const userId = useStore((s) => s.session?.user.id ?? 'local');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [peek, setPeek] = useState<ID | null>(null);
  const [aiOnly, setAiOnly] = useState(false);
  const aiPages = useAiPageIds();

  const view: ViewDef | undefined = schema ? schema.views.find((v) => v.id === schema.activeViewId) ?? schema.views[0] : undefined;
  const q: QueryContext = useMemo(() => ({
    userId, search: deferredSearch, userName: personName,
    pageTitle: (id: ID) => { const r = useStore.getState().records.get(id); return r?.type === 'page' ? r.title || 'Untitled' : undefined; },
  }), [userId, deferredSearch]);

  const aiRowCount = useMemo(() => rows.reduce((n, r) => n + (aiPages.has(r.id) ? 1 : 0), 0), [rows, aiPages]);
  const result = useMemo(() => {
    if (!schema || !view) return { rows: [], groups: null };
    const useGroups = view.type === 'board' || view.type === 'table' || view.type === 'list';
    const src = aiOnly ? rows.filter((r) => aiPages.has(r.id)) : rows;
    return applyView(src, schema, useGroups ? view : { ...view, groupBy: null }, q);
  }, [rows, schema, view, q, aiOnly, aiPages]);

  const openRow = useCallback((id: ID, how: 'peek' | 'page' = 'peek') => {
    if (how === 'page') navigate({ name: 'page', id }); else setPeek(id);
  }, []);

  const ctx: DbCtx | null = useMemo(() => (schema && view ? { db: page, schema, view, people, q, readOnly, openRow } : null), [page, schema, view, people, q, readOnly, openRow]);

  const onNew = useCallback((init?: { group?: RowGroup; templateId?: ID }) => {
    if (!schema || !view) return;
    const props = defaultsFromView(schema, view, userId);
    const gp = schema.properties.find((p) => p.id === view.groupBy);
    if (init?.group && gp) {
      const k = init.group.key;
      if (k === NO_GROUP) delete props[gp.id];
      else if (gp.type === 'select' || gp.type === 'status') props[gp.id] = k;
      else if (gp.type === 'multiSelect' || gp.type === 'person') props[gp.id] = [k];
      else if (gp.type === 'checkbox') props[gp.id] = k === 'true';
    }
    return createRow(page.id, { props, templateId: init?.templateId });
  }, [schema, view, userId, page.id]);

  if (!schema || !view || !ctx) return <Empty icon="Table2" title="This database has no schema" />;

  const body = (() => {
    switch (view.type) {
      case 'board': return <BoardView groups={result.groups} onNew={onNew} />;
      case 'calendar': return <CalendarView rows={result.rows} />;
      case 'list': return <ListView rows={result.rows} groups={result.groups} onNew={onNew} />;
      case 'gallery': return <GalleryView rows={result.rows} onNew={onNew} />;
      default: return <TableView rows={result.rows} groups={result.groups} onNew={onNew} inline={inline} />;
    }
  })();

  return (
    <DatabaseContext.Provider value={ctx}>
      <div className={`db-root ${inline ? 'inline' : 'full'}`}>
        {inline && <InlineTitle page={page} readOnly={readOnly} />}
        <div className="db-bar">
          <ViewTabs />
          {(aiRowCount > 0 || aiOnly) && (
            <button className={`ai-filter-btn ${aiOnly ? 'on' : ''}`} onClick={() => setAiOnly(!aiOnly)} title="Show only rows an AI is working on">
              <Spark size={13} spin={aiRowCount > 0} /> AI working <span className="ai-filter-n">{aiRowCount}</span>
            </button>
          )}
          <Toolbar search={search} onSearch={setSearch} onNew={(templateId) => { const r = onNew({ templateId }); if (r) setPeek(r.id); }} />
        </div>
        <FilterChips />
        <motion.div key={view.id} className={`db-body db-body-${view.type}`} initial={{ opacity: 0.4 }} animate={{ opacity: 1 }} transition={{ duration: 0.16, ease: EASE }}>
            {rows.length === 0 && view.type !== 'calendar' && view.type !== 'board' && !readOnly
              ? <Empty icon="Sparkles" title="An empty canvas" hint="Add your first row to get started." action={<button className="db-primary" onClick={() => { const r = onNew(); if (r && view.type !== 'table') setPeek(r.id); }}><Lucide name="Plus" size={14} /> New row</button>} />
              : body}
        </motion.div>
        <PeekPanel rowId={peek} rowIds={result.rows.map((r) => r.id)} onClose={() => setPeek(null)} onNavigate={setPeek} readOnly={readOnly} />
      </div>
    </DatabaseContext.Provider>
  );
}

function InlineTitle({ page, readOnly }: { page: PageRecord; readOnly: boolean }) {
  const [v, setV] = useState(page.title);
  return (
    <div className="db-inline-title">
      <button className="db-inline-icon" onClick={() => navigate({ name: 'page', id: page.id })} title="Open database as page">
        <IconView icon={page.icon} size={18} fallback={null} />
      </button>
      <input value={v} placeholder="Untitled database" readOnly={readOnly} onChange={(e) => setV(e.target.value)} onBlur={() => v !== page.title && updatePage(page, { title: v })}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
    </div>
  );
}

/** Prefill a new row so it satisfies the view's simple "is/contains" filters (Notion behaviour). */
export function defaultsFromView(schema: DatabaseSchema, view: ViewDef, userId: ID): Record<ID, PropertyValue> {
  const out: Record<ID, PropertyValue> = {};
  if (view.filterMode === 'or' && view.filters.length > 1) return out;
  for (const f of view.filters as FilterRule[]) {
    const p: PropertyDef | undefined = schema.properties.find((x) => x.id === f.propertyId);
    if (!p || f.value === undefined || f.value === null || f.value === '') {
      if (p?.type === 'checkbox' && f.op === 'checked') out[p.id] = true;
      continue;
    }
    const v = f.value;
    if ((p.type === 'select' || p.type === 'status') && f.op === 'is' && typeof v === 'string') {
      out[p.id] = v.startsWith('group:') ? p.options?.find((o) => o.group === v.slice(6))?.id ?? null : v;
    } else if (p.type === 'multiSelect' && f.op === 'contains' && typeof v === 'string') out[p.id] = [v];
    else if (p.type === 'person' && f.op === 'contains' && typeof v === 'string') out[p.id] = [v === 'me' ? userId : v];
    else if ((p.type === 'text' || p.type === 'url' || p.type === 'email' || p.type === 'phone') && f.op === 'is') out[p.id] = String(v);
    else if (p.type === 'number' && f.op === 'is') out[p.id] = Number(v);
    else if (p.type === 'date' && (f.op === 'is' || f.op === 'onOrAfter' || f.op === 'onOrBefore')) { const t = resolveDateToken(v); if (t !== null) out[p.id] = { start: t, allDay: true }; }
  }
  return out;
}
