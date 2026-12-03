import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { JoinRequest, Member, Role, SpaceRecord, WorkspaceRole } from '@monolith/shared';
import { inviteCode as genInviteCode } from '@monolith/shared';
import { accessibleSpaceIds, atLeast, implicitRole, maxRole, roleOf, spaceAdminIds, spaceWorkspaceId } from './access.ts';
import { featureOn } from './features.ts';
import { authenticate, publicUser, uid } from './auth.ts';
import { afterCommit, all, get, memberCache, run, tx } from './db.ts';

const membersCache = memberCache<Member[]>();
import { bad, conflict, forbidden, notFound, parse } from './http.ts';
import { dropSpace, notifySpace, notifyUser, notifyWorkspace } from './hub.ts';
import { actorOf, notify } from './notify.ts';
import { createSpace, getRecord, onClientWrite, serverWrite } from './records.ts';

// Visibility changes alter implicit access for workspace members: tell them to refresh/re-pull.
onClientWrite((prev, next) => {
  if (next.type !== 'space' || prev?.type !== 'space' || !next.workspaceId) return;
  if ((prev.visibility ?? 'private') === (next.visibility ?? 'private')) return;
  const ws = next.workspaceId;
  afterCommit(() => notifyWorkspace(ws, 'roleChanged'));
});

function notifyJoinRequest(spaceId: string, userId: string, message: string) {
  const admins = spaceAdminIds(spaceId);
  notifySpace(spaceId, 'requested', admins);
  const sp = getRecord(spaceId) as SpaceRecord | null;
  const actor = actorOf(userId);
  for (const a of admins) {
    notify({
      userId: a, kind: 'space.joinRequest', title: `${actor!.name} wants to join ${sp?.name ?? 'a space'}`, body: message,
      icon: sp?.icon ?? null, actor, target: { spaceId },
    });
  }
}

const RoleSchema = z.enum(['admin', 'editor', 'viewer']);
const CreateSchema = z.object({
  record: z.looseObject({ id: z.string().min(1).max(128), type: z.literal('space').optional() }),
});
const JoinSchema = z.object({ inviteCode: z.string().trim().min(4).max(32), message: z.string().max(500).optional() });

interface MemberRow { space_id: string; user_id: string; role: Role; joined_at: number }
const toMember = (r: MemberRow): Member => ({
  spaceId: r.space_id, userId: r.user_id, role: r.role, joinedAt: Number(r.joined_at), user: publicUser(r.user_id),
});
const memberRow = (spaceId: string, userId: string) =>
  get<MemberRow>(`SELECT * FROM members WHERE space_id = ? AND user_id = ?`, spaceId, userId);

function effectiveMembers(spaceId: string): Member[] {
  const out = new Map<string, Member>();
  for (const r of all<MemberRow>(`SELECT * FROM members WHERE space_id = ? ORDER BY joined_at`, spaceId)) out.set(r.user_id, { ...toMember(r), via: 'space' });
  const implicit = all<{ user_id: string; wrole: WorkspaceRole; joined_at: number; visibility: string | null; osr: string | null }>(
    `SELECT wm.user_id, wm.role AS wrole, wm.joined_at, s.visibility, json_extract(wr.data, '$.openSpaceRole') AS osr
       FROM spaces s
       JOIN workspaces w ON w.id = s.workspace_id AND w.deleted = 0
       JOIN workspace_members wm ON wm.workspace_id = s.workspace_id
       LEFT JOIN records wr ON wr.id = s.workspace_id
      WHERE s.id = ? AND s.deleted = 0 ORDER BY wm.joined_at`, spaceId);
  for (const r of implicit) {
    const role = implicitRole(r.wrole, r.visibility, r.osr);
    if (!role) continue;
    const cur = out.get(r.user_id);
    if (cur) cur.role = maxRole(cur.role, role) ?? cur.role;
    else out.set(r.user_id, { spaceId, userId: r.user_id, role, joinedAt: Number(r.joined_at), user: publicUser(r.user_id), via: 'workspace' });
  }
  return [...out.values()];
}

function requireRole(userId: string, spaceId: string, min: Role): Role {
  const role = roleOf(userId, spaceId);
  if (!role) throw notFound();
  if (!atLeast(role, min)) throw forbidden();
  return role;
}

/** Normalize "abcd efgh" / "ABCDEFGH" / "abcd-efgh" to "ABCD-EFGH". */
function normalizeCode(code: string) {
  const c = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : code.toUpperCase();
}


function addMember(spaceId: string, userId: string, role: Role): Member {
  tx(() => {
    run(`INSERT INTO members (space_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (space_id, user_id) DO UPDATE SET role = excluded.role`, spaceId, userId, role, Date.now());
    run(`DELETE FROM join_requests WHERE space_id = ? AND user_id = ?`, spaceId, userId);
  });
  return toMember(memberRow(spaceId, userId)!);
}

const assignableRole = (role: unknown): Exclude<Role, 'owner'> => parse(RoleSchema, role);

// ── Space service: the single code path for REST routes and the MCP RecordSource ──
export const spaceService = {
  create(me: string, record: { id: string } & Record<string, unknown>): SpaceRecord {
    const existing = get<{ owner_id: string; deleted: number }>(`SELECT owner_id, deleted FROM spaces WHERE id = ?`, record.id);
    if (existing) {
      // Idempotent retry by the creator.
      if (existing.owner_id === me && !existing.deleted) return getRecord(record.id) as SpaceRecord;
      throw conflict('space_exists');
    }
    if (get(`SELECT 1 FROM records WHERE id = ?`, record.id)) throw conflict('id_taken');
    const rec = createSpace(me, record);
    notifyUser(me, rec.id, 'joined');
    return rec;
  },

  list(me: string): { spaces: SpaceRecord[]; roles: Record<string, Role> } {
    // Effective access: explicit membership plus implicit workspace roles.
    const spaces: SpaceRecord[] = [];
    const roles: Record<string, Role> = {};
    for (const id of accessibleSpaceIds(me)) {
      const rec = getRecord(id);
      const role = roleOf(me, id);
      if (rec && rec.type === 'space' && role) {
        spaces.push(rec);
        roles[id] = role;
      }
    }
    spaces.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
    return { spaces, roles };
  },

  join(me: string, code: string, message = ''): { status: 'pending' | 'joined'; spaceId: string } {
    const space = get<{ id: string }>(`SELECT id FROM spaces WHERE invite_code = ? AND deleted = 0`, normalizeCode(code));
    if (!space) throw notFound('invalid_invite');
    if (memberRow(space.id, me)) return { status: 'joined', spaceId: space.id };
    if (!featureOn(spaceWorkspaceId(space.id), 'inviteCode')) throw forbidden('feature_disabled:inviteCode');
    const rec = getRecord(space.id) as SpaceRecord | null;
    if (rec && rec.requireApproval === false) {
      addMember(space.id, me, 'editor');
      notifySpace(space.id, 'joined', undefined, me);
      notifyUser(me, space.id, 'joined');
      return { status: 'joined', spaceId: space.id };
    }
    return { ...spaceService.requestAccess(me, space.id, message), spaceId: space.id };
  },

  /** Create/refresh a join request and notify space admins (explicit + workspace admins). */
  requestAccess(me: string, spaceId: string, message = ''): { status: 'pending' } {
    const repeat = !!get(`SELECT 1 FROM join_requests WHERE space_id = ? AND user_id = ?`, spaceId, me);
    run(`INSERT INTO join_requests (space_id, user_id, message, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (space_id, user_id) DO UPDATE SET message = excluded.message`,
      spaceId, me, message.slice(0, 500), Date.now());
    // Re-requesting only refreshes the message; don't spam admins with duplicate notifications.
    if (!repeat) notifyJoinRequest(spaceId, me, message);
    return { status: 'pending' };
  },

  /** Effective members: explicit ones plus implicit workspace access (owners/admins anywhere, members on open spaces). */
  members(me: string, spaceId: string): Member[] {
    requireRole(me, spaceId, 'viewer');
    return membersCache(spaceId, () => effectiveMembers(spaceId));
  },

  setRole(me: string, spaceId: string, userId: string, roleIn: unknown): Member {
    const role = assignableRole(roleIn);
    const myRole = requireRole(me, spaceId, 'admin');
    const target = memberRow(spaceId, userId);
    if (!target) throw notFound();
    if (target.role === 'owner') throw forbidden('cannot_change_owner');
    // Only the owner can grant admin or change an existing admin.
    if ((role === 'admin' || target.role === 'admin') && myRole !== 'owner') throw forbidden('owner_only');
    run(`UPDATE members SET role = ? WHERE space_id = ? AND user_id = ?`, role, spaceId, userId);
    notifySpace(spaceId, 'roleChanged');
    return toMember(memberRow(spaceId, userId)!);
  },

  /** Remove a member (admin+), or leave when userId === me. */
  removeMember(me: string, spaceId: string, userId: string): void {
    const target = memberRow(spaceId, userId);
    if (userId === me) {
      if (!target) throw notFound();
      if (target.role === 'owner') throw bad('owner_cannot_leave');
    } else {
      const myRole = requireRole(me, spaceId, 'admin');
      if (!target) throw notFound();
      if (target.role === 'owner') throw forbidden('cannot_remove_owner');
      if (target.role === 'admin' && myRole !== 'owner') throw forbidden('owner_only');
    }
    run(`DELETE FROM members WHERE space_id = ? AND user_id = ?`, spaceId, userId);
    notifyUser(userId, spaceId, 'removed');
    notifySpace(spaceId, 'removed');
  },

  requests(me: string, spaceId: string): JoinRequest[] {
    requireRole(me, spaceId, 'admin');
    return all<{ space_id: string; user_id: string; message: string; created_at: number }>(
      `SELECT * FROM join_requests WHERE space_id = ? ORDER BY created_at`, spaceId,
    ).map((r) => ({
      spaceId: r.space_id, userId: r.user_id, message: r.message, createdAt: Number(r.created_at), user: publicUser(r.user_id),
    }));
  },

  approve(me: string, spaceId: string, userId: string, roleIn: unknown = 'editor'): Member {
    const role = assignableRole(roleIn ?? 'editor');
    const myRole = requireRole(me, spaceId, 'admin');
    if (role === 'admin' && myRole !== 'owner') throw forbidden('owner_only');
    if (!get(`SELECT 1 FROM join_requests WHERE space_id = ? AND user_id = ?`, spaceId, userId)) throw notFound();
    const member = addMember(spaceId, userId, role);
    notifyUser(userId, spaceId, 'approved');
    notifySpace(spaceId, 'joined', undefined, userId);
    const sp = getRecord(spaceId) as SpaceRecord | null;
    notify({
      userId, kind: 'space.approved', title: `You joined ${sp?.name ?? 'a space'}`, body: `Approved by ${actorOf(me)!.name}`,
      icon: sp?.icon ?? null, actor: actorOf(me), target: { spaceId },
    });
    return member;
  },

  deny(me: string, spaceId: string, userId: string): void {
    requireRole(me, spaceId, 'admin');
    const res = run(`DELETE FROM join_requests WHERE space_id = ? AND user_id = ?`, spaceId, userId);
    if (Number(res.changes) === 0) throw notFound();
  },

  rotateInvite(me: string, spaceId: string): string {
    requireRole(me, spaceId, 'admin');
    return tx(() => {
      let c: string;
      do c = genInviteCode();
      while (get(`SELECT 1 FROM spaces WHERE invite_code = ?`, c));
      run(`UPDATE spaces SET invite_code = ? WHERE id = ?`, c, spaceId);
      serverWrite(spaceId, { inviteCode: c });
      return c;
    });
  },

  delete(me: string, spaceId: string): void {
    requireRole(me, spaceId, 'owner');
    tx(() => {
      run(`UPDATE spaces SET deleted = 1, invite_code = NULL WHERE id = ?`, spaceId);
      run(`DELETE FROM join_requests WHERE space_id = ?`, spaceId);
      // Tombstone the space record; memberships are kept so offline members still pull it.
      serverWrite(spaceId, { deleted: true, inviteCode: null });
    });
    dropSpace(spaceId);
  },
};

// ── REST routes ─────────────────────────────────────────────────────────────
type P = { Params: { id: string; userId: string } };

export async function spaceRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook('preHandler', async (req) => {
      await authenticate(req);
    });

    r.post('/spaces', async (req) => spaceService.create(uid(req), parse(CreateSchema, req.body).record));
    r.get('/spaces', async (req) => spaceService.list(uid(req)));
    r.post('/spaces/join', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
      const b = parse(JoinSchema, req.body);
      return spaceService.join(uid(req), b.inviteCode, b.message);
    });
    r.get<P>('/spaces/:id/members', async (req) => spaceService.members(uid(req), req.params.id));
    r.patch<P>('/spaces/:id/members/:userId', async (req) =>
      spaceService.setRole(uid(req), req.params.id, req.params.userId, (req.body as { role?: unknown } | undefined)?.role));
    r.delete<P>('/spaces/:id/members/:userId', async (req) => {
      spaceService.removeMember(uid(req), req.params.id, req.params.userId);
      return { ok: true };
    });
    r.get<P>('/spaces/:id/requests', async (req) => spaceService.requests(uid(req), req.params.id));
    r.post<P>('/spaces/:id/requests/:userId/approve', async (req) =>
      spaceService.approve(uid(req), req.params.id, req.params.userId, (req.body as { role?: unknown } | null | undefined)?.role));
    r.post<P>('/spaces/:id/requests/:userId/deny', async (req) => {
      spaceService.deny(uid(req), req.params.id, req.params.userId);
      return { ok: true };
    });
    r.post<P>('/spaces/:id/invite/rotate', async (req) => ({ inviteCode: spaceService.rotateInvite(uid(req), req.params.id) }));
    r.delete<P>('/spaces/:id', async (req) => {
      spaceService.delete(uid(req), req.params.id);
      return { ok: true };
    });
  });
}
