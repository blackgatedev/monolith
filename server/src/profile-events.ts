// Public-profile change events (name / picture). Kept import-free so auth.ts (emitter) and hub.ts (fan-out)
// can both depend on it without an import cycle.
import type { User } from '@monolith/shared';

export type PublicProfile = Pick<User, 'id' | 'username' | 'name' | 'avatarAssetId'>;
type Listener = (user: PublicProfile) => void;

const listeners = new Set<Listener>();

export function onProfileChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function emitProfileChange(user: PublicProfile) {
  for (const fn of listeners) { try { fn(user); } catch { /* fan-out is best effort */ } }
}
