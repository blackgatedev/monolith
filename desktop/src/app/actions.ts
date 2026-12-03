// Shell-level actions shared by sidebar, palette, home, titlebar and keyboard shortcuts.
import type { Banner, Icon, ID, PageRecord, SpaceRecord, SpaceVisibility, StorageMode } from '@monolith/shared';
import { keyBetween, newId, newSpace } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import {
  createPage, getState, mutateMany, navigate, selectActiveWorkspaceId, selectChildren, selectRows, selectSettings, selectSpaces, selectWorkspaceSpaces, updateSettings,
} from '@/store';
import { toast } from '@/ui/Toast';
import { loadDatabase, loadEditor, loadMarkdown, type TemplateId } from './external';

const uid = () => getState().session?.user.id ?? 'local';

// ── Spaces ──────────────────────────────────────────────────────────────────
export async function createSpace(p: { name: string; icon?: Icon; banner?: Banner; storage: StorageMode; description?: string; workspaceId?: ID | null; visibility?: SpaceVisibility }): Promise<SpaceRecord> {
  const spaces = selectSpaces(getState());
  const last = spaces[spaces.length - 1]?.sortKey ?? null;
  const inWs = !!p.workspaceId;
  const rec: SpaceRecord = {
    ...newSpace({ name: p.name.trim() || 'Untitled space', storage: inWs ? 'cloud' : p.storage, userId: uid(), sortKey: keyBetween(last, null) }),
    icon: p.icon ?? null, banner: p.banner ?? null, description: p.description ?? '',
    workspaceId: p.workspaceId ?? null, visibility: inWs ? p.visibility ?? 'open' : 'private',
  };
  if (rec.storage === 'cloud') {
    const { createCloudSpace } = await import('@/lib/sync');
    return createCloudSpace(rec);
  }
  await mutateMany([{ type: 'space', id: rec.id, spaceId: rec.id, patch: rec }]);
  return rec;
}

/** Space for "new page" actions: current page's space, else the first space (created if none). */
export async function currentSpaceId(): Promise<string> {
  const s = getState();
  const r = s.route;
  if (r.name === 'page') { const p = s.records.get(r.id); if (p) return p.spaceId; }
  if (r.name === 'space') return r.id;
  const ws = selectActiveWorkspaceId(s);
  const first = selectWorkspaceSpaces(s, ws)[0];
  if (first) return first.id;
  if (ws) return (await createSpace({ name: 'General', storage: 'cloud', workspaceId: ws, visibility: 'open', icon: { type: 'lucide', name: 'Hash' } })).id;
  return (await createSpace({ name: 'Personal', storage: 'local', icon: { type: 'lucide', name: 'House' } })).id;
}

// ── Pages ───────────────────────────────────────────────────────────────────
/** "New…" entry point: opens the template gallery for the current (or given) space/parent. */
export async function openNew(opts: { spaceId?: string; parentId?: ID | null; initialCategory?: string } = {}) {
  const spaceId = opts.spaceId ?? (await currentSpaceId());
  const { openTemplateGallery } = await import('@/templates');
  openTemplateGallery({ spaceId, parentId: opts.parentId ?? null, initialCategory: opts.initialCategory });
}

export async function newPage(opts: { spaceId?: string; parentId?: ID | null; title?: string; open?: boolean } = {}) {
  const spaceId = opts.spaceId ?? (await currentSpaceId());
  const page = await createPage({ spaceId, parentId: opts.parentId ?? null, title: opts.title ?? '' });
  if (opts.parentId) { const { setExpanded } = await import('./treeState'); setExpanded(opts.parentId, true); }
  setExpanded2(spaceId);
  if (opts.open !== false) navigate({ name: 'page', id: page.id });
  return page;
}
function setExpanded2(spaceId: string) { void import('./treeState').then((m) => m.setExpanded(`space:${spaceId}`, true)); }

export async function createDatabase(template: TemplateId, opts: { spaceId?: string; parentId?: ID | null; open?: boolean } = {}) {
  const spaceId = opts.spaceId ?? (await currentSpaceId());
  let page: PageRecord | null = null;
  const m = await loadDatabase();
  if (m?.createDatabaseFromTemplate) {
    page = await m.createDatabaseFromTemplate(spaceId, template, opts.parentId ?? null);
  } else {
    // fallback: shared templates (database agent) or a bare table
    const t = Object.values(import.meta.glob('../../../packages/shared/src/templates.ts'))[0];
    const siblings = selectChildren(getState(), spaceId, opts.parentId ?? null);
    const sortKey = keyBetween(siblings[siblings.length - 1]?.sortKey ?? null, null);
    if (t) {
      const mod = (await t()) as { buildDatabaseTemplate?: (id: TemplateId, o: object) => { database: PageRecord; rows: PageRecord[] } };
      if (mod.buildDatabaseTemplate) {
        const res = mod.buildDatabaseTemplate(template, { spaceId, userId: uid(), parentId: opts.parentId ?? null, sortKey });
        await mutateMany([res.database, ...res.rows].map((r) => ({ type: 'page', id: r.id, spaceId: r.spaceId, patch: r })));
        page = res.database;
      }
    }
    if (!page) {
      const viewId = newId();
      page = await createPage({
        spaceId, parentId: opts.parentId ?? null, kind: 'database', title: 'Untitled database', template,
        database: { properties: [{ id: 'title', name: 'Name', type: 'title' }], views: [{ id: viewId, name: 'Table', type: 'table', filters: [], filterMode: 'and', sorts: [] }], activeViewId: viewId },
      });
    }
  }
  setExpanded2(spaceId);
  if (opts.open !== false && page) navigate({ name: 'page', id: page.id });
  return page;
}

function subtree(rootId: ID): PageRecord[] {
  const s = getState();
  const out: PageRecord[] = [];
  const walk = (id: ID) => { for (const r of selectRows(s, id)) { out.push(r); walk(r.id); } };
  walk(rootId);
  return out;
}

/** Deep copy next to the original: sub-pages, databases with rows, current bodies (from the Y state, never
 *  sharing the original's Y doc), in-set links remapped. Same space, so assets are shared. */
export async function duplicatePage(page: PageRecord) {
  const siblings = selectChildren(getState(), page.spaceId, page.parentId);
  const idx = siblings.findIndex((x) => x.id === page.id);
  const next = siblings[idx + 1]?.sortKey ?? null;
  const sortKey = next !== null && next > page.sortKey ? keyBetween(page.sortKey, next) : keyBetween(page.sortKey, null);
  const [{ createAppMoveHost }, { duplicateTree }] = await Promise.all([import('@/lib/moveHost'), import('@/lib/move')]);
  const { root } = await duplicateTree(await createAppMoveHost(), page, { sortKey });
  toast.success('Page duplicated');
  return root;
}

/**
 * Move a page (with its sub-pages, databases and rows) under `parentId` in `spaceId`. Same space: a reorder.
 * Across spaces see lib/move.ts: cloud→cloud keeps ids (server move, queued offline), local→local patches
 * locally, local↔cloud copies with new ids and removes the originals.
 */
export async function movePage(page: PageRecord, spaceId: string, parentId: ID | null, before?: { prev: string | null; next: string | null }) {
  if (parentId === page.id) return null;
  // refuse moving into own descendant
  if (parentId && subtree(page.id).some((d) => d.id === parentId)) return null;
  let sortKey: string;
  if (before) sortKey = keyBetween(before.prev, before.next);
  else {
    const sib = selectChildren(getState(), spaceId, parentId).filter((x) => x.id !== page.id);
    sortKey = keyBetween(sib[sib.length - 1]?.sortKey ?? null, null);
  }
  const cross = spaceId !== page.spaceId;
  const [{ createAppMoveHost }, { movePageTree }] = await Promise.all([import('@/lib/moveHost'), import('@/lib/move')]);
  try {
    const res = await movePageTree(await createAppMoveHost({ flush: cross }), page, spaceId, parentId, sortKey);
    if (!cross) return res;
    const r = getState().route;
    if (res.mode === 'copy' && r.name === 'page' && res.idMap[r.id]) navigate({ name: 'page', id: res.idMap[r.id]! });
    const name = (getState().records.get(spaceId) as SpaceRecord | undefined)?.name ?? 'the space';
    const what = res.count > 1 ? `${res.count} pages` : `“${page.title || 'Untitled'}”`;
    toast.success(res.queued ? `Moved ${what} to ${name} · syncs when you’re back online` : `Moved ${what} to ${name}`);
    return res;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Couldn’t move the page');
    return null;
  }
}

export async function deletePage(page: PageRecord) {
  const all = [page, ...subtree(page.id)];
  await mutateMany(all.map((p) => ({ type: 'page', id: p.id, spaceId: p.spaceId, patch: { deleted: true } })));
  const r = getState().route;
  if (r.name === 'page' && all.some((p) => p.id === r.id)) navigate({ name: 'home' });
  toast(`Moved “${page.title || 'Untitled'}” to trash`, {
    action: { label: 'Undo', onClick: () => void mutateMany(all.map((p) => ({ type: 'page', id: p.id, spaceId: p.spaceId, patch: { deleted: false } }))) },
  });
}

export function togglePin(id: ID) {
  const s = selectSettings(getState());
  if (!s) return;
  const pinned = s.pinned.includes(id) ? s.pinned.filter((x) => x !== id) : [...s.pinned, id];
  void updateSettings({ pinned });
}

export async function pageToMarkdown(page: PageRecord): Promise<string> {
  const ed = await loadEditor();
  const md = ed?.editorToMarkdown ?? (await loadMarkdown())?.editorToMarkdown;
  const body = md && page.content ? md(page.content) : plainText(page.content);
  return `# ${page.title || 'Untitled'}\n\n${body}`;
}

export function plainText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as { type?: string; text?: string; content?: unknown[] };
  if (n.type === 'text') return n.text ?? '';
  const inner = (n.content ?? []).map(plainText).join(n.type === 'doc' || n.type?.endsWith('List') ? '\n' : '');
  return ['paragraph', 'heading', 'listItem', 'taskItem', 'blockquote', 'codeBlock'].includes(n.type ?? '') ? inner + '\n' : inner;
}

export async function exportMarkdown(page: PageRecord) {
  const md = await pageToMarkdown(page);
  const name = `${(page.title || 'Untitled').replace(/[\\/:*?"<>|]/g, '-')}.md`;
  const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast.success(`Exported ${name}`);
}

export async function uploadImage(spaceId: string, maxBytes = 20 * 1024 * 1024): Promise<string | null> {
  const f = (await bridge.win.pickFile({ accept: ['image/*', '.png', '.jpg', '.jpeg', '.webp', '.gif'] }))[0];
  if (!f) return null;
  if (f.bytes.byteLength > maxBytes) { toast.error('That image is too large'); return null; }
  const a = await bridge.assets.put({ spaceId, name: f.name, mime: f.mime, bytes: f.bytes });
  return a.id;
}

export async function copyText(text: string, what = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast.success(what); } catch { toast.error('Clipboard unavailable'); }
}
