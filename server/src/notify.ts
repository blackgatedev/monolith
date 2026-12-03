// Notifications: storage, generation rules, WS push, REST.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  AiSession, AnyRecord, AppNotification, Icon, NotificationKind, NotificationPrefs, PageRecord, PropertyDef, SettingsRecord,
} from '@monolith/shared';
import { canReadScope, sharesSpace } from './access.ts';
import { authenticate, getUserRow, uid } from './auth.ts';
import { afterCommit, all, get, run } from './db.ts';
import { bad, forbidden, parse } from './http.ts';
import { sendToUser } from './hub.ts';
import { newId } from './ids.ts';
import { getRecord, onClientWrite } from './records.ts';

type NewNotification = Omit<AppNotification, 'id' | 'createdAt' | 'readAt'>;

export function prefsOf(userId: string): NotificationPrefs | undefined {
  const s = getRecord(`settings:${userId}`) as SettingsRecord | null;
  return s?.notifications;
}

export function actorOf(userId: string, agent?: AiSession['agent']): AppNotification['actor'] {
  const u = getUserRow(userId);
  return { userId, name: u?.name ?? 'Someone', avatarAssetId: u?.avatar_asset_id ?? null, ...(agent ? { agent } : {}) };
}

/** Create + push a notification, unless the recipient disabled that kind. Returns null when suppressed. */
export function notify(n: NewNotification): AppNotification | null {
  if (!getUserRow(n.userId)) return null;
  if (prefsOf(n.userId)?.kinds?.[n.kind] === false) return null;
  const full: AppNotification = {
    ...n,
    title: n.title.slice(0, 200),
    body: n.body.slice(0, 500),
    icon: n.icon ?? null,
    id: newId(),
    createdAt: Date.now(),
    readAt: null,
  };
  const { id, userId, kind, createdAt, readAt: _r, ...data } = full;
  run(`INSERT INTO notifications (id, user_id, kind, data, created_at) VALUES (?, ?, ?, ?, ?)`, id, userId, kind, JSON.stringify(data), createdAt);
  afterCommit(() => sendToUser(userId, { t: 'notification', notification: full }));
  return full;
}

interface NotifRow { id: string; user_id: string; kind: NotificationKind; data: string; created_at: number; read_at: number | null }
const toNotification = (r: NotifRow): AppNotification => ({
  ...(JSON.parse(r.data) as Omit<AppNotification, 'id' | 'userId' | 'kind' | 'createdAt' | 'readAt'>),
  id: r.id, userId: r.user_id, kind: r.kind, createdAt: Number(r.created_at), readAt: r.read_at === null ? null : Number(r.read_at),
});

const unreadCount = (me: string) =>
  Number(get<{ n: number }>(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL`, me)!.n);

export const notificationService = {
  list(me: string, opts: { before?: number; limit?: number; unreadOnly?: boolean } = {}) {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const rows = all<NotifRow>(
      `SELECT * FROM notifications WHERE user_id = ? AND created_at < ? ${opts.unreadOnly ? 'AND read_at IS NULL' : ''}
        ORDER BY created_at DESC LIMIT ?`,
      me, opts.before ?? Number.MAX_SAFE_INTEGER, limit,
    );
    // Actor pictures are the actor's current ones (a changed avatar shows on old notifications too).
    const pics = new Map<string, string | null>();
    const pic = (id: string) => { if (!pics.has(id)) pics.set(id, getUserRow(id)?.avatar_asset_id ?? null); return pics.get(id)!; };
    const items = rows.map(toNotification).map((n) => (n.actor?.userId ? { ...n, actor: { ...n.actor, avatarAssetId: pic(n.actor.userId) } } : n));
    return { items, unread: unreadCount(me) };
  },
  /** Returns the remaining unread count. */
  markRead(me: string, ids: string[] | 'all'): number {
    const now = Date.now();
    if (ids === 'all') run(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL`, now, me);
    else for (const id of ids) run(`UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL`, now, id, me);
    return unreadCount(me);
  },
  /** User-initiated notification (e.g. an AI asking for input). Recipient must share a space/workspace. */
  send(me: string, n: NewNotification): AppNotification {
    if (typeof n.userId !== 'string' || !getUserRow(n.userId)) throw bad('unknown_user');
    if (!sharesSpace(me, n.userId)) throw forbidden('no_shared_space');
    const kinds: NotificationKind[] = ['ai.needsInput', 'mention', 'task.dueSoon', 'task.assigned', 'task.statusChanged'];
    const kind = kinds.includes(n.kind) ? n.kind : 'ai.needsInput';
    const out = notify({
      userId: n.userId, kind, title: String(n.title ?? ''), body: String(n.body ?? ''), icon: (n.icon ?? null) as Icon,
      actor: actorOf(me, n.actor?.agent), target: sanitizeTarget(me, n.target),
    });
    if (!out) throw forbidden('suppressed_by_recipient');
    return out;
  },
};

function sanitizeTarget(me: string, t: AppNotification['target']): AppNotification['target'] {
  if (!t || typeof t !== 'object') return null;
  const out: NonNullable<AppNotification['target']> = {};
  if (typeof t.pageId === 'string') {
    const r = getRecord(t.pageId);
    if (r && canReadScope(me, r.spaceId)) {
      out.pageId = r.id;
      out.spaceId = r.spaceId;
    }
  } else if (typeof t.spaceId === 'string' && canReadScope(me, t.spaceId)) out.spaceId = t.spaceId;
  if (typeof t.workspaceId === 'string' && canReadScope(me, `ws:${t.workspaceId}`)) out.workspaceId = t.workspaceId;
  return Object.keys(out).length ? out : null;
}

// ── Generation rules on client writes ───────────────────────────────────────
const asIds = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : []);

function mentionedUsers(node: unknown, out = new Set<string>()): Set<string> {
  if (!node || typeof node !== 'object') return out;
  const n = node as { type?: unknown; attrs?: { userId?: unknown }; content?: unknown };
  if (typeof n.type === 'string' && /mention/i.test(n.type) && typeof n.attrs?.userId === 'string') out.add(n.attrs.userId);
  if (Array.isArray(n.content)) for (const c of n.content) mentionedUsers(c, out);
  return out;
}

const pageTitle = (p: PageRecord) => p.title?.trim() || 'Untitled';

function rowSchema(row: PageRecord): { db: PageRecord; props: PropertyDef[] } | null {
  if (!row.parentId) return null;
  const parent = getRecord(row.parentId);
  if (!parent || parent.type !== 'page' || parent.kind !== 'database' || !parent.database) return null;
  return { db: parent, props: parent.database.properties ?? [] };
}

function valueLabel(prop: PropertyDef, v: unknown): string {
  if (typeof v === 'boolean') return v ? 'Done' : 'Not done';
  if (typeof v === 'string') return prop.options?.find((o) => o.id === v)?.name ?? v;
  return v == null ? 'empty' : String(v);
}

function onPageWrite(prev: AnyRecord | null, next: AnyRecord, actorId: string) {
  if (next.type !== 'page' || next.deleted) return;
  const p = prev && prev.type === 'page' ? prev : null;
  const actor = actorOf(actorId);
  const target = { pageId: next.id, spaceId: next.spaceId };
  const canSee = (u: string) => u !== actorId && canReadScope(u, next.spaceId);

  // Mentions in content.
  if (next.content !== p?.content) {
    const before = mentionedUsers(p?.content);
    for (const u of mentionedUsers(next.content)) {
      if (before.has(u) || !canSee(u)) continue;
      notify({ userId: u, kind: 'mention', title: `${actor!.name} mentioned you`, body: pageTitle(next), icon: next.icon, actor, target });
    }
  }

  const schema = rowSchema(next);
  if (!schema) return;
  const assigneeProps = schema.props.filter((d) => d.role === 'assignee');
  const statusProps = schema.props.filter((d) => d.role === 'status' || d.role === 'done');
  const assignees = new Set(assigneeProps.flatMap((d) => asIds(next.props?.[d.id])));

  // task.assigned: assignee-role person prop gained a user.
  const prevAssignees = new Set(assigneeProps.flatMap((d) => asIds(p?.props?.[d.id])));
  for (const u of assignees) {
    if (prevAssignees.has(u) || !canSee(u)) continue;
    notify({
      userId: u, kind: 'task.assigned', title: `${actor!.name} assigned you a task`, body: `${pageTitle(next)} · ${pageTitle(schema.db)}`,
      icon: next.icon, actor, target,
    });
  }

  // task.statusChanged (not on create): assignees, the row's creator and reporters. One notification per
  // person per write, never to the actor. AI (MCP) writes run as the AI's owner, so their own rows are skipped too.
  if (!p) return;
  const changed = statusProps.filter((d) => JSON.stringify(p.props?.[d.id] ?? null) !== JSON.stringify(next.props?.[d.id] ?? null));
  if (!changed.length) return;
  const recipients = new Set<string>(assignees);
  if (next.createdBy) recipients.add(next.createdBy);
  for (const u of reportersOf(schema.props, next)) recipients.add(u);
  const changes = changed.map((d) => `${d.name}: ${valueLabel(d, p.props?.[d.id])} → ${valueLabel(d, next.props?.[d.id])}`).join(', ');
  const last = changed[changed.length - 1]!;
  for (const u of recipients) {
    if (!canSee(u)) continue;
    notify({
      userId: u, kind: 'task.statusChanged', title: `${pageTitle(next)}: ${valueLabel(last, next.props?.[last.id])}`,
      body: `${changes} · ${pageTitle(next)} · ${pageTitle(schema.db)}`, icon: next.icon, actor, target,
    });
  }
}

const REPORTER_NAME = /^(reporter|reported by|created by|creator|requested by|requester|author)$/i;
/** People acting as the row's reporter: a 'reporter'-role property, else a person / created-by property named like one. */
function reportersOf(props: PropertyDef[], row: PageRecord): string[] {
  const byRole = props.filter((d) => (d.role as string | undefined) === 'reporter');
  const defs = byRole.length ? byRole : props.filter((d) => (d.type === 'person' || d.type === 'createdBy') && REPORTER_NAME.test(d.name.trim()));
  return defs.flatMap((d) => (d.type === 'createdBy' ? (row.createdBy ? [row.createdBy] : []) : asIds(row.props?.[d.id])));
}
onClientWrite(onPageWrite);

// ── AI activity ─────────────────────────────────────────────────────────────
function assigneesOfPage(pageId: string | null): Set<string> {
  if (!pageId) return new Set();
  const page = getRecord(pageId);
  if (!page || page.type !== 'page') return new Set();
  const schema = rowSchema(page);
  if (!schema) return new Set();
  return new Set(schema.props.filter((d) => d.role === 'assignee').flatMap((d) => asIds(page.props?.[d.id])));
}

const OUTCOME_LABEL: Record<NonNullable<AiSession['outcome']>, string> = {
  done: 'Done', implemented_untested: 'Implemented - untested', bugged: 'Has bugs', blocked: 'Blocked', abandoned: 'Abandoned',
};

/** ai.started / ai.finished to every audience member whose `aiActivity` preference matches. */
export function notifyAi(session: AiSession, phase: 'started' | 'finished', audience: Set<string>) {
  const assigned = assigneesOfPage(session.pageId);
  const mins = Math.max(1, Math.round(((session.endedAt ?? Date.now()) - session.startedAt) / 60000));
  for (const u of audience) {
    const pref = prefsOf(u)?.aiActivity ?? 'assignedToMe';
    const mine = u === session.userId;
    // Never notify people about their own actions, except when their own AI finishes.
    if (mine && phase === 'started') continue;
    const wants = pref === 'everyone' || (pref === 'mine' && mine) || (pref === 'assignedToMe' && !mine && assigned.has(u));
    if (!wants) continue;
    const who = mine ? `Your ${session.agentLabel}` : `${session.userName}'s ${session.agentLabel}`;
    notify({
      userId: u,
      kind: phase === 'started' ? 'ai.started' : 'ai.finished',
      title: phase === 'started' ? `${who} started` : `${who} finished`,
      body: phase === 'started'
        ? session.task || session.status
        : `${session.task || 'Task'} -> ${session.outcome ? OUTCOME_LABEL[session.outcome] : 'Ended'} · ${mins}m`,
      icon: null,
      actor: actorOf(session.userId, session.agent),
      target: session.pageId
        ? { pageId: session.pageId, spaceId: session.spaceId ?? undefined }
        : session.workspaceId ? { workspaceId: session.workspaceId } : null,
    });
  }
}

export function pruneNotifications() {
  run(`DELETE FROM notifications WHERE created_at < ?`, Date.now() - 90 * 24 * 3600_000);
}

// ── REST ────────────────────────────────────────────────────────────────────
const ListQ = z.object({
  before: z.coerce.number().int().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  unreadOnly: z.enum(['1', 'true', '0', 'false']).optional(),
});
const SendB = z.object({
  userId: z.string().min(1).max(128),
  kind: z.string().max(40),
  title: z.string().min(1).max(200),
  body: z.string().max(500).optional(),
  target: z.object({ pageId: z.string().max(128).optional(), spaceId: z.string().max(128).optional(), workspaceId: z.string().max(128).optional() }).nullable().optional(),
});
const ReadB = z.object({ ids: z.array(z.string().max(64)).max(500).optional(), all: z.boolean().optional() });

export async function notificationRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook('preHandler', async (req) => {
      await authenticate(req);
    });
    r.get('/notifications', async (req) => {
      const q = parse(ListQ, req.query);
      return notificationService.list(uid(req), { before: q.before, limit: q.limit, unreadOnly: q.unreadOnly === '1' || q.unreadOnly === 'true' });
    });
    r.post('/notifications', async (req) => {
      const b = parse(SendB, req.body);
      return notificationService.send(uid(req), {
        userId: b.userId, kind: b.kind as NotificationKind, title: b.title, body: b.body ?? '', icon: null, actor: null, target: (b.target ?? null) as AppNotification['target'],
      });
    });
    r.post('/notifications/read', async (req) => {
      const b = parse(ReadB, req.body ?? {});
      return { unread: notificationService.markRead(uid(req), b.all ? 'all' : (b.ids ?? [])) };
    });
  });
}
