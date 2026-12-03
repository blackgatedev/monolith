import { memo, useEffect, useState, type CSSProperties } from 'react';
import type { BannerPreset } from '@monolith/shared';
import { presetFallbackCss } from './presets';
import { cachedStill, queueStill } from './renderer';
import { BannerArt } from './BannerArt';
import './art.css';

export interface BannerThumbProps {
  preset: BannerPreset;
  /** Render size in CSS px; the image is rendered at 2x. Default 192×72. */
  width?: number;
  height?: number;
  /** Play the live animation on top of the still (e.g. while hovered). Off by default: stills are free. */
  live?: boolean;
  className?: string;
  style?: CSSProperties;
}

/** Static, cached snapshot of a preset for galleries and pickers (optionally animated on demand). */
export const BannerThumb = memo(function BannerThumb({ preset, width = 192, height = 72, live = false, className, style }: BannerThumbProps) {
  const rw = Math.round(width * 2);
  const rh = Math.round(height * 2);
  const [src, setSrc] = useState<string | null>(() => cachedStill(preset, rw, rh) ?? null);
  useEffect(() => {
    const hit = cachedStill(preset, rw, rh);
    if (hit) {
      setSrc(hit);
      return;
    }
    setSrc(null);
    // queued: a gallery of thumbs compiles a few programs per frame instead of stalling the first paint
    return queueStill(preset, rw, rh, setSrc);
  }, [preset, rw, rh]);
  const cls = ['mn-thumb', className].filter(Boolean).join(' ');
  const box: CSSProperties = { width, height, borderRadius: 'var(--r-sm)', overflow: 'hidden', ...style };
  const still = src ? (
    <img className={cls} src={src} alt="" draggable={false} decoding="async" style={box} />
  ) : (
    <div className={cls} style={{ ...box, background: `${presetFallbackCss(preset)}, var(--bg)` }} />
  );
  if (!live) return still;
  return (
    <div className="mn-thumb-live" style={{ position: 'relative', width: box.width, height: box.height }}>
      {still}
      <BannerArt preset={preset} height="100%" feather={false} className="mn-thumb-live__art" />
    </div>
  );
});
