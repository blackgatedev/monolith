// In-browser mock of the native bridge so the UI runs under plain `vite` (no Rust).
// Persists to IndexedDB. Semantics MUST match src-tauri (see CONTRACT.md §Local store).
import type {
  AnyRecord, AssetRecord, BackupInfo, DbChangeEvent, DbQuery, McpStatus, MonolithBridge, Mutation, OutboxEntry, Session,
} from '@monolith/shared';
import { webFetchIcs } from './icsFetch.web';
import { createMockOneDrive } from './onedrive.mock';

const DB_NAME = 'monolith-mock';
function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 2);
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
const dbp = idb();
async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const d = await dbp;
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req ? (req.result as T) : (undefined as T));
    t.onerror = () => rej(t.error);
  });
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

async function isCloud(rec: AnyRecord): Promise<boolean> {
  // `user:` and `ws:` (workspace records + their assets) scopes only exist on the server: cloud whenever the session is
  if (rec.spaceId.startsWith('user:') || rec.spaceId.startsWith('ws:')) {
    const s = (await kvGet<Session>('session'));
    return s?.mode === 'cloud';
  }
  const m = await all();
  const space = m.get(rec.spaceId) as AnyRecord | undefined;
  return !!space && space.type === 'space' && space.storage === 'cloud';
}

async function kvGet<T>(key: string): Promise<T | null> {
  const v = await tx<T | undefined>('kv', 'readonly', (s) => s.get(key));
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
type DocRowM = { id: number; data: string; dirty: boolean };
let docSeq = 0;
const docRows = async (pageId: string) => (await tx<DocRowM[] | undefined>('ydocs', 'readonly', (s) => s.get(pageId))) ?? [];
const putDocRows = (pageId: string, rows: DocRowM[]) => tx('ydocs', 'readwrite', (s) => { if (rows.length) s.put(rows, pageId); else s.delete(pageId); });
async function nextDocId() {
  if (!docSeq) {
    const all = await tx<DocRowM[][]>('ydocs', 'readonly', (s) => s.getAll());
    docSeq = Math.max(0, ...all.flat().map((r) => r.id));
  }
  return ++docSeq;
}
async function allDocRows(): Promise<[string, string, boolean][]> {
  const keys = await tx<IDBValidKey[]>('ydocs', 'readonly', (s) => s.getAllKeys());
  const out: [string, string, boolean, number][] = [];
  for (const k of keys) for (const r of await docRows(String(k))) out.push([String(k), r.data, r.dirty, r.id]);
  return out.sort((a, b) => a[3] - b[3]).map(([p, d, x]) => [p, d, x]);
}

export function createMockBridge(): MonolithBridge {
  return {
    kind: 'mock',
    // Browser fetch: only works for feeds that send CORS headers (most don't); the desktop app fetches via Rust.
    calendar: { fetchIcs: (r) => webFetchIcs(r) },
    onedrive: createMockOneDrive(),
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
        const m = await all();
        const changed: AnyRecord[] = [];
        const outbox: OutboxEntry[] = [];
        for (const mu of muts) {
          const prev = m.get(mu.id);
          const next = { ...(prev ?? {}), ...mu.patch, id: mu.id, type: mu.type, spaceId: mu.spaceId, updatedAt: mu.ts } as AnyRecord;
          if (!prev) { next.createdAt ??= mu.ts; next.seq ??= 0; next.deleted ??= false; }
          m.set(next.id, next);
          changed.push(next);
          if (await isCloud(next)) outbox.push({ ...mu, attempts: 0, queuedAt: Date.now() });
        }
        await tx('records', 'readwrite', (s) => { changed.forEach((r) => s.put(r)); });
        if (outbox.length) await tx('outbox', 'readwrite', (s) => { outbox.forEach((o) => s.put(o)); });
        emit(changed, source);
        return changed;
      },
      async applyRemote(records) {
        const m = await all();
        const pending = await tx<OutboxEntry[]>('outbox', 'readonly', (s) => s.getAll());
        const out: AnyRecord[] = [];
        for (const r of records) {
          let rec = r;
          // rebase: re-apply un-acked local patches on top of server state
          for (const p of pending) if (p.id === r.id) rec = { ...rec, ...p.patch } as AnyRecord;
          m.set(rec.id, rec);
          out.push(rec);
        }
        await tx('records', 'readwrite', (s) => { out.forEach((r) => s.put(r)); });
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
      get: kvGet,
      async set(key, value) { await tx('kv', 'readwrite', (s) => { s.put(value, key); }); },
    },
    secrets: {
      async get(k) { return localStorage.getItem('secret:' + k); },
      async set(k, v) { localStorage.setItem('secret:' + k, v); },
      async delete(k) { localStorage.removeItem('secret:' + k); },
    },
    assets: {
      async put({ spaceId, name, mime, bytes, id }) {
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))).map((b) => b.toString(16).padStart(2, '0')).join('');
        const now = Date.now();
        const rec: AssetRecord = {
          id: id ?? crypto.randomUUID().replace(/-/g, '').slice(0, 21), type: 'asset', spaceId, createdAt: now, updatedAt: now,
          createdBy: 'local', updatedBy: 'local', deleted: false, seq: 0, name, mime, size: bytes.byteLength, sha256: hash,
        };
        await tx('assets', 'readwrite', (s) => { s.put(new Blob([bytes as BlobPart], { type: mime }), rec.id); });
        assetUrls.set(rec.id, URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime })));
        await this_db().mutate([{ mid: crypto.randomUUID(), type: 'asset', id: rec.id, spaceId, patch: rec, ts: now, clientId: 'mock' }]);
        return rec;
      },
      url(id) {
        const u = assetUrls.get(id);
        if (u) return u;
        // lazily hydrate; components re-render on 'mock-asset' event
        void tx<Blob | undefined>('assets', 'readonly', (s) => s.get(id)).then((b) => {
          if (b) { assetUrls.set(id, URL.createObjectURL(b)); window.dispatchEvent(new CustomEvent('mock-asset', { detail: id })); }
        });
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
      async append(pageId, update, dirty) {
        const id = await nextDocId();
        await putDocRows(pageId, [...(await docRows(pageId)), { id, data: update, dirty }]);
        return id;
      },
      async compact(pageId, update, upto) {
        const rows = await docRows(pageId);
        const old = rows.filter((r) => r.id <= upto);
        await putDocRows(pageId, [...rows.filter((r) => r.id > upto), { id: await nextDocId(), data: update, dirty: old.some((r) => r.dirty) }]);
      },
      async markClean(pageId, upto) {
        await putDocRows(pageId, (await docRows(pageId)).map((r) => (r.id <= upto ? { ...r, dirty: false } : r)));
      },
      async dirty() {
        const keys = await tx<IDBValidKey[]>('ydocs', 'readonly', (s) => s.getAllKeys());
        const out: string[] = [];
        for (const k of keys) if ((await docRows(String(k))).some((r) => r.dirty)) out.push(String(k));
        return out;
      },
      async remove(pageId) { await putDocRows(pageId, []); },
    },
    backup: {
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
          const id = await nextDocId();
          byPage.set(pageId, [...(byPage.get(pageId) ?? []), { id, data, dirty }]);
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
      // Browser mock: no OS-level popups. Dispatch an event the UI can render in-page for previewing.
      async show(n, opts) {
        if (opts.respectFocus && document.hasFocus()) return { shown: false, reason: 'appFocused' as const };
        window.dispatchEvent(new CustomEvent('mock-desktop-notice', { detail: n }));
        return { shown: true };
      },
      async focusState() { return { focusAssist: 'unknown' as const, fullscreen: false, presentation: false, appFocused: document.hasFocus() }; },
      onClick(cb) {
        const h = (e: Event) => cb((e as CustomEvent).detail);
        window.addEventListener('mock-desktop-notice-click', h);
        return () => window.removeEventListener('mock-desktop-notice-click', h);
      },
      async dismissAll() {},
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
      async openExternal(url) { window.open(url, '_blank'); },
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
      async version() { return '0.1.0-web'; },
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
}

let _self: MonolithBridge | null = null;
function this_db() { return _self!.db; }
export function initMock(): MonolithBridge { _self = createMockBridge(); return _self; }
