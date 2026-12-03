import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ClientWsMsg, Mutation, MutationResult } from '@monolith/shared';
import { canPullScope, canReadScope } from './access.ts';
import { aiPresence } from './ai.ts';
import { authenticate, getUserRow, sessionAlive, uid, verifyAccess } from './auth.ts';
import { deviceService, touchDevice } from './devices.ts';
import { forbidden, parse } from './http.ts';
import { addConn, removeConn, sendTo, setPresence } from './hub.ts';
import { applyMutations, correctSkew, getRecord, pull, RECORD_TYPES, snapshot } from './records.ts';
import * as ydocs from './ydocs.ts';

const gzipAsync = promisify(gzip);

const MutationSchema = z.object({
  mid: z.string().min(1).max(128),
  type: z.enum(RECORD_TYPES as ['workspace', 'space', 'page', 'asset', 'settings']),
  id: z.string().min(1).max(128),
  spaceId: z.string().min(1).max(128),
  patch: z.record(z.string(), z.unknown()),
  ts: z.number().finite(),
  clientId: z.string().min(1).max(128),
  base: z.record(z.string(), z.unknown()).optional(),
});
// Batch shape only; each mutation is validated on its own so one malformed entry is rejected as
// `invalid` instead of 400-ing the whole batch (which wedged the client's outbox forever).
const PushSchema = z.object({ mutations: z.array(z.unknown()).max(1000), clientNow: z.number().finite().optional() });

function validateBatch(raw: unknown[]): { valid: Mutation[]; results: Map<number, MutationResult> } {
  const valid: Mutation[] = [];
  const results = new Map<number, MutationResult>();
  raw.forEach((m, i) => {
    const r = MutationSchema.safeParse(m);
    if (r.success) valid.push(r.data as Mutation);
    else results.set(i, { mid: String((m as { mid?: unknown } | null)?.mid ?? '').slice(0, 128), ok: false, error: 'invalid' });
  });
  return { valid, results };
}

function push(userId: string, raw: unknown[], clientNow: number | undefined) {
  const { valid, results: bad } = validateBatch(raw);
  const { results, cursor } = applyMutations(userId, correctSkew(valid, clientNow));
  let j = 0;
  const merged = raw.map((_m, i) => bad.get(i) ?? results[j++]!);
  return { results: merged, cursor };
}
const LookupSchema = z.object({ ids: z.array(z.string().min(1).max(128)).max(1000) });
const PullSchema = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(5000).default(1000),
  spaceId: z.string().max(128).optional(),
});

export async function syncRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook('preHandler', async (req) => {
      await authenticate(req);
    });

    r.post('/sync/push', { bodyLimit: 64 * 1024 * 1024 }, async (req) => {
      const { mutations, clientNow } = parse(PushSchema, req.body);
      return push(uid(req), mutations, clientNow);
    });

    r.get('/sync/pull', async (req) => {
      const p = parse(PullSchema, req.query);
      if (p.spaceId && !canPullScope(uid(req), p.spaceId)) throw forbidden();
      return pull(uid(req), p.since, p.limit, p.spaceId);
    });

    // Current server copy of records the caller can read (self-healing of records stuck on a wrong spaceId).
    r.post('/sync/lookup', async (req) => {
      const { ids } = parse(LookupSchema, req.body);
      const me = uid(req);
      const records = [...new Set(ids)].map((id) => getRecord(id)).filter((rec) => !!rec && canReadScope(me, rec.spaceId));
      return { records };
    });

    r.get<{ Params: { spaceId: string }; Querystring: { raw?: string } }>('/sync/snapshot/:spaceId', async (req, reply) => {
      if (!canPullScope(uid(req), req.params.spaceId)) throw forbidden();
      const body = await gzipAsync(JSON.stringify(snapshot(req.params.spaceId)));
      reply.header('Cache-Control', 'no-store');
      // Default: standard HTTP gzip (fetch() decodes transparently, so res.json() works).
      // ?raw=1 returns the gzip bytes as application/gzip for clients that gunzip themselves.
      if (req.query.raw === '1' || !/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
        return reply.type('application/gzip').send(body);
      }
      return reply.header('Content-Encoding', 'gzip').type('application/json').send(body);
    });
  });

  // ── WebSocket ─────────────────────────────────────────────────────────────
  app.get<{ Querystring: { token?: string } }>('/sync/ws', { websocket: true }, (socket, req) => {
    const pending: string[] = [];
    let conn: ReturnType<typeof addConn> | null = null;
    // Buffer messages that arrive while the token is verified.
    socket.on('message', (data) => {
      if (conn) handle(String(data));
      else pending.push(String(data));
    });

    const handle = (raw: string) => {
      const c = conn!;
      c.alive = true;
      let msg: ClientWsMsg;
      try {
        msg = JSON.parse(raw) as ClientWsMsg;
      } catch {
        return;
      }
      try {
        switch (msg.t) {
          case 'ping':
            sendTo(c, { t: 'pong' });
            break;
          case 'hello': {
            c.clientId = typeof msg.clientId === 'string' ? msg.clientId : null;
            // Catch the socket up from its cursor so no change falls between pull and subscribe.
            let since = Math.max(0, Number(msg.cursor) || 0);
            for (let i = 0; i < 50; i++) {
              const page = pull(c.userId, since, 500);
              if (page.removed?.length) sendTo(c, { t: 'removed', ids: page.removed, cursor: page.cursor });
              if (page.changes.length) sendTo(c, { t: 'changes', changes: page.changes, cursor: page.cursor });
              since = page.cursor;
              if (!page.more) break;
            }
            break;
          }
          case 'push': {
            const parsed = PushSchema.safeParse({ mutations: msg.mutations, clientNow: (msg as { clientNow?: unknown }).clientNow });
            if (!parsed.success) {
              const results = (Array.isArray(msg.mutations) ? msg.mutations : []).map((m) => ({
                mid: String((m as { mid?: unknown })?.mid ?? ''), ok: false, error: 'invalid' as const,
              }));
              sendTo(c, { t: 'pushResult', results, cursor: 0 });
              break;
            }
            sendTo(c, { t: 'pushResult', ...push(c.userId, parsed.data.mutations, parsed.data.clientNow) });
            break;
          }
          case 'presence':
            setPresence(c, typeof msg.pageId === 'string' ? msg.pageId : null);
            break;
          case 'aiPresence':
            // The desktop relays local-MCP sessions; ownership is always the socket's user.
            try {
              if (msg.op === 'upsert' && msg.session) aiPresence.upsert(c.userId, msg.session);
              else if (msg.op === 'end') aiPresence.end(c.userId, String(msg.sessionId), msg.outcome ?? 'done', msg.summary ?? null);
            } catch {
              /* forbidden / invalid targets are dropped silently */
            }
            break;
          case 'activity':
            deviceService.report(c.userId, c.sid, msg.activity);
            break;
          // ── Yjs page bodies (ydocs.ts) ──
          case 'ysub':
            if (typeof msg.pageId === 'string') ydocs.subscribe(c, msg.pageId, typeof msg.sv === 'string' ? msg.sv : '');
            break;
          case 'yunsub':
            if (typeof msg.pageId === 'string') ydocs.unsubscribe(c, msg.pageId);
            break;
          case 'yupdate':
            if (typeof msg.pageId === 'string' && typeof msg.update === 'string') ydocs.update(c, msg.pageId, msg.update, Number(msg.ref) || 0);
            break;
          case 'yaware':
            if (typeof msg.pageId === 'string' && typeof msg.update === 'string') ydocs.awareness(c, msg.pageId, msg.update);
            break;
        }
      } catch (e) {
        req.log.error({ err: e }, 'ws message failed');
      }
    };

    void (async () => {
      const token = req.query.token ?? '';
      const p = token ? await verifyAccess(token) : null;
      if (!p || !getUserRow(p.userId) || !sessionAlive(p.sid)) {
        socket.close(4401, 'unauthorized');
        return;
      }
      if (socket.readyState !== 1) return;
      conn = addConn(socket, p.userId, p.sid);
      touchDevice(p.sid);
      sendTo(conn, { t: 'welcome', features: ['yjs'] });
      sendTo(conn, aiPresence.snapshotMsg(p.userId));
      sendTo(conn, deviceService.snapshotMsg(p.userId));
      socket.on('pong', () => {
        if (conn) conn.alive = true;
      });
      socket.on('close', () => {
        if (conn) {
          ydocs.dropConn(conn);
          removeConn(conn);
          touchDevice(conn.sid);
        }
      });
      for (const m of pending.splice(0)) handle(m);
    })();
  });
}
