// Pure helpers for the OneDrive integration (no imports: unit-tested with `npx tsx`).

/** Per linked page, kept locally on the linking device (kv `onedrive.sync`). */
export interface SyncState {
  /** Hash of the file text at the last sync (read or our own write). */
  fileHash: string;
  /** Hash of the page body rendered as markdown at the last sync. */
  mdHash: string;
  mtime: number;
  syncedAt: number;
  /** The file vanished (moved/renamed/deleted outside Monolith): stop writing until relinked. */
  missing?: boolean;
}

export type FileDecision = 'noop' | 'pull' | 'conflict';
export type LocalDecision = 'noop' | 'push' | 'conflict';

/**
 * The file changed on disk (watch event / startup check).
 * Same hash as our last sync → our own write or a touch: nothing to do. Page also changed since → conflict.
 */
export function decideOnFile(st: SyncState | undefined, fileHash: string, pageMdHash: string): FileDecision {
  if (!st) return 'pull';
  if (fileHash === st.fileHash) return 'noop';
  if (pageMdHash !== st.mdHash) return 'conflict';
  return 'pull';
}

/**
 * The page body changed in Monolith. `fileHash` = the file's current hash (null when unreadable/missing).
 * The file also changed since the last sync → conflict (Monolith's version wins, the file's is kept aside).
 */
export function decideOnLocal(st: SyncState | undefined, pageMdHash: string, fileHash: string | null): LocalDecision {
  if (st?.missing) return 'noop';
  if (st && pageMdHash === st.mdHash) return 'noop';
  if (st && fileHash !== null && fileHash !== st.fileHash) return 'conflict';
  return 'push';
}

/** Line endings / trailing whitespace don't count as edits (editors and OneDrive may rewrite them). */
export function normalizeText(s: string): string {
  return s.replace(/^﻿/, '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n+$/, '');
}

/** cyrb53 over the normalized text: fast, synchronous, collision-safe enough for change detection. */
export function hashText(s: string): string {
  const str = normalizeText(s);
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + ':' + str.length.toString(36);
}

export type FileKind = 'markdown' | 'docx' | 'image' | 'pdf' | 'other';
const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'heic', 'ico']);
export function fileKind(ext: string): FileKind {
  const e = ext.toLowerCase();
  if (e === 'md' || e === 'markdown' || e === 'txt' || e === 'mdown' || e === 'mkd') return 'markdown';
  if (e === 'docx') return 'docx';
  if (IMAGE.has(e)) return 'image';
  if (e === 'pdf') return 'pdf';
  return 'other';
}

/** "Notes.md" → "Notes". */
export function titleFromName(name: string): string {
  const i = name.lastIndexOf('.');
  return (i > 0 ? name.slice(0, i) : name).trim() || 'Untitled';
}

/** Windows paths compare case-insensitively; normalize separators too. */
export function samePath(a: string, b: string): boolean {
  return a.replace(/\//g, '\\').toLowerCase() === b.replace(/\//g, '\\').toLowerCase();
}

/** Path segments below `root` for breadcrumbs: root itself → []. */
export function relativeSegments(root: string, path: string): string[] {
  const r = root.replace(/[\\/]+$/, '');
  if (samePath(r, path)) return [];
  if (!path.toLowerCase().startsWith(r.toLowerCase() + '\\') && !path.toLowerCase().startsWith(r.toLowerCase() + '/')) return [];
  return path.slice(r.length + 1).split(/[\\/]/).filter(Boolean);
}

export function joinPath(root: string, segs: string[]): string {
  return [root.replace(/[\\/]+$/, ''), ...segs].join('\\');
}

export function parentPath(path: string): string {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  return i > 0 ? path.slice(0, i) : path;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Simple case/diacritic-insensitive filter over names. */
export function matchesFilter(name: string, q: string): boolean {
  const f = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const n = f(name);
  return f(q).split(/\s+/).filter(Boolean).every((w) => n.includes(w));
}
