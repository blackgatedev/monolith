// OneDrive engine: open files as pages, and keep linked markdown pages in two-way sync with their files.
//
// • Only the device that linked a page (`external.clientId` = this install's clientId) touches the file.
// • Page → file: when the body changes (local typing, other devices, MCP), write markdown back (debounced 1.5 s).
// • File → page: Rust polls linked files (`onedrive://changed`); a new file hash becomes a body update routed
//   through `updatePage` (merged into the page's Y.Doc, CONTRACT Yjs rule — never a raw `content` write).
// • Both changed since the last sync → Monolith's version wins in the file; the file's version is saved as a
//   sibling "(conflict)" page, with a toast.
import type { ID, OneDriveEntry, PageExternalLink, PageRecord } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { createPage, getState, navigate, updatePage, useStore } from '@/store';
import { toast } from '@/ui/Toast';
import { contentToMarkdown, docxToContent, markdownToContent, mimeOf } from './convert';
import { decideOnFile, decideOnLocal, fileKind, hashText, samePath, titleFromName, type SyncState } from './logic';
import { loadPrefs, setBusy, setSyncState, useOneDrive } from './state';

const WRITE_DEBOUNCE = 1500;
const dec = new TextDecoder();
const enc = new TextEncoder();

const clientId = () => getState().clientId;
const pageOf = (id: ID) => {
  const r = getState().records.get(id);
  return r?.type === 'page' && !r.deleted ? r : undefined;
};

/** Pages linked on THIS device for two-way sync. */
function mySyncedPages(): PageRecord[] {
  const me = clientId();
  const out: PageRecord[] = [];
  for (const r of getState().records.values()) {
    if (r.type === 'page' && !r.deleted && r.external?.provider === 'onedrive' && r.external.mode === 'sync' && r.external.clientId === me) out.push(r);
  }
  return out;
}

export function isMine(page: PageRecord): boolean {
  return !!page.external && page.external.clientId === clientId();
}

export function findLinkedPage(path: string): PageRecord | undefined {
  for (const r of getState().records.values()) {
    if (r.type === 'page' && !r.deleted && r.external?.provider === 'onedrive' && r.external.clientId === clientId() && samePath(r.external.path, path)) return r;
  }
  return undefined;
}

// ── Per-page serialization ──────────────────────────────────────────────────
const chains = new Map<ID, Promise<unknown>>();
function serial<T>(id: ID, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(id) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    setBusy(id, true);
    try { return await fn(); } finally { setBusy(id, false); }
  });
  chains.set(id, next);
  void next.finally(() => { if (chains.get(id) === next) chains.delete(id); }).catch(() => {});
  return next;
}

async function readText(path: string): Promise<string | null> {
  try { return dec.decode(await bridge.onedrive.read(path)); } catch { return null; }
}

async function deviceLabel(): Promise<string> {
  try { return await bridge.app.deviceName(); } catch { return 'this device'; }
}

// ── Opening files ───────────────────────────────────────────────────────────
async function targetSpace(): Promise<{ spaceId: string; parentId: ID | null }> {
  const t = useOneDrive.getState().target;
  if (t?.spaceId) return { spaceId: t.spaceId, parentId: t.parentId ?? null };
  const { currentSpaceId } = await import('@/app/actions');
  return { spaceId: await currentSpaceId(), parentId: null };
}

async function newLinkedPage(entry: OneDriveEntry, mode: PageExternalLink['mode'], content: unknown): Promise<PageRecord> {
  const { spaceId, parentId } = await targetSpace();
  const now = Date.now();
  const external: PageExternalLink = { provider: 'onedrive', path: entry.path, name: entry.name, mode, clientId: clientId(), device: await deviceLabel(), linkedAt: now, syncedAt: now };
  // a brand-new page: the full record (with its body) is a create, so `content` seeds the Y.Doc
  const page = await createPage({ spaceId, parentId, title: titleFromName(entry.name), content, external, icon: null });
  void import('@/app/treeState').then((m) => { m.setExpanded(`space:${spaceId}`, true); if (parentId) m.setExpanded(parentId, true); });
  return page;
}

/** Open a OneDrive file in Monolith. Markdown/text → linked (two-way) page; DOCX → imported page; images/other → attachment page. */
export async function openEntry(entry: OneDriveEntry, opts: { navigate?: boolean } = {}): Promise<PageRecord | null> {
  const go = (id: ID) => { if (opts.navigate !== false) navigate({ name: 'page', id }); };
  const kind = fileKind(entry.ext);
  if (kind === 'markdown') {
    const existing = findLinkedPage(entry.path);
    if (existing) { go(existing.id); void syncFromFile(existing.id); return existing; }
    const text = await bridge.onedrive.read(entry.path).then((b) => dec.decode(b));
    const content = await markdownToContent(text);
    const page = await newLinkedPage(entry, 'sync', content);
    const st = await bridge.onedrive.stat(entry.path).catch(() => null);
    setSyncState(page.id, { fileHash: hashText(text), mdHash: hashText(await contentToMarkdown(content)), mtime: st?.mtime ?? entry.mtime, syncedAt: Date.now() });
    go(page.id);
    void refreshWatch();
    toast.success(`Opened ${entry.name} · changes sync back to OneDrive`);
    return page;
  }
  if (kind === 'docx') {
    const existing = findLinkedPage(entry.path);
    if (existing) { go(existing.id); return existing; }
    const { spaceId } = await targetSpace();
    const { content, warnings } = await docxToContent(await bridge.onedrive.read(entry.path), spaceId);
    const page = await newLinkedPage(entry, 'import', content);
    go(page.id);
    toast.success(warnings ? `Imported ${entry.name} (some formatting was simplified)` : `Imported ${entry.name}`);
    return page;
  }
  // images, PDFs and everything else: an attachment page (the original stays in OneDrive)
  return importAsAttachment(entry, opts);
}

export async function importAsAttachment(entry: OneDriveEntry, opts: { navigate?: boolean } = {}): Promise<PageRecord> {
  const go = (id: ID) => { if (opts.navigate !== false) navigate({ name: 'page', id }); };
  const { spaceId } = await targetSpace();
  const bytes = await bridge.onedrive.read(entry.path);
  const mime = mimeOf(entry.ext);
  const a = await bridge.assets.put({ spaceId, name: entry.name, mime, bytes });
  const block = fileKind(entry.ext) === 'image'
    ? { type: 'image', attrs: { src: bridge.assets.url(a.id), assetId: a.id, alt: entry.name, title: null, width: null, align: 'center' } }
    : { type: 'fileAttachment', attrs: { assetId: a.id, name: entry.name, size: bytes.byteLength, mime } };
  const page = await newLinkedPage(entry, 'import', { type: 'doc', content: [block, { type: 'paragraph' }] });
  go(page.id);
  toast.success(`Added ${entry.name}`);
  return page;
}

/** One-way pages (DOCX): replace the body with the file's current content. */
export async function reimport(pageId: ID): Promise<void> {
  const page = pageOf(pageId);
  if (!page?.external || !isMine(page)) return;
  const kind = fileKind(page.external.name.split('.').pop() ?? '');
  if (kind !== 'docx' && kind !== 'markdown') return;
  await serial(pageId, async () => {
    const bytes = await bridge.onedrive.read(page.external!.path);
    const content = kind === 'docx' ? (await docxToContent(bytes, page.spaceId)).content : await markdownToContent(dec.decode(bytes));
    await updatePage(page, { content, external: { ...page.external!, syncedAt: Date.now() } });
  });
  toast.success(`Re-imported ${page.external.name}`);
}

export async function unlink(pageId: ID): Promise<void> {
  const page = pageOf(pageId);
  if (!page) return;
  await updatePage(page, { external: null });
  setSyncState(pageId, null);
  void refreshWatch();
  toast('Unlinked from OneDrive · the page and the file stay as they are');
}

export async function reveal(pageId: ID) {
  const p = pageOf(pageId);
  if (!p?.external) return;
  try { await bridge.onedrive.reveal(p.external.path); } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
}

// ── Two-way sync ────────────────────────────────────────────────────────────
async function saveConflictCopy(page: PageRecord, fileText: string) {
  const content = await markdownToContent(fileText);
  await createPage({
    spaceId: page.spaceId, parentId: page.parentId, title: `${page.title || titleFromName(page.external!.name)} (conflict from OneDrive)`, content, icon: null,
  });
  toast(`“${page.external!.name}” changed in OneDrive and in Monolith. Kept Monolith’s version; the OneDrive version is saved as a “(conflict)” page.`, { duration: 9000 });
}

async function pushNow(page: PageRecord, md: string, mdHash: string): Promise<void> {
  const ext = page.external!;
  const st = await bridge.onedrive.write(ext.path, enc.encode(md));
  setSyncState(page.id, { fileHash: hashText(md), mdHash, mtime: st.mtime, syncedAt: Date.now() });
}

/** Page body changed → maybe write the file. */
export function syncToFile(pageId: ID): Promise<void> {
  return serial(pageId, async () => {
    if (!useOneDrive.getState().prefs.keepInSync) return;
    const page = pageOf(pageId);
    if (!page?.external || page.external.mode !== 'sync' || !isMine(page)) return;
    const md = await contentToMarkdown(page.content);
    const mdHash = hashText(md);
    const prev = useOneDrive.getState().sync[pageId];
    if (prev && !prev.missing && prev.mdHash === mdHash) return;
    const fileText = await readText(page.external.path);
    if (fileText === null) {
      const stat = await bridge.onedrive.stat(page.external.path).catch(() => null);
      if (!stat?.exists) { markMissing(page, prev); return; }
    }
    const decision = decideOnLocal(prev, mdHash, fileText === null ? null : hashText(fileText));
    if (decision === 'noop') return;
    if (decision === 'conflict' && fileText !== null) await saveConflictCopy(page, fileText);
    try { await pushNow(page, md, mdHash); } catch (e) { toast.error(e instanceof Error ? e.message : 'Couldn’t save to OneDrive'); }
  });
}

function markMissing(page: PageRecord, prev: SyncState | undefined) {
  if (prev?.missing) return;
  setSyncState(page.id, { ...(prev ?? { fileHash: '', mdHash: '', mtime: 0, syncedAt: 0 }), missing: true });
  toast(`“${page.external!.name}” was moved or deleted in OneDrive. The page is kept; sync is paused for it.`, { duration: 7000 });
}

/** File changed (or startup check) → maybe update the page. */
export function syncFromFile(pageId: ID): Promise<void> {
  return serial(pageId, async () => {
    if (!useOneDrive.getState().prefs.keepInSync) return;
    const page = pageOf(pageId);
    if (!page?.external || page.external.mode !== 'sync' || !isMine(page)) return;
    const prev = useOneDrive.getState().sync[pageId];
    const text = await readText(page.external.path);
    if (text === null) {
      const stat = await bridge.onedrive.stat(page.external.path).catch(() => null);
      if (!stat?.exists) markMissing(page, prev);
      return;
    }
    const fileHash = hashText(text);
    const md = await contentToMarkdown(page.content);
    const mdHash = hashText(md);
    const base = prev?.missing ? undefined : prev;
    const decision = decideOnFile(base, fileHash, mdHash);
    if (decision === 'noop') { if (prev?.missing) setSyncState(pageId, { ...prev, missing: false }); return; }
    if (decision === 'conflict') {
      await saveConflictCopy(page, text);
      await pushNow(page, md, mdHash);
      return;
    }
    // pull: merge the file's body into the page (Y.Doc merge against what we read)
    const content = await markdownToContent(text);
    await updatePage(page, { content });
    const stat = await bridge.onedrive.stat(page.external.path).catch(() => null);
    setSyncState(pageId, { fileHash, mdHash: hashText(await contentToMarkdown(content)), mtime: stat?.mtime ?? 0, syncedAt: Date.now() });
  });
}

/** Relink a page whose file went missing: pick the same name again (or after the user restored it). */
export async function retry(pageId: ID) {
  const prev = useOneDrive.getState().sync[pageId];
  if (prev) setSyncState(pageId, { ...prev, missing: false });
  await refreshWatch();
  await syncFromFile(pageId);
}

// ── Engine lifecycle ────────────────────────────────────────────────────────
let started = false;
const writeTimers = new Map<ID, ReturnType<typeof setTimeout>>();
const lastContent = new Map<ID, unknown>();
let watchKey = '';

export async function refreshWatch(): Promise<void> {
  const on = useOneDrive.getState().prefs.keepInSync;
  const paths = on ? mySyncedPages().map((p) => p.external!.path) : [];
  const key = paths.join('\n');
  if (key === watchKey) return;
  watchKey = key;
  try { await bridge.onedrive.watch(paths); } catch (e) { console.warn('[onedrive] watch failed', e); }
}

function scheduleWrite(id: ID) {
  const t = writeTimers.get(id);
  if (t) clearTimeout(t);
  writeTimers.set(id, setTimeout(() => { writeTimers.delete(id); void syncToFile(id); }, WRITE_DEBOUNCE));
}

/** Start once per app session (Shell). Cheap when nothing is linked. */
export async function startOneDriveSync(): Promise<void> {
  if (started) return;
  started = true;
  await loadPrefs();
  const me = () => clientId();

  // body changes of my linked pages (local typing snapshots, remote edits, MCP) → write back
  bridge.db.onChange((e) => {
    let linksChanged = false;
    for (const r of e.records) {
      if (r.type !== 'page') continue;
      const ext = r.external;
      const mine = !!ext && ext.provider === 'onedrive' && ext.clientId === me() && ext.mode === 'sync' && !r.deleted;
      if (lastContent.has(r.id) !== mine) linksChanged = true;
      if (!mine) { lastContent.delete(r.id); continue; }
      const prevContent = lastContent.get(r.id);
      lastContent.set(r.id, r.content);
      if (prevContent !== undefined && prevContent !== r.content) scheduleWrite(r.id);
    }
    if (linksChanged) void refreshWatch();
  });

  bridge.onedrive.onChange((c) => {
    for (const p of mySyncedPages()) if (samePath(p.external!.path, c.path)) void syncFromFile(p.id);
  });

  // pick up pref changes (toggle in Settings)
  useOneDrive.subscribe((s, prev) => {
    if (s.prefs.keepInSync !== prev.prefs.keepInSync) {
      void refreshWatch();
      if (s.prefs.keepInSync) for (const p of mySyncedPages()) void syncFromFile(p.id);
    }
  });

  // records may still be loading; wait for the store to be ready
  const boot = () => {
    const pages = mySyncedPages();
    for (const p of pages) lastContent.set(p.id, p.content);
    void refreshWatch();
    // files edited while Monolith was closed (or on another computer through OneDrive)
    for (const p of pages) void syncFromFile(p.id).then(() => syncToFile(p.id));
  };
  if (useStore.getState().ready) boot();
  else { const un = useStore.subscribe((s) => { if (s.ready) { un(); boot(); } }); }
}
