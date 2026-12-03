// Workspaces (organizations): server-authoritative membership. One service for REST and MCP.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  JoinRequest, SpaceRecord, WorkspaceInvite, WorkspaceMember, WorkspaceRecord, WorkspaceRole,
} from '@monolith/shared';
import { inviteCode as genInviteCode, sanitizeWorkspaceFeatures, workspaceFeatureOn } from '@monolith/shared';
import { explicitRole, roleOf, workspaceAdminIds, workspaceRoleOf, wsAtLeast } from './access.ts';
import { authenticate, getUserRow, publicUser, uid } from './auth.ts';
import { afterCommit, all, get, memberCache, nextSeq, run, tx } from './db.ts';
import { bad, conflict, forbidden, notFound, parse } from './http.ts';
import { notifyUser, notifyWorkspace, sendToUsers } from './hub.ts';
import { aiPresence } from './ai.ts';
import { featureOn } from './features.ts';
import { newId } from './ids.ts';
import { actorOf, notify } from './notify.ts';
import { broadcastChanges, getRecord, onClientWrite, rowToRecord, serverWrite, WORKSPACE_SERVER_FIELDS } from './records.ts';
import { spaceService } from './spaces.ts';

const WsRoleSchema = z.enum(['admin', 'member', 'guest']);
const CreateSchema = z.object({ record: z.looseObject({ id: z.string().min(1).max(128) }) });
const JoinSchema = z.object({ inviteCode: z.string().trim().min(4).max(32), message: z.string().max(500).optional() });

const membersCache = memberCache<WorkspaceMember[]>();

interface WmRow { workspace_id: string; user_id: string; role: WorkspaceRole; joined_at: number }

function memberUser(userId: string) {
  const u = getUserRow(userId);
  return u ? { id: u.id, username: u.username, name: u.name, avatarAssetId: u.avatar_asset_id, email: u.email } : undefined;
}
const toMember = (r: WmRow): WorkspaceMember => ({
  workspaceId: r.workspace_id, userId: r.user_id, role: r.role, joinedAt: Number(r.joined_at), user: memberUser(r.user_id),
});
const wmRow = (id: string, userId: string) =>
  get<WmRow>(`SELECT * FROM workspace_members WHERE workspace_id = ? AND user_id = ?`, id, userId);

function requireWsRole(me: string, id: string, min: WorkspaceRole): WorkspaceRole {
  const role = workspaceRoleOf(me, id);
  if (!role) throw notFound();
  if (!wsAtLeast(role, min)) throw forbidden();
  return role;
}

const getWorkspace = (id: string) => {
  const r = getRecord(id);
  return r && r.type === 'workspace' ? r : null;
};

function normalizeCode(code: string) {
  const c = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : code.toUpperCase();
}
function uniqueCode(): string {
  for (;;) {
    const c = genInviteCode();
    if (!get(`SELECT 1 FROM workspaces WHERE invite_code = ?`, c)) return c;
  }
}

/** Add (or update) a workspace member, then tell them and the workspace so clients re-pull. */
function addMember(id: string, userId: string, role: WorkspaceRole): WorkspaceMember {
  tx(() => {
    run(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role`, id, userId, role, Date.now());
    run(`DELETE FROM workspace_requests WHERE workspace_id = ? AND user_id = ?`, id, userId);
    run(`DELETE FROM workspace_invites WHERE workspace_id = ? AND user_id = ?`, id, userId);
  });
  notifyUser(userId, id, 'joined', 'workspace');
  notifyWorkspace(id, 'joined', undefined, userId);
  return toMember(wmRow(id, userId)!);
}

/** Remove from the workspace and from every space in it. */
function dropMember(id: string, userId: string) {
  tx(() => {
    run(`DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?`, id, userId);
    run(`DELETE FROM members WHERE user_id = ? AND role != 'owner' AND space_id IN (SELECT id FROM spaces WHERE workspace_id = ?)`, userId, id);
    run(`DELETE FROM join_requests WHERE user_id = ? AND space_id IN (SELECT id FROM spaces WHERE workspace_id = ?)`, userId, id);
  });
  notifyUser(userId, id, 'removed', 'workspace');
  notifyWorkspace(id, 'removed');
}

function toInvite(r: { id: string; workspace_id: string; invited_by: string; role: WorkspaceRole; created_at: number }): WorkspaceInvite {
  const ws = getWorkspace(r.workspace_id);
  const by = publicUser(r.invited_by);
  return {
    id: r.id, workspaceId: r.workspace_id, workspaceName: ws?.name ?? '', workspaceIcon: ws?.icon ?? null,
    invitedBy: { id: r.invited_by, username: by?.username ?? '', name: by?.name ?? '' }, role: r.role, createdAt: Number(r.created_at),
  };
}

const assignable = (role: unknown): Exclude<WorkspaceRole, 'owner'> => parse(WsRoleSchema, role);

export const workspaceService = {
  create(me: string, input: { id: string } & Record<string, unknown>): WorkspaceRecord {
    const existing = get<{ owner_id: string; deleted: number }>(`SELECT owner_id, deleted FROM workspaces WHERE id = ?`, input.id);
    if (existing) {
      if (existing.owner_id === me && !existing.deleted) return getWorkspace(input.id)!;
      throw conflict('workspace_exists');
    }
    if (get(`SELECT 1 FROM records WHERE id = ?`, input.id)) throw conflict('id_taken');
    const now = Date.now();
    const rec = tx(() => {
      const code = uniqueCode();
      run(`INSERT INTO workspaces (id, owner_id, invite_code, created_at) VALUES (?, ?, ?, ?)`, input.id, me, code, now);
      run(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`, input.id, me, now);
      const data: Record<string, unknown> = {
        name: 'Workspace', description: '', icon: null, banner: null, requireApproval: true,
        defaultRole: 'member', defaultHome: null, openSpaceRole: 'editor', deleted: false,
      };
      for (const [k, v] of Object.entries(input)) {
        if (v === undefined || WORKSPACE_SERVER_FIELDS.has(k) || ['id', 'type', 'spaceId', 'seq', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy', 'deleted'].includes(k)) continue;
        if (!/^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/.test(k) || k === '__proto__') continue;
        data[k] = v;
      }
      if (!['member', 'guest'].includes(String(data.defaultRole))) data.defaultRole = 'member';
      if ('features' in data) { const f = sanitizeWorkspaceFeatures(data.features); if (f) data.features = f; else delete data.features; }
      if (!['admin', 'editor', 'viewer'].includes(String(data.openSpaceRole))) data.openSpaceRole = 'editor';
      Object.assign(data, {
        id: input.id, type: 'workspace', spaceId: `ws:${input.id}`, createdAt: now, createdBy: me, updatedAt: now, updatedBy: me,
        ownerId: me, inviteCode: code,
      });
      const fts: Record<string, [number, string]> = {};
      for (const k of Object.keys(data)) fts[k] = [now, '~server'];
      const seq = nextSeq();
      run(`INSERT INTO records (id, type, space_id, data, field_ts, seq, updated_at, deleted) VALUES (?, 'workspace', ?, ?, ?, ?, ?, 0)`,
        input.id, `ws:${input.id}`, JSON.stringify(data), JSON.stringify(fts), seq, now);
      const out = { ...data, seq } as unknown as WorkspaceRecord;
      broadcastChanges([{ record: out, seq }]);
      return out;
    });
    notifyUser(me, rec.id, 'joined', 'workspace');
    return rec;
  },

  list(me: string): { workspaces: WorkspaceRecord[]; roles: Record<string, WorkspaceRole> } {
    const rows = all<{ data: string; seq: number; role: WorkspaceRole; id: string }>(
      `SELECT r.data, r.seq, wm.role, w.id FROM workspaces w
         JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = ?
         JOIN records r ON r.id = w.id
        WHERE w.deleted = 0`, me,
    );
    const roles: Record<string, WorkspaceRole> = {};
    const workspaces = rows.map((r) => {
      roles[r.id] = r.role;
      return rowToRecord(r) as WorkspaceRecord;
    });
    return { workspaces, roles };
  },

  delete(me: string, id: string): void {
    requireWsRole(me, id, 'owner');
    const spaces = all<{ id: string }>(`SELECT id FROM spaces WHERE workspace_id = ? AND deleted = 0`, id);
    tx(() => {
      run(`UPDATE workspaces SET deleted = 1, invite_code = NULL WHERE id = ?`, id);
      run(`DELETE FROM workspace_requests WHERE workspace_id = ?`, id);
      run(`DELETE FROM workspace_invites WHERE workspace_id = ?`, id);
      for (const s of spaces) {
        run(`UPDATE spaces SET deleted = 1, invite_code = NULL WHERE id = ?`, s.id);
        serverWrite(s.id, { deleted: true, inviteCode: null });
      }
      // Membership rows stay so members still pull the tombstones.
      serverWrite(id, { deleted: true, inviteCode: null });
    });
    notifyWorkspace(id, 'removed');
  },

  transfer(me: string, id: string, userId: string): void {
    requireWsRole(me, id, 'owner');
    const target = wmRow(id, userId);
    if (!target || userId === me) throw notFound();
    if (target.role === 'guest') throw bad('guest_cannot_own');
    tx(() => {
      run(`UPDATE workspace_members SET role = 'owner' WHERE workspace_id = ? AND user_id = ?`, id, userId);
      run(`UPDATE workspace_members SET role = 'admin' WHERE workspace_id = ? AND user_id = ?`, id, me);
      run(`UPDATE workspaces SET owner_id = ? WHERE id = ?`, userId, id);
      serverWrite(id, { ownerId: userId });
    });
    notifyWorkspace(id, 'roleChanged');
  },

  join(me: string, code: string, message = ''): { status: 'pending' | 'joined'; workspaceId: string } {
    const w = get<{ id: string }>(`SELECT id FROM workspaces WHERE invite_code = ? AND deleted = 0`, normalizeCode(code));
    if (!w) throw notFound('invalid_invite');
    if (wmRow(w.id, me)) return { status: 'joined', workspaceId: w.id };
    if (!featureOn(w.id, 'inviteCode')) throw forbidden('feature_disabled:inviteCode');
    const ws = getWorkspace(w.id)!;
    if (ws.requireApproval === false) {
      addMember(w.id, me, ws.defaultRole ?? 'member');
      return { status: 'joined', workspaceId: w.id };
    }
    const repeat = !!get(`SELECT 1 FROM workspace_requests WHERE workspace_id = ? AND user_id = ?`, w.id, me);
    run(`INSERT INTO workspace_requests (workspace_id, user_id, message, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET message = excluded.message`, w.id, me, message.slice(0, 500), Date.now());
    if (repeat) return { status: 'pending', workspaceId: w.id }; // no duplicate admin notifications
    const admins = workspaceAdminIds(w.id);
    notifyWorkspace(w.id, 'requested', admins);
    const actor = actorOf(me);
    for (const a of admins) {
      notify({ userId: a, kind: 'workspace.joinRequest', title: `${actor!.name} wants to join ${ws.name}`, body: message, icon: ws.icon, actor, target: { workspaceId: w.id } });
    }
    return { status: 'pending', workspaceId: w.id };
  },

  leave(me: string, id: string): void {
    const role = requireWsRole(me, id, 'guest');
    if (role === 'owner') throw bad('owner_must_transfer');
    dropMember(id, me);
  },

  members(me: string, id: string): WorkspaceMember[] {
    requireWsRole(me, id, 'guest');
    return membersCache(id, () => all<WmRow>(`SELECT * FROM workspace_members WHERE workspace_id = ? ORDER BY joined_at`, id).map(toMember));
  },

  setRole(me: string, id: string, userId: string, roleIn: unknown): WorkspaceMember {
    const role = assignable(roleIn);
    const myRole = requireWsRole(me, id, 'admin');
    const target = wmRow(id, userId);
    if (!target) throw notFound();
    if (target.role === 'owner') throw forbidden('cannot_change_owner');
    if ((role === 'admin' || target.role === 'admin') && myRole !== 'owner') throw forbidden('owner_only');
    run(`UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?`, role, id, userId);
    notifyWorkspace(id, 'roleChanged');
    return toMember(wmRow(id, userId)!);
  },

  removeMember(me: string, id: string, userId: string): void {
    if (userId === me) return workspaceService.leave(me, id);
    const myRole = requireWsRole(me, id, 'admin');
    const target = wmRow(id, userId);
    if (!target) throw notFound();
    if (target.role === 'owner') throw forbidden('cannot_remove_owner');
    if (target.role === 'admin' && myRole !== 'owner') throw forbidden('owner_only');
    dropMember(id, userId);
  },

  requests(me: string, id: string): (JoinRequest & { workspaceId: string })[] {
    requireWsRole(me, id, 'admin');
    return all<{ workspace_id: string; user_id: string; message: string; created_at: number }>(
      `SELECT * FROM workspace_requests WHERE workspace_id = ? ORDER BY created_at`, id,
    ).map((r) => ({
      workspaceId: r.workspace_id, spaceId: r.workspace_id, userId: r.user_id, message: r.message, createdAt: Number(r.created_at), user: publicUser(r.user_id),
    }));
  },

  approve(me: string, id: string, userId: string, roleIn?: unknown): WorkspaceMember {
    const myRole = requireWsRole(me, id, 'admin');
    const ws = getWorkspace(id)!;
    const role = assignable(roleIn ?? ws.defaultRole ?? 'member');
    if (role === 'admin' && myRole !== 'owner') throw forbidden('owner_only');
    if (!get(`SELECT 1 FROM workspace_requests WHERE workspace_id = ? AND user_id = ?`, id, userId)) throw notFound();
    const m = addMember(id, userId, role);
    notifyUser(userId, id, 'approved', 'workspace');
    notify({ userId, kind: 'workspace.approved', title: `You joined ${ws.name}`, body: `Approved by ${actorOf(me)!.name}`, icon: ws.icon, actor: actorOf(me), target: { workspaceId: id } });
    return m;
  },

  deny(me: string, id: string, userId: string): void {
    requireWsRole(me, id, 'admin');
    const res = run(`DELETE FROM workspace_requests WHERE workspace_id = ? AND user_id = ?`, id, userId);
    if (Number(res.changes) === 0) throw notFound();
  },

  rotateInvite(me: string, id: string): string {
    requireWsRole(me, id, 'admin');
    return tx(() => {
      const c = uniqueCode();
      run(`UPDATE workspaces SET invite_code = ? WHERE id = ?`, c, id);
      serverWrite(id, { inviteCode: c });
      return c;
    });
  },

  invite(me: string, id: string, login: string, roleIn: unknown): WorkspaceInvite {
    const role = assignable(roleIn ?? 'member');
    // Admins invite; members too when the workspace turns on "memberInvites" (never as admin).
    const myRole = requireWsRole(me, id, 'member');
    if (!wsAtLeast(myRole, 'admin') && !featureOn(id, 'memberInvites')) throw forbidden('feature_disabled:memberInvites');
    if (role === 'admin' && myRole !== 'owner') throw forbidden('owner_only');
    const l = login.trim().toLowerCase().replace(/^@/, '');
    const target = get<{ id: string }>(`SELECT id FROM users WHERE username = ? OR email = ?`, l, l);
    if (!target) throw notFound('user_not_found');
    if (wmRow(id, target.id)) throw conflict('already_member');
    const inviteId = newId();
    run(`INSERT INTO workspace_invites (id, workspace_id, user_id, invited_by, role, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role, invited_by = excluded.invited_by, created_at = excluded.created_at`,
      inviteId, id, target.id, me, role, Date.now());
    const row = get<{ id: string; workspace_id: string; invited_by: string; role: WorkspaceRole; created_at: number }>(
      `SELECT * FROM workspace_invites WHERE workspace_id = ? AND user_id = ?`, id, target.id)!;
    const inv = toInvite(row);
    notify({ userId: target.id, kind: 'workspace.invite', title: `${inv.invitedBy.name} invited you to ${inv.workspaceName}`, body: `Join as ${role}`, icon: inv.workspaceIcon, actor: actorOf(me), target: { workspaceId: id } });
    return inv;
  },

  invites(me: string): WorkspaceInvite[] {
    return all<{ id: string; workspace_id: string; invited_by: string; role: WorkspaceRole; created_at: number }>(
      `SELECT i.* FROM workspace_invites i JOIN workspaces w ON w.id = i.workspace_id AND w.deleted = 0 WHERE i.user_id = ? ORDER BY i.created_at DESC`, me,
    ).map(toInvite);
  },

  respondInvite(me: string, inviteId: string, accept: boolean): { workspaceId: string } {
    const inv = get<{ workspace_id: string; role: WorkspaceRole }>(`SELECT workspace_id, role FROM workspace_invites WHERE id = ? AND user_id = ?`, inviteId, me);
    if (!inv) throw notFound();
    if (accept) addMember(inv.workspace_id, me, inv.role);
    else run(`DELETE FROM workspace_invites WHERE id = ?`, inviteId);
    return { workspaceId: inv.workspace_id };
  },

  /** Browse: open + restricted + my private; admins see all. memberOf = spaces I can access. */
  spaces(me: string, id: string): { spaces: SpaceRecord[]; memberOf: string[] } {
    const role = requireWsRole(me, id, 'guest');
    const rows = all<{ id: string; visibility: string }>(`SELECT id, visibility FROM spaces WHERE workspace_id = ? AND deleted = 0`, id);
    const spaces: SpaceRecord[] = [];
    const memberOf: string[] = [];
    for (const r of rows) {
      const access = roleOf(me, r.id);
      if (access) memberOf.push(r.id);
      const visible = wsAtLeast(role, 'admin') || r.visibility !== 'private' || explicitRole(me, r.id) !== null;
      if (!visible) continue;
      const rec = getRecord(r.id);
      if (rec && rec.type === 'space') spaces.push(rec);
    }
    spaces.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
    return { spaces, memberOf };
  },

  /** Restricted spaces: request (space admins approve). Open spaces: instant (implicit access). */
  requestSpaceAccess(me: string, spaceId: string, message = ''): { status: 'pending' | 'joined' } {
    const s = get<{ workspace_id: string | null; visibility: string; deleted: number }>(
      `SELECT workspace_id, visibility, deleted FROM spaces WHERE id = ?`, spaceId);
    if (!s || s.deleted || !s.workspace_id) throw notFound();
    const wsRole = workspaceRoleOf(me, s.workspace_id);
    if (!wsRole) throw notFound();
    if (roleOf(me, spaceId)) return { status: 'joined' };
    if (s.visibility === 'private') throw notFound();
    // Open spaces grant members implicit access (handled above); guests fall through to a request.
    return spaceService.requestAccess(me, spaceId, message);
  },
};

// Feature toggles changed: members re-evaluate gated UI, and AI presence is re-sent when its visibility flips.
onClientWrite((prev, next) => {
  if (next.type !== 'workspace' || !prev || prev.type !== 'workspace') return;
  if (JSON.stringify(prev.features ?? {}) === JSON.stringify(next.features ?? {})) return;
  const id = next.id;
  afterCommit(() => {
    notifyWorkspace(id, 'featuresChanged');
    if (workspaceFeatureOn(prev, 'aiPresence') !== workspaceFeatureOn(next, 'aiPresence')) {
      for (const u of all<{ user_id: string }>(`SELECT user_id FROM workspace_members WHERE workspace_id = ?`, id)) {
        sendToUsers([u.user_id], aiPresence.snapshotMsg(u.user_id));
      }
    }
  });
});

// ── REST ────────────────────────────────────────────────────────────────────
type P = { Params: { id: string; userId: string } };
const roleOfBody = (b: unknown) => (b as { role?: unknown } | null | undefined)?.role;

export async function workspaceRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook('preHandler', async (req) => {
      await authenticate(req);
    });
    const S = workspaceService;
    r.post('/workspaces', async (req) => S.create(uid(req), parse(CreateSchema, req.body).record));
    r.get('/workspaces', async (req) => S.list(uid(req)));
    r.post('/workspaces/join', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
      const b = parse(JoinSchema, req.body);
      return S.join(uid(req), b.inviteCode, b.message);
    });
    r.get('/me/invites', async (req) => S.invites(uid(req)));
    r.post<P>('/me/invites/:id/accept', async (req) => ({ ok: true, ...S.respondInvite(uid(req), req.params.id, true) }));
    r.post<P>('/me/invites/:id/decline', async (req) => ({ ok: true, ...S.respondInvite(uid(req), req.params.id, false) }));
    r.delete<P>('/workspaces/:id', async (req) => (S.delete(uid(req), req.params.id), { ok: true }));
    r.post<P>('/workspaces/:id/transfer', async (req) => {
      const { userId } = parse(z.object({ userId: z.string().min(1) }), req.body);
      S.transfer(uid(req), req.params.id, userId);
      return { ok: true };
    });
    r.post<P>('/workspaces/:id/leave', async (req) => (S.leave(uid(req), req.params.id), { ok: true }));
    r.get<P>('/workspaces/:id/members', async (req) => S.members(uid(req), req.params.id));
    r.patch<P>('/workspaces/:id/members/:userId', async (req) => S.setRole(uid(req), req.params.id, req.params.userId, roleOfBody(req.body)));
    r.delete<P>('/workspaces/:id/members/:userId', async (req) => (S.removeMember(uid(req), req.params.id, req.params.userId), { ok: true }));
    r.get<P>('/workspaces/:id/requests', async (req) => S.requests(uid(req), req.params.id));
    r.post<P>('/workspaces/:id/requests/:userId/approve', async (req) => S.approve(uid(req), req.params.id, req.params.userId, roleOfBody(req.body)));
    r.post<P>('/workspaces/:id/requests/:userId/deny', async (req) => (S.deny(uid(req), req.params.id, req.params.userId), { ok: true }));
    r.post<P>('/workspaces/:id/invite/rotate', async (req) => ({ inviteCode: S.rotateInvite(uid(req), req.params.id) }));
    r.post<P>('/workspaces/:id/invites', async (req) => {
      const b = parse(z.object({ login: z.string().min(1).max(254), role: WsRoleSchema.optional() }), req.body);
      return S.invite(uid(req), req.params.id, b.login, b.role ?? 'member');
    });
    r.get<P>('/workspaces/:id/spaces', async (req) => S.spaces(uid(req), req.params.id));
    r.post<P>('/spaces/:id/request-access', async (req) => {
      const b = parse(z.object({ message: z.string().max(500).optional() }), req.body ?? {});
      return S.requestSpaceAccess(uid(req), req.params.id, b.message);
    });
  });
}
