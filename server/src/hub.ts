// Realtime fan-out over WebSocket. Recipients are always computed from effective access
// (explicit + implicit workspace roles) at send time, so there is no per-socket subscription state.
import type { Change, ServerWsMsg } from '@monolith/shared';
import { userColor } from '@monolith/shared';
import type { WebSocket } from 'ws';
import { canReadScope, coworkerIds, readersOf } from './access.ts';
import { getUserRow } from './auth.ts';
import { onProfileChange } from './profile-events.ts';
import { get } from './db.ts';
import { onChanges } from './records.ts';

export interface Conn {
  ws: WebSocket;
  userId: string;
  /** Device id (refresh-token family) or null for tokens without one. */
  sid: string | null;
  name: string;
  clientId: string | null;
  presence: { spaceId: string; pageId: string | null } | null;
  presenceAt: number;
  alive: boolean;
  /** Pages whose Y.Doc this socket is subscribed to (ydocs.ts). */
  ysubs?: Set<string>;
}

const byUser = new Map<string, Set<Conn>>();
let total = 0;

/** Stable per-user color (shared with the desktop's cursors and avatars). */
export function colorFor(userId: string): string {
  return userColor(userId);
}

function send(c: Conn, msg: ServerWsMsg | string) {
  if (c.ws.readyState === 1) c.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
}

export function addConn(ws: WebSocket, userId: string, sid: string | null): Conn {
  const user = getUserRow(userId);
  const c: Conn = { ws, userId, sid, name: user?.name ?? 'Someone', clientId: null, presence: null, presenceAt: 0, alive: true };
  let set = byUser.get(userId);
  if (!set) byUser.set(userId, (set = new Set()));
  set.add(c);
  total++;
  return c;
}

export function removeConn(c: Conn) {
  const set = byUser.get(c.userId);
  if (set?.delete(c)) total--;
  if (set && set.size === 0) byUser.delete(c.userId);
  if (c.presence) broadcastPresence(c.presence.spaceId);
}

export const connCount = () => total;
export const isUserOnline = (userId: string) => (byUser.get(userId)?.size ?? 0) > 0;
export function onlineSids(userId: string): Set<string> {
  const out = new Set<string>();
  for (const c of byUser.get(userId) ?? []) if (c.sid) out.add(c.sid);
  return out;
}

export function sendToUser(userId: string, msg: ServerWsMsg, exceptSid?: string | null) {
  const set = byUser.get(userId);
  if (!set) return;
  const raw = JSON.stringify(msg);
  for (const c of set) if (exceptSid === undefined || c.sid !== exceptSid) send(c, raw);
}
export function sendToUsers(userIds: Iterable<string>, msg: ServerWsMsg) {
  const raw = JSON.stringify(msg);
  for (const u of userIds) for (const c of byUser.get(u) ?? []) send(c, raw);
}
export function sendTo(c: Conn, msg: ServerWsMsg) {
  send(c, msg);
}

// Name / picture changes reach the user's other devices and everyone who shares a space or workspace with them,
// so avatars refresh everywhere (members, person cells, AI presence, notifications) without a reload.
onProfileChange((user) => {
  for (const c of byUser.get(user.id) ?? []) c.name = user.name;
  const to = coworkerIds(user.id);
  to.add(user.id);
  sendToUsers(to, { t: 'profile', user });
});

/** Close every socket of a device session (revoked device). */
export function closeSid(userId: string, sid: string, code = 4401, reason = 'revoked') {
  for (const c of byUser.get(userId) ?? []) if (c.sid === sid) c.ws.close(code, reason);
}

// ── Changes ─────────────────────────────────────────────────────────────────
function fanOut(changes: Change[]) {
  const byScope = new Map<string, Change[]>();
  for (const ch of changes) {
    const list = byScope.get(ch.record.spaceId);
    if (list) list.push(ch);
    else byScope.set(ch.record.spaceId, [ch]);
  }
  const perUser = new Map<string, Change[]>();
  for (const [scope, list] of byScope) {
    for (const u of readersOf(scope)) {
      if (!byUser.has(u)) continue;
      const acc = perUser.get(u);
      if (acc) acc.push(...list);
      else perUser.set(u, [...list]);
    }
  }
  for (const [u, list] of perUser) {
    list.sort((a, b) => a.seq - b.seq);
    sendToUser(u, { t: 'changes', changes: list, cursor: list.at(-1)!.seq });
  }
}
onChanges(fanOut);

// ── Presence (humans) ───────────────────────────────────────────────────────
export function setPresence(c: Conn, pageId: string | null) {
  const prev = c.presence?.spaceId ?? null;
  let next: Conn['presence'] = null;
  if (pageId) {
    const row = get<{ space_id: string }>(`SELECT space_id FROM records WHERE id = ?`, pageId);
    if (row && canReadScope(c.userId, row.space_id)) next = { spaceId: row.space_id, pageId };
  }
  c.presence = next;
  c.presenceAt = Date.now();
  if (prev && prev !== next?.spaceId) broadcastPresence(prev);
  if (next) broadcastPresence(next.spaceId);
}

export function broadcastPresence(spaceId: string) {
  const users = new Map<string, { userId: string; name: string; pageId: string | null; color: string; at: number }>();
  for (const set of byUser.values()) {
    for (const c of set) {
      if (c.presence?.spaceId !== spaceId) continue;
      const cur = users.get(c.userId);
      if (!cur || c.presenceAt > cur.at) {
        users.set(c.userId, { userId: c.userId, name: c.name, pageId: c.presence.pageId, color: colorFor(c.userId), at: c.presenceAt });
      }
    }
  }
  const list = [...users.values()].map(({ at: _at, ...u }) => u);
  sendToUsers(readersOf(spaceId), { t: 'presence', spaceId, users: list });
}

/** Clear presence of a user's sockets in a space they lost access to. */
function clearPresence(userId: string, spaceId: string) {
  let touched = false;
  for (const c of byUser.get(userId) ?? []) {
    if (c.presence?.spaceId === spaceId) {
      c.presence = null;
      touched = true;
    }
  }
  if (touched) broadcastPresence(spaceId);
}

// ── Membership ──────────────────────────────────────────────────────────────
type MembershipEvent = Extract<ServerWsMsg, { t: 'membership' }>['event'];
type Scope = 'space' | 'workspace';

function nameOf(id: string): string | undefined {
  const r = get<{ n: string | null }>(`SELECT json_extract(data, '$.name') AS n FROM records WHERE id = ?`, id);
  return typeof r?.n === 'string' ? r.n : undefined;
}
const membershipMsg = (id: string, event: MembershipEvent, scope: Scope): ServerWsMsg =>
  ({ t: 'membership', scope, spaceId: id, spaceName: nameOf(id), event });

/** Notify one user (e.g. approved / removed). `id` is a space id, or a workspace id when scope = 'workspace'. */
export function notifyUser(userId: string, id: string, event: MembershipEvent, scope: Scope = 'space') {
  sendToUser(userId, membershipMsg(id, event, scope));
  if (event === 'removed' && scope === 'space') clearPresence(userId, id);
}

/** Notify everyone who can read a space (optionally only some users / except one). */
export function notifySpace(spaceId: string, event: MembershipEvent, onlyUsers?: Set<string>, exceptUser?: string) {
  const msg = membershipMsg(spaceId, event, 'space');
  for (const u of readersOf(spaceId)) {
    if (u === exceptUser || (onlyUsers && !onlyUsers.has(u))) continue;
    sendToUser(u, msg);
  }
}

/** Notify all members of a workspace. */
export function notifyWorkspace(workspaceId: string, event: MembershipEvent, onlyUsers?: Set<string>, exceptUser?: string) {
  const msg = membershipMsg(workspaceId, event, 'workspace');
  for (const u of readersOf(`ws:${workspaceId}`)) {
    if (u === exceptUser || (onlyUsers && !onlyUsers.has(u))) continue;
    sendToUser(u, msg);
  }
}

/** Space deleted: tell everyone and clear presence. */
export function dropSpace(spaceId: string) {
  notifySpace(spaceId, 'removed');
  for (const set of byUser.values()) for (const c of set) if (c.presence?.spaceId === spaceId) c.presence = null;
}

// ── Heartbeat ───────────────────────────────────────────────────────────────
let timer: NodeJS.Timeout | null = null;
export function startHeartbeat(intervalMs = 30_000) {
  timer = setInterval(() => {
    for (const set of byUser.values()) {
      for (const c of set) {
        if (!c.alive) {
          c.ws.terminate();
          continue;
        }
        c.alive = false;
        try {
          c.ws.ping();
        } catch {
          /* socket already closing */
        }
      }
    }
  }, intervalMs);
  timer.unref();
}

export function closeAll() {
  if (timer) clearInterval(timer);
  for (const set of byUser.values()) for (const c of set) c.ws.close(1001, 'server shutting down');
}
