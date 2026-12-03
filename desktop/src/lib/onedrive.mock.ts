// In-browser stand-in for `bridge.onedrive` (vite dev without Rust): a small fake OneDrive tree in memory.
// Dev hook: `__mnOneDrive.edit(path, text)` simulates an edit made outside Monolith (fires onChange).
import type { MonolithBridge, OneDriveChange, OneDriveEntry, OneDriveStat } from '@monolith/shared';

const ROOT = 'C:\\Users\\John\\OneDrive';
const BIZ = 'C:\\Users\\John\\OneDrive - Example Co';
const SP = 'C:\\Users\\John\\Example Co\\Design Team - Documents';
const enc = new TextEncoder();

interface Node { dir: boolean; bytes?: Uint8Array; mtime: number; cloudOnly?: boolean }
const files = new Map<string, Node>();
const t0 = Date.now() - 86_400_000 * 3;
const dir = (p: string) => files.set(p, { dir: true, mtime: t0 });
const file = (p: string, text: string, extra: Partial<Node> = {}) => files.set(p, { dir: false, bytes: enc.encode(text), mtime: t0 + files.size * 60_000, ...extra });

dir(ROOT); dir(`${ROOT}\\Documents`); dir(`${ROOT}\\Documents\\Notes`); dir(`${ROOT}\\Pictures`); dir(`${ROOT}\\School`);
file(`${ROOT}\\Documents\\Notes\\Reading list.md`, '# Reading list\n\n- [ ] The Pragmatic Programmer\n- [x] Designing Data-Intensive Applications\n\n> Read one chapter a day.\n');
file(`${ROOT}\\Documents\\Notes\\Ideas.md`, '## Ideas\n\nA **calm** notes app that syncs with OneDrive.\n\n1. Local first\n2. Fast\n');
file(`${ROOT}\\Documents\\Notes\\scratch.txt`, 'plain text scratch pad\nsecond line\n');
file(`${ROOT}\\Documents\\Resume.docx`, 'not really a docx', { cloudOnly: true });
file(`${ROOT}\\Documents\\Budget.xlsx`, 'xlsx', { cloudOnly: true });
file(`${ROOT}\\Documents\\Lease.pdf`, '%PDF-1.4 mock');
file(`${ROOT}\\Pictures\\dunes.jpg`, 'jpg');
file(`${ROOT}\\School\\Lecture 4.md`, '# Lecture 4\n\nEntropy is a measure of uncertainty.\n');
dir(BIZ); dir(`${BIZ}\\Projects`);
file(`${BIZ}\\Projects\\Roadmap.md`, '# Roadmap\n\n- Q1: ship sync\n- Q2: mobile\n');
dir(SP); file(`${SP}\\Brand guidelines.md`, '# Brand guidelines\n\nUse the spark sparingly.\n');

const parentOf = (p: string) => p.slice(0, p.lastIndexOf('\\'));
const nameOf = (p: string) => p.slice(p.lastIndexOf('\\') + 1);
const inside = (p: string) => [ROOT, BIZ, SP].some((r) => p === r || p.startsWith(`${r}\\`)) && !p.split('\\').includes('..');
const subs = new Set<(e: OneDriveChange) => void>();
let watched = new Set<string>();

function guard(p: string) { if (!inside(p)) throw new Error('Path is outside your OneDrive folder.'); }
function stat(p: string): OneDriveStat {
  const n = files.get(p);
  return { path: p, exists: !!n, size: n?.bytes?.byteLength ?? 0, mtime: n?.mtime ?? 0 };
}

export function createMockOneDrive(): MonolithBridge['onedrive'] {
  const api: MonolithBridge['onedrive'] = {
    async roots() {
      return [{ id: 'personal', label: 'Personal', kind: 'personal', path: ROOT }, { id: 'business1', label: 'Example Co', kind: 'business', path: BIZ }, { id: 'sp:business1:design', label: 'Design Team - Documents', kind: 'sharepoint', path: SP, group: 'Example Co' }];
    },
    async list(path) {
      guard(path);
      const out: OneDriveEntry[] = [];
      for (const [p, n] of files) {
        if (p === path || parentOf(p) !== path) continue;
        const name = nameOf(p);
        out.push({ name, path: p, isDir: n.dir, size: n.bytes?.byteLength ?? 0, mtime: n.mtime, ext: n.dir ? '' : (name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''), cloudOnly: !!n.cloudOnly });
      }
      return out.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    },
    async stat(path) { guard(path); return stat(path); },
    async read(path) {
      guard(path);
      const n = files.get(path);
      if (!n || n.dir) throw new Error('That file or folder doesn’t exist anymore.');
      n.cloudOnly = false;
      return n.bytes ?? new Uint8Array();
    },
    async write(path, bytes) {
      guard(path);
      if (!files.get(parentOf(path))?.dir) throw new Error('parent is not a folder');
      files.set(path, { dir: false, bytes: bytes.slice(), mtime: Date.now() });
      return stat(path);
    },
    async watch(paths) { watched = new Set(paths.filter((p) => files.has(p))); return watched.size; },
    onChange(cb) { subs.add(cb); return () => { subs.delete(cb); }; },
    async reveal(path) { guard(path); console.info('[onedrive mock] reveal', path); },
    async open(path) { guard(path); console.info('[onedrive mock] open', path); },
  };
  if (typeof window !== 'undefined') {
    (window as unknown as { __mnOneDrive?: unknown }).__mnOneDrive = {
      files,
      edit(path: string, text: string) {
        files.set(path, { dir: false, bytes: enc.encode(text), mtime: Date.now() });
        if (watched.has(path)) for (const s of subs) s({ ...stat(path) });
      },
    };
  }
  return api;
}
