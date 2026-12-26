// Icon picker: Emoji (search + categories), Icons (all lucide, virtualized, colorable), Upload, Remove.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { icons, Smile, Leaf, Utensils, Plane, Lightbulb, Hash, Flag, Dumbbell, Search, Shuffle, Upload, Trash2, Clock } from 'lucide-react';
import type { Icon } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { Popover, type PopoverProps } from './Popover';
import { VirtualList, chunk } from './VirtualGrid';
import { toast } from './Toast';
import './ui.css';
import { IS_TOUCH } from '@/lib/platform';

type Tab = 'emoji' | 'icons' | 'upload';
interface EmojiItem { e: string; n: string }
interface EmojiGroup { name: string; slug: string; items: EmojiItem[] }

let emojiCache: Promise<EmojiGroup[]> | null = null;
function loadEmoji(): Promise<EmojiGroup[]> {
  emojiCache ??= import('unicode-emoji-json/data-by-group.json').then((m) => {
    const raw = ((m as { default?: unknown }).default ?? m) as { name: string; slug: string; emojis: { emoji: string; name: string }[] }[];
    return raw.filter((g) => g.slug !== 'component').map((g) => ({ name: g.name, slug: g.slug, items: g.emojis.map((x) => ({ e: x.emoji, n: x.name })) }));
  });
  return emojiCache;
}

const GROUP_ICON: Record<string, React.ComponentType<{ size?: number; strokeWidth?: number }>> = {
  smileys_emotion: Smile, people_body: Smile, animals_nature: Leaf, food_drink: Utensils, travel_places: Plane,
  activities: Dumbbell, objects: Lightbulb, symbols: Hash, flags: Flag,
};

export const ICON_COLORS: { name: string; value: string | undefined }[] = [
  { name: 'Default', value: undefined },
  { name: 'White', value: 'var(--text)' },
  { name: 'Gray', value: 'var(--text-3)' },
  { name: 'Brown', value: 'var(--tag-brown-fg)' },
  { name: 'Orange', value: 'var(--tag-orange-fg)' },
  { name: 'Yellow', value: 'var(--tag-yellow-fg)' },
  { name: 'Green', value: 'var(--tag-green-fg)' },
  { name: 'Blue', value: 'var(--tag-blue-fg)' },
  { name: 'Purple', value: 'var(--tag-purple-fg)' },
  { name: 'Pink', value: 'var(--tag-pink-fg)' },
  { name: 'Red', value: 'var(--tag-red-fg)' },
];

const ICON_NAMES = Object.keys(icons);
const RECENT_KEY = 'mono.recentEmoji';
const COLS = 9;
const CELL = 34;
const GRID_H = 286;

function readRecent(): string[] {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as string[]; } catch { return []; }
}
function pushRecent(e: string) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([e, ...readRecent().filter((x) => x !== e)].slice(0, 18))); } catch { /* ignore */ }
}

export function IconPicker({ value, onChange, onClose, spaceId, allowRemove = true }: {
  value?: Icon; onChange: (icon: Icon) => void; onClose?: () => void; spaceId: string; allowRemove?: boolean;
}) {
  const [tab, setTab] = useState<Tab>(value?.type === 'lucide' ? 'icons' : 'emoji');
  const [q, setQ] = useState('');
  const pick = (i: Icon) => { onChange(i); onClose?.(); };

  return (
    <div className="mono-picker" style={{ width: COLS * CELL + 24 }}>
      <div className="mono-picker-tabs">
        {(['emoji', 'icons', 'upload'] as Tab[]).map((t) => (
          <button key={t} className={`mono-picker-tab ${tab === t ? 'active' : ''}`} onClick={() => { setTab(t); setQ(''); }}>
            {t === 'emoji' ? 'Emoji' : t === 'icons' ? 'Icons' : 'Upload'}
          </button>
        ))}
        <span style={{ flex: 1 }} />
        {allowRemove && value && (
          <button className="mono-picker-tab" onClick={() => pick(null)}><Trash2 size={13} strokeWidth={1.7} /> Remove</button>
        )}
      </div>
      {tab !== 'upload' && (
        <div className="mono-picker-search">
          <Search size={14} strokeWidth={1.7} />
          <input autoFocus={!IS_TOUCH} placeholder={tab === 'emoji' ? 'Search emoji' : `Search ${ICON_NAMES.length.toLocaleString()} icons`} value={q} onChange={(e) => setQ(e.target.value)} />
          <button
            className="mono-iconbtn" title="Random" aria-label="Random"
            onClick={async () => {
              if (tab === 'icons') pick({ type: 'lucide', name: ICON_NAMES[Math.floor(Math.random() * ICON_NAMES.length)]! });
              else { const g = await loadEmoji(); const all = g.flatMap((x) => x.items); pick({ type: 'emoji', value: all[Math.floor(Math.random() * all.length)]!.e }); }
            }}
          ><Shuffle size={14} strokeWidth={1.7} /></button>
        </div>
      )}
      {tab === 'emoji' && <EmojiTab q={q} onPick={(e) => { pushRecent(e); pick({ type: 'emoji', value: e }); }} />}
      {tab === 'icons' && <IconsTab q={q} value={value} onPick={pick} />}
      {tab === 'upload' && <UploadTab spaceId={spaceId} onPick={pick} />}
    </div>
  );
}

type Row = { kind: 'h'; label: string; slug: string } | { kind: 'e'; items: EmojiItem[] };

function EmojiTab({ q, onPick }: { q: string; onPick: (e: string) => void }) {
  const [groups, setGroups] = useState<EmojiGroup[] | null>(null);
  const [jump, setJump] = useState<{ slug: string; n: number } | null>(null);
  useEffect(() => { void loadEmoji().then(setGroups); }, []);

  const rows = useMemo<Row[]>(() => {
    if (!groups) return [];
    const needle = q.trim().toLowerCase();
    if (needle) {
      const hits = groups.flatMap((g) => g.items).filter((x) => x.n.includes(needle));
      return hits.length ? chunk(hits, COLS).map((items) => ({ kind: 'e', items })) : [];
    }
    const out: Row[] = [];
    const recent = readRecent();
    if (recent.length) {
      out.push({ kind: 'h', label: 'Recent', slug: 'recent' });
      chunk(recent.map((e) => ({ e, n: e })), COLS).forEach((items) => out.push({ kind: 'e', items }));
    }
    for (const g of groups) {
      out.push({ kind: 'h', label: g.name, slug: g.slug });
      chunk(g.items, COLS).forEach((items) => out.push({ kind: 'e', items }));
    }
    return out;
  }, [groups, q]);

  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!jump) return;
    const idx = rows.findIndex((r) => r.kind === 'h' && r.slug === jump.slug);
    const sc = wrap.current?.querySelector<HTMLDivElement>('.mono-vlist');
    if (sc && idx >= 0) sc.scrollTo({ top: idx * CELL });
  }, [jump, rows]);

  if (!groups) return <div className="mono-picker-empty" style={{ height: GRID_H }}>Loading emoji…</div>;
  return (
    <div ref={wrap}>
      {rows.length ? (
        <VirtualList
          className="mono-vlist mono-picker-grid" rows={rows} rowHeight={CELL} height={GRID_H} resetKey={q}
          renderRow={(r) => r.kind === 'h'
            ? <div className="mono-picker-h">{r.label}</div>
            : <div className="mono-picker-row">{r.items.map((x) => (
              <button key={x.e} className="mono-picker-cell emoji" title={x.n} onClick={() => onPick(x.e)}>{x.e}</button>
            ))}</div>}
        />
      ) : <div className="mono-picker-empty" style={{ height: GRID_H }}>No emoji match “{q}”.</div>}
      {!q && (
        <div className="mono-picker-cats">
          <button className="mono-iconbtn" title="Recent" onClick={() => setJump({ slug: 'recent', n: Date.now() })}><Clock size={15} strokeWidth={1.6} /></button>
          {groups.map((g) => {
            const I = GROUP_ICON[g.slug] ?? Hash;
            return <button key={g.slug} className="mono-iconbtn" title={g.name} onClick={() => setJump({ slug: g.slug, n: Date.now() })}><I size={15} strokeWidth={1.6} /></button>;
          })}
        </div>
      )}
    </div>
  );
}

const IconCell = memo(function IconCell({ name, color, onPick }: { name: string; color?: string; onPick: (n: string) => void }) {
  const L = (icons as Record<string, React.ComponentType<{ size?: number; strokeWidth?: number }>>)[name];
  if (!L) return null;
  return (
    <button className="mono-picker-cell" title={name} onClick={() => onPick(name)} style={{ color: color ?? 'var(--text-2)' }}>
      <L size={18} strokeWidth={1.6} />
    </button>
  );
});

function IconsTab({ q, value, onPick }: { q: string; value?: Icon; onPick: (i: Icon) => void }) {
  const [color, setColor] = useState<string | undefined>(value?.type === 'lucide' ? value.color : undefined);
  const names = useMemo(() => {
    const n = q.trim().toLowerCase().replace(/[\s-_]/g, '');
    return n ? ICON_NAMES.filter((x) => x.toLowerCase().includes(n)) : ICON_NAMES;
  }, [q]);
  const rows = useMemo(() => chunk(names, COLS), [names]);
  const pick = (name: string) => onPick({ type: 'lucide', name, ...(color ? { color } : {}) });
  return (
    <div>
      <div className="mono-picker-colors">
        {ICON_COLORS.map((c) => (
          <button
            key={c.name} title={c.name} aria-label={c.name}
            className={`mono-swatch ${color === c.value ? 'active' : ''}`}
            style={{ background: c.value ?? 'var(--text-2)' }}
            onClick={() => setColor(c.value)}
          />
        ))}
      </div>
      {rows.length ? (
        <VirtualList
          className="mono-vlist mono-picker-grid" rows={rows} rowHeight={CELL} height={GRID_H - 34} resetKey={q}
          renderRow={(r) => <div className="mono-picker-row">{r.map((n) => <IconCell key={n} name={n} color={color} onPick={pick} />)}</div>}
        />
      ) : <div className="mono-picker-empty" style={{ height: GRID_H - 34 }}>No icons match “{q}”.</div>}
    </div>
  );
}

function UploadTab({ spaceId, onPick }: { spaceId: string; onPick: (i: Icon) => void }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    const files = await bridge.win.pickFile({ accept: ['image/*', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'] });
    const f = files[0];
    if (!f) return;
    if (f.bytes.byteLength > 5 * 1024 * 1024) { toast.error('Icons must be 5 MB or smaller'); return; }
    setBusy(true);
    try {
      const a = await bridge.assets.put({ spaceId, name: f.name, mime: f.mime, bytes: f.bytes });
      onPick({ type: 'image', assetId: a.id });
    } catch (e) { toast.error(`Upload failed: ${e instanceof Error ? e.message : e}`); } finally { setBusy(false); }
  };
  return (
    <div className="mono-picker-upload" style={{ height: GRID_H }}>
      <button className="mono-dropzone" onClick={go} disabled={busy}>
        <Upload size={20} strokeWidth={1.5} />
        <span>{busy ? 'Uploading…' : 'Choose an image'}</span>
        <small>Square images look best · PNG, JPG, GIF, SVG up to 5 MB</small>
      </button>
    </div>
  );
}

/** Convenience: IconPicker inside a Popover. */
export function IconPickerPopover({ open, anchor, onClose, placement, ...rest }: Pick<PopoverProps, 'open' | 'anchor' | 'onClose' | 'placement'> & {
  value?: Icon; onChange: (icon: Icon) => void; spaceId: string; allowRemove?: boolean;
}) {
  return (
    <Popover open={open} anchor={anchor} onClose={onClose} placement={placement} className="mono-popover-picker">
      <IconPicker {...rest} onClose={onClose} />
    </Popover>
  );
}
