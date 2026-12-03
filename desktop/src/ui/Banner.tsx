// Renders any Banner union value. Presets come from @/art/BannerArt (intro agent) with a local
// procedural fallback so the shell never shows an empty hero.
import { Component, lazy, memo, Suspense, useEffect, useRef, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import { BANNER_PRESET_NAMES, type Banner, type BannerPreset } from '@monolith/shared';
import { presetFallbackCss } from '@/art/presets';
import { useAssetUrl } from './IconView';
import './ui.css';

export const BANNER_PRESETS: readonly BannerPreset[] = BANNER_PRESET_NAMES;

export const BANNER_GRADIENTS: { name: string; css: string }[] = [
  { name: 'Graphite', css: 'linear-gradient(135deg, #1c1c1c 0%, #0b0b0b 55%, #050505 100%)' },
  { name: 'Moonrise', css: 'radial-gradient(120% 140% at 85% 0%, #3a3a3a 0%, #121212 45%, #070707 100%)' },
  { name: 'Horizon', css: 'linear-gradient(180deg, #050505 0%, #161616 60%, #2b2b2b 100%)' },
  { name: 'Chrome', css: 'linear-gradient(120deg, #0a0a0a 0%, #2a2a2a 38%, #0d0d0d 52%, #1f1f1f 70%, #080808 100%)' },
  { name: 'Eclipse', css: 'radial-gradient(60% 90% at 50% 120%, #4a4a4a 0%, #161616 50%, #060606 100%)' },
  { name: 'Slate', css: 'linear-gradient(160deg, #1a1d22 0%, #0c0d10 60%, #060607 100%)' },
  { name: 'Dusk', css: 'linear-gradient(150deg, #241d1a 0%, #100d0c 55%, #070606 100%)' },
  { name: 'Frost', css: 'radial-gradient(90% 120% at 10% 0%, #2c3236 0%, #101315 50%, #060707 100%)' },
];

type ArtProps = { preset: BannerPreset; className?: string; animated?: boolean; height?: number | string; feather?: boolean };
const artMods = import.meta.glob('/src/art/BannerArt.tsx');
const loadArt = Object.values(artMods)[0];
const LazyArt: ComponentType<ArtProps> | null = loadArt
  ? lazy(async () => {
    const m = (await loadArt()) as { BannerArt?: ComponentType<ArtProps>; default?: ComponentType<ArtProps> };
    return { default: m.BannerArt ?? m.default ?? FallbackArt };
  })
  : null;

class ArtBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

export function PresetArt({ preset, className, animated }: ArtProps) {
  const fb = <FallbackArt preset={preset} className={className} />;
  if (!LazyArt) return fb;
  return (
    <ArtBoundary fallback={fb}>
      <Suspense fallback={fb}><LazyArt preset={preset} className={className} animated={animated} height="100%" feather={false} /></Suspense>
    </ArtBoundary>
  );
}

export const BannerView = memo(function BannerView({ banner, className, animated }: { banner: Banner | undefined; className?: string; animated?: boolean }) {
  if (!banner) return null;
  if (banner.type === 'preset') return <div className={`mono-banner ${className ?? ''}`}><PresetArt preset={banner.name} animated={animated} /></div>;
  if (banner.type === 'gradient') return <div className={`mono-banner ${className ?? ''}`} style={{ background: banner.css }} />;
  return <BannerImage assetId={banner.assetId} offsetY={banner.offsetY} className={className} />;
});

function BannerImage({ assetId, offsetY, className }: { assetId: string; offsetY: number; className?: string }) {
  const url = useAssetUrl(assetId);
  const still = useReducedMotion();
  const pos = `50% ${offsetY}%`;
  return (
    <div className={`mono-banner ${className ?? ''}`}>
      {/* <img> keeps animated GIF/WebP playing; under reduced motion we paint the first frame once instead */}
      {url && (still ? <FrozenImage src={url} position={pos} /> : <img src={url} alt="" draggable={false} decoding="async" style={{ objectPosition: pos }} />)}
    </div>
  );
}

/** First frame of an (possibly animated) image, painted once onto a canvas. object-fit works on canvas too. */
function FrozenImage({ src, position }: { src: string; position: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const img = new Image();
    let dead = false;
    img.onload = () => {
      const c = ref.current;
      if (dead || !c || !img.naturalWidth) return;
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d')?.drawImage(img, 0, 0);
    };
    img.src = src;
    return () => { dead = true; img.onload = null; };
  }, [src]);
  return <canvas ref={ref} style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: position, display: 'block' }} />;
}

const reduceMq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined;
const isReduced = () => typeof document !== 'undefined' && (document.documentElement.dataset.reduceMotion === 'true' || !!reduceMq?.matches);
function subscribeReduced(cb: () => void) {
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-reduce-motion'] });
  reduceMq?.addEventListener?.('change', cb);
  return () => { mo.disconnect(); reduceMq?.removeEventListener?.('change', cb); };
}
/** Live "reduce motion" (app setting via [data-reduce-motion] or the OS preference). */
function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReduced, isReduced, () => false);
}

// ── Local fallback art (monochrome, procedural SVG) ─────────────────────────
export const FallbackArt = memo(function FallbackArt({ preset, className }: { preset: BannerPreset; className?: string }) {
  const common = { className: `mono-fallback-art ${className ?? ''}`, viewBox: '0 0 1600 520', preserveAspectRatio: 'xMidYMid slice' as const };
  switch (preset) {
    case 'dune':
      return (
        <svg {...common}>
          <defs>
            <linearGradient id="fd-a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#fff" stopOpacity="0.55" /><stop offset="0.35" stopColor="#bbb" stopOpacity="0.18" /><stop offset="1" stopColor="#000" stopOpacity="0" /></linearGradient>
            <linearGradient id="fd-b" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#fff" stopOpacity="0" /><stop offset="0.55" stopColor="#fff" stopOpacity="0.9" /><stop offset="1" stopColor="#fff" stopOpacity="0.2" /></linearGradient>
            <linearGradient id="fd-c" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#888" stopOpacity="0.32" /><stop offset="1" stopColor="#000" stopOpacity="0" /></linearGradient>
            <filter id="fd-blur"><feGaussianBlur stdDeviation="6" /></filter>
          </defs>
          <path d="M300 420 C 620 360, 900 230, 1130 150 C 1200 128, 1260 120, 1320 140 C 1420 175, 1520 210, 1600 230 L1600 520 L300 520 Z" fill="url(#fd-a)" />
          <path d="M500 470 C 760 410, 980 330, 1180 250 C 1300 205, 1420 250, 1600 300 L1600 520 L500 520 Z" fill="url(#fd-c)" />
          <path d="M300 420 C 620 360, 900 230, 1130 150 C 1200 128, 1260 120, 1320 140" stroke="url(#fd-b)" strokeWidth="2" fill="none" />
          <path d="M300 420 C 620 360, 900 230, 1130 150 C 1200 128, 1260 120, 1320 140" stroke="url(#fd-b)" strokeWidth="10" fill="none" opacity="0.35" filter="url(#fd-blur)" />
          <path d="M760 400 C 940 330, 1060 300, 1180 250" stroke="#fff" strokeOpacity="0.25" strokeWidth="1.2" fill="none" />
          <path d="M880 470 C 1080 380, 1240 330, 1600 360" stroke="#fff" strokeOpacity="0.12" strokeWidth="1" fill="none" />
        </svg>
      );
    case 'grid':
      return (
        <svg {...common}>
          <defs>
            <pattern id="fg-p" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40" fill="none" stroke="#fff" strokeOpacity="0.08" /></pattern>
            <radialGradient id="fg-m" cx="0.75" cy="0.2" r="0.7"><stop offset="0" stopColor="#fff" /><stop offset="1" stopColor="#000" /></radialGradient>
            <mask id="fg-mask"><rect width="1600" height="520" fill="url(#fg-m)" /></mask>
          </defs>
          <rect width="1600" height="520" fill="url(#fg-p)" mask="url(#fg-mask)" />
        </svg>
      );
    case 'monolith':
      return (
        <svg {...common}>
          <defs>
            <linearGradient id="fm-a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#fff" stopOpacity="0" /><stop offset="0.5" stopColor="#fff" stopOpacity="0.85" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
          </defs>
          <path d="M-50 380 C 400 300, 900 120, 1700 40" stroke="url(#fm-a)" strokeWidth="2" fill="none" />
          <path d="M-50 520 C 600 470, 1100 360, 1700 250" stroke="url(#fm-a)" strokeWidth="1.4" fill="none" opacity="0.6" />
        </svg>
      );
    default: {
      const g: Record<string, string> = {
        aurora: 'radial-gradient(60% 80% at 70% 10%, rgba(255,255,255,.22), transparent 60%), radial-gradient(50% 60% at 40% 0%, rgba(255,255,255,.1), transparent 70%)',
        nebula: 'radial-gradient(40% 70% at 75% 30%, rgba(255,255,255,.18), transparent 70%), radial-gradient(30% 40% at 55% 60%, rgba(255,255,255,.08), transparent 70%)',
        tide: 'repeating-radial-gradient(120% 90% at 80% -10%, rgba(255,255,255,.08) 0 1px, transparent 1px 22px)',
        ember: 'radial-gradient(50% 90% at 80% 100%, rgba(255,220,200,.18), transparent 70%)',
        mist: 'linear-gradient(180deg, rgba(255,255,255,.12), transparent 70%)',
      };
      return <div className={`mono-fallback-art ${className ?? ''}`} style={{ background: g[preset] ?? presetFallbackCss(preset) }} />;
    }
  }
});
