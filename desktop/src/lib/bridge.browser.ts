// IndexedDB implementation of the shared bridge for the web app and desktop preview.
import type {
  AnyRecord, AssetRecord, BackupInfo, DbChangeEvent, DbQuery, McpStatus, MonolithBridge, Mutation, OutboxEntry, Session,
} from '@monolith/shared';
import { webFetchIcs } from './icsFetch.web';
import { createMockOneDrive } from './onedrive.mock';
import type { BrowserSnapshot, DocRow } from './webBackup';

const web = import.meta.env?.MODE === 'web';
const DB_NAME = web ? 'monolith-web' : 'monolith-mock';
function idb(name: string): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(name, 2);
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const [name, opts] of [['records', { keyPath: 'id' }], ['outbox', { keyPath: 'mid' }], ['kv'], ['assets'], ['backups'], ['ydocs']] as [string, IDBObjectStoreParameters?][]) {
        if (!d.objectStoreNames.contains(name)) d.createObjectStore(name, opts);
      }
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
const preferences = idb(DB_NAME);
let profile: { name: string; db: Promise<IDBDatabase> } | undefined;
function selectProfile(session: Session | null) {
  const name = session?.mode === 'cloud' ? JSON.stringify([session.serverUrl, session.user.id]) : session ? 'local' : '';
  if (profile?.name === name) return;
  if (profile && profile.db !== preferences) void profile.db.then((db) => db.close(), () => {});
  profile = { name, db: name ? idb(`${DB_NAME}:${name}`) : preferences };
  mem = null;
  for (const url of assetUrls.values()) URL.revokeObjectURL(url);
  assetUrls.clear();
}

async function transaction<T>(stores: string[], mode: IDBTransactionMode, run: (t: IDBTransaction) => Promise<T> | T, database = profile?.db ?? preferences): Promise<T> {
  const d = await database;
  const t = d.transaction(stores, mode);
  const done = new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onabort = () => reject(t.error ?? new Error('Browser storage transaction aborted'));
  });
  try {
    const [result] = await Promise.all([run(t), done]);
    return result;
  } catch (error) {
    try { t.abort(); } catch { /* already closed */ }
    throw error;
  }
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void, database?: Promise<IDBDatabase>): Promise<T> {
  return transaction([store], mode, (t) => {
    const req = fn(t.objectStore(store));
    return req ? request(req) : undefined as T;
  }, database);
}

// in-memory mirror for speed
let mem: Map<string, AnyRecord> | null = null;
async function all(): Promise<Map<string, AnyRecord>> {
  if (mem) return mem;
  const rows = await tx<AnyRecord[]>('records', 'readonly', (s) => s.getAll());
  mem = new Map(rows.map((r) => [r.id, r]));
  return mem;
}

let rev = 0;
const listeners = new Set<(e: DbChangeEvent) => void>();
function emit(records: AnyRecord[], source: DbChangeEvent['source']) {
  rev++;
  const e = { records, source, rev };
  listeners.forEach((l) => l(e));
}

function isCloud(rec: AnyRecord, records: Map<string, AnyRecord>, session: Session | null): boolean {
  // `user:` and `ws:` (workspace records + their assets) scopes only exist on the server: cloud whenever the session is
  if (rec.spaceId.startsWith('user:') || rec.spaceId.startsWith('ws:')) {
    return session?.mode === 'cloud';
  }
  const space = records.get(rec.spaceId);
  return !!space && space.type === 'space' && space.storage === 'cloud';
}

async function kvGet<T>(key: string): Promise<T | null> {
  const v = await tx<T | undefined>('kv', 'readonly', (s) => s.get(key), web && key === 'session' ? preferences : undefined);
  return v ?? null;
}

const assetUrls = new Map<string, string>();

/** Image/PDF type from magic bytes (assets fetched without their record). */
function sniffMime(b: Uint8Array): string {
  const h = (n: number) => b[n] ?? -1;
  if (h(0) === 0x89 && h(1) === 0x50 && h(2) === 0x4e && h(3) === 0x47) return 'image/png';
  if (h(0) === 0xff && h(1) === 0xd8) return 'image/jpeg';
  if (h(0) === 0x47 && h(1) === 0x49 && h(2) === 0x46) return 'image/gif';
  if (h(0) === 0x52 && h(1) === 0x49 && h(2) === 0x46 && h(3) === 0x46 && h(8) === 0x57 && h(9) === 0x45) return 'image/webp';
  if (h(0) === 0x25 && h(1) === 0x50 && h(2) === 0x44 && h(3) === 0x46) return 'application/pdf';
  const head = new TextDecoder().decode(b.subarray(0, 512)).trimStart().toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml';
  return 'application/octet-stream';
}

// Yjs page state: one IndexedDB value per page = its rows (same semantics as the Rust `ydocs` table).
type DocRowM = DocRow;
const docRows = async (pageId: string) => (await tx<DocRowM[] | undefined>('ydocs', 'readonly', (s) => s.get(pageId))) ?? [];
const putDocRows = (pageId: string, rows: DocRowM[]) => tx('ydocs', 'readwrite', (s) => { if (rows.length) s.put(rows, pageId); else s.delete(pageId); });
function writeDoc<T>(pageId: string, change: (rows: DocRowM[]) => [DocRowM[], T]): Promise<T> {
  return transaction(['ydocs'], 'readwrite', async (t) => {
    const store = t.objectStore('ydocs');
    const [rows, result] = change((await request<DocRowM[] | undefined>(store.get(pageId))) ?? []);
    store.put(rows, pageId);
    return result;
  });
}
const nextDocId = (rows: DocRowM[]) => rows.reduce((last, row) => Math.max(last, row.id), 0) + 1;

const snapshotStores = ['records', 'ydocs', 'assets', 'outbox'];
interface WebBackup extends BrowserSnapshot { info: BackupInfo; outbox: OutboxEntry[] }

async function snapshot(t: IDBTransaction, kind: BackupInfo['kind']): Promise<WebBackup> {
  const docs = t.objectStore('ydocs');
  const assets = t.objectStore('assets');
  const [records, pageIds, rows, assetIds, blobs, outbox] = await Promise.all([
    request<AnyRecord[]>(t.objectStore('records').getAll()),
    request(docs.getAllKeys()), request<DocRow[][]>(docs.getAll()),
    request(assets.getAllKeys()), request<Blob[]>(assets.getAll()),
    request<OutboxEntry[]>(t.objectStore('outbox').getAll()),
  ]);
  const info: BackupInfo = {
    id: crypto.randomUUID(), createdAt: Date.now(), kind,
    records: records.length, assets: blobs.length, spaceIds: [...new Set(records.map((r) => r.spaceId))],
    bytes: new Blob([JSON.stringify([records, rows])]).size + blobs.reduce((n, blob) => n + blob.size, 0),
  };
  return { info, records, docs: pageIds.map((id, i) => [String(id), rows[i]!]), assets: assetIds.map((id, i) => [String(id), blobs[i]!]), outbox };
}

function writeSnapshot(t: IDBTransaction, backup: BrowserSnapshot, outbox?: OutboxEntry[]) {
  const records = t.objectStore('records');
  const docs = t.objectStore('ydocs');
  const assets = t.objectStore('assets');
  if (outbox) {
    for (const store of snapshotStores) t.objectStore(store).clear();
    for (const entry of outbox) t.objectStore('outbox').put(entry);
  }
  for (const record of backup.records) {
    records.put(record);
    if (!outbox && record.type === 'page') docs.delete(record.id);
  }
  for (const [id, rows] of backup.docs) docs.put(rows, id);
  for (const [id, blob] of backup.assets) assets.put(blob, id);
}

function resetAfterRestore() {
  mem = null;
  for (const url of assetUrls.values()) URL.revokeObjectURL(url);
  assetUrls.clear();
  emit([], 'restore');
}
async function allDocRows(): Promise<[string, string, boolean][]> {
  const keys = await tx<IDBValidKey[]>('ydocs', 'readonly', (s) => s.getAllKeys());
  const out: [string, string, boolean, number][] = [];
  for (const k of keys) for (const r of await docRows(String(k))) out.push([String(k), r.data, r.dirty, r.id]);
  return out.sort((a, b) => a[3] - b[3]).map(([p, d, x]) => [p, d, x]);
}

export function createBrowserBridge(web: boolean): MonolithBridge {
  const browser: MonolithBridge = {
    kind: web ? 'web' : 'mock',
    // Browser fetch: only works for feeds that send CORS headers (most don't); the desktop app fetches via Rust.
    calendar: { fetchIcs: (r) => webFetchIcs(r) },
    onedrive: web ? {
      async roots() { return []; },
      async list() { return []; },
      async stat() { throw new Error('OneDrive requires the desktop app'); },
      async read() { throw new Error('OneDrive requires the desktop app'); },
      async write() { throw new Error('OneDrive requires the desktop app'); },
      async watch() { return 0; },
      onChange() { return () => {}; },
      async reveal() { throw new Error('OneDrive requires the desktop app'); },
      async open() { throw new Error('OneDrive requires the desktop app'); },
    } : createMockOneDrive(),
    db: {
      async query(q: DbQuery) {
        const m = await all();
        const ids = q.ids ? new Set(q.ids) : null;
        const out: AnyRecord[] = [];
        for (const r of m.values()) {
          if (!q.includeDeleted && r.deleted) continue;
          if (q.type && r.type !== q.type) continue;
          if (q.spaceId && r.spaceId !== q.spaceId) continue;
          if (ids && !ids.has(r.id)) continue;
          out.push(r);
        }
        return out;
      },
      async get(id) { return (await all()).get(id) ?? null; },
      async mutate(muts: Mutation[], source = 'local') {
        const database = profile?.db ?? preferences;
        const session = await kvGet<Session>('session');
        const changed = await transaction(['records', 'outbox'], 'readwrite', async (t) => {
          const store = t.objectStore('records');
          const queue = t.objectStore('outbox');
          const touched: AnyRecord[] = [];
          const scopes = new Map<string, AnyRecord>();
          for (const mu of muts) {
            const prev = await request<AnyRecord | undefined>(store.get(mu.id));
            const next = { ...(prev ?? {}), ...mu.patch, id: mu.id, type: mu.type, spaceId: mu.spaceId, updatedAt: mu.ts } as AnyRecord;
            if (!prev) { next.createdAt ??= mu.ts; next.seq ??= 0; next.deleted ??= false; }
            if (next.type === 'space') scopes.set(next.id, next);
            if (!scopes.has(next.spaceId) && !next.spaceId.startsWith('user:') && !next.spaceId.startsWith('ws:')) {
              const scope = await request<AnyRecord | undefined>(store.get(next.spaceId));
              if (scope) scopes.set(scope.id, scope);
            }
            store.put(next);
            touched.push(next);
            if (isCloud(next, scopes, session)) queue.put({ ...mu, attempts: 0, queuedAt: Date.now() } satisfies OutboxEntry);
          }
          return touched;
        }, database);
        if (database !== (profile?.db ?? preferences)) return changed;
        if (mem) for (const record of changed) mem.set(record.id, record);
        emit(changed, source);
        return changed;
      },
      async applyRemote(records) {
        const database = profile?.db ?? preferences;
        const out = await transaction(['records', 'outbox'], 'readwrite', async (t) => {
          const store = t.objectStore('records');
          const pending = await request<OutboxEntry[]>(t.objectStore('outbox').getAll());
          pending.sort((a, b) => a.queuedAt - b.queuedAt);
          return records.map((r) => {
            let record = r;
            for (const p of pending) if (p.id === r.id) record = { ...record, ...p.patch } as AnyRecord;
            store.put(record);
            return record;
          });
        }, database);
        if (database !== (profile?.db ?? preferences)) return;
        if (mem) for (const record of out) mem.set(record.id, record);
        emit(out, 'remote');
      },
      onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
      async search(text, limit = 20) {
        const q = text.toLowerCase();
        const m = await all();
        const res: { id: string; title: string; snippet: string; spaceId: string }[] = [];
        // templates (and their contents) never appear in normal search
        const inTpl = (rec: AnyRecord): boolean => {
          let cur: AnyRecord | undefined = rec;
          for (let i = 0; cur && cur.type === 'page' && i < 64; i++) { if (cur.isTemplate) return true; cur = cur.parentId ? m.get(cur.parentId) : undefined; }
          return false;
        };
        for (const r of m.values()) {
          if (r.type !== 'page' || r.deleted || inTpl(r)) continue;
          const body = JSON.stringify(r.content ?? '').replace(/"(type|attrs|marks)":"?[^,}]*"?/g, '').toLowerCase();
          const ti = r.title.toLowerCase().indexOf(q);
          const bi = body.indexOf(q);
          if (ti >= 0 || bi >= 0) res.push({ id: r.id, title: r.title, spaceId: r.spaceId, snippet: bi >= 0 ? body.slice(Math.max(0, bi - 30), bi + 60) : '' });
          if (res.length >= limit) break;
        }
        return res;
      },
    },
    // OWNER of mock search impl: search agent (replace this stub with a real in-memory index).
    // Real in-memory index (packages/shared/src/search.ts MemorySearchIndex): titles, per-block body
    // text, row props rendered with option/people names, space/workspace names, asset names.
    // Built lazily on first query, then kept fresh incrementally from db change events.
    search: (() => {
      type Ix = import('@monolith/shared').MemorySearchIndex;
      let ix: Ix | null = null;
      let building: Promise<Ix> | null = null;
      let full = false;
      const dirty = new Set<string>();
      let people: Record<string, string> = {};
      const loadPeople = async () => {
        const s = await kvGet<Session>('session');
        people = { ...((await kvGet<Record<string, string>>('mock.people')) ?? {}), ...(s ? { [s.user.id]: s.user.name } : {}) };
      };
      const build = async (): Promise<Ix> => {
        const { MemorySearchIndex } = await import('@monolith/shared');
        await loadPeople();
        const next = new MemorySearchIndex({ userName: (id) => people[id] });
        next.rebuild((await all()).values());
        dirty.clear(); full = false;
        listeners.add((e) => {
          if (e.source === 'restore') { full = true; return; }
          for (const r of e.records) { dirty.add(r.id); if (r.type === 'space' || r.type === 'workspace') full = true; }
        });
        return next;
      };
      const ready = async (): Promise<Ix> => {
        if (!ix) { building ??= build(); ix = await building; return ix; }
        if (full) { await loadPeople(); ix.rebuild((await all()).values()); dirty.clear(); full = false; }
        else if (dirty.size) {
          const m = await all();
          for (const id of dirty) { const r = m.get(id); if (r && !r.deleted) ix.upsert(r, m); else ix.remove(id); }
          dirty.clear();
        }
        return ix;
      };
      return {
        async query(req) { return (await ready()).query(req); },
        async reindex() {
          const t = performance.now();
          full = true;
          const i = await ready();
          return { records: i.size, ms: Math.round(performance.now() - t) };
        },
      };
    })(),
    outbox: {
      async peek(limit) { return (await tx<OutboxEntry[]>('outbox', 'readonly', (s) => s.getAll())).sort((a, b) => a.queuedAt - b.queuedAt).slice(0, limit); },
      async ack(mids) { await tx('outbox', 'readwrite', (s) => { mids.forEach((m) => s.delete(m)); }); },
      async fail(mids) {
        const all = await tx<OutboxEntry[]>('outbox', 'readonly', (s) => s.getAll());
        await tx('outbox', 'readwrite', (s) => { all.filter((o) => mids.includes(o.mid)).forEach((o) => s.put({ ...o, attempts: o.attempts + 1 })); });
      },
      async count() { return tx<number>('outbox', 'readonly', (s) => s.count()); },
    },
    kv: {
      async get<T>(key: string) {
        const value = await kvGet<T>(key);
        if (web && key === 'session' && !profile) selectProfile(value as Session | null);
        return value;
      },
      async set(key, value) {
        await tx('kv', 'readwrite', (s) => { s.put(value, key); }, web && key === 'session' ? preferences : undefined);
        if (web && key === 'session') selectProfile(value as Session | null);
      },
    },
    secrets: {
      async get(k) {
        if (!web) return localStorage.getItem('secret:' + k);
        return (await tx<string | undefined>('kv', 'readonly', (s) => s.get(`secret:${k}`), k === 'refreshToken' ? preferences : undefined)) ?? null;
      },
      async set(k, v) {
        if (!web) { localStorage.setItem('secret:' + k, v); return; }
        await tx('kv', 'readwrite', (s) => s.put(v, `secret:${k}`), k === 'refreshToken' ? preferences : undefined);
      },
      async delete(k) {
        if (!web) { localStorage.removeItem('secret:' + k); return; }
        await tx('kv', 'readwrite', (s) => s.delete(`secret:${k}`), k === 'refreshToken' ? preferences : undefined);
      },
    },
    assets: {
      async put({ spaceId, name, mime, bytes, id }) {
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))).map((b) => b.toString(16).padStart(2, '0')).join('');
        const now = Date.now();
        const rec: AssetRecord = {
          id: id ?? crypto.randomUUID().replace(/-/g, '').slice(0, 21), type: 'asset', spaceId, createdAt: now, updatedAt: now,
          createdBy: 'local', updatedBy: 'local', deleted: false, seq: 0, name, mime, size: bytes.byteLength, sha256: hash,
        };
        const blob = new Blob([bytes as BlobPart], { type: mime });
        await tx('assets', 'readwrite', (s) => { s.put(blob, rec.id); });
        const oldUrl = assetUrls.get(rec.id);
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        assetUrls.set(rec.id, URL.createObjectURL(blob));
        await browser.db.mutate([{ mid: crypto.randomUUID(), type: 'asset', id: rec.id, spaceId, patch: rec, ts: now, clientId: (await kvGet<string>('clientId')) ?? 'browser' }]);
        return rec;
      },
      url(id) {
        const u = assetUrls.get(id);
        if (u) return u;
        // lazily hydrate; components re-render on 'mock-asset' event
        const database = profile?.db ?? preferences;
        void tx<Blob | undefined>('assets', 'readonly', (s) => s.get(id), database).then((b) => {
          if (!b || database !== (profile?.db ?? preferences) || assetUrls.has(id)) return;
          assetUrls.set(id, URL.createObjectURL(b));
          window.dispatchEvent(new CustomEvent('mock-asset', { detail: id }));
        }).catch(() => {});
        return '';
      },
      async read(id) {
        const b = await tx<Blob | undefined>('assets', 'readonly', (s) => s.get(id));
        return b ? new Uint8Array(await b.arrayBuffer()) : null;
      },
      async has(id) { return !!(await tx<Blob | undefined>('assets', 'readonly', (s) => s.get(id))); },
      async putBytes(id, bytes) {
        // type from the record when we have it, else sniffed (an SVG blob without a type doesn't render)
        const rec = (await all()).get(id) as AssetRecord | undefined;
        const type = rec?.type === 'asset' && rec.mime ? rec.mime : sniffMime(bytes);
        await tx('assets', 'readwrite', (s) => { s.put(new Blob([bytes as BlobPart], { type }), id); });
        const oldUrl = assetUrls.get(id);
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        assetUrls.delete(id);
      },
      // same as the Rust store: live asset records whose bytes aren't stored here
      async missing() {
        const recs = [...(await all()).values()].filter((r) => r.type === 'asset' && !r.deleted && (r as AssetRecord).sha256);
        const out: string[] = [];
        for (const r of recs) if (!(await tx<Blob | undefined>('assets', 'readonly', (s) => s.get(r.id)))) out.push(r.id);
        return out;
      },
    },
    docs: {
      async load(pageId) {
        const rows = await docRows(pageId);
        if (!rows.length) return null;
        return { updates: rows.map((r) => r.data), upto: Math.max(...rows.map((r) => r.id)), dirty: rows.some((r) => r.dirty) };
      },
      append(pageId, update, dirty) {
        return writeDoc(pageId, (rows) => {
          const id = nextDocId(rows);
          return [[...rows, { id, data: update, dirty }], id];
        });
      },
      async compact(pageId, update, upto) {
        await writeDoc(pageId, (rows) => {
          const old = rows.filter((r) => r.id <= upto);
          return [[...rows.filter((r) => r.id > upto), { id: nextDocId(rows), data: update, dirty: old.some((r) => r.dirty) }], undefined];
        });
      },
      async markClean(pageId, upto) {
        await writeDoc(pageId, (rows) => [rows.map((r) => (r.id <= upto ? { ...r, dirty: false } : r)), undefined]);
      },
      async dirty() {
        const keys = await tx<IDBValidKey[]>('ydocs', 'readonly', (s) => s.getAllKeys());
        const out: string[] = [];
        for (const k of keys) if ((await docRows(String(k))).some((r) => r.dirty)) out.push(String(k));
        return out;
      },
      async remove(pageId) { await putDocRows(pageId, []); },
    },
    backup: web ? {
      async list() {
        return (await tx<WebBackup[]>('backups', 'readonly', (s) => s.getAll())).map((b) => b.info);
      },
      create(kind = 'manual') {
        return transaction([...snapshotStores, 'backups'], 'readwrite', async (t) => {
          const backup = await snapshot(t, kind);
          const store = t.objectStore('backups');
          store.put(backup, backup.info.id);
          if (kind === 'auto') {
            const backups = await request<WebBackup[]>(store.getAll());
            const expired = backups.filter((b) => b.info.kind === 'auto').sort((a, b) => b.info.createdAt - a.info.createdAt).slice(5);
            for (const b of expired) store.delete(b.info.id);
          }
          return backup.info;
        });
      },
      async restore(id) {
        const info = await transaction([...snapshotStores, 'backups'], 'readwrite', async (t) => {
          const store = t.objectStore('backups');
          const backup = await request<WebBackup | undefined>(store.get(id));
          if (!backup) throw new Error('Backup not found.');
          const before = await snapshot(t, 'pre-restore');
          store.put(before, before.info.id);
          writeSnapshot(t, backup, backup.outbox);
          return backup.info;
        });
        resetAfterRestore();
        return { records: info.records, assets: info.assets };
      },
      async exportFile() {
        const backup = await transaction(snapshotStores, 'readonly', (t) => snapshot(t, 'manual'));
        const { encodeWebBackup } = await import('./webBackup');
        const bytes = await encodeWebBackup(backup);
        return browser.win.saveFile({ name: `Monolith-${new Date().toISOString().slice(0, 10)}.monolith-web.zip`, bytes });
      },
      async importFile() {
        const [file] = await browser.win.pickFile({ accept: ['.zip'] });
        if (!file) return null;
        const { decodeWebBackup } = await import('./webBackup');
        const backup = decodeWebBackup(file.bytes);
        await transaction([...snapshotStores, 'backups'], 'readwrite', async (t) => {
          const before = await snapshot(t, 'pre-restore');
          t.objectStore('backups').put(before, before.info.id);
          writeSnapshot(t, backup);
        });
        resetAfterRestore();
        return { records: backup.records.length, assets: backup.assets.length };
      },
      async delete(id) { await tx('backups', 'readwrite', (s) => { s.delete(id); }); },
      async dir() { return 'Browser storage'; },
    } : {
      async list() { return (await tx<BackupInfo[]>('backups', 'readonly', (s) => s.getAll())).map((b) => ({ ...b, ...(b as any).info })).map(({ info, data, ...b }: any) => b); },
      async create(kind = 'manual') {
        const records = [...(await all()).values()];
        const ydocs = await allDocRows();
        const info: BackupInfo = { id: `backup-${Date.now()}`, createdAt: Date.now(), bytes: JSON.stringify(records).length, spaceIds: [...new Set(records.map((r) => r.spaceId))], records: records.length, assets: 0, kind };
        await tx('backups', 'readwrite', (s) => { s.put({ ...info, data: records, ydocs }, info.id); });
        return info;
      },
      async restore(id) {
        const b = await tx<any>('backups', 'readonly', (s) => s.get(id));
        if (!b) throw new Error('not found');
        mem = new Map((b.data as AnyRecord[]).map((r) => [r.id, r]));
        await tx('records', 'readwrite', (s) => { s.clear(); (b.data as AnyRecord[]).forEach((r) => s.put(r)); });
        // Yjs page state is restored 1:1 too (a backup without it clears it: bodies fall back to `content`).
        const byPage = new Map<string, DocRowM[]>();
        for (const [pageId, data, dirty] of (b.ydocs ?? []) as [string, string, boolean][]) {
          const rows = byPage.get(pageId) ?? [];
          byPage.set(pageId, [...rows, { id: nextDocId(rows), data, dirty }]);
        }
        await tx('ydocs', 'readwrite', (s) => { s.clear(); for (const [k, v] of byPage) s.put(v, k); });
        emit(b.data, 'restore');
        return { records: b.data.length, assets: 0 };
      },
      async exportFile() { return null; },
      async importFile() { return null; },
      async delete(id) { await tx('backups', 'readwrite', (s) => { s.delete(id); }); },
      async dir() { return 'IndexedDB (mock)'; },
    },
    mcp: {
      async status(): Promise<McpStatus> { return { enabled: false, url: null, token: null, port: null }; },
      async setEnabled() { return { enabled: false, url: null, token: null, port: null }; },
      onCall() { return () => {}; },
      async reply() {},
    },
    notify: {
      async show(n, opts) {
        if (opts.respectFocus && document.hasFocus()) return { shown: false, reason: 'appFocused' as const };
        if (web) {
          if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return { shown: false, reason: 'disabled' };
          const registration = await navigator.serviceWorker?.getRegistration();
          if (!registration?.active) return { shown: false, reason: 'disabled' };
          await registration.showNotification(n.title, {
            body: n.body, tag: n.id, icon: import.meta.env.BASE_URL + 'brand/star-256.png',
            data: { id: n.id, action: true, target: n.target },
          });
          return { shown: true };
        }
        window.dispatchEvent(new CustomEvent('mock-desktop-notice', { detail: n }));
        return { shown: true };
      },
      async focusState() { return { focusAssist: 'unknown' as const, fullscreen: false, presentation: false, appFocused: document.hasFocus() }; },
      onClick(cb) {
        if (web) {
          const onMessage = (event: MessageEvent) => {
            if (event.data?.type === 'monolith-notification') cb(event.data.detail);
          };
          navigator.serviceWorker?.addEventListener('message', onMessage);
          return () => navigator.serviceWorker?.removeEventListener('message', onMessage);
        }
        const h = (e: Event) => cb((e as CustomEvent).detail);
        window.addEventListener('mock-desktop-notice-click', h);
        return () => window.removeEventListener('mock-desktop-notice-click', h);
      },
      async dismissAll() {
        if (!web) return;
        const registration = await navigator.serviceWorker?.getRegistration();
        for (const notice of await registration?.getNotifications() ?? []) notice.close();
      },
    },
    aiTools: {
      async detect() { return []; },
      async install() { return []; },
      async uninstall() { return []; },
      async hooksGet() { return { enabled: true, share: 'summary' as const }; },
      async hooksSet() { return []; },
    },
    oauth: {
      async loopback() { throw new Error('OAuth loopback requires the desktop app'); },
    },
    win: {
      async minimize() {}, async toggleMaximize() {}, async close() {},
      async isMaximized() { return false; },
      onResize(cb) { window.addEventListener('resize', cb); return () => window.removeEventListener('resize', cb); },
      async startDrag() {},
      async openExternal(url) {
        if (!url) return;
        const target = new URL(url, location.href);
        if (['https:', 'http:', 'mailto:'].includes(target.protocol)) window.open(target.href, '_blank', 'noopener,noreferrer');
      },
      pickFile({ accept, multiple }) {
        return new Promise((resolve) => {
          const i = document.createElement('input');
          i.type = 'file'; i.accept = accept.join(','); i.multiple = !!multiple;
          i.oncancel = () => resolve([]);
          i.onchange = async () => resolve(await Promise.all([...(i.files ?? [])].map(async (f) => ({ name: f.name, mime: f.type || 'application/octet-stream', bytes: new Uint8Array(await f.arrayBuffer()) }))));
          i.click();
        });
      },
      pickFolder({ accept }) {
        const exts = accept.map((a) => a.replace(/^\./, '').toLowerCase());
        return new Promise((resolve) => {
          const i = document.createElement('input');
          i.type = 'file'; i.multiple = true;
          (i as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
          i.oncancel = () => resolve(null);
          i.onchange = async () => {
            const all = [...(i.files ?? [])];
            const rel = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
            const name = rel(all[0] ?? new File([], 'Imported')).split('/')[0] || 'Imported';
            const keep = all.filter((f) => {
              const parts = rel(f).split('/').slice(1);
              if (parts.slice(0, -1).some((p) => p.startsWith('.') || p === 'node_modules')) return false;
              return exts.includes(f.name.split('.').pop()?.toLowerCase() ?? '');
            });
            resolve({
              name, truncated: false,
              files: await Promise.all(keep.map(async (f) => ({ path: rel(f).split('/').slice(1).join('/'), name: f.name, mime: f.type || 'application/octet-stream', bytes: new Uint8Array(await f.arrayBuffer()) }))),
            });
          };
          i.click();
        });
      },
      async saveFile({ name, bytes }) {
        const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
        const a = document.createElement('a');
        a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        return name;
      },
      async printToPdf() { throw new Error('Direct PDF export requires the desktop app'); },
    },
    app: {
      async version() { return __MONOLITH_VERSION__; },
      async platform() { return 'web'; },
      async deviceName() { return 'Browser'; },
      onPower() { return () => {}; },
      autostart: { async get() { return false; }, async set() { return false; } },
      tray: { async get() { return false; }, async set() { return false; }, async setTooltip() {} },
      async launchedHidden() { return false; },
      onRevealed() { return () => {}; },
      onTrayAction() { return () => {}; },
      async quit() {},
    },
  };
  return browser;
}
