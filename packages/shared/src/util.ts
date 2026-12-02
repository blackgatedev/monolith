import type { HomeConfig, ID, PageRecord, SettingsRecord, SpaceRecord, StorageMode } from './types';

const ALPHA = 'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict';
export function newId(size = 21): ID {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  let id = '';
  for (let i = 0; i < size; i++) id += ALPHA[bytes[i]! & 63];
  return id;
}

export function inviteCode(): string {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = crypto.getRandomValues(new Uint8Array(8));
  let s = '';
  for (let i = 0; i < 8; i++) s += A[b[i]! % A.length];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

// ── Fractional indexing (base62, lexicographic) ─────────────────────────────
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = a ? DIGITS.indexOf(a[0]!) : 0;
  const db = b !== null ? DIGITS.indexOf(b[0]!) : DIGITS.length;
  if (db - da > 1) return DIGITS[Math.round((da + db) / 2)]!;
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[da]! + midpoint(a.slice(1), null);
}
/** Returns a sort key strictly between a and b (null = open end). Keys compare with plain < on strings. */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null && b !== null && a >= b) throw new Error('keyBetween: a >= b');
  return midpoint(a ?? '', b);
}
export function keysAfter(a: string | null, n: number): string[] {
  const out: string[] = [];
  let k = a;
  for (let i = 0; i < n; i++) out.push((k = keyBetween(k, null)));
  return out;
}

// ── Factories ───────────────────────────────────────────────────────────────
export function defaultHome(): HomeConfig {
  return {
    banner: { type: 'preset', name: 'dune' },
    eyebrow: 'Good {timeOfDay}, {firstName}',
    title: 'Your workspace.',
    quickActions: ['blank', 'database', 'calendar', 'board', 'todo', 'bugs'],
    widgets: [
      { id: 'w-pinned', type: 'pinned', column: 'main' },
      { id: 'w-recent', type: 'recent', column: 'main' },
      { id: 'w-today', type: 'today', column: 'side' },
      { id: 'w-capture', type: 'quickCapture', column: 'side' },
      { id: 'w-upcoming', type: 'upcoming', column: 'side' },
      { id: 'w-ai', type: 'aiActivity', column: 'side' },
    ],
  };
}

export function newSpace(p: { name: string; storage: StorageMode; userId: ID; sortKey?: string }): SpaceRecord {
  const id = newId();
  const now = Date.now();
  return {
    id, type: 'space', spaceId: id, createdAt: now, updatedAt: now, createdBy: p.userId, updatedBy: p.userId,
    deleted: false, seq: 0, name: p.name, description: '', icon: null, banner: null, storage: p.storage,
    ownerId: p.userId, inviteCode: null, requireApproval: true, sortKey: p.sortKey ?? keyBetween(null, null),
  };
}

export function newPage(p: Partial<PageRecord> & { spaceId: string; userId: ID }): PageRecord {
  const now = Date.now();
  const { userId, ...rest } = p;
  return {
    id: newId(), type: 'page', createdAt: now, updatedAt: now, createdBy: userId, updatedBy: userId,
    deleted: false, seq: 0, parentId: null, kind: 'page', title: '', icon: null, banner: null, content: null,
    database: null, props: {}, sortKey: keyBetween(null, null), fullWidth: false, font: 'sans', template: null,
    ...rest,
  };
}

export function defaultSettings(userId: ID): SettingsRecord {
  const now = Date.now();
  return {
    id: `settings:${userId}`, type: 'settings', spaceId: `user:${userId}`, createdAt: now, updatedAt: now,
    createdBy: userId, updatedBy: userId, deleted: false, seq: 0, home: defaultHome(), pinned: [], recent: [],
    theme: { accent: '#ffffff', density: 'comfortable', reduceMotion: false, introEnabled: true },
    inboxDatabaseId: null, google: { calendarDatabaseId: null, calendarIds: ['primary'] },
  };
}

export function userScope(userId: ID) { return `user:${userId}`; }

/** Fields that are never patchable by clients. */
export const PROTECTED_FIELDS = ['id', 'type', 'spaceId', 'createdAt', 'createdBy', 'seq'] as const;
