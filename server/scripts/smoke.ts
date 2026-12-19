// End-to-end smoke test against a running server.
//   BASE=http://127.0.0.1:8787 npx tsx scripts/smoke.ts
//   Run against a throwaway server started with AUTH_RATE_MAX=1000 (it registers more than 10 users a minute).
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import type { AuthRes, Mutation, ServerWsMsg, SpaceRecord } from '@monolith/shared';
import { canon, defaultSettings, MCP_TOOL_DEFS, MCP_TOOLS, docToPm, fromB64, isEmptyUpdate, newId, newPage, newSpace, pmToPlainText, toB64, Y_FIELD } from '@monolith/shared';
import * as Y from 'yjs';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8787';
let failures = 0;
const ok = (cond: unknown, label: string) => {
  if (cond) console.log(`  ok  ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}`);
  }
};

async function api<T = any>(method: string, path: string, body?: unknown, token?: string, headers: Record<string, string> = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined && !(body instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json as T, headers: res.headers };
}

class WsClient {
  ws: WebSocket;
  msgs: ServerWsMsg[] = [];
  private waiters: { pred: (m: ServerWsMsg) => boolean; resolve: (m: ServerWsMsg) => void }[] = [];
  closed: Promise<number>;
  constructor(token: string) {
    this.ws = new WebSocket(BASE.replace(/^http/, 'ws') + `/sync/ws?token=${encodeURIComponent(token)}`);
    this.closed = new Promise((res) => this.ws.addEventListener('close', (ev) => res(ev.code)));
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data)) as ServerWsMsg;
      this.msgs.push(m);
      this.waiters = this.waiters.filter((w) => (w.pred(m) ? (w.resolve(m), false) : true));
    };
  }
  open() {
    return new Promise<void>((res, rej) => {
      this.ws.onopen = () => res();
      this.ws.onerror = (e) => rej(e);
    });
  }
  send(m: unknown) {
    this.ws.send(JSON.stringify(m));
  }
  wait(pred: (m: ServerWsMsg) => boolean, ms = 3000): Promise<ServerWsMsg | null> {
    const hit = this.msgs.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve) => {
      const w = { pred, resolve };
      this.waiters.push(w);
      setTimeout(() => resolve(null), ms);
    });
  }
}

/** A minimal Yjs client over the sync socket (what the desktop's collab layer does). */
class YPeer {
  doc = new Y.Doc();
  ref = 0;
  acks = new Set<number>();
  errors: { error: string; ref?: number }[] = [];
  role: string | null = null;
  synced = false;
  online = true;
  c!: WsClient;
  constructor(c: WsClient, public pageId: string) {
    this.attach(c);
    this.doc.on('update', (u: Uint8Array, origin: unknown) => { if (origin !== 'remote' && this.online) this.push(u); });
  }
  attach(c: WsClient) {
    this.c = c;
    c.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.pageId !== this.pageId || c !== this.c) return;
      if (m.t === 'ysync') {
        Y.applyUpdate(this.doc, fromB64(m.update), 'remote');
        this.role = m.role;
        const diff = Y.encodeStateAsUpdate(this.doc, fromB64(m.sv));
        if (!isEmptyUpdate(diff) && this.online) this.push(diff);
        this.synced = true;
      } else if (m.t === 'yupdate') Y.applyUpdate(this.doc, fromB64(m.update), 'remote');
      else if (m.t === 'yack') this.acks.add(m.ref);
      else if (m.t === 'yerror') this.errors.push(m);
    });
  }
  push(u: Uint8Array) { this.c.send({ t: 'yupdate', pageId: this.pageId, update: toB64(u), ref: ++this.ref }); return this.ref; }
  async sub() {
    this.synced = false;
    const sv = this.doc.store.clients.size ? toB64(Y.encodeStateVector(this.doc)) : '';
    this.c.send({ t: 'ysub', pageId: this.pageId, sv });
    for (let i = 0; i < 100 && !this.synced && !this.errors.length; i++) await new Promise((r) => setTimeout(r, 20));
  }
  text() { return pmToPlainText(docToPm(this.doc)); }
  /** XmlText of the n-th top-level paragraph. */
  para(n: number) { return (this.doc.getXmlFragment(Y_FIELD).get(n) as Y.XmlElement).get(0) as Y.XmlText; }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const mut = (p: Omit<Mutation, 'mid' | 'clientId' | 'ts'> & Partial<Mutation>): Mutation => ({
  mid: newId(), clientId: 'client-a', ts: Date.now(), ...p,
});

// Optional: let the smoke test own the server process (needed for the restart check).
//   SMOKE_SPAWN=1 SMOKE_DATA_DIR=<tmp dir> BASE=http://127.0.0.1:8787 npx tsx scripts/smoke.ts   (run `npm run build` first)
const server = (() => {
  if (!process.env.SMOKE_SPAWN) return { canRestart: false, start: async () => {}, stop: async () => {}, restart: async () => {} };
  let child: ChildProcess | null = null;
  const port = new URL(BASE).port || '8787';
  const env = {
    ...process.env, PORT: port, HOST: '127.0.0.1', DATA_DIR: process.env.SMOKE_DATA_DIR ?? 'smoke-data',
    AI_PRESENCE_TTL_MS: process.env.AI_PRESENCE_TTL_MS ?? '4000',
    REFRESH_REUSE_GRACE_MS: process.env.REFRESH_REUSE_GRACE_MS ?? '1500',
  };
  const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
  const healthy = async () => {
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(`${BASE}/health`)).ok) return;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('server did not start');
  };
  const start = async () => {
    child = spawn(process.execPath, [entry], { env, stdio: 'ignore' });
    await healthy();
  };
  const stop = async () => {
    if (!child) return;
    const c = child;
    child = null;
    const exited = new Promise((r) => c.once('exit', r));
    c.kill('SIGTERM');
    await exited;
  };
  return { canRestart: true, start, stop, restart: async () => { await stop(); await start(); } };
})();

async function main() {
  await server.start();
  console.log(`smoke → ${BASE}`);
  const health = await api('GET', '/health');
  ok(health.status === 200 && health.body.ok, `health (v${health.body?.version})`);

  const suffix = Math.random().toString(36).slice(2, 7);
  const reg = (u: string) =>
    api<AuthRes>('POST', '/auth/register', { username: `${u}_${suffix}`, email: `${u}_${suffix}@example.com`, name: u, password: 'correct horse battery' });
  const a = await reg('alice');
  ok(a.status === 200 && a.body.accessToken, 'register alice');
  const b = await reg('bob');
  ok(b.status === 200, 'register bob');
  ok((await reg('alice')).status === 409, 'duplicate username → 409');
  ok((await api('POST', '/auth/register', { username: 'X!', email: 'nope', name: 'x', password: 'short' })).status === 400, 'invalid register → 400');

  const login = await api<AuthRes>('POST', '/auth/login', { login: `alice_${suffix}@example.com`, password: 'correct horse battery' });
  ok(login.status === 200, 'login by email');
  ok((await api('POST', '/auth/login', { login: `alice_${suffix}`, password: 'wrong password' })).status === 401, 'wrong password → 401');

  // Double-401 race: two requests hit 401 at once and both refresh with the SAME token. That must not
  // trip reuse detection (which would revoke the family and sign the user out).
  const [ra, rb] = await Promise.all([0, 1].map(() => api<AuthRes>('POST', '/auth/refresh', { refreshToken: login.body.refreshToken })));
  ok(ra!.status === 200 && rb!.status === 200, `concurrent refresh with one token: both succeed (${ra!.status}, ${rb!.status})`);
  ok((await api('GET', '/me', undefined, rb!.body.accessToken)).status === 200, 'session still alive after double refresh');
  const r1 = await api<AuthRes>('POST', '/auth/refresh', { refreshToken: ra!.body.refreshToken });
  ok(r1.status === 200 && r1.body.refreshToken !== ra!.body.refreshToken, 'refresh rotates');
  // A rotated token replayed after the grace window is still treated as theft.
  const grace = Number(process.env.REFRESH_REUSE_GRACE_MS ?? (process.env.SMOKE_SPAWN ? 1500 : 30000));
  await new Promise((r) => setTimeout(r, grace + 300));
  const reuse = await api('POST', '/auth/refresh', { refreshToken: login.body.refreshToken });
  ok(reuse.status === 401 && reuse.body.error === 'token_reused', 'reuse after grace window detected');
  ok((await api('POST', '/auth/refresh', { refreshToken: r1.body.refreshToken })).status === 401, 'family revoked after reuse');

  const A = a.body.accessToken;
  const B = b.body.accessToken;
  const aliceId = a.body.user.id;
  const me = await api('GET', '/me', undefined, A);
  ok(me.body.username === `alice_${suffix}`, 'GET /me');
  ok((await api('PATCH', '/me', { name: 'Alice' }, A)).body.name === 'Alice', 'PATCH /me');

  // Cloud space.
  const space = newSpace({ name: 'Team', storage: 'cloud', userId: aliceId });
  const created = await api<SpaceRecord>('POST', '/spaces', { record: space }, A);
  ok(created.status === 200 && created.body.inviteCode && created.body.ownerId === aliceId, 'create cloud space');
  const list = await api('GET', '/spaces', undefined, A);
  ok(list.body.roles[space.id] === 'owner', 'list spaces with role');

  let wsA = new WsClient(A);
  await wsA.open();
  wsA.send({ t: 'hello', cursor: 0, clientId: 'client-a' });

  // Push a page.
  const page = newPage({ spaceId: space.id, userId: aliceId, title: 'Hello' });
  const m1 = mut({ type: 'page', id: page.id, spaceId: space.id, patch: page });
  const push = await api('POST', '/sync/push', { mutations: [m1] }, A);
  ok(push.status === 200 && push.body.results[0].ok, 'push page');
  const again = await api('POST', '/sync/push', { mutations: [m1] }, A);
  ok(again.body.results[0].seq === push.body.results[0].seq, 'push idempotent by mid');

  // LWW: older edit loses, newer wins, different fields merge.
  await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: page.id, spaceId: space.id, patch: { title: 'Old' }, ts: m1.ts - 1000 })] }, A);
  await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: page.id, spaceId: space.id, patch: { fullWidth: true }, ts: m1.ts + 10 })] }, A);
  const pulled = await api('GET', '/sync/pull?since=0', undefined, A);
  const rec = pulled.body.changes.find((c: any) => c.record.id === page.id)?.record;
  ok(rec && rec.title === 'Hello' && rec.fullWidth === true, 'pull returns LWW-merged page');
  ok(pulled.body.more === false && pulled.body.cursor >= push.body.results[0].seq, 'pull cursor');
  ok((await wsA.wait((m) => m.t === 'changes' && m.changes.some((c) => c.record.id === page.id))) !== null, 'owner WS got change');

  // Offline concurrency: two clients edit the same and different fields offline, then reconnect.
  {
    const t0 = Date.now() - 2000; // the offline edits happened a moment ago
    const doc = newPage({ spaceId: space.id, userId: aliceId, title: 'Shared' });
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: doc.id, spaceId: space.id, patch: doc, ts: t0 - 5000 })] }, A);
    const fromA = [ // older title edit + a field only A touched
      mut({ type: 'page', id: doc.id, spaceId: space.id, patch: { title: 'A title' }, ts: t0 + 100, clientId: 'dev-a' }),
      mut({ type: 'page', id: doc.id, spaceId: space.id, patch: { fullWidth: true }, ts: t0 + 150, clientId: 'dev-a' }),
    ];
    const fromB = [ // newer title edit + a different field
      mut({ type: 'page', id: doc.id, spaceId: space.id, patch: { title: 'B title' }, ts: t0 + 200, clientId: 'dev-b' }),
      mut({ type: 'page', id: doc.id, spaceId: space.id, patch: { icon: { type: 'emoji', value: 'X' } }, ts: t0 + 250, clientId: 'dev-b' }),
    ];
    // B reconnects first, A second (A's title is older and must lose; its fullWidth must survive).
    const pb = await api('POST', '/sync/push', { mutations: fromB, clientNow: Date.now() }, A);
    const pa = await api('POST', '/sync/push', { mutations: fromA, clientNow: Date.now() }, A);
    ok(pb.body.results.every((r: any) => r.ok) && pa.body.results.every((r: any) => r.ok), 'offline batches accepted');
    const recOf = async () => (await api('GET', `/sync/pull?since=0&spaceId=${space.id}&limit=5000`, undefined, A)).body.changes.find((c: any) => c.record.id === doc.id)?.record;
    const merged = await recOf();
    ok(merged?.title === 'B title' && merged.fullWidth === true && merged.icon?.value === 'X', 'offline merge: newest title wins, no field lost');

    // A client whose clock is 10 min slow edits the title now: it must win (skew corrected via clientNow).
    const slow = Date.now() - 600_000;
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: doc.id, spaceId: space.id, patch: { title: 'Slow clock' }, ts: slow, clientId: 'dev-slow' })], clientNow: slow }, A);
    // A client 10 min fast edits a field, then a correct client edits the same field right after.
    const fast = Date.now() + 600_000;
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: doc.id, spaceId: space.id, patch: { fullWidth: false }, ts: fast, clientId: 'dev-fast' })], clientNow: fast }, A);
    await new Promise((r) => setTimeout(r, 5));
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: doc.id, spaceId: space.id, patch: { fullWidth: true }, ts: Date.now(), clientId: 'dev-ok' })], clientNow: Date.now() }, A);
    const skewed = await recOf();
    ok(skewed?.title === 'Slow clock', 'slow-clock client edit is not discarded');
    ok(skewed?.fullWidth === true, 'fast-clock client does not lock a field against later edits');

    // Same writer, same millisecond (e.g. two MCP writes): the later one wins.
    const ts = Date.now() + 1000;
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: doc.id, spaceId: space.id, patch: { title: 'first' }, ts, clientId: 'mcp:x' })] }, A);
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: doc.id, spaceId: space.id, patch: { title: 'second' }, ts, clientId: 'mcp:x' })] }, A);
    ok((await recOf())?.title === 'second', 'same-client same-ms write is not dropped');

    // One malformed mutation must not 400 the whole batch (it would wedge the outbox forever).
    const mixed = await api('POST', '/sync/push', { mutations: [
      mut({ type: 'page', id: doc.id, spaceId: space.id, patch: { fullWidth: false }, ts: Date.now() + 2000 }),
      { mid: 'bad-' + newId(), type: 'page', id: doc.id, spaceId: space.id, patch: {}, ts: null, clientId: 'x' },
    ] }, A);
    ok(mixed.status === 200 && mixed.body.results[0].ok && mixed.body.results[1].error === 'invalid', 'malformed mutation rejected individually');
  }

  // Join flow with approval.
  let wsB = new WsClient(B);
  await wsB.open();
  const join = await api('POST', '/spaces/join', { inviteCode: created.body.inviteCode!.toLowerCase(), message: 'let me in' }, B);
  ok(join.body.status === 'pending' && join.body.spaceId === space.id, 'join → pending');
  ok((await wsA.wait((m) => m.t === 'membership' && m.event === 'requested')) !== null, 'admin WS got request event');
  ok((await api('GET', `/sync/pull?since=0&spaceId=${space.id}`, undefined, B)).status === 403, 'non-member pull → 403');
  const reqs = await api('GET', `/spaces/${space.id}/requests`, undefined, A);
  ok(reqs.body.length === 1 && reqs.body[0].message === 'let me in', 'list requests');
  const approve = await api('POST', `/spaces/${space.id}/requests/${b.body.user.id}/approve`, { role: 'editor' }, A);
  ok(approve.body.role === 'editor', 'approve as editor');
  ok((await wsB.wait((m) => m.t === 'membership' && m.event === 'approved')) !== null, 'joiner WS got approved');

  const bPull = await api('GET', `/sync/pull?since=0&spaceId=${space.id}`, undefined, B);
  ok(bPull.body.changes.some((c: any) => c.record.id === page.id), 'joiner pulls space since=0');

  // Realtime: alice edits over WS → bob receives.
  wsA.send({ t: 'push', mutations: [mut({ type: 'page', id: page.id, spaceId: space.id, patch: { title: 'Realtime' } })] });
  ok((await wsA.wait((m) => m.t === 'pushResult')) !== null, 'WS pushResult');
  const got = await wsB.wait((m) => m.t === 'changes' && m.changes.some((c) => (c.record as any).title === 'Realtime'));
  ok(got !== null, 'second user WS receives change');

  // Presence.
  wsB.send({ t: 'presence', pageId: page.id });
  const pres = await wsA.wait((m) => m.t === 'presence' && m.users.some((u) => u.pageId === page.id));
  ok(pres !== null && pres.t === 'presence' && /^#/.test(pres.users[0]!.color), 'presence with color');

  // Role enforcement.
  await api('PATCH', `/spaces/${space.id}/members/${b.body.user.id}`, { role: 'viewer' }, A);
  const denied = await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: page.id, spaceId: space.id, patch: { title: 'nope' } })] }, B);
  ok(denied.body.results[0].error === 'forbidden', 'viewer push → forbidden');
  const spPatch = await api('POST', '/sync/push', { mutations: [mut({ type: 'space', id: space.id, spaceId: space.id, patch: { name: 'Renamed', inviteCode: 'HACK-HACK' } })] }, A);
  ok(spPatch.body.results[0].ok, 'owner patches space record');
  const sp = (await api('GET', '/spaces', undefined, A)).body.spaces.find((s: any) => s.id === space.id);
  ok(sp.name === 'Renamed' && sp.inviteCode === created.body.inviteCode, 'server-controlled inviteCode ignored');

  // Assets.
  const bytes = new TextEncoder().encode('hello asset ' + suffix);
  const assetId = newId();
  const up = await api('PUT', `/assets/${assetId}`, bytes, A, { 'content-type': 'text/plain', 'x-space-id': space.id, 'x-asset-name': 'hello.txt' });
  ok(up.status === 200 && up.body.sha256?.length === 64 && up.body.size === bytes.length, 'upload asset');
  const dl = await fetch(`${BASE}/assets/${assetId}`, { headers: { authorization: `Bearer ${B}` } });
  ok(dl.status === 200 && (await dl.text()) === 'hello asset ' + suffix && dl.headers.get('cache-control')?.includes('immutable'), 'member downloads asset');
  ok(dl.headers.get('content-security-policy')?.includes('sandbox'), 'asset served with CSP sandbox');
  const etag = dl.headers.get('etag')!;
  ok((await fetch(`${BASE}/assets/${assetId}`, { headers: { authorization: `Bearer ${B}`, 'if-none-match': etag } })).status === 304, 'ETag 304');

  // Snapshot.
  const snap = await fetch(`${BASE}/sync/snapshot/${space.id}?raw=1`, { headers: { authorization: `Bearer ${A}` } });
  const snapJson = JSON.parse(gunzipSync(Buffer.from(await snap.arrayBuffer())).toString());
  ok(snapJson.records.length >= 3 && snapJson.cursor > 0, 'gzip snapshot');

  // MCP with a personal access token.
  const pat = await api('POST', '/me/tokens', { name: 'smoke' }, A);
  ok(pat.body.token?.startsWith('mono_pat_'), 'create PAT');
  const mcp = (body: unknown) =>
    api('POST', '/mcp', body, pat.body.token, { accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' });
  const init = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } });
  ok(init.status === 200 && init.body?.result?.serverInfo?.name === 'monolith', 'MCP initialize');
  const tools = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  ok(Array.isArray(tools.body?.result?.tools) && tools.body.result.tools.length > 0, `MCP tools/list (${tools.body?.result?.tools?.length})`);
  const call = await mcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_spaces', arguments: {} } });
  ok(String(call.body?.result?.content?.[0]?.text ?? '').includes(space.id), 'MCP list_spaces');
  ok((await api('POST', '/mcp', {}, A.slice(0, -2) + 'xx')).status === 401, 'MCP rejects bad token');
  const expectedTools = [...MCP_TOOL_DEFS.map(t => t.name), 'roblox_games', 'roblox_overview', 'roblox_insights', 'roblox_series'];
  const exposed = new Set(tools.body?.result?.tools?.map((t: { name: string }) => t.name));
  ok(exposed.size === expectedTools.length && expectedTools.every(name => exposed.has(name)), `MCP exposes all ${expectedTools.length} defined tools`);
  if (MCP_TOOL_DEFS.length !== MCP_TOOLS.length) console.log(`  (note: shared MCP_TOOLS lists ${MCP_TOOLS.length} names but MCP_TOOL_DEFS defines ${MCP_TOOL_DEFS.length})`);

  // MCP can do what a user can: create a cloud space, a todo database, a row, approve a join, set an icon.
  let rpcId = 10;
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await mcp({ jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: args } });
    const text = String(r.body?.result?.content?.[0]?.text ?? '');
    let data: any = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    if (r.body?.result?.isError) console.error(`    ${name} error: ${text}`);
    return { isError: !!r.body?.result?.isError, data };
  };
  const ms = await tool('create_space', { name: 'MCP Space', storage: 'cloud' });
  const mcpSpaceId: string = ms.data?.created?.id;
  ok(!ms.isError && mcpSpaceId && ms.data.created.invite_code, 'MCP create_space (cloud, invite code)');
  const db = await tool('create_database', { title: 'Tasks', template: 'todo', space_id: mcpSpaceId });
  const dbId: string = db.data?.created?.id;
  ok(!db.isError && dbId, 'MCP create_database from todo template');
  const row = await tool('create_database_row', { database_id: dbId, title: 'Ship the server' });
  ok(!row.isError && JSON.stringify(row.data).includes('Ship the server'), 'MCP create_database_row');
  ok((await wsA.wait((m) => m.t === 'changes' && m.changes.some((c) => (c.record as any).title === 'Ship the server'))) !== null,
    'MCP write broadcast over WS');
  const bJoin = await api('POST', '/spaces/join', { inviteCode: ms.data.created.invite_code }, B);
  ok(bJoin.body.status === 'pending', 'bob requests to join MCP space');
  const appr = await tool('approve_join_request', { space_id: mcpSpaceId, user: `bob_${suffix}` });
  ok(!appr.isError && (await api('GET', '/spaces', undefined, B)).body.roles[mcpSpaceId] === 'editor', 'MCP approve_join_request');
  const approvedMsg = await wsB.wait((m) => m.t === 'membership' && m.event === 'approved' && m.spaceId === mcpSpaceId);
  ok(approvedMsg?.t === 'membership' && approvedMsg.spaceName === 'MCP Space', 'membership event carries spaceName');
  const ic = await tool('set_icon', { target_id: dbId, icon: '🚀' });
  const dbRec = (await api('GET', `/sync/pull?since=0&spaceId=${mcpSpaceId}`, undefined, A)).body.changes.find((c: any) => c.record.id === dbId)?.record;
  ok(!ic.isError && dbRec?.icon?.type === 'emoji' && dbRec.icon.value === '🚀', 'MCP set_icon from emoji');

  // ── Workspaces ─────────────────────────────────────────────────────────────
  console.log('  -- workspaces');
  const bobId = b.body.user.id;
  const wsRes = await api('POST', '/workspaces', { record: { id: newId(), name: 'Blackgate', openSpaceRole: 'editor' } }, A);
  const wsId: string = wsRes.body.id;
  ok(wsRes.status === 200 && wsRes.body.inviteCode && wsRes.body.ownerId === aliceId, 'create workspace "Blackgate"');
  const wj = await api('POST', '/workspaces/join', { inviteCode: wsRes.body.inviteCode, message: 'hi' }, B);
  ok(wj.body.status === 'pending', 'bob joins by code → pending');
  const aliceNotes = await api('GET', '/notifications', undefined, A);
  ok(aliceNotes.body.items.some((n: any) => n.kind === 'workspace.joinRequest'), 'admin notified of workspace join request');
  const wa = await api('POST', `/workspaces/${wsId}/requests/${bobId}/approve`, {}, A);
  ok(wa.body.role === 'member', 'approve bob as member');
  ok((await wsB.wait((m) => m.t === 'membership' && m.scope === 'workspace' && m.event === 'approved')) !== null, 'bob WS: workspace membership event');

  const carol = await api<AuthRes>('POST', '/auth/register', { username: `carol_${suffix}`, email: `carol_${suffix}@example.com`, name: 'Carol', password: 'correct horse battery' });
  const C = carol.body.accessToken;
  ok((await api('POST', '/workspaces/join', { inviteCode: wsRes.body.inviteCode }, C)).body.status === 'pending', 'carol joins by code → pending');
  ok((await api('POST', '/workspaces/join', { inviteCode: wsRes.body.inviteCode, message: 'again' }, C)).body.status === 'pending', 'carol asks again');
  const carolReqs = (await api('GET', '/notifications', undefined, A)).body.items.filter((n: any) => n.kind === 'workspace.joinRequest' && n.actor?.userId === carol.body.user.id);
  ok(carolReqs.length === 1, `repeat join request does not duplicate admin notifications (${carolReqs.length})`);
  ok((await api('POST', `/workspaces/${wsId}/requests/${carol.body.user.id}/approve`, {}, A)).body.role === 'member', 'approve carol');
  ok((await api('GET', '/me/joinable-workspaces', undefined, C)).status === 404, 'domain auto-join endpoints are gone');
  const outsider = await api<AuthRes>('POST', '/auth/register', { username: `dave_${suffix}`, email: `dave_${suffix}@example.com`, name: 'Dave', password: 'correct horse battery' });

  // Open vs private spaces.
  const openSp = { ...newSpace({ name: 'Engineering', storage: 'cloud', userId: aliceId }), workspaceId: wsId, visibility: 'open' };
  const privSp = { ...newSpace({ name: 'Board room', storage: 'cloud', userId: aliceId }), workspaceId: wsId, visibility: 'private' };
  ok((await api('POST', '/spaces', { record: openSp }, A)).body.workspaceId === wsId, 'create open space in workspace');
  await api('POST', '/spaces', { record: privSp }, A);
  const openPage = newPage({ spaceId: openSp.id, userId: aliceId, title: 'Roadmap' });
  const privPage = newPage({ spaceId: privSp.id, userId: aliceId, title: 'Secret' });
  await api('POST', '/sync/push', { mutations: [
    mut({ type: 'page', id: openPage.id, spaceId: openSp.id, patch: openPage }),
    mut({ type: 'page', id: privPage.id, spaceId: privSp.id, patch: privPage }),
  ] }, A);
  const bSpaces = await api('GET', '/spaces', undefined, B);
  ok(bSpaces.body.roles[openSp.id] === 'editor', 'bob has implicit editor role on open space');
  ok(!bSpaces.body.spaces.some((s: any) => s.id === privSp.id), 'private space invisible to bob');
  const bAll = await api('GET', '/sync/pull?since=0&limit=5000', undefined, B);
  const bIds = new Set(bAll.body.changes.map((c: any) => c.record.id));
  ok(bIds.has(openPage.id) && bIds.has(wsId) && !bIds.has(privPage.id), 'bob pull: open page + workspace record, not private');
  ok((await api('GET', `/sync/pull?since=0&spaceId=${privSp.id}`, undefined, B)).status === 403, 'bob cannot pull private space');
  const bEdit = await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: openPage.id, spaceId: openSp.id, patch: { title: 'Roadmap 2027' }, clientId: 'client-b' })] }, B);
  ok(bEdit.body.results[0].ok, 'bob edits open-space page via implicit role');
  const browse = await api('GET', `/workspaces/${wsId}/spaces`, undefined, B);
  ok(browse.body.spaces.some((s: any) => s.id === openSp.id) && !browse.body.spaces.some((s: any) => s.id === privSp.id), 'browse spaces hides private');

  // ── page-kind sync matrix: structured fields merge, icons in workspaces ────
  console.log('  -- concurrent row cells / database schema (3-way merge of props & database)');
  {
    const now = Date.now();
    const dbp = newPage({ spaceId: openSp.id, userId: aliceId, title: 'Tracker' });
    const schema = {
      properties: [{ id: 'title', name: 'Name', type: 'title' }, { id: 'st', name: 'Status', type: 'select', options: [{ id: 'o1', name: 'Todo', color: 'gray' }] }],
      views: [{ id: 'v1', name: 'Table', type: 'table', filters: [], filterMode: 'and', sorts: [] }], activeViewId: 'v1',
    };
    const row = newPage({ spaceId: openSp.id, userId: aliceId, parentId: dbp.id, title: 'Row' });
    await api('POST', '/sync/push', { mutations: [
      mut({ type: 'page', id: dbp.id, spaceId: openSp.id, patch: { ...dbp, kind: 'database', database: schema } }),
      mut({ type: 'page', id: row.id, spaceId: openSp.id, patch: { ...row, props: { st: 'o1', due: { start: 1 }, tags: ['a'] } } }),
    ] }, A);
    const base = { props: { st: 'o1', due: { start: 1 }, tags: ['a'] } };
    // bob (later ts) reschedules; alice (earlier ts, e.g. offline) changes status and tags: both survive
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: row.id, spaceId: openSp.id, ts: now + 2000, clientId: 'client-b', base, patch: { props: { ...base.props, due: { start: 2 } } } })] }, B);
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: row.id, spaceId: openSp.id, ts: now + 1000, base, patch: { props: { ...base.props, st: 'o2', tags: ['a', 'b'] } } })] }, A);
    const r = (await api('POST', '/sync/lookup', { ids: [row.id] }, A)).body.records[0];
    ok(r.props.st === 'o2' && r.props.due.start === 2 && r.props.tags.join() === 'a,b', 'different cells of one row edited concurrently: all kept');
    // same cell: LWW (the later edit wins even when it arrives first)
    const base2 = { props: r.props };
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: row.id, spaceId: openSp.id, ts: now + 5000, clientId: 'client-b', base: base2, patch: { props: { ...r.props, st: 'late' } } })] }, B);
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: row.id, spaceId: openSp.id, ts: now + 4000, base: base2, patch: { props: { ...r.props, st: 'early' } } })] }, A);
    ok((await api('POST', '/sync/lookup', { ids: [row.id] }, A)).body.records[0].props.st === 'late', 'same cell edited concurrently: later edit wins');
    // schema: alice adds a property (offline, older ts) while bob renames the view and adds an option
    const sbase = { database: schema };
    const bobSchema = {
      ...schema,
      views: [{ ...schema.views[0]!, name: 'Renamed by Bob' }],
      properties: [schema.properties[0]!, { ...schema.properties[1]!, options: [...schema.properties[1]!.options!, { id: 'o2', name: 'Done', color: 'green' }] }],
    };
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: dbp.id, spaceId: openSp.id, ts: now + 3000, clientId: 'client-b', base: sbase, patch: { database: bobSchema } })] }, B);
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: dbp.id, spaceId: openSp.id, ts: now + 1500, base: sbase, patch: { database: { ...schema, properties: [...schema.properties, { id: 'due', name: 'Due', type: 'date' }] } } })] }, A);
    const d = (await api('POST', '/sync/lookup', { ids: [dbp.id] }, B)).body.records[0].database;
    ok(d.properties.some((p: any) => p.id === 'due') && d.views[0].name === 'Renamed by Bob' && d.properties.find((p: any) => p.id === 'st').options.length === 2,
      'database: property added + view renamed + option added concurrently: all kept');
    // a client without `base` (older version) still gets plain field LWW
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: row.id, spaceId: openSp.id, ts: now + 9000, patch: { props: { st: 'legacy' } } })] }, A);
    ok(canon((await api('POST', '/sync/lookup', { ids: [row.id] }, A)).body.records[0].props) === canon({ st: 'legacy' }), 'push without base: whole-field LWW (backward compatible)');
  }

  console.log('  -- workspace & space icons (emoji, lucide, uploaded image)');
  {
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    const hdr = (spaceId: string) => ({ 'content-type': 'image/png', 'x-space-id': spaceId, 'x-asset-name': 'icon.png' });
    const O = outsider.body.accessToken;
    for (const icon of [{ type: 'emoji', value: '🏰' }, { type: 'lucide', name: 'Castle', color: '#3e63dd' }]) {
      const r = await api('POST', '/sync/push', { mutations: [mut({ type: 'workspace', id: wsId, spaceId: `ws:${wsId}`, patch: { icon, banner: { type: 'gradient', value: 'ocean' } } })] }, A);
      const seen = (await api('POST', '/sync/lookup', { ids: [wsId] }, B)).body.records[0];
      ok(r.body.results[0].ok && canon(seen.icon) === canon(icon) && seen.banner?.value === 'ocean', `workspace ${icon.type} icon + banner reach members`);
    }
    // uploaded workspace logo: an asset in the workspace scope (record through the outbox, bytes via PUT)
    const wsAssetId = newId();
    const ar = { id: wsAssetId, type: 'asset', spaceId: `ws:${wsId}`, name: 'logo.png', mime: 'image/png', size: png.length, sha256: '', createdAt: Date.now(), updatedAt: Date.now(), createdBy: aliceId, updatedBy: aliceId, deleted: false, seq: 0 };
    ok((await api('POST', '/sync/push', { mutations: [mut({ type: 'asset', id: wsAssetId, spaceId: `ws:${wsId}`, patch: ar })] }, A)).body.results[0].ok, 'workspace admin pushes a ws-scope asset record');
    ok((await api('PUT', `/assets/${wsAssetId}`, png, A, hdr(`ws:${wsId}`))).status === 200, 'workspace admin uploads ws-scope icon bytes');
    ok((await api('PUT', `/assets/${newId()}`, png, B, hdr(`ws:${wsId}`))).status === 403, 'workspace member (not admin) cannot upload into the workspace scope');
    await api('POST', '/sync/push', { mutations: [mut({ type: 'workspace', id: wsId, spaceId: `ws:${wsId}`, patch: { icon: { type: 'image', assetId: wsAssetId } } })] }, A);
    ok((await api('GET', `/assets/${wsAssetId}`, undefined, B)).status === 200, 'workspace member downloads the workspace logo');
    ok((await api('GET', `/assets/${wsAssetId}`, undefined, O)).status === 404, 'outsider cannot download the workspace logo');
    const bp = await api('GET', '/sync/pull?since=0&limit=5000', undefined, B);
    ok(bp.body.changes.some((c: any) => c.record.id === wsAssetId), 'member pulls the ws-scope asset record (bytes then download in the background)');
    // space icon uploaded by the create-space modal into the creator's user: scope
    const userAsset = newId();
    ok((await api('PUT', `/assets/${userAsset}`, png, A, hdr(`user:${aliceId}`))).status === 200, 'creator uploads a space icon into her user scope');
    const iconSp = { ...newSpace({ name: 'Design', storage: 'cloud', userId: aliceId }), workspaceId: wsId, visibility: 'open', icon: { type: 'image', assetId: userAsset } };
    ok((await api('POST', '/spaces', { record: iconSp }, A)).body.icon?.assetId === userAsset, 'POST /spaces keeps an uploaded image icon');
    ok((await api('GET', `/assets/${userAsset}`, undefined, B)).status === 200, 'workspace member downloads that space icon');
    ok((await api('GET', `/assets/${userAsset}`, undefined, O)).status === 404, 'outsider cannot download that space icon');
    // restricted space: listed in Browse spaces for members without access; its icon must load there too
    const rSp = { ...newSpace({ name: 'Finance', storage: 'cloud', userId: aliceId }), workspaceId: wsId, visibility: 'restricted' };
    await api('POST', '/spaces', { record: rSp }, A);
    const rAsset = newId();
    ok((await api('PUT', `/assets/${rAsset}`, png, A, hdr(rSp.id))).status === 200, 'space admin uploads an icon into a restricted space');
    ok((await api('GET', `/assets/${rAsset}`, undefined, B)).status === 404, 'restricted-space asset is private before it is the space icon');
    await api('POST', '/sync/push', { mutations: [mut({ type: 'space', id: rSp.id, spaceId: rSp.id, patch: { icon: { type: 'image', assetId: rAsset } } })] }, A);
    ok((await api('GET', `/workspaces/${wsId}/spaces`, undefined, B)).body.spaces.find((x: any) => x.id === rSp.id)?.icon?.assetId === rAsset, 'browse spaces lists the restricted space with its icon');
    ok((await api('GET', `/assets/${rAsset}`, undefined, B)).status === 200, 'member without access can load the restricted space icon (Browse spaces)');
    ok((await api('GET', `/assets/${rAsset}`, undefined, O)).status === 404, 'outsider cannot load the restricted space icon');
    const pAsset = newId();
    await api('PUT', `/assets/${pAsset}`, png, A, hdr(privSp.id));
    await api('POST', '/sync/push', { mutations: [mut({ type: 'space', id: privSp.id, spaceId: privSp.id, patch: { icon: { type: 'image', assetId: pAsset } } })] }, A);
    ok((await api('GET', `/assets/${pAsset}`, undefined, B)).status === 404, 'private space icon stays hidden from non-members');
    for (const icon of [{ type: 'emoji', value: '🌲' }, { type: 'lucide', name: 'Trees', color: '#46a758' }]) {
      await api('POST', '/sync/push', { mutations: [mut({ type: 'space', id: openSp.id, spaceId: openSp.id, patch: { icon } })] }, A);
      ok(canon((await api('POST', '/sync/lookup', { ids: [openSp.id] }, B)).body.records[0].icon) === canon(icon), `space ${icon.type} icon reaches implicit members`);
    }
  }

  // Profile pictures live in the owner's `user:` scope and must load wherever the person is shown.
  console.log('  -- profile pictures (coworkers, outsiders, join requests, propagation)');
  {
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    const png2 = Uint8Array.from([...png, 0]); // different bytes (sha) for the second picture
    const hdr = (spaceId: string) => ({ 'content-type': 'image/png', 'x-space-id': spaceId, 'x-asset-name': 'avatar.png' });
    const O = outsider.body.accessToken;
    const av1 = newId();
    ok((await api('PUT', `/assets/${av1}`, png, A, hdr(`user:${aliceId}`))).status === 200, 'alice uploads a profile picture into her user scope');
    ok((await api('PATCH', '/me', { avatarAssetId: av1 }, A)).body.avatarAssetId === av1, 'alice sets her profile picture');
    ok((await api('GET', `/assets/${av1}`, undefined, B)).status === 200, 'coworker (workspace member) can fetch the avatar');
    ok((await api('GET', `/assets/${av1}`, undefined, O)).status === 404, 'non-coworker cannot fetch the avatar (404, existence not revealed)');
    const memberAv = (await api('GET', `/workspaces/${wsId}/members`, undefined, B)).body.find((m: any) => m.userId === aliceId)?.user?.avatarAssetId;
    ok(memberAv === av1, 'member list carries the avatar id');
    // AI session started before the change: listed with the owner's CURRENT picture afterwards
    const sid = newId();
    await api('POST', '/ai/sessions', { session: { id: sid, agent: 'claude-code', agentLabel: 'Claude Code', model: 'm', task: 'Avatar check', status: 'Working', scope: 'all' } }, A);
    const seen1 = (await api('GET', '/ai/sessions', undefined, B)).body.find((x: any) => x.id === sid);
    ok(seen1?.userAvatarAssetId === av1, 'coworker sees the AI session with the avatar');
    // change: new picture propagates over WS to coworkers, old sessions show the new one
    const av2 = newId();
    await api('PUT', `/assets/${av2}`, png2, A, hdr(`user:${aliceId}`));
    const at = wsB.msgs.length;
    ok((await api('PATCH', '/me', { avatarAssetId: av2 }, A)).body.avatarAssetId === av2, 'alice changes her picture');
    const ev = await wsB.wait((m) => m.t === 'profile' && m.user.id === aliceId && m.user.avatarAssetId === av2 && wsB.msgs.indexOf(m) >= at);
    ok(ev !== null, 'avatar change propagates to coworkers over WS (profile event)');
    ok((await api('GET', `/assets/${av2}`, undefined, B)).status === 200, 'coworker fetches the new avatar');
    ok((await api('GET', '/ai/sessions', undefined, B)).body.find((x: any) => x.id === sid)?.userAvatarAssetId === av2, 'older AI session shows the new avatar');
    ok((await api('GET', '/ai/last-active', undefined, B)).body.find((x: any) => x.sessionId === sid)?.userAvatarAssetId === av2, 'AI last-active shows the new avatar');
    ok((await api('GET', `/workspaces/${wsId}/members`, undefined, B)).body.find((m: any) => m.userId === aliceId)?.user?.avatarAssetId === av2, 'member list shows the new avatar');
    await api('POST', `/ai/sessions/${sid}/end`, { outcome: 'done', summary: null }, A);
    // a join requester (shares nothing yet): workspace admins see their picture, plain members don't
    const john = await api<AuthRes>('POST', '/auth/register', { username: `john_${suffix}`, email: `john_${suffix}@example.com`, name: 'John', password: 'correct horse battery' });
    const J = john.body.accessToken, johnId = john.body.user.id;
    const jav = newId();
    await api('PUT', `/assets/${jav}`, png, J, hdr(`user:${johnId}`));
    await api('PATCH', '/me', { avatarAssetId: jav }, J);
    ok((await api('GET', `/assets/${jav}`, undefined, A)).status === 404, 'stranger avatar hidden before any request');
    ok((await api('POST', '/workspaces/join', { inviteCode: wsRes.body.inviteCode }, J)).body.status === 'pending', 'john requests to join the workspace');
    ok((await api('GET', `/assets/${jav}`, undefined, A)).status === 200, 'workspace admin sees the requester avatar');
    ok((await api('GET', `/assets/${jav}`, undefined, B)).status === 404, 'plain member cannot see the requester avatar');
    ok((await api('GET', `/assets/${jav}`, undefined, O)).status === 404, 'outsider cannot see the requester avatar');
    await api('POST', `/workspaces/${wsId}/requests/${johnId}/deny`, {}, A);
    ok((await api('GET', `/assets/${jav}`, undefined, A)).status === 404, 'requester avatar hidden again after the request is denied');
  }

  // A new joiner is immediately a person you can assign: effective members include implicit workspace access.
  console.log('  -- effective members (new joiner)');
  {
    const erin = await api<AuthRes>('POST', '/auth/register', { username: `erin_${suffix}`, email: `erin_${suffix}@example.com`, name: 'Erin', password: 'correct horse battery' });
    const erinId = erin.body.user.id, E = erin.body.accessToken;
    const before = (await api('GET', `/spaces/${openSp.id}/members`, undefined, A)).body;
    ok(Array.isArray(before) && before.some((m: any) => m.userId === bobId && m.via === 'workspace' && m.role === 'editor'), 'open space lists implicit members (bob via workspace, editor)');
    ok(before.some((m: any) => m.userId === aliceId && m.via === 'space' && m.role === 'owner'), 'explicit owner listed via space');
    ok((await api('POST', '/workspaces/join', { inviteCode: wsRes.body.inviteCode }, E)).body.status === 'pending', 'erin requests to join');
    ok((await api('POST', `/workspaces/${wsId}/requests/${erinId}/approve`, {}, A)).body.role === 'member', 'erin approved');
    ok((await wsB.wait((m) => m.t === 'membership' && m.scope === 'workspace' && m.event === 'joined' && m.spaceId === wsId)) !== null, 'teammates get a WS membership event when someone joins');
    const openM = (await api('GET', `/spaces/${openSp.id}/members`, undefined, B)).body;
    ok(openM.some((m: any) => m.userId === erinId && m.via === 'workspace' && m.user?.username === `erin_${suffix}`), 'new joiner immediately listed in open space (via workspace)');
    const privM = (await api('GET', `/spaces/${privSp.id}/members`, undefined, A)).body;
    ok(!privM.some((m: any) => m.userId === erinId) && !privM.some((m: any) => m.userId === bobId), 'private space lists only explicit members + workspace admins');
    const lm = await tool('list_members', { space_id: openSp.id });
    ok(!lm.isError && lm.data.members.some((m: any) => m.user_id === erinId && m.via === 'workspace'), 'MCP list_members shows effective members');
    const edb = await tool('create_database', { title: 'Onboarding', template: 'todo', space_id: openSp.id });
    const erow = await tool('create_database_row', { database_id: edb.data?.created?.id, title: 'Welcome Erin', properties: { Assignee: `erin_${suffix}` } });
    ok(!erow.isError, 'MCP assigns the new joiner by username');
    await sleep(200);
    const en = (await api('GET', '/notifications', undefined, E)).body;
    ok(en.items?.some((n: any) => n.kind === 'task.assigned' && n.body.includes('Welcome Erin')), 'new joiner receives task.assigned');
    const erow2 = await tool('update_database_row', { row_id: erow.data?.created?.id, properties: { Assignee: ['Erin', 'Bob'] } });
    ok(!erow2.isError, 'MCP update_row resolves implicit members by name');
  }

  // ── Workspace feature toggles (owner/admin-controlled, enforced server-side) ──
  console.log('  -- workspace features');
  {
    const wsRec = async (tok = A) => (await api('POST', '/sync/lookup', { ids: [wsId] }, tok)).body.records[0];
    const setFeatures = (tok: string, features: Record<string, unknown>, base?: Record<string, unknown>) =>
      api('POST', '/sync/push', { mutations: [mut({ type: 'workspace', id: wsId, spaceId: `ws:${wsId}`, patch: { features }, ...(base ? { base: { features: base } } : {}) })] }, tok);
    const r0 = await setFeatures(B, { memberSpaces: false });
    ok(!r0.body.results[0].ok && r0.body.results[0].error === 'forbidden', 'member cannot toggle a workspace feature');
    ok((await wsRec()).features?.memberSpaces === undefined, 'refused toggle left the record unchanged');

    const r1 = await setFeatures(A, { memberSpaces: false, bogus: true, export: 'nope' });
    const f1 = (await wsRec(B)).features;
    ok(r1.body.results[0].ok && f1?.memberSpaces === false, 'owner toggles memberSpaces off; members see it');
    ok(f1 && !('bogus' in f1) && !('export' in f1), 'unknown feature ids and non-boolean values are dropped');
    ok((await wsB.wait((m) => m.t === 'membership' && m.scope === 'workspace' && m.event === 'featuresChanged' && m.spaceId === wsId)) !== null, 'members get a featuresChanged workspace event');

    // memberSpaces: refused for members while off, allowed for the owner, allowed again when on
    const bSp = () => ({ ...newSpace({ name: 'Bob side project', storage: 'cloud', userId: bobId }), workspaceId: wsId, visibility: 'open' });
    const refused = await api('POST', '/spaces', { record: bSp() }, B);
    ok(refused.status === 403 && refused.body.error === 'feature_disabled:memberSpaces', 'member create space refused while memberSpaces is off');
    const viaPush = bSp();
    ok((await api('POST', '/sync/push', { mutations: [mut({ type: 'space', id: viaPush.id, spaceId: viaPush.id, patch: viaPush })] }, B)).body.results[0].error === 'forbidden', 'same through the outbox (push)');
    ok((await api('POST', '/spaces', { record: { ...newSpace({ name: 'Ops', storage: 'cloud', userId: aliceId }), workspaceId: wsId, visibility: 'private' } }, A)).status === 200, 'owner still creates spaces (admins exempt)');
    // concurrent toggle by another admin: base-merge keeps memberSpaces=false while turning memberInvites on
    await setFeatures(A, { memberInvites: true }, {});
    const f2 = (await wsRec()).features;
    ok(f2?.memberSpaces === false && f2?.memberInvites === true, 'toggles merge per key (stale writer does not undo other switches)');
    await setFeatures(A, { ...f2, memberSpaces: true });
    ok((await api('POST', '/spaces', { record: bSp() }, B)).status === 200, 'member create space allowed once memberSpaces is on');

    // memberInvites (default off): on → members invite; off → refused
    const frank = await reg('frank');
    ok((await api('POST', `/workspaces/${wsId}/invites`, { login: `frank_${suffix}`, role: 'guest' }, B)).status === 200, 'member invites while memberInvites is on');
    await setFeatures(A, { ...(await wsRec()).features, memberInvites: false });
    const inv2 = await api('POST', `/workspaces/${wsId}/invites`, { login: `frank_${suffix}` }, B);
    ok(inv2.status === 403 && inv2.body.error === 'feature_disabled:memberInvites', 'member invite refused when memberInvites is off');

    // inviteCode: joining with the code is refused while off
    const code = (await wsRec()).inviteCode;
    await setFeatures(A, { ...(await wsRec()).features, inviteCode: false });
    const jr = await api('POST', '/workspaces/join', { inviteCode: code }, frank.body.accessToken);
    ok(jr.status === 403 && jr.body.error === 'feature_disabled:inviteCode', 'join by invite code refused while inviteCode is off');
    await setFeatures(A, { ...(await wsRec()).features, inviteCode: true });
    ok((await api('POST', '/workspaces/join', { inviteCode: code }, frank.body.accessToken)).body.status === 'pending', 'join by invite code works again when on');

    // memberDatabases: a member's new database (and deleting one) is refused while off
    await setFeatures(A, { ...(await wsRec()).features, memberDatabases: false });
    const bdb = { ...newPage({ spaceId: openSp.id, userId: bobId, title: 'Bob DB' }), kind: 'database' };
    ok((await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: bdb.id, spaceId: openSp.id, patch: bdb })] }, B)).body.results[0].error === 'forbidden', 'member database create refused while memberDatabases is off');
    const bpg = newPage({ spaceId: openSp.id, userId: bobId, title: 'Bob page' });
    ok((await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: bpg.id, spaceId: openSp.id, patch: bpg })] }, B)).body.results[0].ok, 'plain pages are unaffected');
    await setFeatures(A, { ...(await wsRec()).features, memberDatabases: true });
    ok((await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: bdb.id, spaceId: openSp.id, patch: bdb })] }, B)).body.results[0].ok, 'member database create allowed when on');

    // aiEdits: members' MCP becomes read-only; the owner's AI tools keep writing
    const bpat = await api('POST', '/me/tokens', { name: 'smoke-bob' }, B);
    const bmcp = async (name: string, args: Record<string, unknown>) => {
      const r = await api('POST', '/mcp', { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: args } }, bpat.body.token, { accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' });
      return { isError: !!r.body?.result?.isError, text: String(r.body?.result?.content?.[0]?.text ?? '') };
    };
    const upd = await bmcp('update_workspace', { workspace: wsId, features: { aiEdits: false } });
    ok(upd.isError, 'MCP: member cannot change workspace features');
    const setAi = await tool('update_workspace', { workspace: wsId, features: { aiEdits: false } });
    ok(!setAi.isError && (await wsRec()).features?.aiEdits === false, 'MCP: owner sets a feature with update_workspace');
    const gw = await tool('get_workspace', { workspace: wsId });
    ok(gw.data?.features?.aiEdits === false && gw.data?.features?.liveCursors === true, 'MCP get_workspace reports effective features');
    const bw = await bmcp('create_page', { space_id: openSp.id, title: 'From Bob AI' });
    ok(bw.isError && bw.text.includes('read-only'), 'MCP write by a member refused while aiEdits is off');
    ok(!(await bmcp('search_pages', { query: 'Bob page' })).isError, 'MCP reads still work for members');
    ok(!(await tool('create_page', { space_id: openSp.id, title: 'From Alice AI' })).isError, 'owner MCP writes still allowed (admins exempt)');
    await tool('update_workspace', { workspace: wsId, features: { aiEdits: true } });
    ok(!(await bmcp('create_page', { space_id: openSp.id, title: 'From Bob AI' })).isError, 'member MCP write allowed again when aiEdits is on');

    // aiPresence: teammates' sessions in the workspace stop being visible
    const sid = `smoke-${newId()}`;
    await api('POST', '/ai/sessions', { session: { id: sid, agent: 'claude-code', task: 'Feature test', scope: 'workspace', workspaceId: wsId } }, B);
    const seen = async () => ((await api('GET', `/ai/sessions?workspaceId=${wsId}`, undefined, A)).body as any[]).some((x) => x.id === sid);
    ok(await seen(), 'teammate AI session visible while aiPresence is on');
    await setFeatures(A, { ...(await wsRec()).features, aiPresence: false });
    ok(!(await seen()), 'teammate AI session hidden while aiPresence is off');
    ok(((await api('GET', `/ai/sessions?workspaceId=${wsId}`, undefined, B)).body as any[]).some((x) => x.id === sid), 'owner of the session still sees it');
    await setFeatures(A, { ...(await wsRec()).features, aiPresence: true });
    ok(await seen(), 'visible again when aiPresence is back on');
    await api('POST', `/ai/sessions/${sid}/end`, { outcome: 'done' }, B);
  }

  // ── Real-time page bodies (Yjs) ────────────────────────────────────────────
  console.log('  -- yjs collaboration');
  let collabPageId = '';
  let collabText = '';
  {
    const P = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
    const cp = newPage({ spaceId: openSp.id, userId: aliceId, title: 'Collab', content: { type: 'doc', content: [P('Hello world'), P('Second')] } });
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: cp.id, spaceId: openSp.id, patch: cp })] }, A);
    collabPageId = cp.id;
    const ya = new YPeer(wsA, cp.id), yb = new YPeer(wsB, cp.id);
    await Promise.all([ya.sub(), yb.sub()]);
    ok(ya.text() === 'Hello world\nSecond' && yb.text() === ya.text(), `existing JSON content seeded once into Y ("${ya.text().replace(/\n/g, ' | ')}")`);
    ok(ya.role === 'owner' || ya.role === 'admin', `ysync reports roles (${ya.role}, ${yb.role})`);

    // Two people type at the same position at the same moment.
    ya.para(0).insert(5, ' from Alice');
    yb.para(0).insert(5, ' from Bob');
    await sleep(400);
    ok(ya.text() === yb.text() && ya.text().includes(' from Alice') && ya.text().includes(' from Bob'),
      `concurrent same-position typing: both survive, same text on both ("${ya.text().split('\n')[0]}")`);
    ok(ya.acks.size > 0 && yb.acks.size > 0, 'updates acked');

    // Server-derived content follows the Y state.
    await sleep(1500);
    const recOf = async (id: string, space: string) => (await api('GET', `/sync/pull?since=0&spaceId=${space}&limit=5000`, undefined, A)).body.changes.find((c: any) => c.record.id === id)?.record;
    let r = await recOf(cp.id, openSp.id);
    ok(r?.yjs === true && pmToPlainText(r.content) === ya.text(), 'server derives PageRecord.content from the Y state');

    // Offline client: edits while disconnected, merges on reconnect.
    let wsC = new WsClient(C);
    await wsC.open();
    const yc = new YPeer(wsC, cp.id);
    await yc.sub();
    wsC.ws.close();
    yc.online = false;
    yc.para(1).insert(0, 'Offline: ');
    ya.para(1).insert(6, ' (online)');
    await sleep(200);
    wsC = new WsClient(C);
    await wsC.open();
    yc.attach(wsC);
    yc.online = true;
    await yc.sub(); // sends its state vector, gets what it missed, pushes what the server lacks
    await sleep(400);
    ok(ya.text() === yc.text() && yb.text() === ya.text() && /Offline: Second \(online\)/.test(ya.text()), `offline edits merge on reconnect ("${ya.text().split('\n')[1]}")`);

    // MCP append while someone keeps typing.
    const typed = ' typing while the AI writes';
    const typing = (async () => { for (const ch of typed) { const t = ya.para(1); t.insert(t.length, ch); await sleep(15); } })();
    await sleep(60);
    const ap = await tool('update_page', { page_id: cp.id, markdown: 'AI note: reviewed', mode: 'append' });
    await typing;
    await sleep(500);
    ok(!ap.isError && ya.text().includes(typed) && ya.text().includes('AI note: reviewed') && ya.text() === yb.text() && yc.text() === ya.text(),
      `MCP append during concurrent typing: both preserved ("${ya.text().replace(/\n/g, ' | ')}")`);
    await sleep(1500);
    r = await recOf(cp.id, openSp.id);
    ok(pmToPlainText(r?.content) === ya.text(), 'derived content includes typing + MCP append');
    const md = await tool('get_page', { page_id: cp.id });
    ok(JSON.stringify(md.data).includes(typed.trim()), 'MCP reads see what was typed');

    // An older client (no Yjs) writes the whole body: merged into the Y.Doc, not overwriting live typing.
    const old = JSON.parse(JSON.stringify(r.content));
    old.content.push(P('Legacy client line'));
    ya.para(0).insert(0, '>> ');
    await sleep(100);
    const lp = await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: cp.id, spaceId: openSp.id, patch: { content: old }, clientId: 'old-client' })] }, B);
    await sleep(300);
    ok(lp.body.results[0].ok && ya.text().includes('Legacy client line') && ya.text().startsWith('>> ') && yb.text() === ya.text(), 'legacy content push merges into Y (live typing kept)');
    // A Yjs client's snapshot (yjs: true) never overwrites the server's Y-derived content.
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: cp.id, spaceId: openSp.id, patch: { content: { type: 'doc', content: [P('stale snapshot')] }, yjs: true }, clientId: 'client-b' })] }, B);
    await sleep(100);
    ok(!ya.text().includes('stale snapshot') && !JSON.stringify((await recOf(cp.id, openSp.id))?.content).includes('stale snapshot'), 'snapshot content (yjs:true) ignored once the server holds Y state');

    // Awareness relays between subscribers, with server-enforced identity.
    const { Awareness, encodeAwarenessUpdate, applyAwarenessUpdate } = await import('y-protocols/awareness');
    const awA = new Awareness(ya.doc), awB = new Awareness(yb.doc);
    wsB.ws.addEventListener('message', (ev) => { const m = JSON.parse(String(ev.data)); if (m.t === 'yaware' && m.pageId === cp.id) applyAwarenessUpdate(awB, fromB64(m.update), 'remote'); });
    awA.setLocalState({ user: { id: 'spoofed', name: 'Mallory', color: '#000000' }, cursor: null });
    wsA.send({ t: 'yaware', pageId: cp.id, update: toB64(encodeAwarenessUpdate(awA, [ya.doc.clientID])) });
    await sleep(300);
    const seenA = awB.getStates().get(ya.doc.clientID) as { user?: { id: string; name: string } } | undefined;
    ok(seenA?.user?.id === aliceId && seenA.user.name === 'Alice', `awareness relayed with server-stamped identity (${seenA?.user?.name})`);
    collabText = ya.text();
    wsA.send({ t: 'yunsub', pageId: cp.id });
    await sleep(300);
    ok(!awB.getStates().has(ya.doc.clientID), 'awareness state removed on unsubscribe');
    awA.destroy(); awB.destroy();
    wsC.ws.close();

    // A viewer may read but every update is rejected (carol joins the private space as viewer, then leaves).
    const carolId = carol.body.user.id;
    const privCode = (await api('GET', '/spaces', undefined, A)).body.spaces.find((s: any) => s.id === privSp.id).inviteCode;
    ok((await api('POST', '/spaces/join', { inviteCode: privCode }, C)).body.status === 'pending', 'carol requests the private space');
    await api('POST', `/spaces/${privSp.id}/requests/${carolId}/approve`, { role: 'viewer' }, A);
    const wsV = new WsClient(C);
    await wsV.open();
    const yv = new YPeer(wsV, privPage.id), yo = new YPeer(wsA, privPage.id);
    await Promise.all([yv.sub(), yo.sub()]);
    ok(yv.role === 'viewer' && yv.synced, 'viewer can subscribe (read)');
    const before = yo.text();
    const scratch = new Y.Doc();
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(yv.doc));
    const sv0 = Y.encodeStateVector(scratch);
    scratch.getXmlFragment(Y_FIELD).insert(0, [new Y.XmlElement('paragraph')]);
    const vr = yv.push(Y.encodeStateAsUpdate(scratch, sv0));
    await sleep(300);
    ok(yv.errors.some((e) => e.error === 'forbidden' && e.ref === vr) && !yv.acks.has(vr), "viewer's update rejected (forbidden)");
    ok(yo.text() === before && yo.doc.getXmlFragment(Y_FIELD).length === yv.doc.getXmlFragment(Y_FIELD).length, 'rejected update neither applied nor fanned out');
    const outsiderWs = new WsClient(outsider.body.accessToken);
    await outsiderWs.open();
    const yx = new YPeer(outsiderWs, privPage.id);
    await yx.sub();
    ok(yx.errors[0]?.error === 'forbidden', 'non-member cannot subscribe');
    outsiderWs.ws.close();
    wsA.send({ t: 'yunsub', pageId: privPage.id });
    wsB.send({ t: 'yunsub', pageId: cp.id });
    wsV.ws.close();
    await api('DELETE', `/spaces/${privSp.id}/members/${carolId}`, undefined, A);
  }

  // ── AI presence (via MCP, persisted) ───────────────────────────────────────
  console.log('  -- ai presence');
  const ttl = Number(health.body.aiPresenceTtlMs ?? 120000);
  const ps = await tool('presence_start', { task: 'Refactor the sync engine', status: 'Reading the code', page_id: openPage.id, model: 'claude-opus-5-5' });
  const sessId: string = ps.data?.session_id;
  ok(!ps.isError && sessId, 'MCP presence_start');
  const seen = await wsB.wait((m) => m.t === 'aiPresenceUpdate' && m.session.id === sessId);
  ok(seen?.t === 'aiPresenceUpdate' && seen.session.spaceId === openSp.id && seen.session.workspaceId === wsId, 'bob WS receives AI presence (space/workspace derived server-side)');
  ok((await api('GET', `/ai/sessions?spaceId=${openSp.id}`, undefined, B)).body.some((s: any) => s.id === sessId), 'GET /ai/sessions lists it');
  ok((await api('GET', '/ai/sessions', undefined, C)).body.some((s: any) => s.id === sessId), 'carol (member) also sees open-space session');
  ok(!(await api('GET', '/ai/sessions', undefined, outsider.body.accessToken)).body.some((s: any) => s.id === sessId), 'outsider does not see it');
  // Page changes must be visible to page-scoped lookups immediately (claim_task relies on it).
  await tool('presence_update', { session_id: sessId, status: 'Peeking', page_id: page.id });
  ok((await api('GET', `/ai/sessions?pageId=${page.id}`, undefined, A)).body.some((s: any) => s.id === sessId), 'AI page switch persisted immediately');
  await tool('presence_update', { session_id: sessId, status: 'Back', page_id: openPage.id });

  if (server.canRestart) {
    await server.restart();
    const after = await api('GET', `/ai/sessions?userId=${aliceId}`, undefined, B);
    ok(after.body.some((s: any) => s.id === sessId && s.endedAt === null), 'active session survives a server restart');
    wsA = new WsClient(A);
    wsB = new WsClient(B);
    await Promise.all([wsA.open(), wsB.open()]);
    const yr = new YPeer(wsA, collabPageId);
    await yr.sub();
    ok(collabText !== '' && yr.text() === collabText, 'Yjs body survives a server restart (append log in SQLite)');
    wsA.send({ t: 'yunsub', pageId: collabPageId });
    const snap = await wsB.wait((m) => m.t === 'aiPresence');
    ok(snap?.t === 'aiPresence' && snap.sessions.some((x) => x.id === sessId) && snap.lastActive.some((l) => l.sessionId === sessId && l.active),
      'WS snapshot after restart includes session + lastActive');
  } else console.log('  (skipping restart check: set SMOKE_SPAWN=1 to let the smoke test manage the server)');

  const pe = await tool('presence_end', { session_id: sessId, outcome: 'done', summary: 'Refactor merged' });
  ok(!pe.isError, 'MCP presence_end');
  const la = (await api('GET', '/ai/last-active', undefined, B)).body.find((l: any) => l.userId === aliceId);
  ok(la && la.active === false && la.outcome === 'done' && la.pageTitle === 'Roadmap 2027' && la.summary === 'Refactor merged', 'last-active after end (with page title)');
  const pageAi = await api('GET', `/ai/page/${openPage.id}`, undefined, B);
  ok(pageAi.body.history?.some((x: any) => x.id === sessId) && pageAi.body.active.length === 0, 'GET /ai/page/:id history');

  // Alice's AI moves to a private page: bob still sees "last active" but no title/page/task.
  const ps2 = await tool('presence_start', { task: 'Board deck', status: 'Drafting', page_id: privPage.id, model: 'claude-opus-5-5' });
  const sess2: string = ps2.data?.session_id;
  const laB = (await api('GET', '/ai/last-active', undefined, B)).body.find((l: any) => l.userId === aliceId);
  ok(laB && laB.sessionId === sess2 && laB.pageTitle === null && laB.pageId === null && laB.task === '', 'bob: private-page session redacted (no pageTitle)');
  const laA = (await api('GET', '/ai/last-active', undefined, A)).body.find((l: any) => l.sessionId === sess2);
  ok(laA?.pageTitle === 'Secret', 'alice sees her own private page title');
  ok((await api('GET', `/ai/page/${privPage.id}`, undefined, B)).status === 404, 'bob cannot read AI history of a private page');
  if (ttl <= 10000) {
    const expired = await wsA.wait((m) => m.t === 'aiPresenceUpdate' && m.session.id === sess2 && m.session.endedAt !== null, ttl + 4000);
    ok(expired?.t === 'aiPresenceUpdate' && expired.session.outcome === 'abandoned', `silent session swept as abandoned after TTL (${ttl} ms)`);
  } else console.log(`  (skipping abandoned check: TTL ${ttl} ms; run server with AI_PRESENCE_TTL_MS=4000)`);

  // ── AI presence scope (page-less sessions) ─────────────────────────────────
  console.log('  -- ai presence scope');
  {
    // Alice is in Blackgate (with bob, carol) and Acme (with dave). Carol owns Carolco (alice not a member).
    const dave = await reg('dave2');
    const D = dave.body.accessToken, daveId = dave.body.user.id;
    const acme = await api('POST', '/workspaces', { record: { id: newId(), name: 'Acme' } }, A);
    await api('POST', '/workspaces/join', { inviteCode: acme.body.inviteCode }, D);
    ok((await api('POST', `/workspaces/${acme.body.id}/requests/${daveId}/approve`, {}, A)).body.role === 'member', 'dave joins Acme');
    const carolco = await api('POST', '/workspaces', { record: { id: newId(), name: 'Carolco' } }, C);
    const wsD = new WsClient(D);
    await wsD.open();
    const got = (c: WsClient, id: string, ms = 1500) => c.wait((m) => m.t === 'aiPresenceUpdate' && m.session.id === id && !m.session.endedAt, ms);
    const listed = async (tok: string, id: string, q = '') => (await api('GET', `/ai/sessions${q}`, undefined, tok)).body.some((s: any) => s.id === id);

    // Default (no page, no workspace): generic → every workspace alice shares.
    const g = await tool('presence_start', { task: 'Refactor the CLI repo', status: 'Reading', project: 'cli' });
    const gId: string = g.data?.session_id;
    ok(!g.isError && g.data?.scope === 'all', 'page-less presence defaults to scope "all"');
    const gB = await got(wsB, gId), gD = await got(wsD, gId);
    ok(gB?.t === 'aiPresenceUpdate' && gB.session.scope === 'all' && gB.session.workspaceIds?.join() === wsId, 'default scope reaches bob (Blackgate) with shared workspace ids');
    ok(gD?.t === 'aiPresenceUpdate' && gD.session.workspaceIds?.join() === acme.body.id, 'default scope reaches dave (Acme) too');
    ok(await listed(B, gId, `?workspaceId=${wsId}`) && !(await listed(B, gId, '?workspaceId=null')), "bob: listed in Blackgate, not in his Personal");
    ok(!(await listed(D, gId, `?workspaceId=${wsId}`)) && await listed(D, gId, `?workspaceId=${acme.body.id}`), 'dave: listed only in the workspace he shares');
    ok(await listed(A, gId, '?workspaceId=null') && await listed(A, gId, `?workspaceId=${acme.body.id}`), 'alice: her generic session shows in Personal and each workspace');
    ok((await api('GET', `/ai/last-active?workspaceId=${acme.body.id}`, undefined, D)).body.some((l: any) => l.sessionId === gId && l.task === 'Refactor the CLI repo'), 'last-active respects the scope');
    await tool('presence_end', { session_id: gId, outcome: 'done', summary: 'ok' });

    // "personal": owner only (all of alice's devices), never fanned out.
    const p = await tool('presence_start', { task: 'Private errand', workspace: 'personal' });
    const pId: string = p.data?.session_id;
    ok(!p.isError && p.data?.scope === 'personal', 'workspace "personal" → private');
    const pA = await got(wsA, pId);
    ok(pA !== null && (await got(wsB, pId, 800)) === null && (await got(wsD, pId, 300)) === null, 'owner-only session: alice WS gets it, bob/dave do not');
    ok(await listed(A, pId) && !(await listed(B, pId, '?userId=' + aliceId)) && !(await listed(D, pId, '?userId=' + aliceId)), 'owner-only session listed for alice only');
    ok(!(await api('GET', '/ai/last-active', undefined, B)).body.some((l: any) => l.sessionId === pId), "teammates' last-active never shows a private session");
    await tool('presence_end', { session_id: pId, outcome: 'done', summary: 'ok' });

    // A workspace: its members only.
    const w = await tool('presence_start', { task: 'Acme migration', workspace: 'acme' });
    const wId: string = w.data?.session_id;
    ok(!w.isError && w.data?.scope === 'Acme', 'workspace name → that workspace (fuzzy)');
    ok((await got(wsD, wId)) !== null && (await got(wsB, wId, 800)) === null, 'workspace scope reaches Acme members only');
    ok(await listed(D, wId) && !(await listed(B, wId, '?userId=' + aliceId)), 'workspace scope listing follows membership');
    // Narrowing to personal tells dropped viewers it ended.
    await tool('presence_update', { session_id: wId, status: 'Going quiet', workspace: 'personal' });
    const gone = await wsD.wait((m) => m.t === 'aiPresenceUpdate' && m.session.id === wId && !!m.session.endedAt, 3000);
    ok(gone?.t === 'aiPresenceUpdate' && gone.session.task === '', 'narrowing the scope ends it (redacted) for dropped viewers');
    await tool('presence_end', { session_id: wId, outcome: 'done', summary: 'ok' });

    // Not a member of the workspace: refused (MCP can't even resolve it; the REST relay gets 403).
    const bad = await tool('presence_start', { task: 'Sneaky', workspace: 'Carolco' });
    ok(bad.isError, 'MCP presence_start refuses a workspace you are not in');
    const rest = await api('POST', '/ai/sessions', { session: { id: newId(), task: 'Sneaky', scope: 'workspace', workspaceId: carolco.body.id } }, A);
    ok(rest.status === 403, `REST relay refuses a non-member workspace (${rest.status})`);
    const relayed = await api('POST', '/ai/sessions', { session: { id: newId(), task: 'Desktop relay', agent: 'codex' } }, A);
    ok(relayed.status === 200 && relayed.body.scope === 'all' && (await got(wsB, relayed.body.id)) !== null, 'REST relay (desktop page-less session) defaults to "all"');
    ok((await api('POST', `/ai/sessions/${relayed.body.id}/end`, { outcome: 'done', summary: null }, A)).body?.endedAt > 0, 'REST relay end');
    wsD.ws.close();
  }

  // ── Notifications: assignment ─────────────────────────────────────────────
  console.log('  -- notifications');
  const tdb = await tool('create_database', { title: 'Sprint', template: 'todo', space_id: openSp.id });
  const tdbId: string = tdb.data?.created?.id;
  const dbRecord = (await api('GET', `/sync/pull?since=0&spaceId=${openSp.id}&limit=5000`, undefined, A)).body.changes.find((c: any) => c.record.id === tdbId)?.record;
  const assigneeProp = dbRecord?.database?.properties?.find((p: any) => p.role === 'assignee');
  ok(assigneeProp, 'todo template has an assignee property');
  const task = newPage({ spaceId: openSp.id, userId: aliceId, parentId: tdbId, title: 'Fix login loop', props: {} });
  await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: task.id, spaceId: openSp.id, patch: task })] }, A);
  await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: task.id, spaceId: openSp.id, patch: { props: { [assigneeProp?.id ?? 'assignee']: [bobId] } } })] }, A);
  const nB = await wsB.wait((m) => m.t === 'notification' && m.notification.kind === 'task.assigned' && m.notification.target?.pageId === task.id);
  ok(nB?.t === 'notification' && nB.notification.target?.pageId === task.id, 'bob WS gets task.assigned notification');
  const bobNotes = await api('GET', '/notifications', undefined, B);
  ok(bobNotes.body.unread > 0 && bobNotes.body.items.some((n: any) => n.kind === 'task.assigned'), 'GET /notifications lists it');
  ok((await api('POST', '/notifications/read', { all: true }, B)).body.unread === 0, 'mark all read');
  const sent = await api('POST', '/notifications', { userId: aliceId, kind: 'ai.needsInput', title: 'Can you review?', body: 'Roadmap', target: { pageId: openPage.id } }, B);
  ok(sent.status === 200 && (await wsA.wait((m) => m.t === 'notification' && m.notification.id === sent.body.id)) !== null, 'POST /notifications reaches a coworker');
  ok((await api('POST', '/notifications', { userId: aliceId, kind: 'ai.needsInput', title: 'spam' }, outsider.body.accessToken)).status === 403, 'POST /notifications rejects non-coworkers');

  // ── Notifications: status changes reach the creator / reporter / assignees, never the actor, once each ──
  {
    const statusProp = dbRecord?.database?.properties?.find((p: any) => p.role === 'status');
    const opts: string[] = (statusProp?.options ?? []).map((o: any) => o.id);
    ok(statusProp && opts.length >= 3, 'todo template has a status property with options');
    const sid = statusProp?.id ?? 'status';
    const setStatus = (rowId: string, opt: string | undefined, token: string, clientId: string) =>
      api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: rowId, spaceId: openSp.id, patch: { props: { [sid]: opt } }, base: { props: {} }, clientId })] }, token); // base: merge the cell, keep the assignee
    const statusNotes = async (token: string, rowId: string) =>
      (await api('GET', '/notifications?limit=200', undefined, token)).body.items.filter((n: any) => n.kind === 'task.statusChanged' && n.target?.pageId === rowId);
    await api('POST', '/notifications/read', { all: true }, A);
    await api('POST', '/notifications/read', { all: true }, B);

    // `task`: created by Alice, assigned to Bob. Bob moves it: Alice (creator) hears, Bob (actor) doesn't.
    ok((await setStatus(task.id, opts[1], B, 'client-b')).status === 200, 'bob changes the status of the task alice created');
    const aNotes = await statusNotes(A, task.id);
    ok(aNotes.length === 1, `creator gets one task.statusChanged when someone else changes status (${aNotes.length})`);
    ok(aNotes[0]?.body.includes('→') && aNotes[0]?.body.includes('Fix login loop') && aNotes[0]?.body.includes('Sprint') && aNotes[0]?.actor?.userId === bobId,
      `status body reads "Status: A → B · task · database" (${aNotes[0]?.body})`);
    ok((await statusNotes(B, task.id)).length === 0, 'the actor (also the assignee) is not notified of their own status change');

    // Alice (the creator) moves it herself: Bob (assignee) hears once, Alice doesn't.
    await setStatus(task.id, opts[2], A, 'client-a');
    ok((await statusNotes(A, task.id)).length === 1, 'creator who changes status herself gets no new notification');
    ok((await statusNotes(B, task.id)).length === 1, 'assignee is notified when the creator changes status');

    // Bob's own row, assigned to Bob: when Alice changes it, Bob (creator AND assignee) gets exactly one.
    const own = newPage({ spaceId: openSp.id, userId: bobId, parentId: tdbId, title: 'Flaky upload', props: { [assigneeProp?.id ?? 'assignee']: [bobId] } });
    await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: own.id, spaceId: openSp.id, patch: own, clientId: 'client-b' })] }, B);
    await setStatus(own.id, opts[1], A, 'client-a');
    ok((await statusNotes(B, own.id)).length === 1, `creator who is also the assignee gets no duplicate (${(await statusNotes(B, own.id)).length})`);
  }

  // ── Settings: a new device's default settings never overwrite the synced ones (pins stay unpinned/pinned) ──
  {
    const sid = `settings:${aliceId}`, scope = `user:${aliceId}`;
    await api('POST', '/sync/push', { mutations: [mut({ type: 'settings', id: sid, spaceId: scope, patch: { pinned: [openPage.id], seeded: true }, clientId: 'client-a' })] }, A);
    const fresh = defaultSettings(aliceId); // what ensureSettings() pushes on a device that hasn't pulled yet
    const r = await api('POST', '/sync/push', { mutations: [mut({ type: 'settings', id: sid, spaceId: scope, patch: fresh as any, clientId: 'new-device' })] }, A);
    ok(r.status === 200 && r.body.results?.[0]?.ok, 'default settings create for an existing record is accepted');
    const st = (await api('GET', `/sync/pull?since=0&spaceId=${encodeURIComponent(scope)}&limit=5000`, undefined, A)).body.changes.map((c: any) => c.record).find((x: any) => x.id === sid);
    ok(st && canon(st.pinned) === canon([openPage.id]) && st.seeded === true, `defaults don't overwrite synced pins / seeded flag (${JSON.stringify(st?.pinned)})`);
  }

  // ── Devices & handoff ─────────────────────────────────────────────────────
  console.log('  -- devices & handoff');
  const loginAs = (name: string, platform: string) =>
    api<AuthRes>('POST', '/auth/login', { login: `alice_${suffix}`, password: 'correct horse battery', device: { name, platform, appVersion: '0.1.0' } });
  const pc = (await loginAs('Desk PC', 'windows')).body;
  const laptop = (await loginAs('Laptop', 'macos')).body;
  const wsPc = new WsClient(pc.accessToken);
  const wsLap = new WsClient(laptop.accessToken);
  await Promise.all([wsPc.open(), wsLap.open()]);
  wsPc.send({ t: 'hello', cursor: 0, clientId: 'pc' });
  wsLap.send({ t: 'hello', cursor: 0, clientId: 'laptop' });
  await new Promise((r) => setTimeout(r, 300));
  const t0 = Date.now();
  wsPc.send({ t: 'push', mutations: [mut({ type: 'page', id: openPage.id, spaceId: openSp.id, patch: { title: 'Typed on the PC' }, clientId: 'pc' })] });
  const handoff = await wsLap.wait((m) => m.t === 'changes' && m.changes.some((c) => (c.record as any).title === 'Typed on the PC'), 1000);
  ok(handoff !== null, `laptop receives PC edit over WS within 1 s (${Date.now() - t0} ms)`);
  wsPc.send({ t: 'activity', activity: { route: { name: 'page', id: openPage.id }, pageTitle: 'Typed on the PC', pageIcon: null, workspaceId: wsId, scrollRatio: 0.4, selection: { from: 3, to: 3 }, viewId: null, editing: true, focused: true } });
  const act = await wsLap.wait((m) => m.t === 'devices' && m.activities.some((a) => a.deviceName === 'Desk PC' && a.scrollRatio === 0.4));
  ok(act !== null, 'laptop receives PC activity (handoff)');
  ok((await wsB.wait((m) => m.t === 'devices' && m.activities.length > 0, 300)) === null, 'activity never reaches other users');
  const devs = await api('GET', '/me/devices', undefined, pc.accessToken);
  const lapDev = devs.body.find((d: any) => d.name === 'Laptop');
  ok(lapDev?.online && devs.body.find((d: any) => d.name === 'Desk PC')?.current, 'device list with online/current');
  ok((await api('GET', '/me/activity', undefined, laptop.accessToken)).body.some((a: any) => a.deviceName === 'Desk PC'), 'GET /me/activity');

  // A brand-new client (fresh login, cursor 0) gets everything, including asset bytes.
  const fresh = (await loginAs('New tablet', 'web')).body;
  let since = 0;
  const all: any[] = [];
  for (;;) {
    const pg = await api('GET', `/sync/pull?since=${since}&limit=2`, undefined, fresh.accessToken);
    all.push(...pg.body.changes);
    since = pg.body.cursor;
    if (!pg.body.more) break;
  }
  const latest = new Map(all.map((c) => [c.record.id, c.record]));
  ok(latest.get(openPage.id)?.title === 'Typed on the PC' && latest.has(page.id) && latest.has(assetId) && latest.has(wsId), 'fresh client pulls everything (paginated)');
  const freshAsset = await fetch(`${BASE}/assets/${assetId}`, { headers: { authorization: `Bearer ${fresh.accessToken}` } });
  ok(freshAsset.status === 200 && (await freshAsset.text()) === 'hello asset ' + suffix, 'fresh client downloads asset bytes');

  // Revoke the laptop: its socket closes with 4401 and its refresh token dies.
  ok((await api('DELETE', `/me/devices/${lapDev.id}`, undefined, pc.accessToken)).body.ok, 'revoke laptop');
  const code = await Promise.race([wsLap.closed, new Promise<number>((r) => setTimeout(() => r(-1), 2000))]);
  ok(code === 4401, `revoked device socket closed with 4401 (${code})`);
  ok((await api('POST', '/auth/refresh', { refreshToken: laptop.refreshToken })).status === 401, 'revoked device cannot refresh');
  ok((await api('GET', '/me', undefined, laptop.accessToken)).status === 401, 'revoked device access token rejected');
  wsPc.ws.close();

  // ── Cross-space page moves (POST /pages/move) ────────────────────────────
  console.log('  -- page moves');
  {
    const mover = (await reg('mover')).body;
    const newOnly = (await reg('newonly')).body; // member of the target space only
    const oldOnly = (await reg('oldonly')).body; // member of the source space only
    const viewer = (await reg('viewer')).body; // editor in the source, viewer in the target
    const M = mover.accessToken, N = newOnly.accessToken, O = oldOnly.accessToken, V = viewer.accessToken;
    const mkSpace = async (name: string) => {
      const rec = { ...newSpace({ name, storage: 'cloud', userId: mover.user.id }), requireApproval: false };
      return (await api<SpaceRecord>('POST', '/spaces', { record: rec }, M)).body;
    };
    const spA = await mkSpace('Move source');
    const spB = await mkSpace('Move target');
    await api('POST', '/spaces/join', { inviteCode: spA.inviteCode }, O);
    await api('POST', '/spaces/join', { inviteCode: spB.inviteCode }, N);
    await api('POST', '/spaces/join', { inviteCode: spA.inviteCode }, V);
    await api('POST', '/spaces/join', { inviteCode: spB.inviteCode }, V);
    await api('PATCH', `/spaces/${spB.id}/members/${viewer.user.id}`, { role: 'viewer' }, M);
    ok((await api('GET', '/spaces', undefined, V)).body.roles[spB.id] === 'viewer', 'move setup: viewer role in target');

    // Subtree: root page › sub-page with an image, database › two rows (files prop → the image).
    const imgId = newId();
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...new TextEncoder().encode('img ' + suffix)]);
    ok((await api('PUT', `/assets/${imgId}`, png, M, { 'content-type': 'image/png', 'x-space-id': spA.id, 'x-asset-name': 'pic.png' })).status === 200, 'move setup: image uploaded to source space');
    const root = newPage({ spaceId: spA.id, userId: mover.user.id, title: 'Move root', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'root body' }] }] } });
    const sub = newPage({ spaceId: spA.id, userId: mover.user.id, parentId: root.id, title: 'Sub', content: { type: 'doc', content: [{ type: 'image', attrs: { assetId: imgId, alt: null, width: null, align: 'center' } }, { type: 'paragraph', content: [{ type: 'pageMention', attrs: { id: root.id, title: 'Move root' } }] }] } });
    const dbp = newPage({ spaceId: spA.id, userId: mover.user.id, parentId: root.id, kind: 'database', title: 'Tasks', database: { properties: [{ id: 'title', name: 'Name', type: 'title' }, { id: 'f', name: 'Files', type: 'files' }], views: [], activeViewId: '' } });
    const row1 = newPage({ spaceId: spA.id, userId: mover.user.id, parentId: dbp.id, title: 'Row 1', props: { f: [imgId] } });
    const row2 = newPage({ spaceId: spA.id, userId: mover.user.id, parentId: dbp.id, title: 'Row 2' });
    const tree = [root, sub, dbp, row1, row2];
    const pushed = await api('POST', '/sync/push', { mutations: tree.map((p) => mut({ type: 'page', id: p.id, spaceId: spA.id, patch: p })) }, M);
    ok(pushed.body.results.every((r: any) => r.ok), 'move setup: subtree pushed');

    // Y bodies: the root gets live typing, the sub-page's image lives in Y state.
    const wsM = new WsClient(M); await wsM.open();
    const yRoot = new YPeer(wsM, root.id); await yRoot.sub();
    yRoot.para(0).insert(0, 'typed live · ');
    const ySub = new YPeer(wsM, sub.id); await ySub.sub();
    await sleep(300);
    ok(yRoot.acks.size > 0 && ySub.synced, 'move setup: Y state on the server');

    // Old-space-only member: online socket subscribed to the root, plus a pull cursor for an "offline device".
    const wsO = new WsClient(O); await wsO.open();
    const yO = new YPeer(wsO, root.id); await yO.sub();
    let curO = 0;
    for (;;) { const pg = await api('GET', `/sync/pull?since=${curO}&limit=1000`, undefined, O); curO = pg.body.cursor; if (!pg.body.more) break; }
    const wsN = new WsClient(N); await wsN.open();

    const req = { rootId: root.id, toSpaceId: spB.id, parentId: null, sortKey: 'V' };
    ok((await api('POST', '/pages/move', req, V)).status === 403, 'viewer in the target space cannot move into it');
    ok((await api('POST', '/pages/move', req, N)).status === 404, 'non-member of the source cannot move');
    const mv = await api('POST', '/pages/move', req, M);
    ok(mv.status === 200 && mv.body.mode === 'move' && mv.body.count === 5, `cloud→cloud move ok (${mv.status}, count ${mv.body?.count})`);
    const movedIds = new Set((mv.body.records ?? []).filter((r: any) => r.type === 'page').map((r: any) => r.id));
    ok(tree.every((p) => movedIds.has(p.id)), 'ids kept for root, sub-page, database and rows');
    const newImg: string = mv.body.assetMap?.[imgId];
    ok(newImg && newImg !== imgId, 'image asset copied into the target space');

    // New-space member sees everything, image readable, references rewritten.
    const pullN = await api('GET', `/sync/pull?since=0&spaceId=${spB.id}&limit=1000`, undefined, N);
    const byId = new Map<string, any>(pullN.body.changes.map((c: any) => [c.record.id, c.record]));
    ok(tree.every((p) => byId.get(p.id)?.spaceId === spB.id), 'new-space member pulls the whole subtree');
    ok(byId.get(root.id)?.parentId === null && byId.get(row1.id)?.parentId === dbp.id, 'tree shape preserved');
    const subJson = JSON.stringify(byId.get(sub.id)?.content);
    ok(subJson.includes(newImg) && !subJson.includes(imgId), 'body image reference rewritten');
    ok(byId.get(row1.id)?.props?.f?.[0] === newImg, 'row files prop rewritten');
    ok(subJson.includes(root.id), 'page mention kept (same ids)');
    const imgN = await fetch(`${BASE}/assets/${newImg}`, { headers: { authorization: `Bearer ${N}` } });
    ok(imgN.status === 200 && new Uint8Array(await imgN.arrayBuffer()).length === png.length, 'new-space member reads the image');
    ok((await fetch(`${BASE}/assets/${imgId}`, { headers: { authorization: `Bearer ${N}` } })).status === 404, 'old asset still gated by the old space');
    ok((await wsN.wait((m) => m.t === 'changes' && m.changes.some((c) => c.record.id === root.id))) !== null, 'new-space member WS receives the moved records');
    const yN = new YPeer(wsN, root.id); await yN.sub();
    ok(yN.role === 'editor' && yN.text().includes('typed live · root body'), 'new-space member gets the Y body (history kept)');
    const yNs = new YPeer(wsN, sub.id); await yNs.sub();
    ok(JSON.stringify(docToPm(yNs.doc)).includes(newImg), 'Y state image reference rewritten');

    // Old-space-only member: removal over WS, can't read anymore, Y subscription dropped.
    const rm = await wsO.wait((m) => m.t === 'removed');
    ok(rm?.t === 'removed' && tree.every((p) => rm.ids.includes(p.id)), 'old-space member WS gets { t:removed }');
    ok(yO.errors.some((e) => e.error === 'forbidden'), 'old-space member Y subscription revoked');
    ok((await api('POST', '/sync/lookup', { ids: [root.id] }, O)).body.records.length === 0, 'old-space member cannot read the moved page');
    yO.errors = [];
    await yO.sub();
    ok(yO.errors.some((e) => e.error === 'forbidden'), 'old-space member Y re-subscribe forbidden');
    // An offline device of that member pulls the removal markers afterwards.
    const pullO = await api('GET', `/sync/pull?since=${curO}&limit=1000`, undefined, O);
    ok(tree.every((p) => pullO.body.removed?.includes(p.id)) && !pullO.body.changes.some((c: any) => movedIds.has(c.record.id)), 'offline client pulls the removals');
    const pullM = await api('GET', `/sync/pull?since=${curO}&limit=1000`, undefined, M);
    ok(!pullM.body.removed?.length, 'no removal markers for a member of both spaces');
    ok((await api('GET', `/sync/pull?since=0&spaceId=${spA.id}&limit=1000`, undefined, O)).body.changes.every((c: any) => !movedIds.has(c.record.id)), 'source space no longer lists the pages');

    // A patch still addressed to the old space (queued offline) lands on the moved record.
    const late = await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: row2.id, spaceId: spA.id, patch: { title: 'Edited offline' } })] }, M);
    ok(late.body.results[0].ok, 'stale-space patch accepted for the moved record');
    const look = await api('POST', '/sync/lookup', { ids: [row2.id] }, M);
    ok(look.body.records[0]?.title === 'Edited offline' && look.body.records[0]?.spaceId === spB.id, 'lookup returns the current copy');
    ok((await api('POST', '/sync/push', { mutations: [mut({ type: 'page', id: row2.id, spaceId: spA.id, patch: { title: 'x' } })] }, O)).body.results[0].error === 'forbidden', 'old-space-only member cannot patch it via the old space');
    // Moving back restores the old-space readers.
    const back = await api('POST', '/pages/move', { rootId: root.id, toSpaceId: spA.id, parentId: null, sortKey: 'W' }, M);
    ok(back.status === 200 && (await wsO.wait((m) => m.t === 'changes' && m.changes.some((c) => c.record.id === root.id))) !== null, 'move back: old-space member receives the pages again');
    wsM.ws.close(); wsO.ws.close(); wsN.ws.close();
  }

  // Leave / delete.
  ok((await api('DELETE', `/spaces/${space.id}`, undefined, B)).status === 403, 'non-owner cannot delete space');
  ok((await api('DELETE', `/spaces/${space.id}`, undefined, A)).body.ok, 'owner deletes space');
  ok((await wsB.wait((m) => m.t === 'membership' && m.event === 'removed')) !== null, 'member notified of deletion');

  wsA.ws.close();
  wsB.ws.close();
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  await server.stop();
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
