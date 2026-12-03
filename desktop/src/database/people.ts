// Space members for person pickers. Session user always; cloud spaces fetch GET /spaces/:id/members
// (EFFECTIVE members: explicit + implicit workspace access) through the shell's `@/lib/api`.
// Refreshed on every WS membership event, so new joiners show up without a restart; unknown ids
// (e.g. a person cell set by a teammate) are fetched on demand. Logic lives in ./peopleCache (tested).
import { useEffect, useState } from 'react';
import type { ID } from '@monolith/shared';
import { useStore } from '@/store';
import { useSyncStore } from '@/lib/sync';
import { createPeopleCache, type Person } from './peopleCache';

export type { Person };

const apiMods = import.meta.glob('../lib/api.ts');

const people = createPeopleCache({
  async fetchJson<T>(path: string): Promise<T | null> {
    const loader = Object.values(apiMods)[0];
    if (!loader || useStore.getState().session?.mode !== 'cloud') return null;
    const mod = (await loader()) as { authedFetch?: (path: string, init?: RequestInit) => Promise<Response> };
    if (!mod.authedFetch) return null;
    const res = await mod.authedFetch(path);
    return res.ok ? ((await res.json()) as T) : null;
  },
  isCloudSpace(spaceId) { const r = useStore.getState().records.get(spaceId); return !!r && r.type === 'space' && r.storage === 'cloud'; },
  workspaceIds() { return [...useStore.getState().records.values()].filter((r) => r.type === 'workspace' && !r.deleted).map((r) => r.id); },
  selfId() { return useStore.getState().session?.user.id; },
});

// Someone joined/left a workspace or space (or roles/visibility changed): refetch what we show.
let lastRev = useSyncStore.getState().membershipRev;
useSyncStore.subscribe((s) => {
  if (s.membershipRev === lastRev) return;
  lastRev = s.membershipRev;
  void people.membershipChanged();
});

export function personName(id: ID): string {
  const s = useStore.getState().session;
  if (s && id === s.user.id) return s.user.name || s.user.username || 'You';
  if (id === 'local') return 'You';
  return people.person(id)?.name ?? `User ${id.slice(0, 4)}`;
}

function useRerender() {
  const [, force] = useState(0);
  return () => force((n) => n + 1);
}

/** One person by id, fetched on demand when unknown (re-renders when it arrives). */
export function usePerson(id: ID): Person | undefined {
  const session = useStore((s) => s.session);
  const rerender = useRerender();
  useEffect(() => { const off = people.subscribe(rerender); void people.ensureKnown(id); return off; }, [id]);
  if (session && id === session.user.id) return { id, name: session.user.name || session.user.username, username: session.user.username, avatarAssetId: session.user.avatarAssetId };
  return people.person(id);
}

export function usePeople(spaceId: string): Person[] {
  const session = useStore((s) => s.session);
  const rerender = useRerender();
  useEffect(() => { const off = people.subscribe(rerender); people.people(spaceId); return off; }, [spaceId]);
  const me: Person = session ? { id: session.user.id, name: session.user.name || session.user.username, username: session.user.username, avatarAssetId: session.user.avatarAssetId } : { id: 'local', name: 'You' };
  const others = (people.cache.get(spaceId) ?? []).filter((p) => p.id !== me.id);
  return [me, ...others];
}

export function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
}
