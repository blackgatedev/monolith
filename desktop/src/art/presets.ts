import type { BannerPreset } from '@monolith/shared';

export interface BannerPresetMeta {
  name: BannerPreset;
  label: string;
  /** One-line description for pickers/tooltips. */
  hint: string;
}

export const BANNER_PRESETS: readonly BannerPresetMeta[] = [
  { name: 'dune', label: 'Dune', hint: 'Silk ribbons over a rim-lit crest' },
  { name: 'monolith', label: 'Monolith', hint: 'The brand’s two sweeping arcs' },
  { name: 'aurora', label: 'Aurora', hint: 'Slow curtains of light' },
  { name: 'nebula', label: 'Nebula', hint: 'Drifting dust and distant stars' },
  { name: 'tide', label: 'Tide', hint: 'Topographic water lines' },
  { name: 'ember', label: 'Ember', hint: 'Sparks rising from a low glow' },
  { name: 'mist', label: 'Mist', hint: 'Layered fog, lit from above' },
  { name: 'grid', label: 'Grid', hint: 'A lit horizon and a lone monolith' },
] as const;
