import { memo, useEffect, useState, type CSSProperties } from 'react';
import type { BannerPreset } from '@monolith/shared';
import { FALLBACK_CSS } from './shaders';
import { renderStill } from './renderer';
import './art.css';

export interface BannerThumbProps {
  preset: BannerPreset;
  /** Render size in CSS px; the image is rendered at 2x. Default 192×72. */
  width?: number;
  height?: number;
  className?: string;
  style?: CSSProperties;
}

/** Static, cached snapshot of a preset for galleries and pickers. */
export const BannerThumb = memo(function BannerThumb({ preset, width = 192, height = 72, className, style }: BannerThumbProps) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    // defer so a gallery of thumbs doesn't block the first paint
    const id = requestAnimationFrame(() => {
      const url = renderStill(preset, Math.round(width * 2), Math.round(height * 2));
      if (!cancelled) setSrc(url);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(id);
    };
  }, [preset, width, height]);
  const box: CSSProperties = { width, height, borderRadius: 'var(--r-sm)', overflow: 'hidden', ...style };
  return src ? (
    <img className={['mn-thumb', className].filter(Boolean).join(' ')} src={src} alt="" draggable={false} style={box} />
  ) : (
    <div className={['mn-thumb', className].filter(Boolean).join(' ')} style={{ ...box, background: `${FALLBACK_CSS[preset]}, var(--bg)` }} />
  );
});
