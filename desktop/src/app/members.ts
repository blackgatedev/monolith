// Cached server membership data for cloud spaces (members + join requests).
import { useEffect } from 'react';
import { create } from 'zustand';
import type { ID, JoinRequest, Member } from '@monolith/shared';
import { apiJson } from '@/lib/api';
import { useSyncStore } from '@/lib/sync';
import { getState } from '@/store';

interface Cache { members: Record<ID, Member[]>; requests: Record<ID, JoinRequest[]>; loading: Record<string, boolean> }
export const useMembership = create<Cache>(() => ({ members: {}, requests: {}, loading: {} }));
const EMPTY_M: Member[] = [];
const EMPTY_R: JoinRequest[] = [];

const canFetch = () => getState().session?.mode === 'cloud';

export async function fetchMembers(spaceId: ID) {
  if (!canFetch()) return;
  try {
    const members = await apiJson<Member[]>(`/spaces/${spaceId}/members`);
    useMembership.setState((s) => ({ members: { ...s.members, [spaceId]: members } }));
  } catch { /* offline: keep cache */ }
}

export async function fetchRequests(spaceId: ID) {
  if (!canFetch()) return;
  try {
    const requests = await apiJson<JoinRequest[]>(`/spaces/${spaceId}/requests`);
    useMembership.setState((s) => ({ requests: { ...s.requests, [spaceId]: requests } }));
  } catch { /* not admin or offline */ }
}

export function useMembers(spaceId: ID | null): Member[] {
  const rev = useSyncStore((s) => s.membershipRev);
  useEffect(() => { if (spaceId) void fetchMembers(spaceId); }, [spaceId, rev]);
  return useMembership((s) => (spaceId ? s.members[spaceId] ?? EMPTY_M : EMPTY_M));
}

export function useRequests(spaceId: ID | null): JoinRequest[] {
  const rev = useSyncStore((s) => s.membershipRev);
  useEffect(() => { if (spaceId) void fetchRequests(spaceId); }, [spaceId, rev]);
  return useMembership((s) => (spaceId ? s.requests[spaceId] ?? EMPTY_R : EMPTY_R));
}

export function dropRequest(spaceId: ID, userId: ID) {
  useMembership.setState((s) => ({ requests: { ...s.requests, [spaceId]: (s.requests[spaceId] ?? []).filter((r) => r.userId !== userId) } }));
}
