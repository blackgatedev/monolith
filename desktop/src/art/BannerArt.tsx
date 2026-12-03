import { memo, useEffect, useRef, useState, type CSSProperties } from 'react';
import type { BannerPreset } from '@monolith/shared';
import { presetFallbackCss } from './presets';
import { getRenderer, scheduler, type BannerInstance } from './renderer';
import './art.css';

export interface BannerArtProps {
  preset: BannerPreset;
  /** CSS height (px number or any CSS length). Default 240. */
  height?: number | string;
  /** Slow drift. Default true. Always static under reduced motion. */
  animated?: boolean;
  /** Feather the bottom edge into the surface below. Default true. */
  feather?: boolean;
  /** Render a fixed moment (seconds) instead of the live clock. */
  time?: number;
  /** Offsets the animation so two banners of one preset don't move in lockstep. */
  seed?: number;
  className?: string;
  style?: CSSProperties;
}

/** Bottom fraction of the banner that melts into the page. */
const FEATHER = 0.42;

function renderScale() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  // soft light tolerates a sub-native buffer; keep hairlines crisp on 1x screens
  return Math.max(0.85, dpr * 0.62);
}

/** Procedural, resolution-independent banner. One shared GL context renders all of them. */
export const BannerArt = memo(function BannerArt({
  preset,
  height = 240,
  animated = true,
  feather = true,
  time,
  seed = 0,
  className,
  style,
}: BannerArtProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const instRef = useRef<BannerInstance | null>(null);
  const [failed, setFailed] = useState(false);
  const [live, setLive] = useState(false);

  // mount once per canvas
  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    if (!getRenderer().ok) {
      setFailed(true);
      return;
    }
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) {
      setFailed(true);
      return;
    }
    const inst: BannerInstance = {
      canvas,
      ctx,
      preset,
      seed,
      animated: animated && time === undefined,
      feather: feather ? FEATHER : 0,
      visible: true,
      dirty: true,
      last: 0,
      w: 1,
      h: 1,
      drawnOnce: false,
      onFail: () => setFailed(true),
      onFirst: () => setLive(true),
    };
    instRef.current = inst;
    const s = scheduler.get();

    const resize = () => {
      const r = host.getBoundingClientRect();
      const k = renderScale();
      const w = Math.max(1, Math.round(r.width * k));
      const h = Math.max(1, Math.round(r.height * k));
      if (w !== inst.w || h !== inst.h) {
        inst.w = w;
        inst.h = h;
        canvas.width = w;
        canvas.height = h;
        inst.dirty = true;
        s.kick();
      }
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    const io = new IntersectionObserver(
      ([e]) => {
        inst.visible = !!e?.isIntersecting;
        if (inst.visible) s.kick();
      },
      { rootMargin: '64px' },
    );
    io.observe(host);
    s.add(inst);
    return () => {
      ro.disconnect();
      io.disconnect();
      s.remove(inst);
      instRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // prop changes retarget the existing instance without remounting
  useEffect(() => {
    const inst = instRef.current;
    if (!inst) return;
    inst.preset = preset;
    inst.seed = seed;
    inst.animated = animated && time === undefined;
    inst.feather = feather ? FEATHER : 0;
    inst.dirty = true;
    scheduler.get().kick();
  }, [preset, seed, animated, time, feather]);

  return (
    <div
      ref={hostRef}
      className={['mn-banner', !feather && 'mn-banner--no-feather', className].filter(Boolean).join(' ')}
      style={{ height, ...style }}
      data-preset={preset}
      data-live={live && !failed}
      aria-hidden
    >
      <div className="mn-banner__fallback" style={{ background: presetFallbackCss(preset), opacity: live && !failed ? 0 : 1 }} />
      {!failed && <canvas ref={canvasRef} />}
    </div>
  );
});
