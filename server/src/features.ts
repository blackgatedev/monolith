// Per-workspace feature toggles (WorkspaceRecord.features, owner/admin-controlled). Server-side gates.
import type { WorkspaceFeature, WorkspaceRecord } from '@monolith/shared';
import { WORKSPACE_FEATURES, workspaceAllows, workspaceFeatureOn } from '@monolith/shared';
import { spaceWorkspaceId, workspaceRoleOf, workspaceScopeOf } from './access.ts';
import { get } from './db.ts';
import { forbidden } from './http.ts';

function workspaceRec(wsId: string): Pick<WorkspaceRecord, 'features'> | null {
  const r = get<{ f: string | null }>(`SELECT json_extract(data, '$.features') AS f FROM records WHERE id = ? AND type = 'workspace'`, wsId);
  if (!r) return null;
  try { return { features: r.f ? JSON.parse(r.f) : undefined }; } catch { return { features: undefined }; }
}

/** Raw switch value for a workspace (null workspace = Personal: always on). */
export function featureOn(wsId: string | null | undefined, f: WorkspaceFeature): boolean {
  return !wsId || workspaceFeatureOn(workspaceRec(wsId), f);
}

/** May `userId` use `f` in the workspace? (owners/admins bypass member-scoped switches) */
export function featureAllows(userId: string, wsId: string | null | undefined, f: WorkspaceFeature): boolean {
  if (!wsId) return true;
  const rec = workspaceRec(wsId);
  if (workspaceFeatureOn(rec, f)) return true;
  return workspaceAllows(rec, f, workspaceRoleOf(userId, wsId));
}

/** Workspace that owns a record scope (space id or `ws:<id>`); null for Personal / user scopes. */
export function workspaceOfScope(scope: string): string | null {
  if (scope.startsWith('user:')) return null;
  return workspaceScopeOf(scope) ?? spaceWorkspaceId(scope);
}

export function requireFeature(userId: string, wsId: string | null | undefined, f: WorkspaceFeature): void {
  if (!featureAllows(userId, wsId, f)) throw forbidden(`feature_disabled:${f}`);
}

/**
 * SQL expression (truthy when on) for a feature of the workspace id given by `wsExpr`.
 * JSON true/false extract as 1/0; a missing key or record falls back to the default.
 */
export function featureSql(f: WorkspaceFeature, wsExpr: string): string {
  const def = WORKSPACE_FEATURES.find((x) => x.id === f)!.default ? 1 : 0;
  return `COALESCE((SELECT json_extract(fr.data, '$.features.${f}') FROM records fr WHERE fr.id = ${wsExpr}), ${def})`;
}
