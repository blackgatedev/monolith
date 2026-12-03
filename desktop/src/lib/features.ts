// Workspace feature toggles on the desktop (WorkspaceRecord.features, set by owners/admins).
// The server enforces everything that touches data or permissions; this module mirrors those checks so the
// UI can explain ("Disabled by your workspace admin") instead of failing after an optimistic write, and
// gates the UI-only features (integrations, export) for the active workspace.
import type { AnyRecord, ID, PageRecord, SpaceRecord, WorkspaceFeature, WorkspaceRecord, WorkspaceRole } from '@monolith/shared';
import { workspaceAllows, workspaceFeatureOn } from '@monolith/shared';
import { getState, selectActiveWorkspaceId, setWriteGuard, useStore } from '@/store';
import { useSyncStore } from '@/lib/sync';

export const FEATURE_DISABLED_HINT = 'Disabled by your workspace admin';

const wsRecord = (records: Map<ID, AnyRecord>, wsId: ID | null | undefined): WorkspaceRecord | null => {
  if (!wsId) return null;
  const w = records.get(wsId);
  return w && w.type === 'workspace' && !w.deleted ? w : null;
};

/** Workspace that owns a record scope (space id or `ws:<id>`); null for Personal, local and user scopes. */
export function workspaceOfScope(scope: string, records: Map<ID, AnyRecord> = getState().records): ID | null {
  if (scope.startsWith('user:')) return null;
  if (scope.startsWith('ws:')) return scope.slice(3);
  const sp = records.get(scope) as SpaceRecord | undefined;
  return sp?.type === 'space' ? sp.workspaceId ?? null : null;
}

const roleIn = (wsId: ID): WorkspaceRole | undefined => useSyncStore.getState().wsRoles[wsId];

/** May the signed-in user use `f` in this workspace? Personal (null) is always allowed. */
export function featureAllowed(f: WorkspaceFeature, wsId: ID | null | undefined): boolean {
  if (!wsId) return true;
  const ws = wsRecord(getState().records, wsId);
  return !ws || workspaceAllows(ws, f, roleIn(wsId));
}

/** Same, for the workspace that owns a space / record scope. */
export const featureAllowedIn = (f: WorkspaceFeature, scope: string) => featureAllowed(f, workspaceOfScope(scope));

/** Reactive: is `f` usable in `wsId` (default: the active workspace)? */
export function useFeature(f: WorkspaceFeature, wsId?: ID | null): boolean {
  const ws = useStore((s) => wsRecord(s.records, wsId === undefined ? selectActiveWorkspaceId(s) : wsId));
  const role = useSyncStore((s) => (ws ? s.wsRoles[ws.id] : undefined));
  return !ws || workspaceAllows(ws, f, role);
}

/** Reactive: is `f` usable in the workspace that owns `scope`? */
export function useFeatureIn(f: WorkspaceFeature, scope: string | null | undefined): boolean {
  const ws = useStore((s) => (scope ? wsRecord(s.records, workspaceOfScope(scope, s.records)) : null));
  const role = useSyncStore((s) => (ws ? s.wsRoles[ws.id] : undefined));
  return !ws || workspaceAllows(ws, f, role);
}

export class FeatureDisabledError extends Error {
  constructor(public feature: WorkspaceFeature) { super(FEATURE_DISABLED_HINT); }
}

/**
 * Pre-check for local writes into workspace spaces, mirroring the server's page gates (records.ts):
 * memberDatabases (create / convert / delete a database) and memberTemplates (save as template).
 * Returns the first refused feature, or null.
 */
export function refusedWrite(items: { type: AnyRecord['type']; id: ID; spaceId: string; patch: object }[]): WorkspaceFeature | null {
  const { records } = getState();
  for (const it of items) {
    if (it.type !== 'page') continue;
    const p = it.patch as Partial<PageRecord>;
    const prev = records.get(it.id) as PageRecord | undefined;
    const db = (p.kind === 'database' && prev?.kind !== 'database') || (prev?.kind === 'database' && !prev.deleted && p.deleted === true);
    const tpl = p.isTemplate === true && !prev?.isTemplate;
    if (!db && !tpl) continue;
    const wsId = workspaceOfScope(it.spaceId, records);
    if (!wsId) continue;
    if (db && !featureAllowed('memberDatabases', wsId)) return 'memberDatabases';
    if (tpl && !featureAllowed('memberTemplates', wsId)) return 'memberTemplates';
  }
  return null;
}

/** Raw switch value (ignores role), e.g. for the settings list. */
export const featureValue = (ws: WorkspaceRecord, f: WorkspaceFeature) => workspaceFeatureOn(ws, f);

const REFUSED_TEXT: Partial<Record<WorkspaceFeature, string>> = {
  memberDatabases: 'Creating or deleting databases is disabled by your workspace admin',
  memberTemplates: 'Saving templates is disabled by your workspace admin',
};

// Every local write (UI and local MCP) passes through the store's writeMany: refuse up front with a hint.
setWriteGuard((items) => {
  const f = refusedWrite(items);
  if (!f) return null;
  void import('@/ui/Toast').then((m) => m.toast.error(REFUSED_TEXT[f] ?? FEATURE_DISABLED_HINT));
  return new FeatureDisabledError(f);
});
