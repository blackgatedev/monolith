// MCP over Streamable HTTP (stateless). Tools run against a per-user RecordSource.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  AiSession, AnyRecord, ID, AppNotification, AssetRecord, Mutation, RecordSource, RecordType, Role, SpaceRecord, WorkspaceRecord, WorkspaceRole,
} from '@monolith/shared';
import { MCP_TOOL_DEFS, runMcpTool } from '@monolith/shared';
import { newId } from './ids.ts';
import { ACCESSIBLE_SPACES_SQL, canReadScope } from './access.ts';
import { aiPresence } from './ai.ts';
import { storeAsset } from './assets.ts';
import { authenticate, getProfile, uid, updateProfile } from './auth.ts';
import { deviceService } from './devices.ts';
import { notificationService } from './notify.ts';
import { spaceService } from './spaces.ts';
import { workspaceService } from './workspaces.ts';
import { config } from './config.ts';
import { all } from './db.ts';
import { applyMutations, getRecord, rowToRecord } from './records.ts';
import { flushDerived } from './ydocs.ts';
import { movePages } from './moves.ts';
import { featureAllows, workspaceOfScope } from './features.ts';
import { robloxTools, readRoblox } from './roblox/tools.ts';

/** Live scopes readable by ?1 (effective space access + own user scope + workspace scopes). Must appear first in a query. */
const SCOPES = `(${ACCESSIBLE_SPACES_SQL}
  UNION SELECT 'user:' || ?1
  UNION SELECT 'ws:' || wm.workspace_id FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id AND w.deleted = 0 WHERE wm.user_id = ?1)`;

// ── MCP client identity ─────────────────────────────────────────────────────
// The transport is stateless, so each POST builds a fresh Server. We capture `clientInfo` from the
// initialize request and remember it keyed by the Mcp-Session-Id header when a client sends one,
// otherwise by (user, PAT id, User-Agent). If nothing was captured, the User-Agent's first product
// token (e.g. "claude-code/2.1.4") is used as a fallback.
type ClientInfo = { name: string; version: string };
const clients = new Map<string, { info: ClientInfo; at: number }>();
const CLIENT_TTL = 24 * 3600_000;

function clientKey(req: FastifyRequest): string {
  const sid = req.headers['mcp-session-id'];
  if (typeof sid === 'string' && sid) return `sid:${sid}`;
  return `${uid(req)}|${req.principal?.tokenId ?? req.principal?.sid ?? ''}|${req.headers['user-agent'] ?? ''}`;
}
function captureClient(req: FastifyRequest) {
  const body = req.body as { method?: unknown; params?: { clientInfo?: { name?: unknown; version?: unknown } } } | undefined;
  const msgs = Array.isArray(body) ? body : [body];
  for (const m of msgs) {
    if (m?.method === 'initialize' && m.params?.clientInfo && typeof m.params.clientInfo.name === 'string') {
      clients.set(clientKey(req), {
        info: { name: m.params.clientInfo.name.slice(0, 80), version: String(m.params.clientInfo.version ?? '').slice(0, 40) },
        at: Date.now(),
      });
    }
  }
  if (clients.size > 5000) {
    const cutoff = Date.now() - CLIENT_TTL;
    for (const [k, v] of clients) if (v.at < cutoff) clients.delete(k);
    // Hard cap: many distinct Mcp-Session-Id values within the TTL must not grow the map without bound.
    for (const k of clients.keys()) {
      if (clients.size <= 5000) break;
      clients.delete(k); // insertion order = oldest first
    }
  }
}
function clientFor(req: FastifyRequest): ClientInfo | null {
  const hit = clients.get(clientKey(req));
  if (hit && Date.now() - hit.at < CLIENT_TTL) return hit.info;
  const ua = String(req.headers['user-agent'] ?? '');
  const m = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._+-]+)/.exec(ua);
  return m && !/^(node|undici|python-requests|axios|curl)$/i.test(m[1]!) ? { name: m[1]!, version: m[2]! } : null;
}

/** Collect plain text from a TipTap/ProseMirror JSON document. */
function plainText(node: unknown, out: string[] = []): string[] {
  if (!node || typeof node !== 'object') return out;
  const n = node as { text?: unknown; content?: unknown; type?: unknown };
  if (typeof n.text === 'string') out.push(n.text);
  if (Array.isArray(n.content)) {
    for (const c of n.content) plainText(c, out);
    if (n.type === 'paragraph' || n.type === 'heading' || n.type === 'listItem') out.push('\n');
  }
  return out;
}

function snippet(text: string, needle: string, radius = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const i = flat.toLowerCase().indexOf(needle.toLowerCase());
  if (i < 0) return flat.slice(0, radius * 2);
  const start = Math.max(0, i - radius);
  return (start > 0 ? '…' : '') + flat.slice(start, i + needle.length + radius) + (i + needle.length + radius < flat.length ? '…' : '');
}

export function recordSourceFor(userId: string, opts: { clientId?: string; client?: ClientInfo | null; sid?: string | null } = {}): RecordSource {
  const clientId = opts.clientId ?? `mcp:${userId}`;
  const scopeArgs = [userId] as const;
  // Page bodies as this source last returned them: the base of a later content write, so the write is
  // merged (3-way) with whatever people typed in between instead of overwriting it.
  const seen = new Map<string, unknown>();
  const remember = <T extends AnyRecord>(r: T): T => { if (r.type === 'page') seen.set(r.id, r.content); return r; };
  // Workspace feature "aiEdits" off: members' AI tools are read-only there (owners/admins exempt).
  const aiEditGate = (scope: string | null | undefined, wsId = scope ? workspaceOfScope(scope) : null) => {
    if (wsId && !featureAllows(userId, wsId, 'aiEdits')) throw new Error('feature_disabled: a workspace admin made AI tools read-only in this workspace');
  };
  return {
    userId,
    async listSpaces() {
      return all<{ data: string; seq: number }>(
        `SELECT data, seq FROM records WHERE type = 'space' AND deleted = 0 AND space_id IN ${SCOPES}`, ...scopeArgs,
      ).map((r) => rowToRecord(r) as SpaceRecord);
    },
    async query(q: { type?: RecordType; spaceId?: string; parentId?: string | null; includeDeleted?: boolean }) {
      if (q.spaceId && !canReadScope(userId, q.spaceId)) return [];
      const where = [`space_id IN ${SCOPES}`];
      if (!q.includeDeleted) where.push(`deleted = 0`);
      const params: (string | null)[] = [...scopeArgs];
      if (q.type) (where.push('type = ?'), params.push(q.type));
      if (q.spaceId) (where.push('space_id = ?'), params.push(q.spaceId));
      if (q.parentId === null) where.push(`json_extract(data, '$.parentId') IS NULL`);
      else if (q.parentId !== undefined) (where.push(`json_extract(data, '$.parentId') = ?`), params.push(q.parentId));
      if (!q.type || q.type === 'page') flushDerived();
      return all<{ data: string; seq: number }>(`SELECT data, seq FROM records WHERE ${where.join(' AND ')} ORDER BY seq`, ...params)
        .map(rowToRecord).map(remember);
    },
    async get(id: string) {
      flushDerived(id);
      const rec = getRecord(id);
      return rec && canReadScope(userId, rec.spaceId) ? remember(rec) : null;
    },
    async write(items) {
      for (const it of items) {
        aiEditGate(it.spaceId);
        const wsOfNewSpace = it.type === 'space' ? (it.patch as { workspaceId?: unknown }).workspaceId : null;
        if (typeof wsOfNewSpace === 'string' && wsOfNewSpace) aiEditGate(null, wsOfNewSpace);
      }
      const now = Date.now();
      const mutations: Mutation[] = items.map((it) => ({
        mid: newId(), type: it.type, id: it.id, spaceId: it.spaceId, patch: it.patch as Record<string, unknown>, ts: now, clientId,
      }));
      const bases = new Map<string, unknown>();
      for (const it of items) if (it.type === 'page' && 'content' in it.patch && seen.has(it.id)) bases.set(it.id, seen.get(it.id));
      const { results, changes } = applyMutations(userId, mutations, { bases });
      for (const c of changes) remember(c.record);
      const failed = results.find((r) => !r.ok);
      if (failed) throw new Error(failed.error ?? 'forbidden');
      const byId = new Map(changes.map((c) => [c.record.id, c.record]));
      return items.map((it) => byId.get(it.id) ?? getRecord(it.id)).filter((r): r is AnyRecord => !!r);
    },
    async search(text: string, limit = 20) {
      const needle = text.trim();
      if (!needle) return [];
      const like = '%' + needle.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
      const rows = all<{ data: string; seq: number }>(
        `SELECT data, seq FROM records
          WHERE type = 'page' AND deleted = 0 AND space_id IN ${SCOPES} AND data LIKE ? ESCAPE '\\'
          ORDER BY (json_extract(data, '$.title') LIKE ? ESCAPE '\\') DESC, updated_at DESC
          LIMIT ?`,
        ...scopeArgs, like, like, Math.min(limit, 100) * 3,
      );
      const out: { id: string; title: string; snippet: string; spaceId: string }[] = [];
      const lower = needle.toLowerCase();
      for (const r of rows) {
        const rec = rowToRecord(r);
        if (rec.type !== 'page') continue;
        const body = plainText(rec.content).join(' ');
        // LIKE matched raw JSON; keep only real hits in title or text.
        if (!rec.title.toLowerCase().includes(lower) && !body.toLowerCase().includes(lower)) continue;
        out.push({ id: rec.id, title: rec.title, snippet: snippet(body || rec.title, needle), spaceId: rec.spaceId });
        if (out.length >= limit) break;
      }
      return out;
    },

    workspaces: {
      async list() {
        return workspaceService.list(userId);
      },
      async create(record: WorkspaceRecord) {
        return workspaceService.create(userId, record as unknown as { id: string } & Record<string, unknown>);
      },
      async delete(id: string) {
        workspaceService.delete(userId, id);
      },
      async transfer(id: string, target: string) {
        workspaceService.transfer(userId, id, target);
      },
      async join(code: string, message?: string) {
        return workspaceService.join(userId, code, message);
      },
      async leave(id: string) {
        workspaceService.leave(userId, id);
      },
      async members(id: string) {
        return workspaceService.members(userId, id);
      },
      async setRole(id: string, target: string, role: WorkspaceRole) {
        return workspaceService.setRole(userId, id, target, role);
      },
      async removeMember(id: string, target: string) {
        workspaceService.removeMember(userId, id, target);
      },
      async requests(id: string) {
        return workspaceService.requests(userId, id);
      },
      async approve(id: string, target: string, role?: WorkspaceRole) {
        return workspaceService.approve(userId, id, target, role);
      },
      async deny(id: string, target: string) {
        workspaceService.deny(userId, id, target);
      },
      async invite(id: string, login: string, role: WorkspaceRole) {
        return workspaceService.invite(userId, id, login, role);
      },
      async invites() {
        return workspaceService.invites(userId);
      },
      async respondInvite(inviteId: string, accept: boolean) {
        return workspaceService.respondInvite(userId, inviteId, accept);
      },
      async spaces(id: string) {
        return workspaceService.spaces(userId, id);
      },
      async requestSpaceAccess(spaceId: string, message?: string) {
        return workspaceService.requestSpaceAccess(userId, spaceId, message);
      },
    },
    presence: {
      client: () => opts.client ?? null,
      async upsert(session: AiSession) {
        return aiPresence.upsert(userId, session, opts.client);
      },
      async end(sessionId: string, outcome: AiSession['outcome'], summary: string | null) {
        return aiPresence.end(userId, sessionId, outcome, summary);
      },
      async list(filter: { workspaceId?: ID | null; spaceId?: string; pageId?: ID; userId?: ID; history?: boolean; limit?: number; everyone?: boolean }) {
        // Strip internal flags: an empty filter must mean "my active sessions" unless `everyone` asks for all visible ones.
        const { workspaceId, spaceId, pageId, userId: who, history, limit, everyone } = filter ?? {};
        return aiPresence.list(userId, { workspaceId, spaceId, pageId, userId: who, history, limit, all: everyone === true });
      },
      async lastActive(filter: { workspaceId?: ID | null }) {
        return aiPresence.lastActive(userId, { workspaceId: filter?.workspaceId });
      },
    },
    notifications: {
      async list(o: { unreadOnly?: boolean; limit?: number }) {
        return notificationService.list(userId, o);
      },
      async markRead(ids: string[] | 'all') {
        return notificationService.markRead(userId, ids);
      },
      async send(n: Omit<AppNotification, 'id' | 'createdAt' | 'readAt'>) {
        return notificationService.send(userId, n);
      },
    },
    devices: {
      async list() {
        return deviceService.list(userId, opts.sid ?? null);
      },
      async activity() {
        return deviceService.activity(userId);
      },
    },

    // Same service functions as the REST routes, so permissions and WS broadcasts are identical.
    spaces: {
      async create(record: SpaceRecord) {
        if (record.workspaceId) aiEditGate(null, record.workspaceId);
        return spaceService.create(userId, record as unknown as { id: string } & Record<string, unknown>);
      },
      async delete(spaceId: string) {
        spaceService.delete(userId, spaceId);
      },
      async join(code: string, message?: string) {
        return spaceService.join(userId, code, message);
      },
      async leave(spaceId: string) {
        spaceService.removeMember(userId, spaceId, userId);
      },
      async members(spaceId: string) {
        return spaceService.members(userId, spaceId);
      },
      async setRole(spaceId: string, target: string, role: Role) {
        return spaceService.setRole(userId, spaceId, target, role);
      },
      async removeMember(spaceId: string, target: string) {
        spaceService.removeMember(userId, spaceId, target);
      },
      async requests(spaceId: string) {
        return spaceService.requests(userId, spaceId);
      },
      async approve(spaceId: string, target: string, role?: Role) {
        return spaceService.approve(userId, spaceId, target, role);
      },
      async deny(spaceId: string, target: string) {
        spaceService.deny(userId, spaceId, target);
      },
      async rotateInvite(spaceId: string) {
        return spaceService.rotateInvite(userId, spaceId);
      },
    },
    // Same transaction as POST /pages/move (the server only holds cloud spaces: always a true move).
    pages: {
      async move(req) {
        const root = getRecord(req.rootId);
        if (root) aiEditGate(root.spaceId);
        aiEditGate(req.toSpaceId);
        const { records: _r, cursor: _c, ...res } = movePages(userId, req);
        return res;
      },
    },
    assets: {
      async upload(input: { spaceId: string; name: string; mime: string; bytes: Uint8Array }): Promise<AssetRecord> {
        aiEditGate(input.spaceId);
        return storeAsset(userId, { id: newId(), spaceId: input.spaceId, name: input.name, mime: input.mime, body: input.bytes });
      },
    },
    profile: {
      async get() {
        return getProfile(userId);
      },
      async update(patch) {
        return updateProfile(userId, patch);
      },
    },
  };
}

function buildServer(req: FastifyRequest) {
  const userId = uid(req);
  const server = new Server({ name: 'monolith', version: config.version }, { capabilities: { tools: {} } });
  const source = recordSourceFor(uid(req), { client: clientFor(req), sid: req.principal?.sid ?? null });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...MCP_TOOL_DEFS, ...robloxTools].map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema as { type: 'object' } })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    try {
      const result = req.params.name.startsWith('roblox_')
        ? readRoblox(userId, req.params.name, req.params.arguments ?? {})
        : await runMcpTool(req.params.name, (req.params.arguments ?? {}) as Record<string, unknown>, source);
      let text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
      if(req.params.name==='monolith_read' && req.params.arguments?.op==='help'){
        const which=(req.params.arguments.args as {op?:string}|undefined)?.op;
        const tool=robloxTools.find(t=>t.name===which);
        if(tool) text=JSON.stringify(tool,null,2);
        else if(!which||which==='all') text+='\nStandalone read-only Roblox tools\n'+robloxTools.map(t=>t.name+' - '+t.description).join('\n');
      }
      return { content: [{ type: 'text', text }] };
    } catch (e) {
      return { content: [{ type: 'text', text: `Error: ${e instanceof Error ? e.message : String(e)}` }], isError: true };
    }
  });
  return server;
}

export async function mcpRoutes(app: FastifyInstance) {
  app.post('/mcp', { config: { rateLimit: { max: 300, timeWindow: '1 minute' } } }, async (req, reply) => {
    await authenticate(req, { allowPat: true });
    captureClient(req);
    const server = buildServer(req);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    // Carry CORS and other hook-set headers over to the raw response before hijacking.
    for (const [k, v] of Object.entries(reply.getHeaders())) if (v !== undefined) reply.raw.setHeader(k, v as string);
    reply.hijack();
    reply.raw.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (e) {
      req.log.error({ err: e }, 'mcp request failed');
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { 'content-type': 'application/json' });
        reply.raw.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null }));
      }
    }
  });

  const notAllowed = async (_req: unknown, reply: import('fastify').FastifyReply) =>
    reply.code(405).header('Allow', 'POST').send({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed (stateless server)' }, id: null });
  app.get('/mcp', notAllowed);
  app.delete('/mcp', notAllowed);
}
