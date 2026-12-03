// Binds the move engine (move.ts) to the app: store, bridge, sync engine, server API, toasts.
import type { AnyRecord, AssetRecord, MovePagesReq, MovePagesRes, OutboxEntry, PageRecord, SpaceRecord } from '@monolith/shared';
import { docToPm, fromB64, newId, Y, Y_FIELD } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { apiJson, authedFetch } from '@/lib/api';
import { flushAllDocs } from '@/lib/collab';
import { applyServerRecords, flushOutboxNow, useSyncStore } from '@/lib/sync';
import { getState, mutateMany, selectSettings } from '@/store';
import type { MoveHost } from './move';

const cloudSession = () => getState().session?.mode === 'cloud';

function isCloud(spaceId: string): boolean {
  if (!cloudSession()) return false;
  if (spaceId.startsWith('user:')) return true;
  const sp = getState().records.get(spaceId) as SpaceRecord | undefined;
  return !!sp && sp.type === 'space' && sp.storage === 'cloud';
}

/** Latest body: the stored Y state (what the editor shows) when there is one, else `content`. */
async function body(page: PageRecord): Promise<unknown> {
  const st = await bridge.docs.load(page.id).catch(() => null);
  if (!st?.updates.length) return page.content;
  const doc = new Y.Doc();
  try {
    doc.transact(() => { for (const u of st.updates) { try { Y.applyUpdate(doc, fromB64(u)); } catch { /* skip bad row */ } } });
    return doc.getXmlFragment(Y_FIELD).length ? docToPm(doc) : page.content;
  } finally { doc.destroy(); }
}

/** `flush` persists open editors' Y state first (moves/duplicates read bodies from it). */
export async function createAppMoveHost(opts: { flush?: boolean } = {}): Promise<MoveHost> {
  if (opts.flush !== false) await flushAllDocs().catch(() => {});
  const { toast, dismiss } = await import('@/ui/Toast');
  return {
    get userId() { return getState().session?.user.id ?? 'local'; },
    records: () => getState().records,
    isCloud,
    role: (spaceId) => useSyncStore.getState().roles[spaceId] ?? null,
    async write(items) { await mutateMany(items); },
    applyRemote: (records) => applyServerRecords(records),
    body,
    async assetBytes(a: AssetRecord) {
      const local = await bridge.assets.read(a.id).catch(() => null);
      if (local) return local;
      if (!cloudSession()) return null;
      try {
        const res = await authedFetch(`/assets/${a.id}`);
        return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
      } catch { return null; }
    },
    putAsset: (input) => bridge.assets.put(input),
    async copyAssetBytes(fromId, toId) {
      if (await bridge.assets.has(toId)) return;
      const bytes = await bridge.assets.read(fromId);
      if (bytes) await bridge.assets.putBytes(toId, bytes);
    },
    online: () => cloudSession() && navigator.onLine && useSyncStore.getState().state !== 'offline',
    flushOutbox: () => flushOutboxNow(),
    serverMove: (req: MovePagesReq) =>
      apiJson<MovePagesRes & { records: AnyRecord[] }>('/pages/move', { method: 'POST', body: JSON.stringify(req) }),
    lookup: cloudSession()
      ? async (ids) => (await apiJson<{ records: AnyRecord[] }>('/sync/lookup', { method: 'POST', body: JSON.stringify({ ids }) })).records
      : undefined,
    kv: { get: (k) => bridge.kv.get(k), set: (k, v) => bridge.kv.set(k, v) },
    outbox: { peek: (n) => bridge.outbox.peek(n), ack: (mids) => bridge.outbox.ack(mids) },
    async respace(entries: OutboxEntry[], spaceId) {
      if (!entries.length) return;
      await bridge.outbox.ack(entries.map((e) => e.mid));
      await bridge.db.mutate(entries.map(({ attempts: _a, queuedAt: _q, ...m }) => {
        const { spaceId: _s, ...patch } = m.patch;
        return { ...m, patch, mid: newId(), spaceId };
      }), 'local');
    },
    settings: () => selectSettings(getState()),
    progress(text) {
      const id = toast(text, { duration: 120_000 });
      return () => dismiss(id);
    },
    log: (msg, data) => console.info(`[move] ${msg}`, data ?? ''),
  };
}
