// Cross-space page moves (cloud → cloud), keeping ids. See protocol.ts "Page moves between spaces".
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AnyRecord, AssetRecord, Change, ID, MovePagesReq, MovePagesRes, PageRecord } from '@monolith/shared';
import { assetRefsOf, remapPage, samePmContent, pageSubtree } from '@monolith/shared';
import { newId } from './ids.ts';
import { atLeast, readersOf, roleOf, userScopeOf, workspaceScopeOf } from './access.ts';
import { authenticate, uid } from './auth.ts';
import { afterCommit, all, currentSeq, nextSeq, run, tx } from './db.ts';
import { bad, forbidden, notFound, parse } from './http.ts';
import { sendToUsers } from './hub.ts';
import { broadcastChanges, getRecord, loadRecordRow, rowToRecord, SERVER_CLIENT, writeRow, type FieldTs } from './records.ts';
import * as ydocs from './ydocs.ts';

const MoveSchema = z.object({
  rootId: z.string().min(1).max(128),
  toSpaceId: z.string().min(1).max(128),
  parentId: z.string().min(1).max(128).nullable().default(null),
  sortKey: z.string().min(1).max(256),
});

const isCloudSpace = (id: string) => userScopeOf(id) === null && workspaceScopeOf(id) === null;
const json = (v: unknown) => JSON.stringify(v ?? null);

export interface MoveOutcome extends MovePagesRes { records: AnyRecord[]; cursor: number }

/** One transaction: permission checks, subtree move, asset copies, removal log; fan-out after commit. */
export function movePages(userId: string, req: MovePagesReq): MoveOutcome {
  const res = tx(() => {
    const root = getRecord(req.rootId);
    if (!root || root.type !== 'page' || root.deleted) throw notFound();
    const from = root.spaceId;
    const to = req.toSpaceId;
    if (from === to) throw bad('same_space');
    if (!isCloudSpace(from) || !isCloudSpace(to)) throw bad('invalid_space');
    // 404 for spaces the caller can't see at all, 403 when visible but not editable.
    const rFrom = roleOf(userId, from);
    const rTo = roleOf(userId, to);
    if (!rFrom || !rTo) throw notFound();
    if (!atLeast(rFrom, 'editor') || !atLeast(rTo, 'editor')) throw forbidden();
    if (req.parentId) {
      const parent = getRecord(req.parentId);
      if (!parent || parent.type !== 'page' || parent.deleted || parent.spaceId !== to) throw notFound('parent_not_found');
    }

    // Every page of the source space (incl. trashed) → the subtree: sub-pages, databases and their rows.
    const pages = all<{ data: string; seq: number }>(`SELECT data, seq FROM records WHERE space_id = ? AND type = 'page'`, from)
      .map((r) => rowToRecord(r) as PageRecord);
    const tree = pageSubtree(root.id, pages);

    // Asset records of the old space referenced by moved content (including Y state not yet derived).
    const ybodies = new Map<ID, unknown>();
    const refs = new Set<ID>();
    for (const p of tree) {
      const yb = ydocs.hasState(p.id) ? ydocs.currentContent(p.id) : null;
      if (yb) ybodies.set(p.id, yb);
      for (const id of assetRefsOf(p)) refs.add(id);
      if (yb) for (const id of assetRefsOf(p, yb)) refs.add(id);
    }
    const now = Date.now();
    const assetMap = new Map<ID, ID>();
    const changes: Change[] = [];
    for (const id of refs) {
      const a = getRecord(id);
      if (!a || a.type !== 'asset' || a.deleted || a.spaceId !== from) continue;
      const copy: AssetRecord = { ...a, id: newId(), spaceId: to, createdAt: now, updatedAt: now, createdBy: userId, updatedBy: userId, deleted: false, seq: 0 };
      const fts: FieldTs = {};
      for (const k of Object.keys(copy)) fts[k] = [now, SERVER_CLIENT];
      const seq = nextSeq();
      writeRow(copy as unknown as Record<string, unknown>, fts, seq, false);
      assetMap.set(a.id, copy.id);
      changes.push({ record: { ...copy, seq }, seq });
    }

    const noPages = new Map<ID, ID>();
    const stamp = (fts: FieldTs, k: string) => { fts[k] = [Math.max(now, fts[k]?.[0] ?? 0), SERVER_CLIENT]; };
    for (const p of tree) {
      const row = loadRecordRow(p.id)!;
      const fts = JSON.parse(row.field_ts) as FieldTs;
      const prev = JSON.parse(row.data) as PageRecord;
      const next = (assetMap.size ? remapPage(prev, noPages, assetMap) : { ...prev }) as PageRecord & Record<string, unknown>;
      next.spaceId = to;
      if (p.id === root.id) {
        next.parentId = req.parentId;
        next.sortKey = req.sortKey;
        next.updatedAt = Math.max(Number(prev.updatedAt) || 0, now);
        next.updatedBy = userId;
        stamp(fts, 'parentId');
        stamp(fts, 'sortKey');
      }
      for (const k of ['content', 'icon', 'banner', 'props', 'database'] as const) if (json(prev[k]) !== json(next[k])) stamp(fts, k);
      const seq = nextSeq();
      writeRow(next, fts, seq, true);
      run(`INSERT INTO moved_records (seq, id, from_space, to_space, at) VALUES (?, ?, ?, ?, ?)`, seq, p.id, from, to, now);
      changes.push({ record: { ...next, seq } as AnyRecord, seq });
    }

    // Y bodies referencing copied assets: rewrite the live doc too (persisted + streamed to subscribers).
    if (assetMap.size) {
      for (const [id, yb] of ybodies) {
        const fixed = remapPage({ content: yb } as PageRecord, noPages, assetMap).content;
        if (!samePmContent(yb, fixed)) ydocs.rewriteBody(id, (cur) => remapPage({ content: cur } as PageRecord, noPages, assetMap).content);
      }
    }

    broadcastChanges(changes);
    const ids = tree.map((p) => p.id);
    const cursor = Math.max(...changes.map((c) => c.seq));
    const keep = readersOf(to);
    const lost = [...readersOf(from)].filter((u) => !keep.has(u));
    afterCommit(() => {
      if (lost.length) sendToUsers(lost, { t: 'removed', ids, cursor });
      ydocs.revalidateSubs(ids);
    });
    return {
      mode: 'move' as const, rootId: root.id, idMap: {}, assetMap: Object.fromEntries(assetMap), count: tree.length,
      records: changes.map((c) => c.record),
    };
  });
  return { ...res, cursor: currentSeq() };
}

export async function moveRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook('preHandler', async (req) => {
      await authenticate(req);
    });
    r.post('/pages/move', { bodyLimit: 64 * 1024 }, async (req) => movePages(uid(req), parse(MoveSchema, req.body) as MovePagesReq));
  });
}
