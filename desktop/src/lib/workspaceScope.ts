// Integrations keep their logins and setup per workspace. Personal keeps the original storage keys, so
// anything connected before workspaces were separated stays in Personal; each workspace gets its own keys.
import type { ID } from '@monolith/shared';
import { getState, selectActiveWorkspaceId, useStore } from '@/store';

export const activeWorkspace = (): ID | null => selectActiveWorkspaceId(getState());

/** Storage key for `base` in a workspace (default: the active one). Personal → `base` unchanged. */
export const scopedKey = (base: string, ws: ID | null = activeWorkspace()) => (ws ? `${base}@ws:${ws}` : base);

/** Run `fn` whenever the active workspace changes. Returns the unsubscribe. */
export function onWorkspaceChange(fn: (ws: ID | null, prev: ID | null) => void): () => void {
  return useStore.subscribe((s, p) => {
    const a = selectActiveWorkspaceId(s), b = selectActiveWorkspaceId(p);
    if (a !== b) fn(a, b);
  });
}
