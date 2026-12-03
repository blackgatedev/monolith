// Moving and duplicating page subtrees (shell). Pure engine over a small host interface so it runs in tests
// without the store/bridge (see desktop/test/move.test.ts); the app binds it in moveHost.ts.
//
//   same space      parentId/sortKey patch (normal sync)
//   local → local   patch spaceId on the subtree (no server involved)
//   cloud → cloud   POST /pages/move: a true move that keeps ids. Offline: queued in kv (`sync.pendingMoves`),
//                   applied optimistically (applyRemote, never the outbox), replayed on reconnect, reverted with
//                   a toast if the server refuses it then.
//   local ↔ cloud   copy with new ids (full records, bodies from the Y state, asset bytes), then tombstone the
//                   originals (local ones locally; cloud ones through a normal tombstone push). Parent ids,
//                   in-set mentions/embeds/relations, asset references and pins/recent are remapped.
//   duplicate       same copy engine inside one space (assets shared, no Y state aliasing).
//   repair          stuck state from older builds: patches carrying a protected `spaceId` the server rejects
//                   forever, partial creates, and synced records parked in a local space.
import type { AnyRecord, AssetRecord, ID, MovePagesReq, MovePagesRes, OutboxEntry, PageRecord, Role, SettingsRecord } from '@monolith/shared';
import { assetRefsOf, newId, pageSubtree, remapPage, remapPinsRecent } from '@monolith/shared';

export interface MovePatch { type: AnyRecord['type']; id: ID; spaceId: string; patch: object }

export interface MoveHost {
  userId: string;
  /** Current local records (tombstones may be missing). */
  records(): Map<ID, AnyRecord>;
  /** True when the space syncs to the server (cloud space in a cloud session). */
  isCloud(spaceId: string): boolean;
  /** Effective role in a cloud space (null = unknown / local). */
  role(spaceId: string): Role | null;
  /** Local write (store mutateMany): persisted, and queued in the outbox for cloud records. */
  write(items: MovePatch[]): Promise<void>;
  /** Server state verbatim (no outbox). */
  applyRemote(records: AnyRecord[]): Promise<void>;
  /** Latest body JSON of a page (its Y state when it has one, else `content`). */
  body(page: PageRecord): Promise<unknown>;
  /** Asset bytes from disk (or the server for a cloud asset not downloaded yet). */
  assetBytes(asset: AssetRecord): Promise<Uint8Array | null>;
  putAsset(input: { spaceId: string; name: string; mime: string; bytes: Uint8Array }): Promise<AssetRecord>;
  /** Make a server-copied asset id (same bytes) readable locally right away. */
  copyAssetBytes?(fromId: ID, toId: ID): Promise<void>;
  online(): boolean;
  /** Push the outbox now (so pages created a moment ago exist on the server before it moves them). */
  flushOutbox?(): Promise<void>;
  serverMove(req: MovePagesReq): Promise<MovePagesRes & { records: AnyRecord[] }>;
  /** Current server copies of readable records (POST /sync/lookup). */
  lookup?(ids: ID[]): Promise<AnyRecord[]>;
  kv: { get<T>(key: string): Promise<T | null>; set(key: string, value: unknown): Promise<void> };
  outbox: { peek(limit: number): Promise<OutboxEntry[]>; ack(mids: ID[]): Promise<void> };
  /** Re-queue outbox entries under another spaceId (ack + mutate; `spaceId` is stripped from the patch so a
   *  later rebase can't put the record back). The local record takes that spaceId too. */
  respace(entries: OutboxEntry[], spaceId: string): Promise<void>;
  settings(): SettingsRecord | undefined;
  progress?(text: string): () => void;
  log?(msg: string, data?: unknown): void;
}

export class MoveError extends Error {
  constructor(public code: 'forbidden' | 'not_found' | 'offline' | 'invalid' | 'failed', message: string) { super(message); }
}

export interface MoveResult extends MovePagesRes { queued?: boolean }

export const PENDING_MOVES = 'sync.pendingMoves';
export interface PendingMove {
  opId: ID;
  req: MovePagesReq;
  fromSpaceId: string;
  /** Pre-move placement of every record the optimistic apply touched (for revert). */
  prev: { id: ID; spaceId: string; parentId: ID | null; sortKey: string }[];
  at: number;
}

/** Known read-only role. Unknown (roles not loaded yet, offline start) is left to the server to decide. */
const viewOnly = (r: Role | null) => r === 'viewer';
const PROGRESS_AT = 20;
const BATCH = 200;
const isNetwork = (e: unknown) => {
  const x = e as { status?: number; code?: string };
  return x?.code === 'network' || x?.status === 0 || x?.code === 'not_cloud';
};
function mapServerError(e: unknown): MoveError {
  const x = e as { status?: number; code?: string; message?: string };
  if (x?.status === 403) return new MoveError('forbidden', 'You need edit access to both spaces to move this page');
  if (x?.status === 404) return new MoveError('not_found', x.code === 'parent_not_found' ? 'The destination no longer exists' : 'This page isn’t on the server yet — try again in a moment');
  if (x?.status === 400) return new MoveError('invalid', 'That move isn’t possible');
  return new MoveError('failed', x?.message || 'Move failed');
}

function pagesIn(h: MoveHost, spaceId: string): PageRecord[] {
  const out: PageRecord[] = [];
  for (const r of h.records().values()) if (r.type === 'page' && r.spaceId === spaceId) out.push(r);
  return out;
}

/** The subtree that moves: root first, then every descendant (trashed ones too). */
export function subtreeFor(h: MoveHost, page: PageRecord): PageRecord[] {
  const tree = pageSubtree(page.id, pagesIn(h, page.spaceId));
  return tree.length ? tree : [page];
}

/** Refuse up front (before anything is written) when the user can't edit either side. */
export function checkMove(h: MoveHost, page: PageRecord, toSpaceId: string, parentId: ID | null) {
  const to = h.records().get(toSpaceId);
  if (!to || to.type !== 'space' || to.deleted) throw new MoveError('not_found', 'That space no longer exists');
  if (h.isCloud(toSpaceId) && viewOnly(h.role(toSpaceId))) throw new MoveError('forbidden', `You can only view “${to.name}”`);
  if (page.spaceId !== toSpaceId && h.isCloud(page.spaceId) && viewOnly(h.role(page.spaceId))) throw new MoveError('forbidden', 'You can’t move pages out of a space you can only view');
  if (parentId) {
    if (parentId === page.id) throw new MoveError('invalid', 'A page can’t contain itself');
    if (page.spaceId === toSpaceId && subtreeFor(h, page).some((p) => p.id === parentId)) throw new MoveError('invalid', 'A page can’t move inside its own sub-page');
  }
}

/** Move a page (and its subtree) to `toSpaceId` under `parentId` at `sortKey`. */
export async function movePageTree(h: MoveHost, page: PageRecord, toSpaceId: string, parentId: ID | null, sortKey: string): Promise<MoveResult> {
  checkMove(h, page, toSpaceId, parentId);
  const from = page.spaceId;
  const base = { rootId: page.id, idMap: {}, assetMap: {} };
  if (from === toSpaceId) {
    await h.write([{ type: 'page', id: page.id, spaceId: from, patch: { parentId, sortKey } }]);
    return { ...base, mode: 'local', count: 1 };
  }
  const srcCloud = h.isCloud(from);
  const dstCloud = h.isCloud(toSpaceId);
  const tree = subtreeFor(h, page);
  if (!srcCloud && !dstCloud) {
    // Local → local: nothing to sync; `spaceId` only matters to the server.
    for (let i = 0; i < tree.length; i += BATCH) {
      await h.write(tree.slice(i, i + BATCH).map((p) => ({ type: 'page' as const, id: p.id, spaceId: toSpaceId, patch: p.id === page.id ? { parentId, sortKey } : {} })));
    }
    return { ...base, mode: 'local', count: tree.length };
  }
  if (srcCloud && dstCloud) return trueMove(h, page, tree, { rootId: page.id, toSpaceId, parentId, sortKey });
  return copyMove(h, page, tree.filter((p) => !p.deleted || p.id === page.id), toSpaceId, parentId, sortKey);
}

// ── cloud → cloud ───────────────────────────────────────────────────────────
async function applyServerResult(h: MoveHost, res: MovePagesRes & { records: AnyRecord[] }) {
  await h.applyRemote(res.records);
  if (h.copyAssetBytes) for (const [a, b] of Object.entries(res.assetMap ?? {})) await h.copyAssetBytes(a, b).catch(() => {});
}

/** Queued outbox entries of the subtree. Creates (full records, `spaceId` in the patch) haven't reached the server. */
async function queuedFor(h: MoveHost, tree: PageRecord[]) {
  const ids = new Set(tree.map((p) => p.id));
  const all = (await h.outbox.peek(10_000)).filter((e) => ids.has(e.id));
  const created = new Set(all.filter((e) => 'spaceId' in e.patch).map((e) => e.id));
  // every queued write of a not-yet-created page moves with its create (in order), or it would land first
  return { all, created, unsent: all.filter((e) => created.has(e.id)) };
}

async function trueMove(h: MoveHost, page: PageRecord, tree: PageRecord[], req: MovePagesReq): Promise<MoveResult> {
  const done = tree.length > PROGRESS_AT ? h.progress?.(`Moving ${tree.length} pages…`) : undefined;
  const base = { mode: 'move' as const, rootId: page.id, idMap: {}, assetMap: {} };
  try {
    if (h.online() && h.flushOutbox) await h.flushOutbox().catch(() => {});
    let q = await queuedFor(h, tree);
    if (q.created.has(page.id)) {
      // The root never reached the server (e.g. duplicated a moment ago, or offline): nothing to move there.
      // Re-address its queued writes to the target space; they create it there.
      await h.respace(q.unsent, req.toSpaceId);
      await h.write([{ type: 'page', id: page.id, spaceId: req.toSpaceId, patch: { parentId: req.parentId, sortKey: req.sortKey } }]);
      return { ...base, count: tree.length };
    }
    if (h.online()) {
      try {
        const res = await h.serverMove(req);
        await applyServerResult(h, res);
        // Sub-pages created after the last push aren't on the server yet: create them in the target space.
        q = await queuedFor(h, tree);
        const stray = q.unsent.filter((e) => e.spaceId !== req.toSpaceId);
        if (stray.length) await h.respace(q.unsent, req.toSpaceId);
        return { ...base, assetMap: res.assetMap ?? {}, count: res.count };
      } catch (e) {
        if (!isNetwork(e)) throw mapServerError(e);
      }
    }
    // Offline: queue it, show it moved now, replay on reconnect (before the outbox is flushed).
    if (q.unsent.length) await h.respace(q.unsent, req.toSpaceId);
    const op: PendingMove = {
      opId: newId(), req, fromSpaceId: page.spaceId, at: Date.now(),
      prev: tree.map((p) => ({ id: p.id, spaceId: p.spaceId, parentId: p.parentId, sortKey: p.sortKey })),
    };
    const pending = (await h.kv.get<PendingMove[]>(PENDING_MOVES)) ?? [];
    await h.kv.set(PENDING_MOVES, [...pending, op]);
    await h.applyRemote(tree.map((p) => ({ ...p, spaceId: req.toSpaceId, ...(p.id === page.id ? { parentId: req.parentId, sortKey: req.sortKey } : {}) })));
    h.log?.('move queued (offline)', { rootId: page.id, pages: tree.length });
    return { mode: 'move', rootId: page.id, idMap: {}, assetMap: {}, count: tree.length, queued: true };
  } finally { done?.(); }
}

/**
 * Replay moves queued offline (call when online, before pulling). A move the server refuses now (permissions
 * changed, page deleted) is reverted locally; returns the reverted ops so the UI can say so.
 */
export async function replayPendingMoves(h: MoveHost): Promise<{ replayed: number; reverted: { op: PendingMove; error: MoveError }[] }> {
  const pending = (await h.kv.get<PendingMove[]>(PENDING_MOVES)) ?? [];
  const out = { replayed: 0, reverted: [] as { op: PendingMove; error: MoveError }[] };
  if (!pending.length) return out;
  const left: PendingMove[] = [];
  for (let i = 0; i < pending.length; i++) {
    const op = pending[i]!;
    try {
      await applyServerResult(h, await h.serverMove(op.req));
      out.replayed++;
    } catch (e) {
      if (isNetwork(e)) { left.push(...pending.slice(i)); break; }
      const error = mapServerError(e);
      await revertMove(h, op);
      out.reverted.push({ op, error });
      h.log?.('queued move reverted', { rootId: op.req.rootId, error: error.code });
    }
  }
  await h.kv.set(PENDING_MOVES, left);
  return out;
}

async function revertMove(h: MoveHost, op: PendingMove) {
  const recs = h.records();
  const back: AnyRecord[] = [];
  for (const p of op.prev) {
    const cur = recs.get(p.id);
    if (cur && cur.type === 'page' && cur.spaceId === op.req.toSpaceId) back.push({ ...cur, spaceId: p.spaceId, parentId: p.parentId, sortKey: p.sortKey });
  }
  if (back.length) await h.applyRemote(back);
  // edits made after the optimistic move were queued for the target space: send them to the old one again
  const ids = new Set(op.prev.map((p) => p.id));
  const stale = (await h.outbox.peek(10_000)).filter((e) => ids.has(e.id) && e.spaceId === op.req.toSpaceId);
  if (stale.length) await h.respace(stale, op.fromSpaceId);
}

// ── copies (local ↔ cloud, duplicate) ───────────────────────────────────────
interface CopyPlan { copies: PageRecord[]; idMap: Map<ID, ID>; assetMap: Map<ID, ID> }

/**
 * New-id copies of `tree` (root first) into `toSpaceId`: bodies from the Y state (the copy gets no Y state of its
 * own: it seeds deterministically from `content` everywhere), `yjs` dropped, references remapped, and assets of
 * the source space copied into the target space when it differs (bytes included).
 */
async function planCopy(h: MoveHost, tree: PageRecord[], toSpaceId: string, root: { parentId: ID | null; sortKey: string; title?: string }): Promise<CopyPlan> {
  const idMap = new Map(tree.map((p) => [p.id, newId()]));
  const bodies = new Map<ID, unknown>();
  for (const p of tree) bodies.set(p.id, await h.body(p));
  const assetMap = new Map<ID, ID>();
  const from = tree[0]!.spaceId;
  if (from !== toSpaceId) {
    const refs = new Set<ID>();
    for (const p of tree) for (const id of assetRefsOf(p, bodies.get(p.id))) refs.add(id);
    const recs = h.records();
    for (const id of refs) {
      const a = recs.get(id);
      if (!a || a.type !== 'asset' || a.deleted || a.spaceId !== from) continue;
      const bytes = await h.assetBytes(a);
      if (!bytes) { h.log?.('asset bytes unavailable; reference kept', { id }); continue; }
      const na = await h.putAsset({ spaceId: toSpaceId, name: a.name, mime: a.mime, bytes });
      if (a.width || a.height) await h.write([{ type: 'asset', id: na.id, spaceId: toSpaceId, patch: { width: a.width, height: a.height } }]);
      assetMap.set(a.id, na.id);
    }
  }
  const now = Date.now();
  const copies = tree.map((p) => {
    const c = remapPage(p, idMap, assetMap, bodies.get(p.id));
    delete c.yjs;
    const isRoot = p.id === tree[0]!.id;
    return {
      ...c, id: idMap.get(p.id)!, spaceId: toSpaceId, seq: 0, deleted: false, updatedAt: now, createdBy: h.userId, updatedBy: h.userId,
      parentId: isRoot ? root.parentId : c.parentId,
      sortKey: isRoot ? root.sortKey : p.sortKey,
      title: isRoot && root.title !== undefined ? root.title : p.title,
    } satisfies PageRecord;
  });
  return { copies, idMap, assetMap };
}

async function writeCopies(h: MoveHost, copies: PageRecord[]) {
  for (let i = 0; i < copies.length; i += BATCH) {
    await h.write(copies.slice(i, i + BATCH).map((c) => ({ type: 'page' as const, id: c.id, spaceId: c.spaceId, patch: c })));
  }
}

async function remapSettings(h: MoveHost, idMap: Map<ID, ID>) {
  const st = h.settings();
  if (!st) return;
  const next = remapPinsRecent(st, idMap);
  if (next) await h.write([{ type: 'settings', id: st.id, spaceId: st.spaceId, patch: next }]);
}

async function copyMove(h: MoveHost, page: PageRecord, tree: PageRecord[], toSpaceId: string, parentId: ID | null, sortKey: string): Promise<MoveResult> {
  const done = tree.length > PROGRESS_AT ? h.progress?.(`Moving ${tree.length} pages…`) : undefined;
  try {
    const plan = await planCopy(h, tree, toSpaceId, { parentId, sortKey });
    // Copies first (full records: a cloud target gets complete creates in the outbox), then the originals go.
    await writeCopies(h, plan.copies);
    for (let i = 0; i < tree.length; i += BATCH) {
      await h.write(tree.slice(i, i + BATCH).filter((p) => !p.deleted).map((p) => ({ type: 'page' as const, id: p.id, spaceId: p.spaceId, patch: { deleted: true } })));
    }
    await remapSettings(h, plan.idMap);
    return { mode: 'copy', rootId: plan.idMap.get(page.id)!, idMap: Object.fromEntries(plan.idMap), assetMap: Object.fromEntries(plan.assetMap), count: tree.length };
  } finally { done?.(); }
}

/** Deep copy next to the original (same space): sub-pages, databases with rows, bodies, remapped in-set links. */
export async function duplicateTree(h: MoveHost, page: PageRecord, opts: { title?: string; sortKey: string }): Promise<{ root: PageRecord; idMap: Map<ID, ID> }> {
  const tree = subtreeFor(h, page).filter((p) => !p.deleted && (p.id === page.id || !p.isTemplate || page.isTemplate));
  const plan = await planCopy(h, tree, page.spaceId, { parentId: page.parentId, sortKey: opts.sortKey, title: opts.title ?? `${page.title || 'Untitled'} (copy)` });
  const now = Date.now();
  for (const c of plan.copies) c.createdAt = now;
  await writeCopies(h, plan.copies);
  return { root: plan.copies[0]!, idMap: plan.idMap };
}

// ── self-healing of stuck state ─────────────────────────────────────────────
const isFullPage = (p: Record<string, unknown>) => 'createdAt' in p && 'kind' in p && 'title' in p;

/**
 * Older builds moved pages by patching `spaceId`, which the server ignores (protected field):
 *   • cloud → cloud: patches addressed to the new space are rejected forever, the record never moves
 *   • local → cloud: only a partial patch was queued (rejected, or a malformed record created)
 *   • cloud → local: a synced record (seq > 0) parked in a local space while the server copy lives on
 * Ask the server for its copy of every suspect; when it has one in another space, the server wins (drop the
 * patches aimed elsewhere, re-apply its copy); when it has none, queue one full create instead of the partials.
 */
export async function repairStuckRecords(h: MoveHost, extraIds: ID[] = []): Promise<{ reverted: number; dropped: number; requeued: number }> {
  const out = { reverted: 0, dropped: 0, requeued: 0 };
  if (!h.lookup) return out;
  const entries = await h.outbox.peek(10_000);
  const recs = h.records();
  // Records of moves queued offline differ from the server on purpose until the replay.
  const pendingIds = new Set(((await h.kv.get<PendingMove[]>(PENDING_MOVES)) ?? []).flatMap((op) => op.prev.map((p) => p.id)));
  const suspects = new Set<ID>(extraIds.filter((id) => !pendingIds.has(id)));
  for (const e of entries) if (e.type === 'page' && 'spaceId' in e.patch && !pendingIds.has(e.id)) suspects.add(e.id);
  for (const r of recs.values()) {
    if (r.type === 'page' && !pendingIds.has(r.id) && Number(r.seq) > 0 && !r.spaceId.startsWith('user:') && r.spaceId !== 'revoked' && !h.isCloud(r.spaceId)) suspects.add(r.id);
  }
  if (!suspects.size) return out;
  const ids = [...suspects];
  const server = new Map<ID, AnyRecord>();
  for (let i = 0; i < ids.length; i += 1000) for (const r of await h.lookup(ids.slice(i, i + 1000))) server.set(r.id, r);
  const drop: ID[] = [];
  const reapply: AnyRecord[] = [];
  const requeue: MovePatch[] = [];
  for (const id of ids) {
    const local = recs.get(id);
    const srv = server.get(id);
    const mine = entries.filter((e) => e.id === id);
    if (srv) {
      if (local && local.spaceId === srv.spaceId) {
        // Same space. A partial create may have produced a malformed server record: complete it.
        if (local.type === 'page' && srv.type === 'page' && (srv.kind === undefined || srv.title === undefined) && !local.deleted) {
          const { seq: _s, ...full } = local;
          requeue.push({ type: 'page', id, spaceId: local.spaceId, patch: full });
        }
        continue;
      }
      const stale = mine.filter((e) => e.spaceId !== srv.spaceId);
      drop.push(...stale.map((e) => e.mid));
      reapply.push(srv);
      out.reverted++;
      out.dropped += stale.length;
    } else if (local && local.type === 'page' && !local.deleted && h.isCloud(local.spaceId) && !mine.some((e) => isFullPage(e.patch))) {
      const partial = mine.filter((e) => 'spaceId' in e.patch);
      drop.push(...partial.map((e) => e.mid));
      out.dropped += partial.length;
      const { seq: _s, ...full } = local;
      requeue.push({ type: 'page', id, spaceId: local.spaceId, patch: full });
    }
  }
  if (drop.length) await h.outbox.ack(drop);
  if (reapply.length) await h.applyRemote(reapply);
  if (requeue.length) { await h.write(requeue); out.requeued = requeue.length; }
  if (out.reverted || out.dropped || out.requeued) h.log?.('repaired records stuck on a wrong space', out);
  return out;
}

/** Records the server moved out of reach: local tombstones only (parked in the 'revoked' pseudo space). */
export async function applyRemovals(h: MoveHost, ids: ID[]): Promise<AnyRecord[]> {
  const recs = h.records();
  const gone = ids.map((id) => recs.get(id)).filter((r): r is AnyRecord => !!r && r.spaceId !== 'revoked');
  if (!gone.length) return [];
  const set = new Set(gone.map((r) => r.id));
  const stale = (await h.outbox.peek(10_000)).filter((e) => set.has(e.id));
  if (stale.length) await h.outbox.ack(stale.map((e) => e.mid));
  const tomb = gone.map((r) => ({ ...r, spaceId: 'revoked', deleted: true }) as AnyRecord);
  await h.applyRemote(tomb);
  return tomb;
}
