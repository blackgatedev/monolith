// Drag-and-drop Markdown import onto the app window (Tauri runs with dragDropEnabled=false, so HTML5 file
// drops reach the webview). Tiny on purpose: the importer itself loads on the first drop.
//   · .md/.markdown files: imported wherever they land (even on the editor, which would otherwise attach them)
//   · a folder, or .txt files: imported when dropped outside the editor
// Everything else (images on the editor, banners, file properties…) is left to the existing drop targets.
import type { ImportFile } from './importCore';

const MD = /\.(md|markdown|mdown|mkd)$/i;
const TEXT = /\.txt$/i;
const KEEP = /\.(md|markdown|mdown|mkd|txt|png|jpe?g|gif|webp|svg|bmp|avif)$/i;
const MAX_FILES = 5000;

const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
const inEditor = (t: EventTarget | null) => t instanceof Element && !!t.closest('.ProseMirror, [contenteditable="true"], input, textarea');

async function collect(entries: FileSystemEntry[], loose: File[]): Promise<{ files: ImportFile[]; folder: string | null }> {
  const out: ImportFile[] = [];
  const readFile = (e: FileSystemFileEntry) => new Promise<File>((res, rej) => e.file(res, rej));
  const readDir = (d: FileSystemDirectoryEntry) => new Promise<FileSystemEntry[]>((res) => {
    const r = d.createReader();
    const all: FileSystemEntry[] = [];
    const next = () => r.readEntries((batch) => { if (!batch.length) res(all); else { all.push(...batch); next(); } }, () => res(all));
    next();
  });
  const visit = async (e: FileSystemEntry, prefix: string, depth: number): Promise<void> => {
    if (out.length >= MAX_FILES || depth > 16) return;
    if (e.isFile) {
      if (!KEEP.test(e.name)) return;
      const f = await readFile(e as FileSystemFileEntry);
      out.push({ path: prefix + e.name, bytes: new Uint8Array(await f.arrayBuffer()), mime: f.type });
    } else if (e.isDirectory && !e.name.startsWith('.') && e.name !== 'node_modules') {
      for (const c of await readDir(e as FileSystemDirectoryEntry)) await visit(c, prefix + e.name + '/', depth + 1);
    }
  };
  if (entries.length) for (const e of entries) await visit(e, '', 0);
  else for (const f of loose) if (KEEP.test(f.name)) out.push({ path: f.name, bytes: new Uint8Array(await f.arrayBuffer()), mime: f.type });
  // One dropped folder → one page named after it, paths relative to it.
  const folder = entries.length === 1 && entries[0]!.isDirectory ? entries[0]!.name : null;
  if (folder) for (const f of out) f.path = f.path.slice(folder.length + 1);
  return { files: out, folder };
}

function onDragOver(e: DragEvent) {
  if (e.defaultPrevented || !hasFiles(e) || inEditor(e.target)) return;
  e.preventDefault(); // allow the drop; `onDrop` decides whether it's ours
  e.dataTransfer!.dropEffect = 'copy';
}

function onDrop(e: DragEvent) {
  const dt = e.dataTransfer;
  if (!dt || !hasFiles(e)) return;
  // DataTransfer is only readable during the event: grab entries and files synchronously.
  const entries = [...dt.items].map((i) => (i.kind === 'file' ? i.webkitGetAsEntry?.() ?? null : null)).filter((x): x is FileSystemEntry => !!x);
  const loose = [...dt.files];
  const names = entries.length ? entries.map((x) => x.name) : loose.map((f) => f.name);
  const dirs = entries.some((x) => x.isDirectory);
  const allMd = !dirs && names.length > 0 && names.every((n) => MD.test(n));
  const textish = !dirs && names.length > 0 && names.every((n) => MD.test(n) || TEXT.test(n));
  const editor = inEditor(e.target);
  if (!(allMd || (!editor && (dirs || textish)))) return;
  if (!allMd && e.defaultPrevented) return;
  e.preventDefault();
  e.stopPropagation();
  void (async () => {
    const dropped = await collect(entries, loose);
    const m = await import('./importers');
    const res = await m.importDroppedFiles(dropped);
    if (!res && dirs) (await import('@/ui/Toast')).toast.error('No Markdown files in that folder');
  })().catch((err) => {
    console.error('[import] drop failed', err);
    void import('@/ui/Toast').then((t) => t.toast.error('Couldn’t import those files'));
  });
}

let installed = false;
/** Window-level listeners (capture for drop, so .md files beat the editor's own file-drop handling). */
export function installMarkdownDrop(): () => void {
  if (installed) return () => {};
  installed = true;
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('drop', onDrop, true);
  return () => {
    installed = false;
    window.removeEventListener('dragover', onDragOver);
    window.removeEventListener('drop', onDrop, true);
  };
}
