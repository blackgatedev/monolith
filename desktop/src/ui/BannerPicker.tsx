// Banner picker: sectioned preset gallery (stills, animated on hover), gradients, upload, remove.
import { lazy, memo, Suspense, useMemo, useState, type ComponentType, type CSSProperties } from 'react';
import { Upload, Trash2 } from 'lucide-react';
import type { Banner, BannerPreset } from '@monolith/shared';
import { BANNER_PRESETS as PRESET_META, presetFallbackCss, type BannerPresetMeta, type BannerTone } from '@/art/presets';
import { bridge } from '@/lib/bridge';
import { Popover, type PopoverProps } from './Popover';
import { BANNER_GRADIENTS } from './Banner';
import { toast } from './Toast';
import './ui.css';

type Tab = 'presets' | 'gradients' | 'upload';
type ToneFilter = 'all' | BannerTone;

const label = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const MAX_BANNER_BYTES = 20 * 1024 * 1024;
const TILE_W = 144;
const TILE_H = 58;

type ThumbProps = { preset: BannerPreset; width?: number; height?: number; live?: boolean; style?: CSSProperties };
// the renderer + shaders stay out of the main bundle until a picker opens
const Thumb: ComponentType<ThumbProps> = lazy(async () => ({ default: (await import('@/art/BannerThumb')).BannerThumb }));

/** Sniff image type from magic bytes when the picker couldn't tell (e.g. a .gif renamed, or no extension). */
function sniffImageMime(b: Uint8Array, fallback: string): string {
  if (fallback && fallback !== 'application/octet-stream') return fallback;
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return fallback || 'application/octet-stream';
}

export function BannerPicker({ value, onChange, onClose, spaceId, allowRemove = true }: {
  value?: Banner; onChange: (b: Banner) => void; onClose?: () => void; spaceId: string; allowRemove?: boolean;
}) {
  const [tab, setTab] = useState<Tab>(value?.type === 'gradient' ? 'gradients' : value?.type === 'image' ? 'upload' : 'presets');
  const [busy, setBusy] = useState(false);
  const pick = (b: Banner) => { onChange(b); onClose?.(); };

  const upload = async () => {
    const f = (await bridge.win.pickFile({ accept: ['image/*', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif'] }))[0];
    if (!f) return;
    if (f.bytes.byteLength > MAX_BANNER_BYTES) { toast.error('Banners must be 20 MB or smaller'); return; }
    setBusy(true);
    try {
      // bytes are stored verbatim (no re-encode), so animated GIF/WebP banners keep playing
      const a = await bridge.assets.put({ spaceId, name: f.name, mime: sniffImageMime(f.bytes, f.mime), bytes: f.bytes });
      pick({ type: 'image', assetId: a.id, offsetY: 50 });
    } catch (e) { toast.error(`Upload failed: ${e instanceof Error ? e.message : e}`); } finally { setBusy(false); }
  };

  return (
    <div className="mono-picker" style={{ width: 492 }}>
      <div className="mono-picker-tabs">
        {(['presets', 'gradients', 'upload'] as Tab[]).map((t) => (
          <button key={t} className={`mono-picker-tab ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>{label(t)}</button>
        ))}
        <span style={{ flex: 1 }} />
        {allowRemove && value && <button className="mono-picker-tab" onClick={() => pick(null)}><Trash2 size={13} strokeWidth={1.7} /> Remove</button>}
      </div>
      {tab === 'presets' && <PresetGallery value={value} onPick={pick} />}
      {tab === 'gradients' && (
        <div className="mono-banner-grid">
          {BANNER_GRADIENTS.map((g) => (
            <button key={g.name} className={`mono-banner-tile ${value?.type === 'gradient' && value.css === g.css ? 'active' : ''}`} onClick={() => pick({ type: 'gradient', css: g.css })}>
              <div className="mono-banner-tile-art" style={{ background: g.css }} />
              <span>{g.name}</span>
            </button>
          ))}
        </div>
      )}
      {tab === 'upload' && (
        <div className="mono-picker-upload" style={{ height: 220 }}>
          <button className="mono-dropzone" onClick={upload} disabled={busy}>
            <Upload size={20} strokeWidth={1.5} />
            <span>{busy ? 'Uploading…' : 'Upload an image'}</span>
            <small>PNG, JPG, WebP or animated GIF up to 20 MB. Wide images work best (1600 px or more); you can reposition it afterwards.</small>
          </button>
        </div>
      )}
    </div>
  );
}

const TONES: { id: ToneFilter; name: string }[] = [{ id: 'all', name: 'All' }, { id: 'mono', name: 'Mono' }, { id: 'color', name: 'Color' }];
const SECTIONS: { group: BannerPresetMeta['group']; title: string }[] = [{ group: 'animated', title: 'Animated' }, { group: 'classic', title: 'Classic' }];

function PresetGallery({ value, onPick }: { value?: Banner; onPick: (b: Banner) => void }) {
  const [tone, setTone] = useState<ToneFilter>('all');
  const [hover, setHover] = useState<BannerPreset | null>(null);
  const active = value?.type === 'preset' ? value.name : null;
  const sections = useMemo(
    () => SECTIONS.map((s) => ({ ...s, items: PRESET_META.filter((p) => p.group === s.group && (tone === 'all' || p.tone === tone)) })).filter((s) => s.items.length),
    [tone],
  );
  return (
    <div className="mono-bp">
      <div className="mono-bp-bar" role="tablist" aria-label="Filter banners">
        {TONES.map((t) => (
          <button key={t.id} role="tab" aria-selected={tone === t.id} className={`mono-bp-chip ${tone === t.id ? 'active' : ''}`} onClick={() => setTone(t.id)}>{t.name}</button>
        ))}
        <span className="mono-bp-hint">{hover ? PRESET_META.find((p) => p.name === hover)?.hint : 'Hover to preview motion'}</span>
      </div>
      <div className="mono-bp-scroll" onMouseLeave={() => setHover(null)}>
        {sections.map((s) => (
          <section key={s.group} className="mono-bp-section">
            <div className="mono-bp-h"><span>{s.title}</span><span className="mono-bp-count">{s.items.length}</span></div>
            <div className="mono-bp-grid">
              {s.items.map((p) => (
                <PresetTile key={p.name} meta={p} active={active === p.name} live={hover === p.name} onHover={setHover} onPick={onPick} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

const PresetTile = memo(function PresetTile({ meta, active, live, onHover, onPick }: {
  meta: BannerPresetMeta; active: boolean; live: boolean; onHover: (p: BannerPreset | null) => void; onPick: (b: Banner) => void;
}) {
  const fill = { width: '100%', height: '100%' };
  return (
    <button
      className={`mono-bp-tile ${active ? 'active' : ''}`}
      title={meta.hint}
      aria-label={`${meta.label}: ${meta.hint}`}
      aria-pressed={active}
      onMouseEnter={() => onHover(meta.name)}
      onFocus={() => onHover(meta.name)}
      onClick={() => onPick({ type: 'preset', name: meta.name })}
    >
      <div className="mono-bp-art">
        <Suspense fallback={<div style={{ ...fill, background: `${presetFallbackCss(meta.name)}, var(--bg)` }} />}>
          <Thumb preset={meta.name} width={TILE_W} height={TILE_H} live={live} style={fill} />
        </Suspense>
      </div>
      <span className="mono-bp-label">
        {meta.label}
        {meta.tone === 'color' && <i className="mono-bp-dot" aria-hidden />}
      </span>
    </button>
  );
});

export function BannerPickerPopover({ open, anchor, onClose, placement, ...rest }: Pick<PopoverProps, 'open' | 'anchor' | 'onClose' | 'placement'> & {
  value?: Banner; onChange: (b: Banner) => void; spaceId: string; allowRemove?: boolean;
}) {
  return (
    <Popover open={open} anchor={anchor} onClose={onClose} placement={placement} className="mono-popover-picker">
      <BannerPicker {...rest} onClose={onClose} />
    </Popover>
  );
}
