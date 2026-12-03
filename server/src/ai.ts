// AI presence: sessions persisted in SQLite (history + last-active), broadcast live to everyone who can see the target.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AiLastActive, AiSession, AiSessionScope } from '@monolith/shared';
import { ACCESSIBLE_SPACES_SQL, canReadScope, readersOf, spaceWorkspaceId, workspaceRoleOf } from './access.ts';
import { authenticate, getUserRow, uid } from './auth.ts';
import { all, get, run } from './db.ts';
import { bad, forbidden, notFound, parse } from './http.ts';
import { sendToUsers } from './hub.ts';
import { notifyAi } from './notify.ts';
import { getRecord } from './records.ts';
import { featureOn, featureSql } from './features.ts';

export const AI_TTL_MS = Number(process.env.AI_PRESENCE_TTL_MS) || 600_000; // 10 min after the last write/update (MCP writes refresh it)
const HISTORY_DAYS = Number(process.env.AI_HISTORY_DAYS) || 90;
const MIN_BROADCAST_MS = 2_000;

const AGENTS = new Set<AiSession['agent']>(['claude-code', 'codex', 'cursor', 'gemini-cli', 'claude-desktop', 'other']);
const PHASES = new Set<AiSession['phase']>(['starting', 'working', 'testing', 'waiting', 'idle', 'finishing']);
const OUTCOMES = new Set<NonNullable<AiSession['outcome']>>(['done', 'implemented_untested', 'bugged', 'blocked', 'abandoned']);

/** Live bookkeeping for active sessions (latest state may be newer than the row for < 2 s). */
interface Entry {
  session: AiSession;
  lastBroadcast: number;
  pending: NodeJS.Timeout | null;
  /** Who received the last broadcast (a narrowed scope tells the dropped viewers it ended). */
  audience?: Set<string>;
}
const live = new Map<string, Entry>();

const clip = (v: unknown, n: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const clipOrNull = (v: unknown, n: number): string | null => (typeof v === 'string' && v.trim() ? clip(v, n) : null);
/** Multi-line text (details view): line breaks kept, blank-line runs collapsed, other whitespace squeezed. */
const clipLines = (v: unknown, n: number): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
  return t || null;
};

// ── Persistence ─────────────────────────────────────────────────────────────
function persist(s: AiSession) {
  const { workspaceIds: _viewerOnly, ...row } = s;
  run(
    `INSERT INTO ai_sessions (id, user_id, agent, page_id, space_id, workspace_id, scope, data, started_at, updated_at, ended_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET agent = excluded.agent, page_id = excluded.page_id, space_id = excluded.space_id,
       workspace_id = excluded.workspace_id, scope = excluded.scope, data = excluded.data, updated_at = excluded.updated_at, ended_at = excluded.ended_at`,
    s.id, s.userId, s.agent, s.pageId, s.spaceId, s.workspaceId, scopeOf(s), JSON.stringify(row), s.startedAt, s.updatedAt, s.endedAt,
  );
}
/** Scope with the pre-scope default (space/workspace -> 'workspace', else private). */
const scopeOf = (s: Pick<AiSession, 'scope' | 'spaceId' | 'workspaceId'>): AiSessionScope =>
  s.spaceId ? 'workspace' : s.scope ?? (s.workspaceId ? 'workspace' : 'owner');
const parseRow = (r: { data: string }) => { const s = JSON.parse(r.data) as AiSession; s.scope = scopeOf(s); return s; };
/** Freshest known state of a session (memory first, then DB). */
function load(id: string): AiSession | null {
  const e = live.get(id);
  if (e) return e.session;
  const r = get<{ data: string }>(`SELECT data FROM ai_sessions WHERE id = ?`, id);
  return r ? parseRow(r) : null;
}
const fresher = (s: AiSession) => live.get(s.id)?.session ?? s;

// ── Visibility ──────────────────────────────────────────────────────────────
// A workspace with the "aiPresence" feature off shows its AI sessions to their owner only, and doesn't count
// as shared for 'all'-scope sessions.
const PRESENCE_ON = (wsExpr: string) => featureSql('aiPresence', wsExpr);
const presenceHidden = (s: Pick<AiSession, 'workspaceId'>) => !!s.workspaceId && !featureOn(s.workspaceId, 'aiPresence');
// page/space -> its readers · 'workspace' -> members of workspaceId · 'all' -> everyone sharing a live
// workspace with the owner · 'owner' -> the owner only. The owner always sees their sessions.

/** Everyone sharing a live workspace with `userId` -> the workspace ids they share. */
function coworkersOf(userId: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of all<{ u: string; w: string }>(
    `SELECT y.user_id AS u, x.workspace_id AS w FROM workspace_members x
       JOIN workspace_members y ON y.workspace_id = x.workspace_id
       JOIN workspaces ws ON ws.id = x.workspace_id AND ws.deleted = 0
      WHERE x.user_id = ? AND ${PRESENCE_ON('x.workspace_id')}`, userId,
  )) (out.get(r.u) ?? out.set(r.u, []).get(r.u)!).push(r.w);
  return out;
}
const isAllScope = (s: AiSession) => !s.spaceId && scopeOf(s) === 'all';

/** Who sees a session live. */
function audienceOf(s: AiSession): Set<string> {
  if (presenceHidden(s)) return new Set([s.userId]);
  const scope = scopeOf(s);
  const set = s.spaceId ? readersOf(s.spaceId)
    : scope === 'all' ? new Set(coworkersOf(s.userId).keys())
    : scope === 'workspace' && s.workspaceId ? readersOf(`ws:${s.workspaceId}`) : new Set<string>();
  set.add(s.userId);
  return set;
}

function visibleTo(userId: string, s: AiSession): boolean {
  if (s.userId === userId) return true;
  if (presenceHidden(s)) return false;
  if (s.spaceId) return canReadScope(userId, s.spaceId);
  const scope = scopeOf(s);
  if (scope === 'all') return coworkersOf(s.userId).has(userId);
  if (scope === 'workspace' && s.workspaceId) return workspaceRoleOf(userId, s.workspaceId) !== null;
  return false;
}

/** A session as one viewer gets it: a teammate's 'all' session carries the workspaces they share (UI scoping). */
function forViewer(viewer: string, s: AiSession, co?: Map<string, string[]>): AiSession {
  const { workspaceIds: _drop, ...stored } = s;
  // Name and picture are the owner's current ones, not the snapshot taken when the session started.
  const u = getUserRow(s.userId);
  const base = u ? { ...stored, userName: u.name, userAvatarAssetId: u.avatar_asset_id } : stored;
  if (!isAllScope(s) || s.userId === viewer) return base;
  return { ...base, workspaceIds: (co ?? coworkersOf(s.userId)).get(viewer) ?? [] };
}

/** SQL predicate (alias `a`) for sessions visible to ?1. Must be the first placeholder use in the statement. */
const VISIBLE_SQL = `(a.user_id = ?1 OR ((a.workspace_id IS NULL OR ${PRESENCE_ON('a.workspace_id')}) AND (
     a.space_id IN (${ACCESSIBLE_SPACES_SQL})
  OR (a.space_id IS NULL AND a.scope = 'workspace' AND a.workspace_id IN (
        SELECT wm.workspace_id FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id AND w.deleted = 0 WHERE wm.user_id = ?1))
  OR (a.space_id IS NULL AND a.scope = 'all' AND a.user_id IN (
        SELECT y.user_id FROM workspace_members x JOIN workspace_members y ON y.workspace_id = x.workspace_id
          JOIN workspaces w ON w.id = x.workspace_id AND w.deleted = 0 WHERE x.user_id = ?1 AND ${PRESENCE_ON('x.workspace_id')})))))`;

/**
 * Workspace context filter (alias `a`, viewer = ?1): a workspace shows its own sessions plus the 'all' sessions
 * of its members (when the viewer is one); Personal (null) shows workspace-less sessions minus teammates' 'all' ones.
 */
function wsFilterSql(wsId: string | null | undefined, params: (string | number | null)[]): string | null {
  if (wsId === undefined) return null;
  if (wsId === null) return `(a.workspace_id IS NULL AND (a.scope <> 'all' OR a.user_id = ?1))`;
  params.push(wsId, wsId, wsId);
  return `(a.workspace_id = ? OR (a.space_id IS NULL AND a.scope = 'all'
    AND a.user_id IN (SELECT user_id FROM workspace_members WHERE workspace_id = ?)
    AND EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?1)))`;
}

/** Users whose AIs the viewer may see in last-active: themselves plus anyone sharing a workspace or space. */
const COWORKERS_SQL = `
  SELECT ?1
  UNION SELECT y.user_id FROM workspace_members x JOIN workspace_members y ON x.workspace_id = y.workspace_id
          JOIN workspaces w ON w.id = x.workspace_id AND w.deleted = 0 WHERE x.user_id = ?1 AND ${PRESENCE_ON('x.workspace_id')}
  UNION SELECT m.user_id FROM members m WHERE m.space_id IN (${ACCESSIBLE_SPACES_SQL})`;

// ── Broadcast (max 1 per 2 s per session; each broadcast persists) ─────────
function flush(e: Entry) {
  if (e.pending) {
    clearTimeout(e.pending);
    e.pending = null;
  }
  e.lastBroadcast = Date.now();
  persist(e.session);
  const s = e.session;
  const audience = audienceOf(s);
  if (isAllScope(s)) {
    // Per-recipient copy: each teammate learns which of their workspaces they share with the owner.
    const co = coworkersOf(s.userId);
    const groups = new Map<string, Set<string>>();
    for (const u of audience) {
      const k = u === s.userId ? '' : (co.get(u) ?? []).sort().join(',');
      (groups.get(k) ?? groups.set(k, new Set()).get(k)!).add(u);
    }
    for (const [k, users] of groups) sendToUsers(users, { t: 'aiPresenceUpdate', session: k ? { ...s, workspaceIds: k.split(',') } : s });
  } else sendToUsers(audience, { t: 'aiPresenceUpdate', session: s });
  // Scope narrowed (e.g. "all" -> "personal"): viewers who lost access see it end (redacted) instead of lingering.
  const dropped = e.audience ? [...e.audience].filter((u) => !audience.has(u)) : [];
  if (dropped.length && !s.endedAt) {
    sendToUsers(new Set(dropped), { t: 'aiPresenceUpdate', session: { ...s, task: '', detail: null, status: '', project: null, branch: null, endedAt: e.lastBroadcast, outcome: null, summary: null } });
  }
  e.audience = audience;
  if (s.endedAt) live.delete(s.id);
}

function broadcast(e: Entry, force = false) {
  const wait = e.lastBroadcast + MIN_BROADCAST_MS - Date.now();
  if (!force && wait > 0) {
    e.pending ??= setTimeout(() => {
      e.pending = null;
      flush(e);
    }, wait);
    return;
  }
  flush(e);
}

/**
 * Resolve the target server-side (client values are not trusted): a page (or space) decides spaceId/workspaceId;
 * without one, `scope` decides: 'owner' = private, 'workspace' = a workspace the user belongs to, else 'all' (default).
 */
function resolveTarget(userId: string, input: Partial<AiSession>): Pick<AiSession, 'pageId' | 'spaceId' | 'workspaceId' | 'scope'> {
  if (typeof input.pageId === 'string' && input.pageId) {
    const page = getRecord(input.pageId);
    if (!page || page.type !== 'page' || page.deleted) throw notFound('page_not_found');
    if (!canReadScope(userId, page.spaceId)) throw forbidden();
    return { pageId: page.id, spaceId: page.spaceId, workspaceId: page.spaceId.startsWith('user:') ? null : spaceWorkspaceId(page.spaceId), scope: 'workspace' };
  }
  if (typeof input.spaceId === 'string' && input.spaceId) {
    if (!canReadScope(userId, input.spaceId)) throw forbidden();
    return { pageId: null, spaceId: input.spaceId, workspaceId: input.spaceId.startsWith('user:') ? null : spaceWorkspaceId(input.spaceId), scope: 'workspace' };
  }
  if (input.scope === 'owner') return { pageId: null, spaceId: null, workspaceId: null, scope: 'owner' };
  if (input.scope !== 'all' && typeof input.workspaceId === 'string' && input.workspaceId) {
    if (!workspaceRoleOf(userId, input.workspaceId)) throw forbidden();
    return { pageId: null, spaceId: null, workspaceId: input.workspaceId, scope: 'workspace' };
  }
  if (input.scope === 'workspace') throw bad('workspace_required');
  return { pageId: null, spaceId: null, workspaceId: null, scope: 'all' };
}

export interface SessionFilter {
  workspaceId?: string | null;
  spaceId?: string;
  pageId?: string;
  userId?: string;
  history?: boolean;
  limit?: number;
  before?: number;
  /** Internal: every visible session instead of "own active" for an empty filter. */
  all?: boolean;
}

export const aiPresence = {
  upsert(userId: string, input: Partial<AiSession>, client?: { name: string; version: string } | null): AiSession {
    const id = clip(input.id, 64);
    if (!id) throw bad('missing_session_id');
    const prev = load(id);
    if (prev && prev.userId !== userId) throw forbidden();
    const target = resolveTarget(userId, input);
    const user = getUserRow(userId)!;
    const now = Date.now();
    const reopen = !prev || !!prev.endedAt;
    const agent = AGENTS.has(input.agent as AiSession['agent']) ? (input.agent as AiSession['agent']) : prev?.agent ?? 'other';
    const progress = typeof input.progress === 'number' && Number.isFinite(input.progress) ? Math.min(1, Math.max(0, input.progress)) : null;
    const session: AiSession = {
      id, userId, userName: user.name, userAvatarAssetId: user.avatar_asset_id, agent,
      agentLabel: clip(input.agentLabel, 40) || prev?.agentLabel || client?.name || 'AI agent',
      model: clip(input.model, 60) || prev?.model || '',
      status: clip(input.status, 80) || prev?.status || '',
      task: clip(input.task, 120) || prev?.task || '',
      // Sent explicitly (string or null) = replace; omitted = keep.
      detail: 'detail' in input ? clipLines(input.detail, 800) : prev?.detail ?? null,
      ...target,
      project: clipOrNull(input.project, 80) ?? prev?.project ?? null,
      branch: clipOrNull(input.branch, 80) ?? prev?.branch ?? null,
      ...((clipOrNull(input.externalId, 64) ?? prev?.externalId) ? { externalId: clipOrNull(input.externalId, 64) ?? prev?.externalId } : {}),
      phase: PHASES.has(input.phase as AiSession['phase']) ? (input.phase as AiSession['phase']) : prev?.phase ?? 'working',
      progress,
      steps: reopen ? 0 : prev!.steps + 1,
      startedAt: reopen ? now : prev!.startedAt,
      updatedAt: now,
      endedAt: null,
      outcome: null,
      summary: null,
    };
    let entry = live.get(id);
    if (!entry) live.set(id, (entry = { session, lastBroadcast: 0, pending: null }));
    entry.session = session;
    // A page change must hit the DB at once: page-scoped lookups (claim_task's "is another AI on this
    // task?") query ai_sessions.page_id, which would otherwise lag up to MIN_BROADCAST_MS.
    broadcast(entry, reopen || prev?.pageId !== session.pageId || prev?.scope !== session.scope || prev?.workspaceId !== session.workspaceId);
    if (reopen && !isAmbient(session)) notifyAi(session, 'started', audienceOf(session));
    return session;
  },

  end(userId: string, sessionId: string, outcome: AiSession['outcome'], summary: string | null): AiSession | null {
    const s = load(sessionId);
    if (!s) return null;
    if (s.userId !== userId) throw forbidden();
    if (s.endedAt) return s;
    return finish(s, OUTCOMES.has(outcome as NonNullable<AiSession['outcome']>) ? outcome : 'done', clipOrNull(summary, 200));
  },

  /**
   * Sessions visible to the viewer, newest first (active first when no `before`).
   * An empty filter means the caller's own active sessions. `history: false` = active only.
   */
  list(viewer: string, f: SessionFilter = {}): AiSession[] {
    const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
    const emptyFilter = !f.all && f.workspaceId === undefined && !f.spaceId && !f.pageId && !f.userId && !f.history && f.before === undefined;
    const where: string[] = [VISIBLE_SQL];
    const params: (string | number | null)[] = [viewer];
    if (emptyFilter) (where.push('a.user_id = ?'), params.push(viewer));
    if (f.userId) (where.push('a.user_id = ?'), params.push(f.userId));
    if (f.pageId) (where.push('a.page_id = ?'), params.push(f.pageId));
    if (f.spaceId) (where.push('a.space_id = ?'), params.push(f.spaceId));
    const ws = wsFilterSql(f.workspaceId, params);
    if (ws) where.push(ws);
    if (!f.history) where.push('a.ended_at IS NULL');
    if (f.before !== undefined) (where.push('a.updated_at < ?'), params.push(f.before));
    const order = f.before === undefined ? '(a.ended_at IS NULL) DESC, a.updated_at DESC' : 'a.updated_at DESC';
    params.push(limit);
    return all<{ data: string }>(`SELECT a.data FROM ai_sessions a WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ?`, ...params)
      .map((r) => forViewer(viewer, fresher(parseRow(r))));
  },

  /** One entry per (user, agent) the viewer may know about; details are redacted when the latest session isn't visible. */
  lastActive(viewer: string, f: { workspaceId?: string | null } = {}): AiLastActive[] {
    const params: (string | number | null)[] = [viewer];
    const wsSql = wsFilterSql(f.workspaceId, params);
    // Teammates' private ('owner') sessions never surface, not even redacted.
    const rows = all<{ data: string }>(
      `SELECT data FROM (
         SELECT a.data, ROW_NUMBER() OVER (PARTITION BY a.user_id, a.agent ORDER BY a.updated_at DESC) AS rn
           FROM ai_sessions a WHERE a.user_id IN (${COWORKERS_SQL}) AND (a.user_id = ?1 OR (a.scope <> 'owner'
             AND (a.workspace_id IS NULL OR ${PRESENCE_ON('a.workspace_id')}))) ${wsSql ? `AND ${wsSql}` : ''}
       ) WHERE rn = 1`,
      ...params,
    );
    return rows
      .map((r) => forViewer(viewer, fresher(parseRow(r))))
      .map((s): AiLastActive => {
        const visible = visibleTo(viewer, s);
        let pageTitle: string | null = null;
        if (visible && s.pageId) {
          const page = getRecord(s.pageId);
          if (page && page.type === 'page' && canReadScope(viewer, page.spaceId)) pageTitle = page.title || 'Untitled';
        }
        return {
          userId: s.userId, userName: s.userName, userAvatarAssetId: s.userAvatarAssetId, agent: s.agent, agentLabel: s.agentLabel,
          model: s.model, active: !s.endedAt, sessionId: s.id, lastActiveAt: s.endedAt ?? s.updatedAt,
          task: visible ? s.task : '', status: visible ? s.status : '',
          pageId: visible ? s.pageId : null, pageTitle,
          spaceId: visible ? s.spaceId : null, workspaceId: visible ? s.workspaceId : null,
          scope: s.scope, workspaceIds: visible ? s.workspaceIds : undefined,
          outcome: s.outcome,
          summary: visible ? s.summary : null,
          detail: visible ? s.detail ?? null : null,
          project: visible ? s.project : null, branch: visible ? s.branch : null,
          phase: s.phase, progress: visible ? s.progress : null, steps: s.steps, startedAt: s.startedAt, endedAt: s.endedAt,
        };
      })
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt);
  },

  /** Who worked on a page/row. */
  page(viewer: string, pageId: string): { active: AiSession[]; history: AiSession[] } {
    const page = getRecord(pageId);
    if (!page || page.type !== 'page' || !canReadScope(viewer, page.spaceId)) throw notFound();
    const rows = aiPresence.list(viewer, { pageId, history: true, limit: 100 });
    return { active: rows.filter((s) => !s.endedAt), history: rows.filter((s) => !!s.endedAt) };
  },

  snapshotMsg(viewer: string) {
    return { t: 'aiPresence' as const, sessions: aiPresence.list(viewer, { all: true, limit: 200 }), lastActive: aiPresence.lastActive(viewer) };
  },
};

/** Started by agent hooks and not tied to a page: background activity, never a notification. */
const isAmbient = (s: AiSession) => !!s.externalId && !s.pageId;

function finish(s: AiSession, outcome: AiSession['outcome'], summary: string | null, at = Date.now()): AiSession {
  const ended: AiSession = { ...s, endedAt: at, updatedAt: at, outcome, summary };
  const e = live.get(s.id) ?? { session: ended, lastBroadcast: 0, pending: null };
  e.session = ended;
  live.set(s.id, e);
  flush(e);
  // No 'finished' notification for expiry (abandoned / idle) or for ambient hook sessions (every agent session would ping).
  if (outcome && outcome !== 'abandoned' && !isAmbient(ended)) notifyAi(ended, 'finished', audienceOf(ended));
  return ended;
}

// ── Expiry, startup recovery, retention ─────────────────────────────────────
function sweep() {
  const now = Date.now();
  const cutoff = now - AI_TTL_MS;
  for (const r of all<{ data: string }>(`SELECT data FROM ai_sessions WHERE ended_at IS NULL AND updated_at < ?`, cutoff)) {
    const s = fresher(parseRow(r));
    // An idle session (agent finished its turn: "Waiting for you") just becomes last-active, no outcome.
    // Only one that went silent while working counts as abandoned (shown as "Stopped responding").
    if (!s.endedAt && s.updatedAt < cutoff) finish(s, s.phase === 'waiting' || s.phase === 'idle' ? null : 'abandoned', s.summary, Math.min(now, s.updatedAt + AI_TTL_MS));
  }
}
export function pruneAiHistory() {
  run(`DELETE FROM ai_sessions WHERE ended_at IS NOT NULL AND ended_at < ?`, Date.now() - HISTORY_DAYS * 24 * 3600_000);
}

const timers: NodeJS.Timeout[] = [];
export function startAiSweeper() {
  sweep(); // rows left active by a previous process that have since gone stale
  pruneAiHistory();
  const every = Math.max(250, Math.min(10_000, Math.floor(AI_TTL_MS / 4)));
  timers.push(setInterval(sweep, every), setInterval(pruneAiHistory, 24 * 3600_000));
  for (const t of timers) t.unref();
}
export function stopAiSweeper() {
  for (const t of timers) clearInterval(t);
  // Persist any coalesced-but-unsent state before exit.
  for (const e of live.values()) if (e.pending) flush(e);
}

// ── REST ────────────────────────────────────────────────────────────────────
const ListQ = z.object({
  workspaceId: z.string().max(128).optional(),
  spaceId: z.string().max(128).optional(),
  pageId: z.string().max(128).optional(),
  userId: z.string().max(128).optional(),
  before: z.coerce.number().int().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
const wsParam = (v: string | undefined) => (v === undefined ? undefined : v === '' || v === 'null' ? null : v);

export async function aiRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook('preHandler', async (req) => {
      await authenticate(req);
    });
    r.get('/ai/sessions', async (req) => {
      const q = parse(ListQ, req.query);
      return aiPresence.list(uid(req), { ...q, workspaceId: wsParam(q.workspaceId), history: true });
    });
    r.get<{ Querystring: { workspaceId?: string } }>('/ai/last-active', async (req) =>
      aiPresence.lastActive(uid(req), { workspaceId: wsParam(req.query.workspaceId) }));
    r.get<{ Params: { pageId: string } }>('/ai/page/:pageId', async (req) => aiPresence.page(uid(req), req.params.pageId));
    // Desktop relay for local-MCP sessions without a cloud page (the WS relay only carries cloud-space sessions).
    r.post<{ Body: { session?: Partial<AiSession> } }>('/ai/sessions', async (req) => {
      const s = req.body?.session;
      if (!s || typeof s !== 'object') throw bad('missing_session');
      return aiPresence.upsert(uid(req), s);
    });
    r.post<{ Params: { id: string }; Body: { outcome?: AiSession['outcome']; summary?: string | null } }>('/ai/sessions/:id/end', async (req) =>
      aiPresence.end(uid(req), req.params.id, req.body?.outcome ?? 'done', req.body?.summary ?? null));
  });
}
