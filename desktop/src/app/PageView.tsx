// Page view: banner, icon, title, row properties, then the editor or database view.
import { lazy, memo, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ImageIcon, Move, SmilePlus, FileQuestion, Table2 } from 'lucide-react';
import type { Banner, PageRecord } from '@monolith/shared';
import { navigate, updatePage, usePage, useStore } from '@/store';
import { useSyncStore } from '@/lib/sync';
import { isWeb } from '@/lib/bridge';
import { IconView } from '@/ui/IconView';
import { BannerView } from '@/ui/Banner';
import { IconPickerPopover } from '@/ui/IconPicker';
import { BannerPickerPopover } from '@/ui/BannerPicker';
import { Button } from '@/ui/Button';
import { lazyExport, Lazy, loadDatabase, loadEditor, type DatabaseModule, type EditorModule } from './external';
import { Reposition } from './Home';
import { plainText } from './actions';
import { AiPageBar } from './ai/AiActivity';

const scrollMemory = new Map<string, number>();
const OneDriveChip = lazy(() => import('@/integrations/onedrive/Chip').then((m) => ({ default: m.OneDriveChip })));

function EditorFallback({ page }: { page: PageRecord; readOnly?: boolean }) {
  const text = plainText(page.content).trim();
  return (
    <div className="placeholder-block">
      {text ? <div className="placeholder-text selectable">{text}</div> : <div className="placeholder-muted">This page is empty.</div>}
      <div className="placeholder-note">The editor is still loading in this build.</div>
    </div>
  );
}
function DatabaseFallback() {
  return <div className="placeholder-block"><Table2 size={18} strokeWidth={1.5} /><div className="placeholder-muted">Database views are still loading in this build.</div></div>;
}
const PageEditor = lazyExport<{ page: PageRecord; readOnly?: boolean }>(loadEditor, (m: EditorModule) => m.PageEditor, EditorFallback);
const DatabaseView = lazyExport<{ page: PageRecord; inline?: boolean }>(loadDatabase, (m: DatabaseModule) => m.DatabaseView, DatabaseFallback);
const RowProperties = lazyExport<{ page: PageRecord }>(loadDatabase, (m: DatabaseModule) => m.RowProperties, () => null);

export function PageView({ id }: { id: string }) {
  const page = usePage(id);
  const parent = usePage(page?.parentId);
  const role = useSyncStore((s) => (page ? s.roles[page.spaceId] : undefined));
  const scroller = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = scrollMemory.get(id) ?? 0;
  }, [id]);
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => { scrollMemory.set(id, e.currentTarget.scrollTop); };

  if (!page || page.deleted) {
    return (
      <div className="page-missing">
        <FileQuestion size={28} strokeWidth={1.3} />
        <h2>This page doesn’t exist anymore</h2>
        <p>It may have been deleted or moved to a space you can’t access.</p>
        <Button variant="secondary" onClick={() => navigate({ name: 'home' })}>Go home</Button>
      </div>
    );
  }
  const isRow = parent?.kind === 'database';
  const isDb = page.kind === 'database';
  const readOnly = role === 'viewer';

  return (
    <div className={`page scroll font-${page.font}`} ref={scroller} onScroll={onScroll}>
      <AiPageBar pageId={page.id} />
      <PageBanner page={page} readOnly={readOnly} />
      <div className={`page-inner ${isDb ? 'wide' : page.fullWidth ? 'full' : ''} ${page.banner ? 'has-banner' : ''} ${page.icon ? 'has-icon' : ''}`}>
        <PageHeader page={page} readOnly={readOnly} />
        {isRow && <div className="row-props"><Lazy><RowProperties page={page} /></Lazy></div>}
        <div className="page-body">
          <Lazy fallback={<div className="page-body-loading" />}>
            {isDb ? <DatabaseView page={page} /> : <PageEditor key={page.id} page={page} readOnly={readOnly} />}
          </Lazy>
        </div>
      </div>
    </div>
  );
}

const PageBanner = memo(function PageBanner({ page, readOnly }: { page: PageRecord; readOnly: boolean }) {
  const [picker, setPicker] = useState<HTMLElement | null>(null);
  const [repos, setRepos] = useState(false);
  if (!page.banner) return null;
  const b = page.banner;
  return (
    <div className="page-banner">
      {repos && b.type === 'image'
        ? <Reposition banner={b} onDone={(offsetY) => { setRepos(false); void updatePage(page, { banner: { ...b, offsetY } }); }} />
        : <BannerView banner={b} animated />}
      {!readOnly && !repos && (
        <div className="banner-tools">
          <button className="banner-tool" onClick={(e) => setPicker(e.currentTarget)}><ImageIcon size={13} /> Change banner</button>
          {b.type === 'image' && <button className="banner-tool" onClick={() => setRepos(true)}><Move size={13} /> Reposition</button>}
        </div>
      )}
      <BannerPickerPopover open={!!picker} anchor={picker} onClose={() => setPicker(null)} placement="bottom-end" value={b} spaceId={page.spaceId} onChange={(banner: Banner) => void updatePage(page, { banner })} />
    </div>
  );
});

function PageHeader({ page, readOnly }: { page: PageRecord; readOnly: boolean }) {
  const [iconAnchor, setIconAnchor] = useState<HTMLElement | null>(null);
  const [bannerAnchor, setBannerAnchor] = useState<HTMLElement | null>(null);
  return (
    <div className="page-head">
      {page.icon && (
        <button className="page-icon" disabled={readOnly} onClick={(e) => setIconAnchor(e.currentTarget)} aria-label="Change icon">
          <IconView icon={page.icon} size={64} strokeWidth={1.3} />
        </button>
      )}
      {!readOnly && (
        <div className="page-add">
          {!page.icon && <button className="page-add-btn" onClick={(e) => setIconAnchor(e.currentTarget)}><SmilePlus size={14} /> Add icon</button>}
          {!page.banner && <button className="page-add-btn" onClick={(e) => setBannerAnchor(e.currentTarget)}><ImageIcon size={14} /> Add banner</button>}
        </div>
      )}
      <TitleInput page={page} readOnly={readOnly} />
      {!isWeb && page.external && <Suspense fallback={null}><OneDriveChip page={page} /></Suspense>}
      <IconPickerPopover open={!!iconAnchor} anchor={iconAnchor} onClose={() => setIconAnchor(null)} value={page.icon} spaceId={page.spaceId} onChange={(icon) => void updatePage(page, { icon })} />
      <BannerPickerPopover open={!!bannerAnchor} anchor={bannerAnchor} onClose={() => setBannerAnchor(null)} value={page.banner} spaceId={page.spaceId} onChange={(banner) => void updatePage(page, { banner })} />
    </div>
  );
}

function TitleInput({ page, readOnly }: { page: PageRecord; readOnly: boolean }) {
  const [v, setV] = useState(page.title);
  const ref = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focused = useRef(false);
  const pageRef = useRef(page);
  pageRef.current = page;

  // accept remote/title changes from elsewhere when not typing
  useEffect(() => { if (!focused.current) setV(page.title); }, [page.title]);
  // brand-new untitled pages: focus the title
  useEffect(() => {
    if (!page.title && !readOnly && Date.now() - page.createdAt < 4000) ref.current?.focus();
  }, [page.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${el.scrollHeight}px`;
  }, [v]);
  // unmount (navigating away within the debounce window) must save, not drop, the pending title
  const pendingVal = useRef(v);
  pendingVal.current = v;
  useEffect(() => () => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    const cur = useStore.getState().records.get(pageRef.current.id) as PageRecord | undefined;
    if (cur && !cur.deleted && pendingVal.current !== cur.title) void updatePage(cur, { title: pendingVal.current });
  }, []);

  const flush = (val: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (val !== pageRef.current.title) void updatePage(pageRef.current, { title: val });
  };
  return (
    <textarea
      ref={ref} className="page-title" rows={1} value={v} placeholder="Untitled" readOnly={readOnly} spellCheck={false}
      onFocus={() => { focused.current = true; }}
      onBlur={() => { focused.current = false; flush(v); }}
      onChange={(e) => {
        const val = e.target.value.replace(/\n/g, '');
        setV(val);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => flush(val), 250);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || (e.key === 'ArrowDown' && (e.currentTarget.selectionStart ?? 0) === v.length)) {
          e.preventDefault();
          flush(v);
          const editor = e.currentTarget.closest('.page')?.querySelector<HTMLElement>('.ProseMirror, [contenteditable="true"]');
          editor?.focus();
        }
      }}
    />
  );
}
