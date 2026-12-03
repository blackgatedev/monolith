// Access control. Effective space role = max(explicit space role, implicit role via workspace):
//   workspace owner/admin → 'admin' on every space in it; member → openSpaceRole on 'open' spaces; guest → explicit only.
import type { Role, WorkspaceRole } from '@monolith/shared';
import { all, get } from './db.ts';

export const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3, owner: 4 };
export const atLeast = (role: Role | null | undefined, min: Role) => !!role && RANK[role] >= RANK[min];
export const WS_RANK: Record<WorkspaceRole, number> = { guest: 1, member: 2, admin: 3, owner: 4 };
export const wsAtLeast = (role: WorkspaceRole | null | undefined, min: WorkspaceRole) => !!role && WS_RANK[role] >= WS_RANK[min];

export const maxRole = (a: Role | null, b: Role | null): Role | null => (!a ? b : !b ? a : RANK[a] >= RANK[b] ? a : b);

export function implicitRole(wsRole: WorkspaceRole | null, visibility: string | null, openSpaceRole: string | null): Role | null {
  if (wsRole === 'owner' || wsRole === 'admin') return 'admin';
  if (wsRole === 'member' && visibility === 'open') {
    return openSpaceRole === 'admin' || openSpaceRole === 'editor' || openSpaceRole === 'viewer' ? openSpaceRole : 'editor';
  }
  return null;
}

/** Effective role in a live (non-deleted) cloud space, or null. */
export function roleOf(userId: string, spaceId: string): Role | null {
  const r = get<{ srole: Role | null; wrole: WorkspaceRole | null; visibility: string | null; osr: string | null }>(
    `SELECT m.role AS srole, s.visibility,
            CASE WHEN w.deleted = 0 THEN wm.role END AS wrole,
            json_extract(wr.data, '$.openSpaceRole') AS osr
       FROM spaces s
       LEFT JOIN members m ON m.space_id = s.id AND m.user_id = ?
       LEFT JOIN workspaces w ON w.id = s.workspace_id
       LEFT JOIN workspace_members wm ON wm.workspace_id = s.workspace_id AND wm.user_id = ?
       LEFT JOIN records wr ON wr.id = s.workspace_id
      WHERE s.id = ? AND s.deleted = 0`,
    userId, userId, spaceId,
  );
  if (!r) return null;
  return maxRole(r.srole, implicitRole(r.wrole, r.visibility, r.osr));
}

/** Explicit role only (members table). */
export function explicitRole(userId: string, spaceId: string): Role | null {
  return get<{ role: Role }>(`SELECT role FROM members WHERE space_id = ? AND user_id = ?`, spaceId, userId)?.role ?? null;
}

export function workspaceRoleOf(userId: string, workspaceId: string): WorkspaceRole | null {
  return get<{ role: WorkspaceRole }>(
    `SELECT wm.role FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id AND w.deleted = 0
      WHERE wm.workspace_id = ? AND wm.user_id = ?`,
    workspaceId, userId,
  )?.role ?? null;
}

export function spaceWorkspaceId(spaceId: string): string | null {
  return get<{ w: string | null }>(`SELECT workspace_id AS w FROM spaces WHERE id = ?`, spaceId)?.w ?? null;
}

/** Live spaces the user can access (explicitly or implicitly). */
export const ACCESSIBLE_SPACES_SQL = `
  SELECT s.id FROM spaces s WHERE s.deleted = 0 AND (
    EXISTS (SELECT 1 FROM members m WHERE m.space_id = s.id AND m.user_id = ?1)
    OR EXISTS (SELECT 1 FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id AND w.deleted = 0
               WHERE wm.workspace_id = s.workspace_id AND wm.user_id = ?1
                 AND (wm.role IN ('owner','admin') OR (wm.role = 'member' AND s.visibility = 'open'))))`;

export function accessibleSpaceIds(userId: string): string[] {
  return all<{ id: string }>(ACCESSIBLE_SPACES_SQL, userId).map((r) => r.id);
}

/**
 * Every record scope the user may pull, including tombstoned spaces/workspaces they belonged to
 * (so deletions propagate). Use with `?1 = userId`.
 */
export const PULL_SCOPES_SQL = `
  SELECT 'user:' || ?1
  UNION SELECT m.space_id FROM members m WHERE m.user_id = ?1
  UNION SELECT 'ws:' || wm.workspace_id FROM workspace_members wm WHERE wm.user_id = ?1
  UNION SELECT s.id FROM spaces s JOIN workspace_members wm ON wm.workspace_id = s.workspace_id AND wm.user_id = ?1
         WHERE wm.role IN ('owner','admin') OR (wm.role = 'member' AND s.visibility = 'open')`;

export function canPullScope(userId: string, scope: string): boolean {
  return !!get(`SELECT 1 WHERE ?2 IN (${PULL_SCOPES_SQL})`, userId, scope);
}

export const userScopeOf = (scope: string): string | null => (scope.startsWith('user:') ? scope.slice(5) : null);
export const workspaceScopeOf = (scope: string): string | null => (scope.startsWith('ws:') ? scope.slice(3) : null);

/** Read access to a live record scope (space id, `ws:<id>` or `user:<id>`). */
export function canReadScope(userId: string, scope: string): boolean {
  const owner = userScopeOf(scope);
  if (owner !== null) return owner === userId;
  const ws = workspaceScopeOf(scope);
  if (ws !== null) return workspaceRoleOf(userId, ws) !== null;
  return roleOf(userId, scope) !== null;
}

/** Users who receive changes for a scope (mirrors PULL_SCOPES_SQL, so tombstones still reach them). */
export function readersOf(scope: string): Set<string> {
  const owner = userScopeOf(scope);
  if (owner !== null) return new Set([owner]);
  const ws = workspaceScopeOf(scope);
  if (ws !== null) {
    return new Set(all<{ user_id: string }>(`SELECT user_id FROM workspace_members WHERE workspace_id = ?`, ws).map((r) => r.user_id));
  }
  return new Set(
    all<{ user_id: string }>(
      `SELECT user_id FROM members WHERE space_id = ?1
       UNION SELECT wm.user_id FROM spaces s JOIN workspace_members wm ON wm.workspace_id = s.workspace_id
        WHERE s.id = ?1 AND (wm.role IN ('owner','admin') OR (wm.role = 'member' AND s.visibility = 'open'))`,
      scope,
    ).map((r) => r.user_id),
  );
}

/** Explicit space owners/admins plus workspace owners/admins (who are implicit space admins). */
export function spaceAdminIds(spaceId: string): Set<string> {
  return new Set(
    all<{ user_id: string }>(
      `SELECT user_id FROM members WHERE space_id = ?1 AND role IN ('owner','admin')
       UNION SELECT wm.user_id FROM spaces s JOIN workspace_members wm ON wm.workspace_id = s.workspace_id
        WHERE s.id = ?1 AND wm.role IN ('owner','admin')`,
      spaceId,
    ).map((r) => r.user_id),
  );
}

export function workspaceAdminIds(workspaceId: string): Set<string> {
  return new Set(
    all<{ user_id: string }>(`SELECT user_id FROM workspace_members WHERE workspace_id = ? AND role IN ('owner','admin')`, workspaceId)
      .map((r) => r.user_id),
  );
}

/** Everyone who shares a live workspace or an accessible space with `userId` (excluding the user). */
export function coworkerIds(userId: string): Set<string> {
  const out = new Set(all<{ u: string }>(
    `SELECT y.user_id AS u FROM workspace_members x JOIN workspace_members y ON x.workspace_id = y.workspace_id
       JOIN workspaces w ON w.id = x.workspace_id AND w.deleted = 0 WHERE x.user_id = ?1
     UNION SELECT m.user_id AS u FROM members m WHERE m.space_id IN (${ACCESSIBLE_SPACES_SQL})`,
    userId,
  ).map((r) => r.u));
  out.delete(userId);
  return out;
}

/**
 * `owner` has a pending join request that `reader` can review (space admin / workspace admin): the reviewer sees
 * the requester's name and picture before they share anything.
 */
export function reviewsRequestOf(reader: string, owner: string): boolean {
  if (get(
    `SELECT 1 FROM workspace_requests r JOIN workspace_members wm ON wm.workspace_id = r.workspace_id AND wm.user_id = ?1
       JOIN workspaces w ON w.id = r.workspace_id AND w.deleted = 0
      WHERE r.user_id = ?2 AND wm.role IN ('owner','admin') LIMIT 1`, reader, owner,
  )) return true;
  return all<{ space_id: string }>(`SELECT space_id FROM join_requests WHERE user_id = ?`, owner)
    .some((r) => atLeast(roleOf(reader, r.space_id), 'admin'));
}

/** True if the two users share any live space (explicitly or implicitly) or workspace. */
export function sharesSpace(a: string, b: string): boolean {
  if (a === b) return true;
  if (get(
    `SELECT 1 FROM workspace_members x JOIN workspace_members y ON x.workspace_id = y.workspace_id
       JOIN workspaces w ON w.id = x.workspace_id AND w.deleted = 0
      WHERE x.user_id = ? AND y.user_id = ? LIMIT 1`, a, b,
  )) return true;
  const mine = new Set(accessibleSpaceIds(a));
  return accessibleSpaceIds(b).some((s) => mine.has(s));
}
