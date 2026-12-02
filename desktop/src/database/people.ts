// Space members for person pickers. Session user always; cloud spaces fetch
// GET /spaces/:id/members through the shell's `@/lib/api` when it exists.
import { useEffect, useState } from 'react';
import type { ID, Member } from '@monolith/shared';
import { useStore } from '@/store';

export interface Person { id: ID; name: string; username?: string; avatarAssetId?: ID | null }

const apiMods = import.meta.glob('../lib/api.ts');
const cache = new Map<string, Person[]>();
const inflight = new Map<string, Promise<void>>();
const known = new Map<ID, Person>();
const listeners = new Set<() => void>();

export function personName(id: ID): string {
  const s = useStore.getState().session;
  if (s && id === s.user.id) return s.user.name || s.user.username || 'You';
  if (id === 'local') return 'You';
  return known.get(id)?.name ?? `User ${id.slice(0, 4)}`;
}

async function load(spaceId: string) {
  const loader = Object.values(apiMods)[0];
  const space = useStore.getState().records.get(spaceId);
  if (!loader || !space || space.type !== 'space' || space.storage !== 'cloud') return;
  try {
    const mod = (await loader()) as { authedFetch?: (path: string, init?: RequestInit) => Promise<Response> };
    if (!mod.authedFetch) return;
    const res = await mod.authedFetch(`/spaces/${spaceId}/members`);
    if (!res.ok) return;
    const members = (await res.json()) as Member[];
    const people = members.map((m) => ({ id: m.userId, name: m.user?.name || m.user?.username || m.userId.slice(0, 6), username: m.user?.username, avatarAssetId: m.user?.avatarAssetId }));
    people.forEach((p) => known.set(p.id, p));
    cache.set(spaceId, people);
    listeners.forEach((l) => l());
  } catch { /* offline: session user only */ }
}

export function usePeople(spaceId: string): Person[] {
  const session = useStore((s) => s.session);
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    if (!cache.has(spaceId) && !inflight.has(spaceId)) inflight.set(spaceId, load(spaceId));
    return () => { listeners.delete(l); };
  }, [spaceId]);
  const me: Person = session ? { id: session.user.id, name: session.user.name || session.user.username, username: session.user.username, avatarAssetId: session.user.avatarAssetId } : { id: 'local', name: 'You' };
  const others = (cache.get(spaceId) ?? []).filter((p) => p.id !== me.id);
  return [me, ...others];
}

export function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
}
