import { memo } from 'react';
import { useAssetUrl } from './IconView';
import './ui.css';

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return ((parts[0]![0] ?? '') + (parts.length > 1 ? parts[parts.length - 1]![0] ?? '' : '')).toUpperCase();
}

export const Avatar = memo(function Avatar({ name, assetId, size = 28, ring }: { name: string; assetId?: string | null; size?: number; ring?: boolean }) {
  const url = useAssetUrl(assetId ?? null);
  return (
    <span className={`mono-avatar ${ring ? 'ring' : ''}`} style={{ width: size, height: size, fontSize: size < 24 ? Math.max(8, size * 0.46) : Math.max(9, size * 0.38) }} title={name}>
      {url ? <img src={url} alt="" draggable={false} /> : size < 24 ? initials(name).slice(0, 1) : initials(name)}
    </span>
  );
});

export function AvatarStack({ users, size = 18, max = 3 }: { users: { id: string; name: string; avatarAssetId?: string | null }[]; size?: number; max?: number }) {
  const shown = users.slice(0, max);
  const extra = users.length - shown.length;
  return (
    <span className="mono-avatar-stack">
      {shown.map((u) => <Avatar key={u.id} name={u.name} assetId={u.avatarAssetId} size={size} ring />)}
      {extra > 0 && <span className="mono-avatar ring more" style={{ width: size, height: size, fontSize: size * 0.42 }}>+{extra}</span>}
    </span>
  );
}
