/**
 * TEMP harness for the templates agent (main.tsx, URL `?templates`). Remove before ship.
 *   ?templates            opens the gallery over a stand-in shell
 *   &cat=career           initial category       &closed   start closed
 * After "Use template" it renders the created page with the real editor / database view.
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { PageRecord, Session } from '@monolith/shared';
import { newSpace } from '@monolith/shared';
import { initStore, mutateMany, useRoute, useStore } from '@/store';
import { IconView } from '@/ui/IconView';
import { Toaster } from '@/ui/Toast';
import { ConfirmHost } from '@/ui/Modal';
import { TemplateGallery, openSaveAsTemplate, openTemplateGallery } from './index';

const PageEditor = lazy(() => import('@/editor').then((m) => ({ default: m.PageEditor })));
const DatabaseView = lazy(() => import('@/database').then((m) => ({ default: m.DatabaseView })));
const SPACE = 'Template playground';

async function boot() {
  if (!useStore.getState().ready) await initStore();
  if (!useStore.getState().session) {
    const session: Session = { mode: 'local', user: { id: 'u-tpl', username: 'john', email: 'john@example.com', name: 'John', avatarAssetId: null, createdAt: Date.now() }, serverUrl: null, accessToken: null, expiresAt: null };
    useStore.setState({ session });
  }
  let space = [...useStore.getState().records.values()].find((r) => r.type === 'space' && !r.deleted && r.name === SPACE);
  if (!space) {
    const s = newSpace({ name: SPACE, storage: 'local', userId: 'u-tpl' });
    await mutateMany([{ type: 'space', id: s.id, spaceId: s.id, patch: s }]);
    space = s;
  }
  return space.id;
}

function Shell() {
  const q = new URLSearchParams(location.search);
  const [spaceId, setSpaceId] = useState<string | null>(null);
  const route = useRoute();
  const records = useStore((s) => s.records);
  useEffect(() => {
    boot().then((id) => { setSpaceId(id); if (!q.has('closed')) openTemplateGallery({ spaceId: id, initialCategory: q.get('cat') ?? undefined }); }).catch(console.error);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const page = route.name === 'page' ? (records.get(route.id) as PageRecord | undefined) : undefined;
  const pages = [...records.values()].filter((r): r is PageRecord => r.type === 'page' && !r.deleted && r.spaceId === spaceId && r.parentId === null && !r.isTemplate);

  return (
    <div style={{ position: 'fixed', inset: 0, display: 'grid', gridTemplateColumns: '248px 1fr', background: 'var(--bg)', color: 'var(--text)' }}>
      <aside style={{ background: 'var(--bg-sidebar)', borderRight: '1px solid var(--line)', padding: 12, display: 'flex', flexDirection: 'column', gap: 2, overflow: 'auto' }}>
        <button className="db-menu-btn" style={{ display: 'flex', gap: 8, alignItems: 'center', height: 30, padding: '0 8px', borderRadius: 6, color: 'var(--text-2)' }} onClick={() => spaceId && openTemplateGallery({ spaceId })}>＋ New page</button>
        <div style={{ fontSize: 11, color: 'var(--text-3)', padding: '12px 8px 6px', letterSpacing: '0.06em', textTransform: 'uppercase' }}>{SPACE}</div>
        {pages.map((p) => (
          <button key={p.id} onClick={() => useStore.setState({ route: { name: 'page', id: p.id } })} style={{ display: 'flex', gap: 8, alignItems: 'center', height: 28, padding: '0 8px', borderRadius: 6, color: page?.id === p.id ? 'var(--text)' : 'var(--text-2)', background: page?.id === p.id ? 'var(--surface-active)' : undefined, fontSize: 13, textAlign: 'left' }}>
            <IconView icon={p.icon} size={14} /> <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.title || 'Untitled'}</span>
          </button>
        ))}
      </aside>
      <main style={{ overflow: 'auto' }}>
        {page ? (
          <div className="page" style={{ maxWidth: page.fullWidth ? 'none' : 820, margin: '0 auto', padding: '56px 48px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <IconView icon={page.icon} size={40} />
              <button style={{ fontSize: 12, color: 'var(--text-3)' }} onClick={() => openSaveAsTemplate(page)}>Save as template…</button>
            </div>
            <textarea className="page-title" rows={1} defaultValue={page.title} key={page.id} style={{ display: 'block', width: '100%', margin: '14px 0 18px', background: 'none', border: 0, outline: 'none', resize: 'none', color: 'var(--text)', font: '700 40px/1.15 var(--font-sans)', letterSpacing: '-0.025em' }} />
            <Suspense fallback={null}>{page.kind === 'database' ? <DatabaseView page={page} /> : <PageEditor page={page} />}</Suspense>
          </div>
        ) : (
          <div style={{ display: 'grid', placeItems: 'center', height: '100%', color: 'var(--text-4)', fontSize: 13 }}>Pick a template to see it here.</div>
        )}
      </main>
      <TemplateGallery />
      <Toaster />
      <ConfirmHost />
    </div>
  );
}

export function mountTemplatesHarness() {
  createRoot(document.getElementById('root')!).render(<Shell />);
}
