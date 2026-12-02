// AI presence: sessions persisted in SQLite (history + last-active), broadcast live to everyone who can see the target.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AiLastActive, AiSession } from '@monolith/shared';
import { ACCESSIBLE_SPACES_SQL, canReadScope, readersOf, spaceWorkspaceId, workspaceRoleOf } from './access.ts';
import { authenticate, getUserRow, uid } from './auth.ts';
import { all, get, run } from './db.ts';
import { bad, forbidden, notFound, parse } from './http.ts';
import { sendToUsers } from './hub.ts';
import { notifyAi } from './notify.ts';
import { getRecord } from './records.ts';

export const AI_TTL_MS = Number(process.env.AI_PRESENCE_TTL_MS) || 600_000; // 10 min after the last write/update (MCP writes refresh it)
const HISTORY_DAYS = Number(process.env.AI_HISTORY_DAYS) || 90;
const MIN_BROADCAST_MS = 2_000;

const AGENTS = new Set<AiSession['agent']>(['claude-code', 'codex', 'cursor', 'gemini-cli', 'claude-desktop', 'other']);
const PHASES = new Set<AiSession['phase']>(['starting', 'working', 'testing', 'waiting', 'finishing']);
const OUTCOMES = new Set<NonNullable<AiSession['outcome']>>(['done', 'implemented_untested', 'bugged', 'blocked', 'abandoned']);

/** Live bookkeeping for active sessions (latest state may be newer than the row for < 2 s). */
interface Entry {
  session: AiSession;
  lastBroadcast: number;
  pending: NodeJS.Timeout | null;
}
const live = new Map<string, Entry>();

const clip = (v: unknown, n: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const clipOrNull = (v: unknown, n: number): string | null => (typeof v === 'string' && v.trim() ? clip(v, n) : null);

// ── Persistence ─────────────────────────────────────────────────────────────
function persist(s: AiSession) {
  run(
    `INSERT INTO ai_sessions (id, user_id, agent, page_id, space_id, workspace_id, data, started_at, updated_at, ended_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET agent = excluded.agent, page_id = excluded.page_id, space_id = excluded.space_id,
       workspace_id = excluded.workspace_id, data = excluded.data, updated_at = excluded.updated_at, ended_at = excluded.ended_at`,
    s.id, s.userId, s.agent, s.pageId, s.spaceId, s.workspaceId, JSON.stringify(s), s.startedAt, s.updatedAt, s.endedAt,
  );
}
const parseRow = (r: { data: string }) => JSON.parse(r.data) as AiSession;
/** Freshest known state of a session (memory first, then DB). */
function load(id: string): AiSession | null {
  const e = live.get(id);
  if (e) return e.session;
  const r = get<{ data: string }>(`SELECT data FROM ai_sessions WHERE id = ?`, id);
  return r ? parseRow(r) : null;
}
const fresher = (s: AiSession) => live.get(s.id)?.session ?? s;

// ── Visibility ──────────────────────────────────────────────────────────────
/** Who sees a session live: readers of its space, else workspace members, else only its owner. */
function audienceOf(s: AiSession): Set<string> {
  const set = s.spaceId ? readersOf(s.spaceId) : s.workspaceId ? readersOf(`ws:${s.workspaceId}`) : new Set<string>();
  set.add(s.userId);
  return set;
}

function visibleTo(userId: string, s: AiSession): boolean {
  if (s.userId === userId) return true;
  if (s.spaceId) return canReadScope(userId, s.spaceId);
  if (s.workspaceId) return workspaceRoleOf(userId, s.workspaceId) !== null;
  return false;
}

/** SQL predicate (alias `a`) for sessions visible to ?1. Must be the first placeholder use in the statement. */
const VISIBLE_SQL = `(a.user_id = ?1
  OR a.space_id IN (${ACCESSIBLE_SPACES_SQL})
  OR (a.space_id IS NULL AND a.workspace_id IN (
        SELECT wm.workspace_id FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id AND w.deleted = 0 WHERE wm.user_id = ?1)))`;

/** Users whose AIs the viewer may see in last-active: themselves plus anyone sharing a workspace or space. */
const COWORKERS_SQL = `
  SELECT ?1
  UNION SELECT y.user_id FROM workspace_members x JOIN workspace_members y ON x.workspace_id = y.workspace_id
          JOIN workspaces w ON w.id = x.workspace_id AND w.deleted = 0 WHERE x.user_id = ?1
  UNION SELECT m.user_id FROM members m WHERE m.space_id IN (${ACCESSIBLE_SPACES_SQL})`;

// ── Broadcast (max 1 per 2 s per session; each broadcast persists) ─────────
function flush(e: Entry) {
  if (e.pending) {
    clearTimeout(e.pending);
    e.pending = null;
  }
  e.lastBroadcast = Date.now();
  persist(e.session);
  sendToUsers(audienceOf(e.session), { t: 'aiPresenceUpdate', session: e.session });
  if (e.session.endedAt) live.delete(e.session.id);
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

/** Resolve the target server-side: spaceId/workspaceId always derive from pageId (client values are not trusted). */
function resolveTarget(userId: string, input: Partial<AiSession>) {
  if (typeof input.pageId === 'string' && input.pageId) {
    const page = getRecord(input.pageId);
    if (!page || page.type !== 'page' || page.deleted) throw notFound('page_not_found');
    if (!canReadScope(userId, page.spaceId)) throw forbidden();
    return { pageId: page.id, spaceId: page.spaceId, workspaceId: page.spaceId.startsWith('user:') ? null : spaceWorkspaceId(page.spaceId) };
  }
  if (typeof input.spaceId === 'string' && input.spaceId) {
    if (!canReadScope(userId, input.spaceId)) throw forbidden();
    return { pageId: null, spaceId: input.spaceId, workspaceId: input.spaceId.startsWith('user:') ? null : spaceWorkspaceId(input.spaceId) };
  }
  if (typeof input.workspaceId === 'string' && input.workspaceId) {
    if (!workspaceRoleOf(userId, input.workspaceId)) throw forbidden();
    return { pageId: null, spaceId: null, workspaceId: input.workspaceId };
  }
  return { pageId: null, spaceId: null, workspaceId: null };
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
      ...target,
      project: clipOrNull(input.project, 80) ?? prev?.project ?? null,
      branch: clipOrNull(input.branch, 80) ?? prev?.branch ?? null,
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
    broadcast(entry, reopen || prev?.pageId !== session.pageId);
    if (reopen) notifyAi(session, 'started', audienceOf(session));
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
    if (f.workspaceId === null) where.push('a.workspace_id IS NULL');
    else if (f.workspaceId !== undefined) (where.push('a.workspace_id = ?'), params.push(f.workspaceId));
    if (!f.history) where.push('a.ended_at IS NULL');
    if (f.before !== undefined) (where.push('a.updated_at < ?'), params.push(f.before));
    const order = f.before === undefined ? '(a.ended_at IS NULL) DESC, a.updated_at DESC' : 'a.updated_at DESC';
    params.push(limit);
    return all<{ data: string }>(`SELECT a.data FROM ai_sessions a WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ?`, ...params)
      .map((r) => fresher(parseRow(r)));
  },

  /** One entry per (user, agent) the viewer may know about; details are redacted when the latest session isn't visible. */
  lastActive(viewer: string, f: { workspaceId?: string | null } = {}): AiLastActive[] {
    const params: (string | null)[] = [viewer];
    let ws = '';
    if (f.workspaceId === null) ws = 'AND a.workspace_id IS NULL';
    else if (f.workspaceId !== undefined) (ws = 'AND a.workspace_id = ?'), params.push(f.workspaceId);
    const rows = all<{ data: string }>(
      `SELECT data FROM (
         SELECT a.data, ROW_NUMBER() OVER (PARTITION BY a.user_id, a.agent ORDER BY a.updated_at DESC) AS rn
           FROM ai_sessions a WHERE a.user_id IN (${COWORKERS_SQL}) ${ws}
       ) WHERE rn = 1`,
      ...params,
    );
    return rows
      .map((r) => fresher(parseRow(r)))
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
          outcome: s.outcome,
          summary: visible ? s.summary : null,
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

function finish(s: AiSession, outcome: AiSession['outcome'], summary: string | null, at = Date.now()): AiSession {
  const ended: AiSession = { ...s, endedAt: at, updatedAt: at, outcome, summary };
  const e = live.get(s.id) ?? { session: ended, lastBroadcast: 0, pending: null };
  e.session = ended;
  live.set(s.id, e);
  flush(e);
  if (outcome !== 'abandoned') notifyAi(ended, 'finished', audienceOf(ended));
  return ended;
}

// ── Expiry, startup recovery, retention ─────────────────────────────────────
function sweep() {
  const now = Date.now();
  const cutoff = now - AI_TTL_MS;
  for (const r of all<{ data: string }>(`SELECT data FROM ai_sessions WHERE ended_at IS NULL AND updated_at < ?`, cutoff)) {
    const s = fresher(parseRow(r));
    if (!s.endedAt && s.updatedAt < cutoff) finish(s, 'abandoned', s.summary, Math.min(now, s.updatedAt + AI_TTL_MS));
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
  });
}
