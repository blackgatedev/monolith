// People cache behind person pickers, person cells and name lookups (pure: no store/bridge imports, so it is
// unit-testable). GET /spaces/:id/members returns EFFECTIVE members (explicit + implicit workspace access);
// every membership event refetches what is loaded, so new joiners appear without a restart, and unknown ids
// are resolved on demand from the workspaces' member lists.
import type { ID, Member, WorkspaceMember } from '@monolith/shared';

export interface Person { id: ID; name: string; username?: string; avatarAssetId?: ID | null }

export interface PeopleDeps {
  /** Authenticated GET returning JSON, or null when not possible (local profile, offline, 4xx). */
  fetchJson<T>(path: string): Promise<T | null>;
  isCloudSpace(spaceId: string): boolean;
  workspaceIds(): string[];
  selfId(): string | undefined;
  now?: () => number;
}

const toPerson = (m: Member | WorkspaceMember): Person => ({
  id: m.userId, name: m.user?.name || m.user?.username || m.userId.slice(0, 6), username: m.user?.username, avatarAssetId: m.user?.avatarAssetId,
});

export function createPeopleCache(deps: PeopleDeps) {
  const now = deps.now ?? Date.now;
  const cache = new Map<string, Person[]>();
  const inflight = new Map<string, Promise<void>>();
  const known = new Map<ID, Person>();
  const listeners = new Set<() => void>();
  let wsLoadedAt = 0;
  let wsInflight: Promise<void> | null = null;
  const emit = () => listeners.forEach((l) => l());

  async function load(spaceId: string) {
    if (!deps.isCloudSpace(spaceId)) return;
    try {
      const members = await deps.fetchJson<Member[]>(`/spaces/${spaceId}/members`);
      if (!members) return;
      const people = members.map(toPerson);
      for (const p of people) known.set(p.id, p);
      cache.set(spaceId, people);
      emit();
    } catch { /* offline: keep what we have */ }
  }
  function reload(spaceId: string): Promise<void> {
    const cur = inflight.get(spaceId);
    if (cur) return cur;
    const p = load(spaceId).finally(() => inflight.delete(spaceId));
    inflight.set(spaceId, p);
    return p;
  }
  function loadWorkspacePeople(): Promise<void> {
    if (wsInflight) return wsInflight;
    wsLoadedAt = now();
    wsInflight = (async () => {
      let changed = false;
      await Promise.all(deps.workspaceIds().map(async (id) => {
        try {
          for (const m of (await deps.fetchJson<WorkspaceMember[]>(`/workspaces/${id}/members`)) ?? []) { known.set(m.userId, toPerson(m)); changed = true; }
        } catch { /* offline */ }
      }));
      if (changed) emit();
    })().finally(() => { wsInflight = null; });
    return wsInflight;
  }

  return {
    cache, known,
    subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
    /** Members of a space (loads once; refreshed by membershipChanged). */
    people(spaceId: string): Person[] | undefined { if (!cache.has(spaceId)) void reload(spaceId); return cache.get(spaceId); },
    person(id: ID): Person | undefined { return known.get(id); },
    /**
     * A user's profile changed (WS `profile`): patch every cached copy so pictures and names update everywhere
     * without refetching. Unknown users are remembered too (they may be shown by id later).
     */
    upsertUser(u: { id: ID; name?: string; username?: string; avatarAssetId?: ID | null }) {
      const patch = (p: Person): Person => ({
        ...p, ...(u.name ? { name: u.name } : {}), ...(u.username ? { username: u.username } : {}),
        ...(u.avatarAssetId !== undefined ? { avatarAssetId: u.avatarAssetId } : {}),
      });
      const cur = known.get(u.id);
      known.set(u.id, cur ? patch(cur) : patch({ id: u.id, name: u.name || u.username || u.id.slice(0, 6) }));
      for (const [k, list] of cache) if (list.some((p) => p.id === u.id)) cache.set(k, list.map((p) => (p.id === u.id ? patch(p) : p)));
      emit();
    },
    /** Fetch an unknown person (throttled to one workspace sweep per 15 s). */
    ensureKnown(id: ID): Promise<void> | undefined {
      if (known.has(id) || id === 'local' || id === deps.selfId() || now() - wsLoadedAt < 15_000) return undefined;
      return loadWorkspacePeople();
    },
    /** A WS membership event (join/leave/role/visibility): refetch every loaded space and the known people. */
    membershipChanged(): Promise<void> {
      wsLoadedAt = 0;
      const jobs = [...cache.keys()].map((id) => reload(id));
      if (known.size) jobs.push(loadWorkspacePeople());
      return Promise.all(jobs).then(() => undefined);
    },
    reload,
  };
}
