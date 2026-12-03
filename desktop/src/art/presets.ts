// Banner preset metadata. Tiny and dependency-free on purpose: pickers and fallbacks import it eagerly,
// while the shaders/renderer stay lazy. Names come from the shared BANNER_PRESET_NAMES (single source of truth).
import { BANNER_PRESET_NAMES, type BannerPreset } from '@monolith/shared';

export type BannerGroup = 'animated' | 'classic';
export type BannerTone = 'mono' | 'color';

export interface BannerPresetMeta {
  name: BannerPreset;
  label: string;
  /** One-line description for pickers/tooltips. */
  hint: string;
  group: BannerGroup;
  tone: BannerTone;
  /** CSS painted before the first GL frame, and when WebGL2 is unavailable. */
  css: string;
}

type Meta = Omit<BannerPresetMeta, 'name'>;
const rg = (w: number, h: number, x: number, y: number, c: string, stop = 65) => `radial-gradient(${w}% ${h}% at ${x}% ${y}%, ${c}, transparent ${stop}%)`;

const META: Record<BannerPreset, Meta> = {
  // ── animated ────────────────────────────────────────────────────────────
  chrome: { label: 'Chrome', hint: 'Liquid metal blobs merging and parting', group: 'animated', tone: 'mono', css: rg(50, 70, 62, 42, 'rgba(225,232,245,0.16)') },
  borealis: { label: 'Borealis', hint: 'Northern lights in green and violet', group: 'animated', tone: 'color', css: `${rg(70, 50, 62, 30, 'rgba(90,255,170,0.14)')}, ${rg(60, 40, 75, 10, 'rgba(160,110,255,0.12)')}` },
  silk: { label: 'Silk', hint: 'Twisting ribbons of pearl and rose', group: 'animated', tone: 'color', css: rg(70, 50, 65, 40, 'rgba(255,215,205,0.14)') },
  synthwave: { label: 'Synthwave', hint: 'A slatted sun over a running grid', group: 'animated', tone: 'color', css: `${rg(22, 40, 72, 30, 'rgba(255,150,110,0.22)')}, ${rg(70, 30, 70, 50, 'rgba(255,70,170,0.14)')}` },
  warp: { label: 'Warp', hint: 'Stars streaming past at light speed', group: 'animated', tone: 'mono', css: rg(40, 60, 70, 45, 'rgba(220,230,255,0.14)') },
  ocean: { label: 'Night sea', hint: 'Moonlight glittering on slow swells', group: 'animated', tone: 'color', css: `${rg(14, 30, 72, 20, 'rgba(235,240,255,0.22)')}, ${rg(20, 60, 72, 70, 'rgba(160,190,255,0.12)')}` },
  lava: { label: 'Lava lamp', hint: 'Warm wax rising and falling', group: 'animated', tone: 'color', css: `${rg(40, 60, 70, 60, 'rgba(255,110,60,0.18)')}, ${rg(40, 50, 55, 25, 'rgba(255,60,140,0.12)')}` },
  galaxy: { label: 'Galaxy', hint: 'A spiral turning around a golden core', group: 'animated', tone: 'color', css: `${rg(18, 30, 70, 45, 'rgba(255,220,170,0.22)')}, ${rg(50, 40, 70, 45, 'rgba(150,180,255,0.12)')}` },
  rain: { label: 'Rain', hint: 'Drops on glass over city bokeh', group: 'animated', tone: 'color', css: `${rg(30, 40, 60, 40, 'rgba(255,190,120,0.12)')}, ${rg(30, 40, 82, 30, 'rgba(110,200,255,0.12)')}` },
  caustics: { label: 'Caustics', hint: 'Sunlight dancing on a pool floor', group: 'animated', tone: 'color', css: rg(70, 70, 65, 35, 'rgba(110,220,240,0.16)') },
  fireflies: { label: 'Fireflies', hint: 'Soft lights drifting in the dark', group: 'animated', tone: 'color', css: rg(60, 60, 70, 50, 'rgba(220,255,140,0.12)') },
  tunnel: { label: 'Neon tunnel', hint: 'Rings of light rushing toward you', group: 'animated', tone: 'color', css: `${rg(40, 60, 68, 45, 'rgba(80,220,255,0.14)')}, ${rg(60, 80, 68, 45, 'rgba(255,80,200,0.10)', 75)}` },
  ink: { label: 'Ink', hint: 'Pale ink blooming through water', group: 'animated', tone: 'mono', css: rg(60, 70, 68, 30, 'rgba(210,220,240,0.14)') },
  flow: { label: 'Flow', hint: 'Light tracing a slow current', group: 'animated', tone: 'mono', css: 'repeating-linear-gradient(172deg, rgba(255,255,255,0.05) 0 1px, transparent 1px 10px)' },
  planet: { label: 'Planet', hint: 'A wireframe world turning in orbit', group: 'animated', tone: 'mono', css: rg(24, 60, 72, 50, 'rgba(255,255,255,0.14)') },
  sunset: { label: 'Sunset', hint: 'Clouds drifting across a low sun', group: 'animated', tone: 'color', css: `${rg(30, 50, 76, 70, 'rgba(255,160,90,0.24)')}, linear-gradient(180deg, rgba(70,60,140,0.16), rgba(255,120,90,0.12) 70%, transparent)` },
  plasma: { label: 'Plasma', hint: 'Slow interference in violet and teal', group: 'animated', tone: 'color', css: `${rg(50, 60, 60, 35, 'rgba(150,90,255,0.14)')}, ${rg(40, 60, 85, 50, 'rgba(60,220,210,0.12)')}` },
  smoke: { label: 'Smoke', hint: 'Wisps curling up into the light', group: 'animated', tone: 'mono', css: rg(50, 80, 72, 60, 'rgba(255,255,255,0.12)') },
  cascade: { label: 'Cascade', hint: 'Columns of falling glyph light', group: 'animated', tone: 'color', css: 'repeating-linear-gradient(90deg, rgba(170,230,255,0.06) 0 2px, transparent 2px 14px)' },
  contour: { label: 'Contour', hint: 'Topographic lines over shifting peaks', group: 'animated', tone: 'mono', css: 'repeating-radial-gradient(80% 90% at 72% 40%, rgba(255,255,255,0.06) 0 1px, transparent 1px 16px)' },
  crystal: { label: 'Crystal', hint: 'Light splitting through cut glass', group: 'animated', tone: 'color', css: `${rg(40, 60, 70, 40, 'rgba(200,180,255,0.14)')}, ${rg(30, 50, 80, 30, 'rgba(150,255,230,0.10)')}` },
  eclipse: { label: 'Eclipse', hint: 'A corona breathing around a dark sun', group: 'animated', tone: 'mono', css: rg(22, 50, 70, 45, 'rgba(255,245,230,0.18)') },
  opal: { label: 'Opal', hint: 'Iridescent film swirling like oil', group: 'animated', tone: 'color', css: `${rg(50, 60, 65, 40, 'rgba(120,255,220,0.12)')}, ${rg(40, 50, 80, 30, 'rgba(255,140,220,0.12)')}` },
  orbit: { label: 'Orbit', hint: 'An orrery of hairline ellipses', group: 'animated', tone: 'mono', css: rg(30, 50, 70, 50, 'rgba(255,255,255,0.12)') },
  // ── classic ─────────────────────────────────────────────────────────────
  dune: {
    label: 'Dune', hint: 'Silk ribbons over a rim-lit crest', group: 'classic', tone: 'mono',
    css: 'radial-gradient(120% 90% at 78% 30%, rgba(255,255,255,0.16), transparent 45%), radial-gradient(60% 40% at 85% 42%, rgba(255,255,255,0.10), transparent 70%)',
  },
  monolith: {
    label: 'Monolith', hint: 'The brand’s two sweeping arcs', group: 'classic', tone: 'mono',
    css: 'radial-gradient(120% 70% at 50% -10%, rgba(255,255,255,0.10), transparent 55%), radial-gradient(120% 70% at 50% 120%, rgba(255,255,255,0.08), transparent 55%)',
  },
  aurora: { label: 'Aurora', hint: 'Slow curtains of light', group: 'classic', tone: 'mono', css: 'radial-gradient(90% 60% at 60% 30%, rgba(220,230,245,0.14), transparent 60%)' },
  nebula: { label: 'Nebula', hint: 'Drifting dust and distant stars', group: 'classic', tone: 'mono', css: 'radial-gradient(70% 70% at 72% 38%, rgba(255,255,255,0.13), transparent 65%)' },
  tide: { label: 'Tide', hint: 'Topographic water lines', group: 'classic', tone: 'mono', css: 'repeating-linear-gradient(175deg, rgba(255,255,255,0.05) 0 1px, transparent 1px 14px)' },
  ember: { label: 'Ember', hint: 'Sparks rising from a low glow', group: 'classic', tone: 'mono', css: 'radial-gradient(60% 70% at 74% 105%, rgba(255,226,196,0.18), transparent 70%)' },
  mist: { label: 'Mist', hint: 'Layered fog, lit from above', group: 'classic', tone: 'mono', css: 'radial-gradient(80% 70% at 80% 0%, rgba(255,255,255,0.12), transparent 70%)' },
  grid: { label: 'Grid', hint: 'A lit horizon and a lone monolith', group: 'classic', tone: 'mono', css: 'radial-gradient(60% 20% at 70% 46%, rgba(255,255,255,0.16), transparent 70%)' },
};

export const BANNER_PRESETS: readonly BannerPresetMeta[] = BANNER_PRESET_NAMES.map((name) => ({ name, ...META[name] }));

/** Metadata for a preset name; unknown names (from a newer client) resolve to 'dune'. */
export function presetMeta(name: string | undefined | null): BannerPresetMeta {
  const key = (name && Object.hasOwn(META, name) ? name : 'dune') as BannerPreset;
  return { name: key, ...META[key] };
}

/** Fallback CSS for a preset (tolerates unknown names). */
export const presetFallbackCss = (name: string | undefined | null): string => presetMeta(name).css;
