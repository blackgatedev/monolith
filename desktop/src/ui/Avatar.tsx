// The one avatar used wherever a person is shown. Pass `userId` whenever it is known: name and picture are then
// resolved at render time from the session / people cache (kept current by WS `profile` events), so a changed
// picture shows everywhere, including on old AI sessions and notifications that carry a stale snapshot.
// `assetId` / `name` are the fallback snapshot. Missing or still-loading pictures show initials on a stable
// per-user tint inside the same fixed box (no layout shift).
import { memo, useState, type CSSProperties } from 'react';
import { userColor } from '@monolith/shared';
import { usePersonLive } from '@/database/people';
import { useAssetUrl } from './IconView';
import './ui.css';

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return ((parts[0]![0] ?? '') + (parts.length > 1 ? parts[parts.length - 1]![0] ?? '' : '')).toUpperCase();
}

export interface AvatarProps {
  name: string;
  /** Snapshot picture; overridden by the live one when `userId` resolves. */
  assetId?: string | null;
  /** The person's user id: enables live resolution and a stable initials tint. */
  userId?: string | null;
  size?: number;
  /** Outer ring in the surrounding background color (stacks, overlaps). */
  ring?: boolean;
  className?: string;
  /** Native tooltip; defaults to the name. Pass '' to suppress. */
  title?: string;
}

export const Avatar = memo(function Avatar({ name, assetId, userId, size = 28, ring, className, title }: AvatarProps) {
  const live = usePersonLive(userId);
  const shownName = (name && name !== '?' ? name : live?.name) || name || '?';
  // live wins when it knows the picture state (null = removed); otherwise the snapshot
  const id = live && live.avatarAssetId !== undefined ? live.avatarAssetId : assetId ?? null;
  const url = useAssetUrl(id);
  const [failed, setFailed] = useState<string | null>(null);
  const showImg = !!url && failed !== url;
  const text = size < 24 ? initials(shownName).slice(0, 1) : initials(shownName);
  const tint = userId || shownName;
  const style = {
    width: size, height: size,
    fontSize: size < 24 ? Math.max(8, size * 0.46) : Math.max(9, size * 0.38),
    '--avatar-tint': userColor(tint),
  } as CSSProperties;
  return (
    <span className={`mono-avatar ${showImg ? 'has-img' : 'initials'} ${ring ? 'ring' : ''} ${className ?? ''}`} style={style} title={title ?? shownName} aria-label={shownName} role="img">
      {showImg
        ? <img src={url} alt="" width={size} height={size} loading="lazy" decoding="async" draggable={false} onError={() => setFailed(url)} />
        : <span className="mono-avatar-text" aria-hidden>{text}</span>}
    </span>
  );
});

export function AvatarStack({ users, size = 18, max = 3 }: { users: { id: string; name: string; avatarAssetId?: string | null }[]; size?: number; max?: number }) {
  const shown = users.slice(0, max);
  const extra = users.length - shown.length;
  return (
    <span className="mono-avatar-stack">
      {shown.map((u) => <Avatar key={u.id} userId={u.id} name={u.name} assetId={u.avatarAssetId} size={size} ring />)}
      {extra > 0 && <span className="mono-avatar ring more" style={{ width: size, height: size, fontSize: size * 0.42 }}>+{extra}</span>}
    </span>
  );
}
