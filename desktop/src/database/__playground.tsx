/**
 * TEMP harness for the database agent (mounted from main.tsx when the URL has `?db`).
 *   ?db                 templates sidebar + full-page DatabaseView
 *   ?db&inline          render the view inline (as an embedded block)
 *   ?db=google          Google Calendar panel
 * Remove the main.tsx block before shipping.
 */
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { DatabaseTemplateId, ID, PageRecord, Session } from '@monolith/shared';
import { DATABASE_TEMPLATES, newSpace } from '@monolith/shared';
import { initStore, mutateMany, useRoute, useStore } from '@/store';
import { IconView } from '@/ui/IconView';
import { DatabaseView, RowProperties, createDatabaseFromTemplate, getTodayTasks, getUpcoming } from './index';
import { GoogleCalendarPanel } from '@/integrations/google';

const SPACE_NAME = 'Database playground';

async function boot() {
  if (!useStore.getState().ready) await initStore();
  const st = useStore.getState();
  if (!st.session) {
    const session: Session = { mode: 'local', user: { id: 'u-play', username: 'player', email: 'p@example.com', name: 'Play Ground', avatarAssetId: null, createdAt: Date.now() }, serverUrl: null, accessToken: null, expiresAt: null };
    useStore.setState({ session });
  }
  let space = [...useStore.getState().records.values()].find((r) => r.type === 'space' && !r.deleted && r.name === SPACE_NAME);
  if (!space) {
    const s = newSpace({ name: SPACE_NAME, storage: 'local', userId: useStore.getState().session!.user.id });
    await mutateMany([{ type: 'space', id: s.id, spaceId: s.id, patch: s }]);
    space = s;
  }
  const have = new Set([...useStore.getState().records.values()].filter((r) => r.type === 'page' && !r.deleted && r.spaceId === space.id && r.kind === 'database').map((r) => (r as PageRecord).template));
  for (const t of DATABASE_TEMPLATES) if (!have.has(t.id)) await createDatabaseFromTemplate(space.id, t.id);
  return space.id;
}

function Playground() {
  const q = new URLSearchParams(location.search);
  const [spaceId, setSpaceId] = useState<string | null>(null);
  const [sel, setSel] = useState<ID | null>(null);
  const [tab, setTab] = useState<'db' | 'google'>(q.get('db') === 'google' ? 'google' : 'db');
  const records = useStore((s) => s.records);
  const route = useRoute();
  useEffect(() => { boot().then(setSpaceId).catch((e) => console.error(e)); }, []);
  const dbs = [...records.values()].filter((r): r is PageRecord => r.type === 'page' && !r.deleted && r.kind === 'database' && r.spaceId === spaceId).sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));
  const active = dbs.find((d) => d.id === sel) ?? dbs[0];
  const routed = route.name === 'page' ? (records.get(route.id) as PageRecord | undefined) : undefined;
  const today = getTodayTasks(records), upcoming = getUpcoming(records, 7);

  return (
    <div style={{ position: 'fixed', inset: 0, display: 'grid', gridTemplateColumns: '240px 1fr', background: 'var(--bg)', color: 'var(--text)' }}>
      <aside style={{ borderRight: '1px solid var(--line)', padding: 12, display: 'flex', flexDirection: 'column', gap: 2, overflow: 'auto', background: 'var(--bg-sidebar)' }}>
        <div style={{ fontSize: 11, color: 'var(--text-3)', padding: '6px 8px', letterSpacing: '0.06em', textTransform: 'uppercase' }}>Databases</div>
        {dbs.map((d) => (
          <button key={d.id} onClick={() => { setSel(d.id); setTab('db'); useStore.setState({ route: { name: 'home' } }); }} className="db-menu-btn" style={{ color: active?.id === d.id && tab === 'db' ? 'var(--text)' : undefined, background: active?.id === d.id && tab === 'db' ? 'var(--surface-active)' : undefined }}>
            <IconView icon={d.icon} size={15} /> {d.title}
          </button>
        ))}
        <button className="db-menu-btn" onClick={() => spaceId && createDatabaseFromTemplate(spaceId, 'blank' as DatabaseTemplateId).then((p) => setSel(p.id))}>+ New blank</button>
        <div style={{ fontSize: 11, color: 'var(--text-3)', padding: '14px 8px 6px', letterSpacing: '0.06em', textTransform: 'uppercase' }}>Integrations</div>
        <button className="db-menu-btn" onClick={() => setTab('google')} style={{ background: tab === 'google' ? 'var(--surface-active)' : undefined }}>Google Calendar</button>
        <div style={{ fontSize: 11, color: 'var(--text-3)', padding: '14px 8px 6px', letterSpacing: '0.06em', textTransform: 'uppercase' }}>Widgets</div>
        <div style={{ fontSize: 12, color: 'var(--text-2)', padding: '0 8px' }}>Today: {today.length} · Upcoming 7d: {upcoming.length}</div>
        {today.slice(0, 5).map((t) => <div key={t.row.id} style={{ fontSize: 12, color: 'var(--text-3)', padding: '2px 8px' }}>• {t.row.title || 'Untitled'}</div>)}
      </aside>
      <main style={{ overflow: 'auto', padding: '40px 56px' }}>
        {routed ? (
          <div style={{ maxWidth: 820 }}>
            <button className="db-menu-btn" style={{ width: 'auto' }} onClick={() => useStore.setState({ route: { name: 'home' } })}>← Back</button>
            <h1 style={{ fontSize: 34, letterSpacing: '-0.02em', margin: '18px 0' }}>{routed.title || 'Untitled'}</h1>
            {routed.parentId && <RowProperties page={routed} />}
          </div>
        ) : tab === 'google' ? (
          <div style={{ maxWidth: 720 }}><GoogleCalendarPanel /></div>
        ) : active ? (
          <>
            {!q.has('inline') && <h1 style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 34, letterSpacing: '-0.02em', margin: '0 0 18px' }}><IconView icon={active.icon} size={30} />{active.title}</h1>}
            <DatabaseView key={active.id} page={active} inline={q.has('inline')} />
          </>
        ) : <div style={{ color: 'var(--text-3)' }}>Loading…</div>}
      </main>
    </div>
  );
}

export function mountDbHarness(): boolean {
  if (!new URLSearchParams(location.search).has('db')) return false;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;';
  document.body.appendChild(host);
  createRoot(host).render(<Playground />);
  return true;
}
