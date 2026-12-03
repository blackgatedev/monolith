// Markdown import, bound to the app (store writes, assets, pickers, toasts). The conversion itself is
// importCore.ts (pure). Reusable entry points (the OneDrive integration calls these):
//   importMarkdownFiles(files, { spaceId, parentId?, rootTitle? })  → root pages created
//   importMarkdownText(text, { spaceId, parentId?, name? })         → the page created
// UI entry points: pickAndImportMarkdown / pickAndImportFolder (space menu, command palette) and
// importDroppedFiles (drag-and-drop, see dropImport.ts).
import type { ID, PageRecord } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { getState, mutateMany, navigate, selectChildren } from '@/store';
import { dismiss, toast } from '@/ui/Toast';
import { currentSpaceId } from './actions';
import { buildMarkdownImport, IMAGE_EXTS, isImagePath, isMarkdownPath, MARKDOWN_EXTS, type ImportFile, type ImportResult } from './importCore';

export type { ImportFile, ImportResult } from './importCore';
export { buildMarkdownImport, parseMarkdownDocument, splitFrontMatter, isMarkdownPath, isImagePath } from './importCore';

export interface ImportTarget {
  spaceId: string;
  parentId?: ID | null;
  /** Wrap the import in one page with this title (folder imports). */
  rootTitle?: string;
  /** Open the (first) imported page afterwards. Default: true when exactly one root page was created. */
  open?: boolean;
  /** Show a toast with the count. Default true. */
  toast?: boolean;
}

const WRITE_CHUNK = 200;

async function canWrite(spaceId: string): Promise<boolean> {
  const sp = getState().records.get(spaceId);
  if (sp?.type !== 'space' || sp.storage !== 'cloud') return true;
  const { useSyncStore } = await import('@/lib/sync');
  return useSyncStore.getState().roles[spaceId] !== 'viewer';
}

function existingTitles(spaceId: string): Map<string, ID> {
  const m = new Map<string, ID>();
  for (const r of getState().records.values()) {
    if (r.type === 'page' && !r.deleted && r.spaceId === spaceId && r.title) {
      const k = r.title.toLowerCase();
      if (!m.has(k)) m.set(k, r.id);
    }
  }
  return m;
}

/** Import Markdown files (and the images they reference, matched by relative path) as new pages. */
export async function importMarkdownFiles(files: (ImportFile | { name: string; text?: string; bytes?: Uint8Array; mime?: string })[], target: ImportTarget): Promise<ImportResult> {
  const input: ImportFile[] = files.map((f) => ('path' in f ? f : { path: f.name, text: f.text, bytes: f.bytes, mime: f.mime }));
  if (!input.some((f) => isMarkdownPath(f.path))) {
    if (target.toast !== false) toast.error('No Markdown files to import');
    return { pages: [], roots: [], assets: 0, warnings: [] };
  }
  if (!(await canWrite(target.spaceId))) {
    if (target.toast !== false) toast.error('You can only view this space');
    return { pages: [], roots: [], assets: 0, warnings: [] };
  }
  const parentId = target.parentId ?? null;
  const siblings = selectChildren(getState(), target.spaceId, parentId);
  const res = await buildMarkdownImport(input, { spaceId: target.spaceId, parentId, rootTitle: target.rootTitle, afterSortKey: siblings[siblings.length - 1]?.sortKey ?? null }, {
    userId: getState().session?.user.id ?? 'local',
    putAsset: (a) => bridge.assets.put(a),
    existingTitles: existingTitles(target.spaceId),
  });
  // Parents before children (buildMarkdownImport orders them so); full records = creates, bodies pass through.
  for (let i = 0; i < res.pages.length; i += WRITE_CHUNK) {
    await mutateMany(res.pages.slice(i, i + WRITE_CHUNK).map((p) => ({ type: 'page', id: p.id, spaceId: p.spaceId, patch: p as unknown as Record<string, unknown> })));
  }
  if (res.warnings.length) console.warn('[import] ', res.warnings.join('\n'));
  if (res.pages.length) {
    const tree = await import('./treeState');
    tree.setExpanded(`space:${target.spaceId}`, true);
    if (parentId) tree.setExpanded(parentId, true);
    if (target.rootTitle && res.roots[0]) tree.setExpanded(res.roots[0].id, true);
    const open = target.open ?? res.roots.length === 1;
    if (open && res.roots[0]) navigate({ name: 'page', id: res.roots[0].id });
  }
  if (target.toast !== false && res.pages.length) {
    const n = res.pages.length;
    const missing = res.warnings.filter((w) => w.startsWith('Image not found')).length;
    toast.success(`Imported ${n} page${n === 1 ? '' : 's'}` + (res.assets ? ` · ${res.assets} image${res.assets === 1 ? '' : 's'}` : '') + (missing ? ` · ${missing} image${missing === 1 ? '' : 's'} missing` : ''));
  }
  return res;
}

/** Import one Markdown document as a page. `name` (a file name or title) is the fallback title. */
export async function importMarkdownText(text: string, target: ImportTarget & { name?: string }): Promise<PageRecord | null> {
  const name = (target.name ?? 'Untitled').replace(/\.(md|markdown|txt)$/i, '');
  const res = await importMarkdownFiles([{ path: `${name.replace(/[\\/]/g, '-') || 'Untitled'}.md`, text }], { ...target, rootTitle: undefined });
  return res.roots[0] ?? null;
}

async function targetFor(t?: Partial<ImportTarget>): Promise<ImportTarget> {
  return { ...t, spaceId: t?.spaceId ?? (await currentSpaceId()), parentId: t?.parentId ?? null };
}

/** File picker → import (several .md files). */
export async function pickAndImportMarkdown(t?: Partial<ImportTarget>): Promise<ImportResult | null> {
  const picked = await bridge.win.pickFile({ accept: MARKDOWN_EXTS.map((e) => `.${e}`), multiple: true });
  if (!picked.length) return null;
  return importMarkdownFiles(picked.map((f) => ({ path: f.name, bytes: f.bytes, mime: f.mime })), await targetFor(t));
}

/** Folder picker → import with hierarchy (subfolders → nested pages) and local images. */
export async function pickAndImportFolder(t?: Partial<ImportTarget>): Promise<ImportResult | null> {
  let picked: Awaited<ReturnType<typeof bridge.win.pickFolder>>;
  try {
    picked = await bridge.win.pickFolder({ accept: [...MARKDOWN_EXTS, ...IMAGE_EXTS].map((e) => `.${e}`) });
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Couldn’t read that folder');
    return null;
  }
  if (!picked) return null;
  if (!picked.files.some((f) => isMarkdownPath(f.path))) { toast.error(`No Markdown files in “${picked.name}”`); return null; }
  if (picked.truncated) toast('That folder is very large: only part of it was imported');
  const id = toast(`Importing “${picked.name}”…`, { duration: 120_000 });
  try {
    return await importMarkdownFiles(picked.files.map((f) => ({ path: f.path, bytes: f.bytes, mime: f.mime })), { ...(await targetFor(t)), rootTitle: picked.name });
  } finally { dismiss(id); }
}

// ── Drag and drop ───────────────────────────────────────────────────────────
/** Import whatever Markdown (files or one folder) was dropped onto the window into the current space. */
export async function importDroppedFiles(dt: { files: ImportFile[]; folder: string | null }, t?: Partial<ImportTarget>) {
  if (!dt.files.some((f) => isMarkdownPath(f.path))) return null;
  return importMarkdownFiles(dt.files, { ...(await targetFor(t)), rootTitle: dt.folder ?? undefined });
}
