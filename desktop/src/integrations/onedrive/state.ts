// Small, eagerly importable OneDrive state: browser open/close, prefs, per-page sync status for the UI.
import { create } from 'zustand';
import type { ID } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { FEATURE_DISABLED_HINT, featureAllowed } from '@/lib/features';
import { getState, selectActiveWorkspaceId } from '@/store';
import type { SyncState } from './logic';

export const KV_PREFS = 'onedrive.prefs';
export const KV_SYNC = 'onedrive.sync';

export interface OneDrivePrefs {
  /** Two-way sync of linked markdown files (watch + write back). Default on. */
  keepInSync: boolean;
}

interface OdState {
  browserOpen: boolean;
  /** Space/parent new pages land in (defaults to the current space). */
  target: { spaceId?: string; parentId?: ID | null } | null;
  prefs: OneDrivePrefs;
  /** Live sync state per linked page (mirrors kv `onedrive.sync`). */
  sync: Record<ID, SyncState>;
  /** Pages with a sync in flight. */
  busy: Record<ID, true>;
}

export const useOneDrive = create<OdState>(() => ({
  browserOpen: false,
  target: null,
  prefs: { keepInSync: true },
  sync: {},
  busy: {},
}));

export function openOneDriveBrowser(target: OdState['target'] = null) {
  // Workspace admins can switch OneDrive off for the active workspace.
  if (!featureAllowed('onedrive', selectActiveWorkspaceId(getState()))) {
    void import('@/ui/Toast').then((m) => m.toast(`OneDrive is turned off in this workspace. ${FEATURE_DISABLED_HINT}.`));
    return;
  }
  useOneDrive.setState({ browserOpen: true, target });
}
export function closeOneDriveBrowser() {
  useOneDrive.setState({ browserOpen: false });
}

let prefsLoaded: Promise<void> | null = null;
export function loadPrefs(): Promise<void> {
  return (prefsLoaded ??= (async () => {
    const [p, s] = await Promise.all([bridge.kv.get<Partial<OneDrivePrefs>>(KV_PREFS), bridge.kv.get<Record<ID, SyncState>>(KV_SYNC)]);
    useOneDrive.setState((st) => ({ prefs: { ...st.prefs, ...(p ?? {}) }, sync: { ...(s ?? {}), ...st.sync } }));
  })());
}

export async function setPrefs(patch: Partial<OneDrivePrefs>) {
  await loadPrefs();
  const prefs = { ...useOneDrive.getState().prefs, ...patch };
  useOneDrive.setState({ prefs });
  await bridge.kv.set(KV_PREFS, prefs);
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
export function setSyncState(pageId: ID, st: SyncState | null) {
  useOneDrive.setState((s) => {
    const sync = { ...s.sync };
    if (st) sync[pageId] = st; else delete sync[pageId];
    return { sync };
  });
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; void bridge.kv.set(KV_SYNC, useOneDrive.getState().sync); }, 300);
}

export function setBusy(pageId: ID, on: boolean) {
  useOneDrive.setState((s) => {
    const busy = { ...s.busy };
    if (on) busy[pageId] = true; else delete busy[pageId];
    return { busy };
  });
}
