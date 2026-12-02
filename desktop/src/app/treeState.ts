// Sidebar tree UI state (expanded nodes, renaming), persisted per-device.
import { create } from 'zustand';
import type { ID } from '@monolith/shared';

const KEY = 'mono.tree.expanded';
function load(): Record<ID, true> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<ID, true>; } catch { return {}; }
}

interface TreeState {
  expanded: Record<ID, true>;
  renaming: ID | null;
}
export const useTree = create<TreeState>(() => ({ expanded: load(), renaming: null }));

function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(useTree.getState().expanded)); } catch { /* ignore */ }
}
export function setExpanded(id: ID, open: boolean) {
  const e = { ...useTree.getState().expanded };
  if (open) e[id] = true; else delete e[id];
  useTree.setState({ expanded: e });
  persist();
}
export function toggleExpanded(id: ID) { setExpanded(id, !useTree.getState().expanded[id]); }
export const useExpanded = (id: ID) => useTree((s) => !!s.expanded[id]);
export function startRename(id: ID | null) { useTree.setState({ renaming: id }); }
