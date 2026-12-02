import { memo, useEffect, useState } from 'react';
import { icons, FileText } from 'lucide-react';
import type { Icon } from '@monolith/shared';
import { bridge } from '@/lib/bridge';

/** Renders any Icon union value. `fallback` used when icon is null. */
export const IconView = memo(function IconView({
  icon, size = 18, fallback = FileText, className, strokeWidth = 1.6,
}: { icon: Icon | undefined; size?: number; fallback?: React.ComponentType<{ size?: number; strokeWidth?: number }> | null; className?: string; strokeWidth?: number }) {
  if (!icon) {
    if (!fallback) return null;
    const F = fallback;
    return <span className={className} style={{ display: 'inline-flex', color: 'var(--text-2)' }}><F size={size} strokeWidth={strokeWidth} /></span>;
  }
  if (icon.type === 'emoji') {
    return <span className={className} style={{ fontSize: size * 0.95, lineHeight: 1, width: size, height: size, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>{icon.value}</span>;
  }
  if (icon.type === 'lucide') {
    const L = (icons as Record<string, React.ComponentType<{ size?: number; strokeWidth?: number; color?: string }>>)[icon.name] ?? FileText;
    return <span className={className} style={{ display: 'inline-flex', color: icon.color ?? 'var(--text-2)' }}><L size={size} strokeWidth={strokeWidth} /></span>;
  }
  return <AssetImg id={icon.assetId} size={size} className={className} />;
});

function AssetImg({ id, size, className }: { id: string; size: number; className?: string }) {
  const url = useAssetUrl(id);
  return <img className={className} src={url || undefined} width={size} height={size} style={{ borderRadius: Math.max(3, size / 5), objectFit: 'cover', width: size, height: size }} draggable={false} alt="" />;
}

/** Resolves an asset id to a displayable URL (handles mock lazy hydration). */
export function useAssetUrl(id: string | null | undefined): string {
  const [, force] = useState(0);
  useEffect(() => {
    if (bridge.kind !== 'mock' || !id) return;
    const h = (e: Event) => { if ((e as CustomEvent).detail === id) force((n) => n + 1); };
    window.addEventListener('mock-asset', h);
    return () => window.removeEventListener('mock-asset', h);
  }, [id]);
  return id ? bridge.assets.url(id) : '';
}
