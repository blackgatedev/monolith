// Banner picker: live preset gallery, gradients, upload, remove.
import { useState } from 'react';
import { Upload, Trash2 } from 'lucide-react';
import type { Banner } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { Popover, type PopoverProps } from './Popover';
import { BANNER_GRADIENTS, BANNER_PRESETS, PresetArt } from './Banner';
import { toast } from './Toast';
import './ui.css';

type Tab = 'presets' | 'gradients' | 'upload';

const label = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export function BannerPicker({ value, onChange, onClose, spaceId, allowRemove = true }: {
  value?: Banner; onChange: (b: Banner) => void; onClose?: () => void; spaceId: string; allowRemove?: boolean;
}) {
  const [tab, setTab] = useState<Tab>(value?.type === 'gradient' ? 'gradients' : value?.type === 'image' ? 'upload' : 'presets');
  const [busy, setBusy] = useState(false);
  const pick = (b: Banner) => { onChange(b); onClose?.(); };

  const upload = async () => {
    const f = (await bridge.win.pickFile({ accept: ['image/*', '.png', '.jpg', '.jpeg', '.webp', '.gif'] }))[0];
    if (!f) return;
    if (f.bytes.byteLength > 20 * 1024 * 1024) { toast.error('Banners must be 20 MB or smaller'); return; }
    setBusy(true);
    try {
      const a = await bridge.assets.put({ spaceId, name: f.name, mime: f.mime, bytes: f.bytes });
      pick({ type: 'image', assetId: a.id, offsetY: 50 });
    } catch (e) { toast.error(`Upload failed: ${e instanceof Error ? e.message : e}`); } finally { setBusy(false); }
  };

  return (
    <div className="mono-picker" style={{ width: 440 }}>
      <div className="mono-picker-tabs">
        {(['presets', 'gradients', 'upload'] as Tab[]).map((t) => (
          <button key={t} className={`mono-picker-tab ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>{label(t)}</button>
        ))}
        <span style={{ flex: 1 }} />
        {allowRemove && value && <button className="mono-picker-tab" onClick={() => pick(null)}><Trash2 size={13} strokeWidth={1.7} /> Remove</button>}
      </div>
      {tab === 'presets' && (
        <div className="mono-banner-grid">
          {BANNER_PRESETS.map((p) => (
            <button key={p} className={`mono-banner-tile ${value?.type === 'preset' && value.name === p ? 'active' : ''}`} onClick={() => pick({ type: 'preset', name: p })}>
              <div className="mono-banner-tile-art"><PresetArt preset={p} animated={false} /></div>
              <span>{label(p)}</span>
            </button>
          ))}
        </div>
      )}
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
            <small>Wide images work best (1600 px or more). You can reposition it afterwards.</small>
          </button>
        </div>
      )}
    </div>
  );
}

export function BannerPickerPopover({ open, anchor, onClose, placement, ...rest }: Pick<PopoverProps, 'open' | 'anchor' | 'onClose' | 'placement'> & {
  value?: Banner; onChange: (b: Banner) => void; spaceId: string; allowRemove?: boolean;
}) {
  return (
    <Popover open={open} anchor={anchor} onClose={onClose} placement={placement} className="mono-popover-picker">
      <BannerPicker {...rest} onClose={onClose} />
    </Popover>
  );
}
