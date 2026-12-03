// Page moves between spaces, duplicate, removals and stuck-outbox repair (lib/move.ts) against an in-memory
// host with the local store contract (CONTRACT.md §Local store: mutate → outbox for cloud records, applyRemote
// verbatim + rebase, never the outbox) and a fake server for POST /pages/move and /sync/lookup.
// Run:  npx tsx --tsconfig desktop/tsconfig.json desktop/test/move.test.ts
import type { AnyRecord, AssetRecord, ID, MovePagesReq, OutboxEntry, PageRecord, Role, SettingsRecord, SpaceRecord } from '@monolith/shared';
import { defaultSettings, newId, newPage, newSpace } from '@monolith/shared';
import { applyRemovals, duplicateTree, MoveError, movePageTree, PENDING_MOVES, repairStuckRecords, replayPendingMoves, type MoveHost, type PendingMove } from '../src/lib/move.ts';

let passed = 0, failed = 0;
function ok(name: string, cond: unknown, info?: unknown) {
  if (cond) { passed++; return; }
  failed++;
  console.log(`✗ ${name}`, info !== undefined ? JSON.stringify(info) : '');
}

const U = 'u1';
type ServerMode = 'ok' | 'offline' | 'forbidden';

function makeApp() {
  const records = new Map<ID, AnyRecord>();
  const outbox: OutboxEntry[] = [];
  const kv = new Map<string, unknown>();
  const bytes = new Map<ID, Uint8Array>();
  const serverBytes = new Map<ID, Uint8Array>();
  const ybodies = new Map<ID, unknown>();
  const roles: Record<string, Role> = {};
  const server = new Map<ID, AnyRecord>(); // server copies for lookup
  const state = { mode: 'ok' as ServerMode, moves: [] as MovePagesReq[] };
  let serverSeq = 1000;
  const isCloud = (spaceId: string) => (records.get(spaceId) as SpaceRecord | undefined)?.storage === 'cloud';
  const settingsId = `settings:${U}`;
  const mutate = (items: { type: AnyRecord['type']; id: ID; spaceId: string; patch: object }[]) => {
    const ts = Date.now();
    for (const i of items) {
      const prev = records.get(i.id);
      const next = { ...(prev ?? {}), ...i.patch, id: i.id, type: i.type, spaceId: i.spaceId, updatedAt: ts } as AnyRecord;
      if (!prev) { next.createdAt ??= ts; next.seq ??= 0; next.deleted ??= false; }
      records.set(i.id, next);
      if (isCloud(i.spaceId) || (i.spaceId.startsWith('user:'))) outbox.push({ mid: newId(), type: i.type, id: i.id, spaceId: i.spaceId, patch: { ...i.patch }, ts, clientId: 'c1', attempts: 0, queuedAt: ts });
    }
  };
  const applyRemote = (recs: AnyRecord[]) => {
    for (const r of recs) {
      let rec = r;
      for (const p of outbox) if (p.id === r.id) rec = { ...rec, ...p.patch } as AnyRecord;
      records.set(rec.id, rec);
    }
  };
  const h: MoveHost = {
    userId: U,
    records: () => records,
    isCloud,
    role: (s) => roles[s] ?? null,
    async write(items) { mutate(items); },
    async applyRemote(recs) { applyRemote(recs); },
    async body(p) { return ybodies.has(p.id) ? ybodies.get(p.id) : p.content; },
    async assetBytes(a) { return bytes.get(a.id) ?? serverBytes.get(a.id) ?? null; },
    async putAsset({ spaceId, name, mime, bytes: b }) {
      const now = Date.now();
      const rec: AssetRecord = { id: newId(), type: 'asset', spaceId, createdAt: now, updatedAt: now, createdBy: U, updatedBy: U, deleted: false, seq: 0, name, mime, size: b.length, sha256: 'x' };
      bytes.set(rec.id, b);
      mutate([{ type: 'asset', id: rec.id, spaceId, patch: rec }]);
      return rec;
    },
    async copyAssetBytes(a, b) { const x = bytes.get(a); if (x) bytes.set(b, x); },
    online: () => state.mode !== 'offline',
    async flushOutbox() {
      // fake push: creates/patches land on the server (wrong-space patches are dropped), then pulled back
      for (const e of outbox.splice(0)) {
        const cur = server.get(e.id);
        if (cur && cur.spaceId !== e.spaceId) continue;
        const { spaceId: _s, ...patch } = e.patch;
        server.set(e.id, { ...(cur ?? {}), ...patch, id: e.id, type: e.type, spaceId: e.spaceId, seq: ++serverSeq } as AnyRecord);
      }
      applyRemote([...server.values()].filter((r) => records.has(r.id)));
    },
    async serverMove(req) {
      if (state.mode === 'offline') throw Object.assign(new Error('network'), { code: 'network', status: 0 });
      if (state.mode === 'forbidden') throw Object.assign(new Error('forbidden'), { code: 'forbidden', status: 403 });
      // fake server: move the subtree it holds, keep ids
      const root = server.get(req.rootId) as PageRecord | undefined;
      if (!root) throw Object.assign(new Error('not_found'), { code: 'not_found', status: 404 });
      state.moves.push(req);
      const pages = [...server.values()].filter((r): r is PageRecord => r.type === 'page');
      const ids = new Set([root.id]);
      for (let grew = true; grew;) { grew = false; for (const p of pages) if (p.parentId && ids.has(p.parentId) && !ids.has(p.id)) { ids.add(p.id); grew = true; } }
      const out = pages.filter((p) => ids.has(p.id)).map((p) => ({
        ...p, spaceId: req.toSpaceId, seq: ++serverSeq, ...(p.id === root.id ? { parentId: req.parentId, sortKey: req.sortKey } : {}),
      }) as AnyRecord);
      for (const r of out) server.set(r.id, r);
      return { mode: 'move', rootId: root.id, idMap: {}, assetMap: {}, count: out.length, records: out };
    },
    async lookup(ids) { return ids.map((id) => server.get(id)).filter((r): r is AnyRecord => !!r); },
    kv: { async get<T>(k: string) { return (kv.get(k) as T) ?? null; }, async set(k, v) { kv.set(k, v); } },
    outbox: {
      async peek(n) { return outbox.slice(0, n); },
      async ack(mids) { for (const m of mids) { const i = outbox.findIndex((e) => e.mid === m); if (i >= 0) outbox.splice(i, 1); } },
    },
    async respace(entries, spaceId) {
      await h.outbox.ack(entries.map((e) => e.mid));
      mutate(entries.map((e) => { const { spaceId: _s, ...patch } = e.patch; return { type: e.type, id: e.id, spaceId, patch }; }));
    },
    settings: () => records.get(settingsId) as SettingsRecord | undefined,
    progress: () => () => {},
  };
  const space = (name: string, storage: 'local' | 'cloud') => { const s = newSpace({ name, storage, userId: U }); records.set(s.id, s); return s; };
  const st = defaultSettings(U);
  records.set(st.id, st);
  return { h, records, outbox, kv, bytes, serverBytes, ybodies, roles, server, state, space, page: (id: ID) => records.get(id) as PageRecord };
}

const doc = (...content: unknown[]) => ({ type: 'doc', content });
const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const mention = (id: ID) => ({ type: 'paragraph', content: [{ type: 'pageMention', attrs: { id, title: 'x' } }] });
const image = (assetId: ID) => ({ type: 'image', attrs: { assetId, alt: null, width: null, align: 'center' } });

/** root › child (image + mention of root) › database › 2 rows (relation to row 1, files → image). */
function seedTree(app: ReturnType<typeof makeApp>, spaceId: string, opts: { synced?: boolean } = {}) {
  const now = Date.now();
  const asset: AssetRecord = { id: newId(), type: 'asset', spaceId, createdAt: now, updatedAt: now, createdBy: U, updatedBy: U, deleted: false, seq: opts.synced ? 5 : 0, name: 'pic.png', mime: 'image/png', size: 3, sha256: 'abc', width: 40, height: 30 };
  app.records.set(asset.id, asset);
  const seq = opts.synced ? 7 : 0;
  const root = newPage({ spaceId, userId: U, title: 'Root', content: doc(para('stale snapshot')), yjs: true, seq });
  const child = newPage({ spaceId, userId: U, parentId: root.id, title: 'Child', content: doc(image(asset.id), mention(root.id)), seq });
  const db = newPage({ spaceId, userId: U, parentId: root.id, kind: 'database', title: 'Tasks', seq, database: { properties: [{ id: 'title', name: 'Name', type: 'title' }, { id: 'rel', name: 'Rel', type: 'relation' }, { id: 'f', name: 'Files', type: 'files' }], views: [], activeViewId: '' } });
  db.database!.properties[1]!.relationDatabaseId = db.id;
  const r1 = newPage({ spaceId, userId: U, parentId: db.id, title: 'Row 1', seq });
  const r2 = newPage({ spaceId, userId: U, parentId: db.id, title: 'Row 2', props: { rel: [r1.id], f: [asset.id] }, seq });
  for (const p of [root, child, db, r1, r2]) { app.records.set(p.id, p); if (opts.synced) app.server.set(p.id, p); }
  app.ybodies.set(root.id, doc(para('live Y body')));
  return { asset, root, child, db, r1, r2, all: [root, child, db, r1, r2] };
}

// ── 1. local → cloud: copy with new ids, full records pushed, originals tombstoned locally ──────────
{
  const app = makeApp();
  const L = app.space('Local', 'local');
  const C = app.space('Cloud', 'cloud');
  app.roles[C.id] = 'editor';
  const t = seedTree(app, L.id);
  app.bytes.set(t.asset.id, new Uint8Array([1, 2, 3]));
  const st = app.h.settings()!;
  app.records.set(st.id, { ...st, pinned: [t.root.id, 'other'], recent: [{ id: t.child.id, at: 1 }] });
  const res = await movePageTree(app.h, t.root, C.id, null, 'V');
  ok('l→c mode copy', res.mode === 'copy' && res.count === 5, res);
  const nid = (id: ID) => res.idMap[id]!;
  ok('l→c new ids for all', t.all.every((p) => nid(p.id) && nid(p.id) !== p.id));
  const copies = t.all.map((p) => app.page(nid(p.id)));
  ok('l→c copies live in the cloud space', copies.every((c) => c.spaceId === C.id && !c.deleted && c.seq === 0));
  ok('l→c parents remapped', app.page(nid(t.child.id)).parentId === nid(t.root.id) && app.page(nid(t.r1.id)).parentId === nid(t.db.id) && app.page(nid(t.root.id)).parentId === null);
  ok('l→c root placement', app.page(nid(t.root.id)).sortKey === 'V');
  ok('l→c body from Y state, yjs dropped', JSON.stringify(app.page(nid(t.root.id)).content).includes('live Y body') && app.page(nid(t.root.id)).yjs === undefined);
  const childJson = JSON.stringify(app.page(nid(t.child.id)).content);
  ok('l→c in-set mention remapped', childJson.includes(nid(t.root.id)) && !childJson.includes(t.root.id));
  const newAsset = res.assetMap[t.asset.id]!;
  ok('l→c asset copied into the cloud space with bytes', newAsset && (app.records.get(newAsset) as AssetRecord).spaceId === C.id && app.bytes.get(newAsset)?.length === 3);
  ok('l→c asset dimensions kept', (app.records.get(newAsset) as AssetRecord).width === 40);
  ok('l→c body asset ref remapped', childJson.includes(newAsset) && !childJson.includes(t.asset.id));
  ok('l→c relation + files props remapped', JSON.stringify(app.page(nid(t.r2.id)).props) === JSON.stringify({ rel: [nid(t.r1.id)], f: [newAsset] }));
  ok('l→c relation target in schema remapped', app.page(nid(t.db.id)).database!.properties[1]!.relationDatabaseId === nid(t.db.id));
  const creates = app.outbox.filter((e) => e.type === 'page');
  ok('l→c outbox has a full create per copy', creates.length === 5 && creates.every((e) => e.spaceId === C.id && 'createdAt' in e.patch && 'kind' in e.patch && 'title' in e.patch && 'parentId' in e.patch));
  ok('l→c outbox carries the asset record', app.outbox.some((e) => e.type === 'asset' && e.id === newAsset));
  ok('l→c no outbox entry for local originals', !app.outbox.some((e) => t.all.some((p) => p.id === e.id)));
  ok('l→c originals tombstoned', t.all.every((p) => app.page(p.id).deleted));
  const st2 = app.h.settings()!;
  ok('l→c pins/recent remapped', st2.pinned[0] === nid(t.root.id) && st2.pinned[1] === 'other' && st2.recent[0]!.id === nid(t.child.id));
}

// ── 2. cloud → local: copy, cloud originals deleted through a tombstone push ─────────────────────
{
  const app = makeApp();
  const C = app.space('Cloud', 'cloud');
  const L = app.space('Local', 'local');
  app.roles[C.id] = 'editor';
  const t = seedTree(app, C.id, { synced: true });
  app.serverBytes.set(t.asset.id, new Uint8Array([9, 9])); // not downloaded yet: fetched from the server
  const res = await movePageTree(app.h, t.root, L.id, null, 'a');
  const nid = (id: ID) => res.idMap[id]!;
  ok('c→l mode copy', res.mode === 'copy' && res.count === 5);
  ok('c→l copies local, nothing queued for them', t.all.every((p) => app.page(nid(p.id)).spaceId === L.id) && !app.outbox.some((e) => Object.values(res.idMap).includes(e.id)));
  const tombs = app.outbox.filter((e) => e.type === 'page');
  ok('c→l tombstone push for each cloud original', tombs.length === 5 && tombs.every((e) => e.spaceId === C.id && e.patch.deleted === true && t.all.some((p) => p.id === e.id)));
  const na = res.assetMap[t.asset.id]!;
  ok('c→l asset copied locally (bytes from server)', (app.records.get(na) as AssetRecord).spaceId === L.id && app.bytes.get(na)?.length === 2 && !app.outbox.some((e) => e.id === na));
  ok('c→l mention remapped', JSON.stringify(app.page(nid(t.child.id)).content).includes(nid(t.root.id)));
  ok('c→l no repair suspects left (copies have seq 0)', [...app.records.values()].every((r) => r.type !== 'page' || r.spaceId !== L.id || r.seq === 0));
}

// ── 3. local → local: plain patch, ids kept ──────────────────────────────────────────────────────
{
  const app = makeApp();
  const A = app.space('A', 'local');
  const B = app.space('B', 'local');
  const t = seedTree(app, A.id);
  const res = await movePageTree(app.h, t.root, B.id, null, 'k');
  ok('l→l keeps ids', res.mode === 'local' && t.all.every((p) => app.page(p.id).spaceId === B.id && !app.page(p.id).deleted));
  ok('l→l root placed, tree intact', app.page(t.root.id).sortKey === 'k' && app.page(t.r1.id).parentId === t.db.id);
  ok('l→l nothing queued', app.outbox.length === 0);
}

// ── 4. cloud → cloud: true move online, queued offline (optimistic), replay, revert ─────────────
{
  const app = makeApp();
  const A = app.space('A', 'cloud');
  const B = app.space('B', 'cloud');
  app.roles[A.id] = 'editor'; app.roles[B.id] = 'editor';
  const t = seedTree(app, A.id, { synced: true });
  const res = await movePageTree(app.h, t.root, B.id, null, 'm');
  ok('c→c online: server move, ids kept', res.mode === 'move' && !res.queued && app.state.moves.length === 1 && t.all.every((p) => app.page(p.id).spaceId === B.id));
  ok('c→c online: no outbox writes', app.outbox.length === 0);

  // offline: queued + optimistic
  app.state.mode = 'offline';
  const back = await movePageTree(app.h, app.page(t.root.id), A.id, null, 'n');
  ok('c→c offline: queued', back.queued === true && ((await app.h.kv.get<PendingMove[]>(PENDING_MOVES)) ?? []).length === 1);
  ok('c→c offline: optimistic local move, outbox untouched', t.all.every((p) => app.page(p.id).spaceId === A.id) && app.outbox.length === 0);
  app.state.mode = 'ok';
  const r1 = await replayPendingMoves(app.h);
  ok('c→c replay on reconnect', r1.replayed === 1 && r1.reverted.length === 0 && ((await app.h.kv.get<PendingMove[]>(PENDING_MOVES)) ?? []).length === 0 && app.state.moves.at(-1)?.toSpaceId === A.id);

  // offline again, then the server refuses: revert locally, edits re-addressed to the old space
  app.state.mode = 'offline';
  await movePageTree(app.h, app.page(t.root.id), B.id, null, 'o');
  await app.h.write([{ type: 'page', id: t.child.id, spaceId: B.id, patch: { title: 'Edited while offline' } }]);
  app.state.mode = 'forbidden';
  const r2 = await replayPendingMoves(app.h);
  ok('c→c refused replay reverted', r2.reverted.length === 1 && r2.reverted[0]!.error instanceof MoveError && r2.reverted[0]!.error.code === 'forbidden');
  ok('c→c revert restores placement', t.all.every((p) => app.page(p.id).spaceId === A.id) && app.page(t.root.id).sortKey === 'n');
  ok('c→c revert re-addresses queued edits', app.outbox.length === 1 && app.outbox[0]!.spaceId === A.id && app.page(t.child.id).title === 'Edited while offline');
}

// ── 5. viewer target refused up front ────────────────────────────────────────────────────────────
{
  const app = makeApp();
  const A = app.space('A', 'cloud');
  const B = app.space('Read only', 'cloud');
  app.roles[A.id] = 'editor'; app.roles[B.id] = 'viewer';
  const t = seedTree(app, A.id, { synced: true });
  let err: unknown = null;
  try { await movePageTree(app.h, t.root, B.id, null, 'x'); } catch (e) { err = e; }
  ok('viewer target refused', err instanceof MoveError && err.code === 'forbidden' && /only view/.test(err.message));
  ok('viewer target: nothing written', app.state.moves.length === 0 && app.outbox.length === 0 && t.all.every((p) => app.page(p.id).spaceId === A.id));
  const L = app.space('Local', 'local');
  app.roles[A.id] = 'viewer';
  err = null;
  try { await movePageTree(app.h, t.root, L.id, null, 'x'); } catch (e) { err = e; }
  ok('viewer source refused (cannot delete originals)', err instanceof MoveError && err.code === 'forbidden');
}

// ── 6. duplicate, then move it in every combination ──────────────────────────────────────────────
{
  const combos: ['local' | 'cloud', 'local' | 'cloud'][] = [['cloud', 'cloud'], ['cloud', 'local'], ['local', 'cloud'], ['local', 'local']];
  for (const [fromK, toK] of combos) {
    const app = makeApp();
    const A = app.space('A', fromK);
    const B = app.space('B', toK);
    app.roles[A.id] = 'editor'; app.roles[B.id] = 'editor';
    const t = seedTree(app, A.id, { synced: fromK === 'cloud' });
    app.bytes.set(t.asset.id, new Uint8Array([4, 5, 6]));
    const before = app.outbox.length;
    const { root, idMap } = await duplicateTree(app.h, t.root, { sortKey: t.root.sortKey + 'V' });
    const tag = `${fromK}→${toK}`;
    const dupes = t.all.map((p) => app.page(idMap.get(p.id)!));
    ok(`dup ${tag}: full subtree copied with fresh ids`, dupes.every((d) => d && d.spaceId === A.id && !t.all.some((p) => p.id === d.id)) && root.title === 'Root (copy)');
    ok(`dup ${tag}: rows under the copied database`, app.page(idMap.get(t.r1.id)!).parentId === idMap.get(t.db.id));
    ok(`dup ${tag}: body from Y, no Y aliasing (yjs dropped, own id)`, JSON.stringify(root.content).includes('live Y body') && root.yjs === undefined && !app.ybodies.has(root.id));
    ok(`dup ${tag}: assets shared in the same space`, JSON.stringify(app.page(idMap.get(t.child.id)!).content).includes(t.asset.id));
    if (fromK === 'cloud') ok(`dup ${tag}: complete creates queued`, app.outbox.slice(before).filter((e) => e.type === 'page').every((e) => 'createdAt' in e.patch && 'kind' in e.patch && e.spaceId === A.id));
    // original untouched
    ok(`dup ${tag}: original untouched`, t.all.every((p) => app.page(p.id).spaceId === A.id && !app.page(p.id).deleted));
    const res = await movePageTree(app.h, app.page(root.id), B.id, null, 'z');
    const finalRoot = app.page(res.idMap[root.id] ?? root.id);
    const finalChild = app.page(res.idMap[idMap.get(t.child.id)!] ?? idMap.get(t.child.id)!);
    ok(`dup→move ${tag}: copy arrives complete`, finalRoot.spaceId === B.id && !finalRoot.deleted && finalRoot.title === 'Root (copy)' && finalChild.parentId === finalRoot.id && finalChild.spaceId === B.id);
    ok(`dup→move ${tag}: original still in place`, t.all.every((p) => app.page(p.id).spaceId === A.id && !app.page(p.id).deleted));
    const childJson = JSON.stringify(finalChild.content);
    ok(`dup→move ${tag}: mention points at the moved copy`, childJson.includes(finalRoot.id));
    if (fromK !== toK) {
      const na = res.assetMap[t.asset.id];
      ok(`dup→move ${tag}: image re-homed in the target space`, na && childJson.includes(na) && (app.records.get(na) as AssetRecord).spaceId === B.id);
    }
    if (toK === 'cloud' && fromK === 'local') ok(`dup→move ${tag}: full records pushed`, app.outbox.filter((e) => e.type === 'page' && e.spaceId === B.id).every((e) => 'createdAt' in e.patch && 'title' in e.patch));
  }
}

// ── 7. stuck outbox / spaceId repair ─────────────────────────────────────────────────────────────
{
  const app = makeApp();
  const A = app.space('A', 'cloud');
  const B = app.space('B', 'cloud');
  const L = app.space('Local', 'local');
  // (a) old cloud→cloud move: local says B, server says A, outbox patch with protected spaceId rejected forever
  const p1 = newPage({ spaceId: B.id, userId: U, title: 'Stuck', seq: 3 });
  app.records.set(p1.id, p1);
  app.server.set(p1.id, { ...p1, spaceId: A.id, title: 'Server title', seq: 9 });
  app.outbox.push({ mid: 'm1', type: 'page', id: p1.id, spaceId: B.id, patch: { parentId: null, sortKey: 'a', spaceId: B.id }, ts: 1, clientId: 'c1', attempts: 5, queuedAt: 1 });
  // (b) old local→cloud move: only a partial patch queued, server never saw the page
  const p2 = newPage({ spaceId: A.id, userId: U, title: 'Never uploaded' });
  app.records.set(p2.id, p2);
  app.outbox.push({ mid: 'm2', type: 'page', id: p2.id, spaceId: A.id, patch: { parentId: null, sortKey: 'b', spaceId: A.id }, ts: 1, clientId: 'c1', attempts: 2, queuedAt: 2 });
  // (c) old cloud→local move: synced record parked in a local space
  const p3 = newPage({ spaceId: L.id, userId: U, title: 'Parked', seq: 4 });
  app.records.set(p3.id, p3);
  app.server.set(p3.id, { ...p3, spaceId: A.id, seq: 4 });
  // (d) a normal pending create must be left alone
  const p4 = newPage({ spaceId: A.id, userId: U, title: 'Fresh' });
  app.records.set(p4.id, p4);
  app.outbox.push({ mid: 'm4', type: 'page', id: p4.id, spaceId: A.id, patch: { ...p4 }, ts: 1, clientId: 'c1', attempts: 0, queuedAt: 3 });
  const logs: string[] = [];
  app.h.log = (m) => { logs.push(m); };
  const r = await repairStuckRecords(app.h);
  ok('repair: server copy wins for a conflicting spaceId', app.page(p1.id).spaceId === A.id && app.page(p1.id).title === 'Server title');
  ok('repair: rejected spaceId patch dropped', !app.outbox.some((e) => e.mid === 'm1'));
  ok('repair: partial create replaced by a full one', !app.outbox.some((e) => e.mid === 'm2') && app.outbox.some((e) => e.id === p2.id && 'createdAt' in e.patch && 'kind' in e.patch && e.spaceId === A.id));
  ok('repair: parked synced record returns to its cloud space', app.page(p3.id).spaceId === A.id);
  ok('repair: normal create untouched', app.outbox.some((e) => e.mid === 'm4'));
  ok('repair: counts + logged', r.reverted === 2 && r.dropped === 2 && r.requeued === 1 && logs.some((l) => l.includes('repaired')), r);
  const again = await repairStuckRecords(app.h);
  ok('repair: idempotent', again.reverted === 0 && again.dropped === 0 && again.requeued === 0, again);
}

// ── 8. removals: local tombstones, never the outbox ──────────────────────────────────────────────
{
  const app = makeApp();
  const A = app.space('A', 'cloud');
  const t = seedTree(app, A.id, { synced: true });
  app.outbox.push({ mid: 'pending', type: 'page', id: t.child.id, spaceId: A.id, patch: { title: 'unsent' }, ts: 1, clientId: 'c1', attempts: 0, queuedAt: 1 });
  const n = app.outbox.length;
  const gone = await applyRemovals(app.h, t.all.map((p) => p.id));
  ok('removals tombstone locally', gone.length === 5 && t.all.every((p) => app.page(p.id).deleted && app.page(p.id).spaceId === 'revoked'));
  ok('removals drop pending patches, add nothing', app.outbox.length === n - 1 && !app.outbox.some((e) => e.mid === 'pending'));
  ok('removals idempotent', (await applyRemovals(app.h, [t.root.id])).length === 0);
}

// ── 9. cloud → cloud with pages the server hasn't seen yet ───────────────────────────────────────
{
  // (a) duplicated offline, moved offline: root never pushed → its queued writes are re-addressed, no server op
  const app = makeApp();
  const A = app.space('A', 'cloud');
  const B = app.space('B', 'cloud');
  const t = seedTree(app, A.id, { synced: true });
  app.state.mode = 'offline';
  const { root, idMap } = await duplicateTree(app.h, t.root, { sortKey: 'V' });
  await app.h.write([{ type: 'page', id: idMap.get(t.child.id)!, spaceId: A.id, patch: { title: 'Child edited' } }]);
  const res = await movePageTree(app.h, app.page(root.id), B.id, null, 'q');
  ok('unsent root: moved locally without a server op', res.mode === 'move' && !res.queued && app.state.moves.length === 0 && ((await app.h.kv.get<PendingMove[]>(PENDING_MOVES)) ?? []).length === 0);
  const dupIds = new Set([...idMap.values()]);
  const q = app.outbox.filter((e) => dupIds.has(e.id));
  ok('unsent root: every queued write now targets the new space, in order', q.length === 7 && q.every((e) => e.spaceId === B.id && !('spaceId' in e.patch)) && q.findIndex((e) => e.patch.title === 'Child edited') > q.findIndex((e) => e.id === idMap.get(t.child.id) && 'createdAt' in e.patch));
  ok('unsent root: local copies in the new space', [...dupIds].every((id) => app.page(id).spaceId === B.id) && app.page(idMap.get(t.child.id)!).title === 'Child edited');
  app.state.mode = 'ok';
  await app.h.flushOutbox!();
  ok('unsent root: created on the server in the new space', [...dupIds].every((id) => app.server.get(id)?.spaceId === B.id) && (app.server.get(root.id) as PageRecord).sortKey === 'q');
}
{
  // (b) synced root, brand-new sub-page created while offline, moved offline: replay then the create lands in B
  const app = makeApp();
  const A = app.space('A', 'cloud');
  const B = app.space('B', 'cloud');
  const t = seedTree(app, A.id, { synced: true });
  app.state.mode = 'offline';
  const fresh = newPage({ spaceId: A.id, userId: U, parentId: t.root.id, title: 'Fresh sub-page' });
  await app.h.write([{ type: 'page', id: fresh.id, spaceId: A.id, patch: fresh }]);
  const res = await movePageTree(app.h, app.page(t.root.id), B.id, null, 'r');
  ok('mixed: queued with the fresh create re-addressed', res.queued === true && app.outbox.every((e) => e.spaceId === B.id) && app.page(fresh.id).spaceId === B.id);
  app.state.mode = 'ok';
  const rp = await replayPendingMoves(app.h); // the sync cycle replays before flushing the outbox
  await app.h.flushOutbox!();
  ok('mixed: replay moved the synced pages, the create landed in B', rp.replayed === 1 && t.all.every((p) => app.server.get(p.id)?.spaceId === B.id) && app.server.get(fresh.id)?.spaceId === B.id && (app.server.get(fresh.id) as PageRecord).parentId === t.root.id);
}

console.log(failed ? `\n${failed} failed, ${passed} passed` : `move tests: ${passed} passed`);
if (failed) process.exit(1);
