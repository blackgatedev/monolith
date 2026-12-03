// List and Gallery views.
import { lazy, memo, Suspense, useMemo, type ComponentType } from 'react';
import { motion } from 'motion/react';
import type { Banner, BannerPreset, PageRecord, PropertyDef, RowGroup } from '@monolith/shared';
import { presetFallbackCss } from '@/art/presets';
import { getValue, isEmptyValue, NO_GROUP } from '@monolith/shared';
import { useAssetUrl } from '@/ui/IconView';
import { ValueView } from '../cells';
import { visibleProps } from '../Toolbar';
import { EASE, Empty, Lucide, RowIcon, Tag, useDb } from '../primitives';
import { AiRowPresence } from '@/ui/AiHistory';

type NewFn = (init?: { group?: RowGroup; focus?: boolean }) => PageRecord | undefined;

// ── List ────────────────────────────────────────────────────────────────────
export function ListView({ rows, groups, onNew }: { rows: PageRecord[]; groups: RowGroup[] | null; onNew: NewFn }) {
  const { schema, view, readOnly, openRow } = useDb();
  const props = useMemo(() => visibleProps(view, schema.properties), [view, schema.properties]);
  const sections = groups ? groups.filter((g) => g.rows.length || g.key !== NO_GROUP) : [{ key: 'all', label: '', color: 'default' as const, rows }];
  if (!rows.length && readOnly) return <Empty icon="List" title="Nothing here yet" />;
  return (
    <div className="db-list">
      {sections.map((g) => (
        <div key={g.key} className="db-list-section">
          {groups && <div className="db-list-head"><Tag color={g.color}>{g.label}</Tag><span className="db-count-plain">{g.rows.length}</span></div>}
          {g.rows.map((r) => <ListRow key={r.id} row={r} props={props} onOpen={(how) => openRow(r.id, how)} />)}
          {!readOnly && <button className="db-addrow" onClick={() => { const r = onNew({ group: groups ? (g as RowGroup) : undefined }); if (r) openRow(r.id, 'peek'); }}><Lucide name="Plus" size={14} /> New</button>}
        </div>
      ))}
    </div>
  );
}

function ListAi({ rowId }: { rowId: string }) {
  return <AiRowPresence pageId={rowId} />;
}

const ListRow = memo(function ListRow({ row, props, onOpen }: { row: PageRecord; props: PropertyDef[]; onOpen: (how: 'peek' | 'page') => void }) {
  return (
    <button className="db-list-row" onClick={(e) => onOpen(e.ctrlKey || e.metaKey ? 'page' : 'peek')}>
      <span className="db-list-icon">{row.icon ? <RowIcon row={row} size={16} /> : <Lucide name="FileText" size={15} />}</span>
      <span className={`db-list-title ${row.title ? '' : 'db-empty-val'}`}>{row.title || 'Untitled'}</span>
      <ListAi rowId={row.id} />
      <span className="db-list-props">
        {props.map((p) => { const v = getValue(row, p); return isEmptyValue(v) ? null : <span key={p.id} className="db-list-prop" title={p.name}><ValueView prop={p} value={v} /></span>; })}
      </span>
    </button>
  );
});

// ── Gallery ─────────────────────────────────────────────────────────────────
// Static, cached preset snapshot from the intro agent's art module (optional at build time).
type ThumbProps = { preset: BannerPreset; width?: number; height?: number; style?: React.CSSProperties };
const artMods = import.meta.glob(['../../art/BannerThumb.tsx']);
const artLoader = Object.values(artMods)[0];
const BannerArt: ComponentType<{ preset: BannerPreset }> | null = artLoader
  ? lazy(async () => {
    const m = (await artLoader()) as { BannerThumb?: ComponentType<ThumbProps> };
    const T = m.BannerThumb;
    return { default: T ? ({ preset }: { preset: BannerPreset }) => <T preset={preset} width={300} height={132} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : PresetFallback };
  })
  : null;

// Tinted stand-ins for the classic presets; anything else (newer presets, unknown names) uses the art module's fallback.
const PRESET_CSS: Partial<Record<string, string>> = {
  dune: 'linear-gradient(160deg, #2a2420 0%, #0f0d0c 60%, #1c1714 100%)',
  aurora: 'radial-gradient(120% 90% at 20% 10%, rgba(120,200,190,.35), transparent 60%), radial-gradient(90% 80% at 80% 30%, rgba(140,120,255,.3), transparent 60%), #0b0b0d',
  monolith: 'linear-gradient(180deg, #1a1a1a, #070707)',
  nebula: 'radial-gradient(80% 70% at 70% 40%, rgba(200,120,255,.28), transparent 60%), radial-gradient(70% 60% at 20% 70%, rgba(80,140,255,.25), transparent 60%), #08080b',
  tide: 'linear-gradient(170deg, #0f1d26, #060a0d 70%)',
  ember: 'radial-gradient(90% 80% at 50% 110%, rgba(255,120,60,.35), transparent 60%), #0c0807',
  mist: 'linear-gradient(180deg, #2b2b2b, #121212)',
  grid: 'repeating-linear-gradient(0deg, rgba(255,255,255,.05) 0 1px, transparent 1px 24px), repeating-linear-gradient(90deg, rgba(255,255,255,.05) 0 1px, transparent 1px 24px), #0a0a0a',
};
function PresetFallback({ preset }: { preset: BannerPreset }) { return <div className="db-cover-fill" style={{ background: (Object.hasOwn(PRESET_CSS, preset) ? PRESET_CSS[preset] : undefined) ?? `${presetFallbackCss(preset)}, var(--bg)` }} />; }

export function GalleryView({ rows, onNew }: { rows: PageRecord[]; onNew: NewFn }) {
  const { schema, view, readOnly, openRow } = useDb();
  const props = useMemo(() => visibleProps(view, schema.properties), [view, schema.properties]);
  const cover = view.cover ?? 'banner';
  return (
    <div className="db-gallery">
      {rows.map((r, i) => (
        <motion.div key={r.id} initial={{ opacity: 0, transform: 'translateY(6px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} transition={{ duration: 0.28, ease: EASE, delay: Math.min(i, 12) * 0.03 }}>
          <GalleryCard row={r} props={props} cover={cover} onOpen={(how) => openRow(r.id, how)} />
        </motion.div>
      ))}
      {!readOnly && (
        <button className="db-gallery-new" onClick={() => { const r = onNew(); if (r) openRow(r.id, 'peek'); }}>
          <Lucide name="Plus" size={18} /><span>New</span>
        </button>
      )}
    </div>
  );
}

const GalleryCard = memo(function GalleryCard({ row, props, cover, onOpen }: { row: PageRecord; props: PropertyDef[]; cover: 'banner' | 'content' | 'none'; onOpen: (how: 'peek' | 'page') => void }) {
  return (
    <button className="db-gcard" onClick={(e) => onOpen(e.ctrlKey || e.metaKey ? 'page' : 'peek')}>
      {cover !== 'none' && (
        <div className="db-gcover">
          {cover === 'banner' ? <Cover banner={row.banner} /> : <div className="db-gpreview">{contentPreview(row.content) || <span className="db-empty-val">Empty page</span>}</div>}
        </div>
      )}
      <div className="db-gbody">
        <div className="db-card-title">{row.icon && <RowIcon row={row} size={15} />}<span className={row.title ? '' : 'db-empty-val'}>{row.title || 'Untitled'}</span></div>
        {props.map((p) => { const v = getValue(row, p); return isEmptyValue(v) ? null : <div key={p.id} className="db-card-prop"><ValueView prop={p} value={v} wrap /></div>; })}
      </div>
    </button>
  );
});

function Cover({ banner }: { banner: Banner }) {
  const url = useAssetUrl(banner?.type === 'image' ? banner.assetId : null);
  if (!banner) return <div className="db-cover-fill db-cover-none"><Lucide name="Image" size={18} strokeWidth={1.4} /></div>;
  if (banner.type === 'image') return <img className="db-cover-fill" src={url} style={{ objectPosition: `50% ${banner.offsetY}%` }} alt="" draggable={false} />;
  if (banner.type === 'gradient') return <div className="db-cover-fill" style={{ background: banner.css }} />;
  return BannerArt
    ? <Suspense fallback={<PresetFallback preset={banner.name} />}><div className="db-cover-fill"><BannerArt preset={banner.name} /></div></Suspense>
    : <PresetFallback preset={banner.name} />;
}

/** Plain-text preview of TipTap JSON. */
export function contentPreview(content: unknown, max = 220): string {
  let out = '';
  const walk = (n: unknown) => {
    if (out.length > max || !n || typeof n !== 'object') return;
    const node = n as { type?: string; text?: string; content?: unknown[] };
    if (node.text) out += node.text;
    if (Array.isArray(node.content)) { node.content.forEach(walk); if (node.type && node.type !== 'text' && !['doc', 'listItem', 'taskItem'].includes(node.type)) out += '\n'; }
  };
  walk(content);
  return out.trim().slice(0, max);
}
