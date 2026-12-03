// Generic record store with field-level last-writer-wins merge.
import type { AnyRecord, Change, Mutation, MutationResult, PageRecord, RecordType, SpaceRecord } from '@monolith/shared';
import { canon, inviteCode, merge3, MERGE_FIELDS, PROTECTED_FIELDS, sanitizeWorkspaceFeatures } from '@monolith/shared';
import { atLeast, PULL_SCOPES_SQL, roleOf, spaceWorkspaceId, userScopeOf, workspaceRoleOf, workspaceScopeOf, wsAtLeast } from './access.ts';
import { featureAllows, requireFeature } from './features.ts';
import { afterCommit, all, currentSeq, db, get, nextSeq, run, tx } from './db.ts';
import { forbidden, HttpError } from './http.ts';

export const RECORD_TYPES: readonly RecordType[] = ['workspace', 'space', 'page', 'asset', 'settings'];
const VISIBILITIES = new Set(['open', 'restricted', 'private']);

/** field -> [ts, clientId] of the winning write. */
export type FieldTs = Record<string, [number, string]>;

// Cross-space moves (moves.ts): one row per moved record, keyed by the seq the move gave it. Lets pulls hand out
// removal markers and lets stale patches addressed to the old space find the record.
db.exec(`
CREATE TABLE IF NOT EXISTS moved_records (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL,
  from_space TEXT NOT NULL,
  to_space TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS moved_records_id ON moved_records(id);
`);
const movedFrom = (id: string, spaceId: string) => !!get(`SELECT 1 AS x FROM moved_records WHERE id = ? AND from_space = ? LIMIT 1`, id, spaceId);

export interface Row {
  id: string;
  type: RecordType;
  space_id: string;
  data: string;
  field_ts: string;
  seq: number;
  updated_at: number;
  deleted: number;
}

const SKIP = new Set<string>([...PROTECTED_FIELDS, 'updatedAt', 'updatedBy']);
/** Space fields only the server may set. */
export const SPACE_SERVER_FIELDS = new Set(['inviteCode', 'ownerId', 'storage', 'workspaceId']);
/** Workspace fields only the server may set. */
export const WORKSPACE_SERVER_FIELDS = new Set(['inviteCode', 'ownerId', 'allowedEmailDomains' /* removed feature: ignored */]);
const FIELD_RE = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
const BAD_FIELDS = new Set(['__proto__', 'constructor', 'prototype']);
/** Tolerated client clock skew into the future (prevents "locking" a field with a far-future ts). */
const MAX_FUTURE_MS = 60_000;
export const SERVER_CLIENT = '~server';

// ── Change fan-out (hub subscribes) ─────────────────────────────────────────
type Listener = (changes: Change[]) => void;
const listeners = new Set<Listener>();
export const onChanges = (l: Listener) => listeners.add(l);

/** Called inside the transaction for every client-originated write (prev = null on create). */
type WriteHook = (prev: AnyRecord | null, next: AnyRecord, actorId: string) => void;
const writeHooks = new Set<WriteHook>();
export const onClientWrite = (h: WriteHook) => writeHooks.add(h);
function runWriteHooks(prev: AnyRecord | null, next: AnyRecord, actorId: string) {
  for (const h of writeHooks) {
    try {
      h(prev, next, actorId);
    } catch (e) {
      console.error('write hook failed', e);
    }
  }
}
export const broadcastChanges = (changes: Change[]) => emit(changes);
function emit(changes: Change[]) {
  if (!changes.length) return;
  afterCommit(() => {
    for (const l of listeners) l(changes);
  });
}

// ── Page bodies held as Yjs documents (ydocs.ts registers the interceptor) ──
type ContentInterceptor = (pageId: string, patch: Record<string, unknown>, prev: PageRecord, actorId: string, base?: unknown) =>
  null | 'drop' | { content: unknown };
let interceptContent: ContentInterceptor | null = null;
export const setContentInterceptor = (fn: ContentInterceptor) => { interceptContent = fn; };

// ── Row helpers ─────────────────────────────────────────────────────────────
const loadRow = (id: string) => get<Row>(`SELECT * FROM records WHERE id = ?`, id);
export const loadRecordRow = loadRow;

export function rowToRecord(row: Pick<Row, 'data' | 'seq'>): AnyRecord {
  const rec = JSON.parse(row.data) as AnyRecord;
  rec.seq = Number(row.seq);
  return rec;
}

export function getRecord(id: string): AnyRecord | null {
  const r = loadRow(id);
  return r ? rowToRecord(r) : null;
}

export function writeRow(rec: Record<string, unknown>, fts: FieldTs, seq: number, exists: boolean) {
  const { seq: _drop, ...data } = rec;
  const json = JSON.stringify(data);
  const updatedAt = Number(rec.updatedAt) || Date.now();
  const deleted = rec.deleted ? 1 : 0;
  if (exists) {
    // space_id follows the record (only a server move changes it; client patches can't touch spaceId)
    run(`UPDATE records SET data = ?, field_ts = ?, seq = ?, updated_at = ?, deleted = ?, space_id = ? WHERE id = ?`,
      json, JSON.stringify(fts), seq, updatedAt, deleted, rec.spaceId as string, rec.id as string);
  } else {
    run(`INSERT INTO records (id, type, space_id, data, field_ts, seq, updated_at, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      rec.id as string, rec.type as string, rec.spaceId as string, json, JSON.stringify(fts), seq, updatedAt, deleted);
  }
  // Mirror the access-relevant space field into the spaces table.
  if (rec.type === 'space') {
    const vis = typeof rec.visibility === 'string' && VISIBILITIES.has(rec.visibility) ? rec.visibility : 'private';
    run(`UPDATE spaces SET visibility = ? WHERE id = ?`, vis, rec.id as string);
  }
}

function patchableFields(type: RecordType, patch: Record<string, unknown>): [string, unknown][] {
  const out: [string, unknown][] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || SKIP.has(k) || BAD_FIELDS.has(k) || !FIELD_RE.test(k)) continue;
    // Space deletion is owner-only via DELETE /spaces/:id, never via a synced patch.
    if (type === 'space' && (SPACE_SERVER_FIELDS.has(k) || k === 'deleted')) continue;
    if (type === 'space' && k === 'visibility' && !(typeof v === 'string' && VISIBILITIES.has(v))) continue;
    if (type === 'workspace' && (WORKSPACE_SERVER_FIELDS.has(k) || k === 'deleted')) continue;
    // Feature toggles: known ids with boolean values only.
    if (type === 'workspace' && k === 'features') { out.push([k, sanitizeWorkspaceFeatures(v) ?? {}]); continue; }
    out.push([k, v]);
  }
  return out;
}

// Equal ts from the SAME writer: the later arrival is the later edit (MCP writes stamped in the same ms,
// or two patches of one batch), so it must win instead of being silently dropped.
const wins = (ts: number, clientId: string, cur: [number, string] | undefined) =>
  !cur || ts > cur[0] || (ts === cur[0] && clientId >= cur[1]);

/** Skews below this are treated as network jitter and ignored. */
const SKEW_IGNORE_MS = 2_000;
/**
 * Translate client wall-clock `ts` values into server time using the client's clock at send time
 * (`clientNow`). Without this, a slow client loses every field another device touched within its lag,
 * and a fast one locks fields for up to MAX_FUTURE_MS. Offline edits keep their relative order.
 */
export function correctSkew<T extends { ts: number }>(mutations: T[], clientNow: unknown): T[] {
  if (typeof clientNow !== 'number' || !Number.isFinite(clientNow)) return mutations;
  const skew = Date.now() - clientNow;
  if (Math.abs(skew) < SKEW_IGNORE_MS) return mutations;
  return mutations.map((m) => (typeof m.ts === 'number' && Number.isFinite(m.ts) ? { ...m, ts: m.ts + skew } : m));
}

// ── Space creation (POST /spaces and push of a new cloud space record) ──────
function uniqueInviteCode(): string {
  for (;;) {
    const code = inviteCode();
    if (!get(`SELECT 1 FROM spaces WHERE invite_code = ?`, code)) return code;
  }
}

export function createSpace(userId: string, input: Record<string, unknown>, ts = Date.now(), clientId = SERVER_CLIENT): SpaceRecord {
  const id = input.id as string;
  const workspaceId = typeof input.workspaceId === 'string' && input.workspaceId ? input.workspaceId : null;
  // Spaces in a workspace: creator must be a full member (not a guest). Such spaces are always cloud.
  if (workspaceId && !wsAtLeast(workspaceRoleOf(userId, workspaceId), 'member')) throw forbidden();
  if (workspaceId) requireFeature(userId, workspaceId, 'memberSpaces');
  return tx(() => {
    const now = Date.now();
    const code = uniqueInviteCode();
    run(`INSERT INTO spaces (id, owner_id, invite_code, created_at, workspace_id) VALUES (?, ?, ?, ?, ?)`, id, userId, code, now, workspaceId);
    run(`INSERT INTO members (space_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`, id, userId, now);
    const rec: Record<string, unknown> = {
      name: '', description: '', icon: null, banner: null, requireApproval: true, sortKey: 'V', deleted: false,
      visibility: 'private',
    };
    for (const [k, v] of patchableFields('space', input)) rec[k] = v;
    Object.assign(rec, {
      id, type: 'space', spaceId: id,
      createdAt: typeof input.createdAt === 'number' ? input.createdAt : now,
      createdBy: userId, updatedAt: Math.max(ts, now), updatedBy: userId,
      storage: 'cloud', ownerId: userId, inviteCode: code, workspaceId,
    });
    const fts: FieldTs = {};
    for (const k of Object.keys(rec)) fts[k] = SPACE_SERVER_FIELDS.has(k) ? [now, SERVER_CLIENT] : [ts, clientId];
    const seq = nextSeq();
    writeRow(rec, fts, seq, false);
    const out = { ...rec, seq } as unknown as SpaceRecord;
    emit([{ record: out, seq }]);
    return out;
  });
}

// ── Mutation application ────────────────────────────────────────────────────
type Outcome = { ok: true; record: AnyRecord | null; seq: number; emitted?: boolean } | { ok: false; error: NonNullable<MutationResult['error']> };

function authorize(userId: string, m: Mutation, exists: boolean): Outcome | 'create-space' | null {
  const owner = userScopeOf(m.spaceId);
  if (owner !== null) {
    if (owner !== userId) return { ok: false, error: 'forbidden' };
    if (m.type === 'space') return { ok: false, error: 'invalid' };
    if (m.type === 'settings' && m.id !== `settings:${userId}`) return { ok: false, error: 'invalid' };
    return null;
  }
  if (m.type === 'settings') return { ok: false, error: 'invalid' };
  const ws = workspaceScopeOf(m.spaceId);
  // Workspace icon/banner images: asset records in the workspace scope, written by workspace admins (who are the
  // ones allowed to edit the workspace record that references them).
  if (ws !== null && m.type === 'asset') return wsAtLeast(workspaceRoleOf(userId, ws), 'admin') ? null : { ok: false, error: 'forbidden' };
  if (m.type === 'workspace' || ws !== null) {
    if (m.type !== 'workspace' || m.spaceId !== `ws:${m.id}`) return { ok: false, error: 'invalid' };
    // Workspaces are created via POST /workspaces (server assigns owner + invite code).
    if (!exists) return { ok: false, error: 'not_found' };
    return wsAtLeast(workspaceRoleOf(userId, m.id), 'admin') ? null : { ok: false, error: 'forbidden' };
  }
  if (m.type === 'space') {
    if (m.id !== m.spaceId) return { ok: false, error: 'invalid' };
    if (!exists) {
      // A new cloud space pushed through the outbox: same as POST /spaces.
      if (get(`SELECT 1 FROM spaces WHERE id = ?`, m.id)) return { ok: false, error: 'forbidden' };
      return 'create-space';
    }
    return atLeast(roleOf(userId, m.spaceId), 'admin') ? null : { ok: false, error: 'forbidden' };
  }
  return atLeast(roleOf(userId, m.spaceId), 'editor') ? null : { ok: false, error: 'forbidden' };
}

/**
 * Workspace feature gates on page writes (members/guests; owners and admins are exempt):
 * memberDatabases = create / convert to / delete a database, memberTemplates = save a page as a template.
 */
function pageFeatureRefused(userId: string, m: Mutation, prev: PageRecord | null): boolean {
  const p = m.patch as Record<string, unknown>;
  const db = (p.kind === 'database' && prev?.kind !== 'database') || (prev?.kind === 'database' && !prev.deleted && p.deleted === true);
  const tpl = p.isTemplate === true && !prev?.isTemplate;
  if (!db && !tpl) return false;
  const ws = spaceWorkspaceId(m.spaceId);
  if (!ws) return false;
  return (db && !featureAllows(userId, ws, 'memberDatabases')) || (tpl && !featureAllows(userId, ws, 'memberTemplates'));
}

function applyOne(userId: string, m: Mutation, bases?: Map<string, unknown>): Outcome {
  if (!RECORD_TYPES.includes(m.type) || typeof m.patch !== 'object' || m.patch === null || Array.isArray(m.patch)) {
    return { ok: false, error: 'invalid' };
  }
  const row = loadRow(m.id);
  // A patch addressed to the space a record was moved out of (offline edit, or queued before the move):
  // apply it to the record where it lives now, authorized against that space.
  if (row && row.type === m.type && row.space_id !== m.spaceId && movedFrom(m.id, m.spaceId)) m = { ...m, spaceId: row.space_id };
  if (row && (row.type !== m.type || row.space_id !== m.spaceId)) return { ok: false, error: 'forbidden' };

  const auth = authorize(userId, m, !!row);
  if (auth === 'create-space') {
    const rec = createSpace(userId, { ...m.patch, id: m.id }, Math.min(m.ts, Date.now() + MAX_FUTURE_MS), m.clientId);
    return { ok: true, record: rec, seq: rec.seq, emitted: true };
  }
  if (auth) return auth;
  if (m.type === 'page' && pageFeatureRefused(userId, m, row ? (rowToRecord(row) as PageRecord) : null)) return { ok: false, error: 'forbidden' };

  const now = Date.now();
  const ts = Math.min(Number(m.ts) || now, now + MAX_FUTURE_MS);
  let fields = patchableFields(m.type, m.patch);
  // Page body with Y state: a Yjs client's snapshot is dropped; any other content write is merged into
  // the Y.Doc (so it can't overwrite what people are typing) and the merged result stored.
  // A new page has no Y state anywhere yet, even when its fields were copied from a Yjs page (duplicate,
  // template, local→cloud upload): `yjs` would make the first subscriber wait for state nobody holds.
  if (!row && m.type === 'page') fields = fields.filter(([k]) => k !== 'yjs');
  // Settings are created from defaults by a device that signed in before its first pull. Those defaults must
  // never overwrite the user's synced settings (pins, home, workspace order…): for an existing record a
  // create only fills fields it lacks; the rest count as rejected so the device receives the real record.
  let skipped = 0;
  if (row && m.type === 'settings' && typeof m.patch.createdAt === 'number') {
    const stored = JSON.parse(row.data) as Record<string, unknown>;
    const keep = fields.filter(([k]) => !(k in stored));
    skipped = fields.length - keep.length;
    fields = keep;
  }
  if (row && m.type === 'page' && interceptContent && fields.some(([k]) => k === 'content')) {
    const r = interceptContent(m.id, m.patch, rowToRecord(row) as PageRecord, userId, bases?.get(m.id));
    if (r === 'drop') fields = fields.filter(([k]) => k !== 'content');
    else if (r) fields = [...fields.filter(([k]) => k !== 'content' && k !== 'yjs'), ['content', r.content], ['yjs', true]];
  }

  if (!row) {
    const rec: Record<string, unknown> = { deleted: false };
    const fts: FieldTs = {};
    for (const [k, v] of fields) {
      rec[k] = v;
      fts[k] = [ts, m.clientId];
    }
    Object.assign(rec, {
      id: m.id, type: m.type, spaceId: m.spaceId,
      createdAt: typeof m.patch.createdAt === 'number' ? m.patch.createdAt : ts,
      createdBy: userId, updatedAt: ts, updatedBy: userId,
    });
    fts.deleted ??= [ts, m.clientId];
    const seq = nextSeq();
    writeRow(rec, fts, seq, false);
    const created = { ...rec, seq } as unknown as AnyRecord;
    runWriteHooks(null, created, userId);
    return { ok: true, record: created, seq };
  }

  const prev = rowToRecord(row);
  const rec = JSON.parse(row.data) as Record<string, unknown>;
  const fts = JSON.parse(row.field_ts) as FieldTs;
  let accepted = 0;
  let rejected = skipped;
  const base = m.base && typeof m.base === 'object' && !Array.isArray(m.base) ? m.base : null;
  for (const [k, v] of fields) {
    const writerWins = wins(ts, m.clientId, fts[k]);
    // Structured fields (row `props`, `database`, settings objects…) with the value the writer started from:
    // apply only what the writer changed, so concurrent edits of other cells / properties / views survive.
    if (base && Object.prototype.hasOwnProperty.call(base, k) && v && typeof v === 'object' && MERGE_FIELDS[m.type]?.includes(k)) {
      const merged = merge3(base[k], rec[k], v, writerWins);
      const changed = canon(merged) !== canon(rec[k]);
      if (changed) {
        rec[k] = merged;
        if (writerWins) fts[k] = [ts, m.clientId];
        accepted++;
      }
      // the writer's copy differs from the result: bump seq so it receives the merged value
      if (canon(merged) !== canon(v)) rejected++;
      continue;
    }
    if (writerWins) {
      rec[k] = v;
      fts[k] = [ts, m.clientId];
      accepted++;
    } else rejected++;
  }
  if (!accepted && !rejected) return { ok: true, record: null, seq: Number(row.seq) };
  if (accepted) {
    rec.updatedAt = Math.max(Number(rec.updatedAt) || 0, ts);
    rec.updatedBy = userId;
  }
  // Rejected fields also bump seq so the writer receives the winning state and converges.
  const seq = nextSeq();
  writeRow(rec, fts, seq, true);
  const next = { ...rec, seq } as unknown as AnyRecord;
  if (accepted) runWriteHooks(prev, next, userId);
  return { ok: true, record: next, seq };
}

export interface ApplyResult {
  results: MutationResult[];
  changes: Change[];
  cursor: number;
}

/** Applies a batch atomically-per-mutation inside one transaction, then fans out changes. */
export function applyMutations(userId: string, mutations: Mutation[], opts: { bases?: Map<string, unknown> } = {}): ApplyResult {
  return tx(() => {
    const results: MutationResult[] = [];
    const changed = new Map<string, Change>();
    const alreadyEmitted = new Set<string>();
    for (const m of mutations) {
      const prior = get<{ user_id: string; ok: number; seq: number | null; error: string | null }>(
        `SELECT user_id, ok, seq, error FROM processed_mids WHERE mid = ?`, m.mid,
      );
      if (prior) {
        results.push(prior.user_id !== userId
          ? { mid: m.mid, ok: false, error: 'conflict' }
          : prior.ok
            ? { mid: m.mid, ok: true, seq: Number(prior.seq ?? 0) }
            : { mid: m.mid, ok: false, error: (prior.error ?? 'invalid') as MutationResult['error'] });
        continue;
      }
      let out: Outcome;
      try {
        out = applyOne(userId, m, opts.bases);
      } catch (e) {
        if (e instanceof HttpError && e.status === 403) out = { ok: false, error: 'forbidden' };
        else if (e instanceof HttpError && e.status === 404) out = { ok: false, error: 'not_found' };
        else {
          console.error('mutation failed', m.id, e);
          out = { ok: false, error: 'invalid' };
        }
      }
      if (out.ok) {
        if (out.record) changed.set(out.record.id, { record: out.record, seq: out.seq });
        if (out.record && out.emitted) alreadyEmitted.add(out.record.id);
        else if (out.record) alreadyEmitted.delete(out.record.id);
        results.push({ mid: m.mid, ok: true, seq: out.seq });
      } else {
        results.push({ mid: m.mid, ok: false, error: out.error });
      }
      run(`INSERT INTO processed_mids (mid, user_id, record_id, ok, seq, error, at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        m.mid, userId, m.id, out.ok ? 1 : 0, out.ok ? out.seq : null, out.ok ? null : out.error, Date.now());
    }
    // Space creation emits itself; everything else is emitted here.
    const changes = [...changed.values()].sort((a, b) => a.seq - b.seq);
    emit(changes.filter((c) => !alreadyEmitted.has(c.record.id)));
    return { results, changes, cursor: currentSeq() };
  });
}

/** Server-authoritative write: force-sets fields (bypasses LWW), bumps seq, broadcasts. */
export function serverWrite(id: string, fields: Record<string, unknown>, opts: { touch?: boolean } = {}): AnyRecord {
  return tx(() => {
    const row = loadRow(id);
    if (!row) throw new Error(`serverWrite: ${id} not found`);
    const rec = JSON.parse(row.data) as Record<string, unknown>;
    const fts = JSON.parse(row.field_ts) as FieldTs;
    const now = Date.now();
    for (const [k, v] of Object.entries(fields)) {
      rec[k] = v;
      fts[k] = [Math.max(now, fts[k]?.[0] ?? 0), SERVER_CLIENT];
    }
    if (opts.touch !== false) rec.updatedAt = Math.max(Number(rec.updatedAt) || 0, now);
    const seq = nextSeq();
    writeRow(rec, fts, seq, true);
    const out = { ...rec, seq } as unknown as AnyRecord;
    emit([{ record: out, seq }]);
    return out;
  });
}

/**
 * serverWrite on behalf of a user (derived page content from the Y.Doc): records them as the editor and runs
 * the client-write hooks (mention notifications etc.), since Yjs edits never pass through applyOne.
 */
export function serverWriteAs(id: string, fields: Record<string, unknown>, actorId: string | null, opts: { touch?: boolean } = {}): AnyRecord {
  return tx(() => {
    const prev = getRecord(id);
    const next = serverWrite(id, actorId ? { ...fields, updatedBy: actorId } : fields, opts);
    if (actorId && prev) runWriteHooks(prev, next, actorId);
    return next;
  });
}

/** Server-side create (e.g. an asset uploaded before its record was pushed). */
export function serverCreate(rec: AnyRecord): AnyRecord {
  return tx(() => {
    const now = Date.now();
    const fts: FieldTs = {};
    for (const k of Object.keys(rec)) fts[k] = [now, SERVER_CLIENT];
    const seq = nextSeq();
    writeRow(rec as unknown as Record<string, unknown>, fts, seq, false);
    const out = { ...rec, seq } as AnyRecord;
    emit([{ record: out, seq }]);
    return out;
  });
}

// ── Pull / snapshot ─────────────────────────────────────────────────────────
const COLS = `data, seq`;

export function pull(userId: string, since: number, limit: number, spaceId?: string) {
  let rows: Pick<Row, 'data' | 'seq'>[];
  if (spaceId) {
    rows = all(`SELECT ${COLS} FROM records WHERE space_id = ? AND seq > ? ORDER BY seq LIMIT ?`, spaceId, since, limit + 1);
  } else {
    rows = all(
      `SELECT ${COLS} FROM records
        WHERE seq > ?2 AND space_id IN (${PULL_SCOPES_SQL})
        ORDER BY seq LIMIT ?3`,
      userId, since, limit + 1,
    );
  }
  const more = rows.length > limit;
  if (more) rows.length = limit;
  const changes: Change[] = rows.map((r) => ({ record: rowToRecord(r), seq: Number(r.seq) }));
  const last = changes.at(-1)?.seq;
  // Global pulls with nothing left jump to the global head; space pulls never advance past what they saw.
  const cursor = more ? last! : spaceId ? Math.max(since, last ?? 0) : Math.max(currentSeq(), since);
  if (spaceId) return { changes, cursor, more };
  return { changes, cursor, more, ...removedSince(userId, since, cursor, changes) };
}

/** Removal markers: records I could read that a move took into a space I can't read (seq in (since, cursor]). */
function removedSince(userId: string, since: number, cursor: number, changes: Change[]): { removed?: string[] } {
  if (cursor <= since) return {};
  const ids = all<{ id: string }>(
    `SELECT DISTINCT mr.id FROM moved_records mr JOIN records r ON r.id = mr.id
      WHERE mr.seq > ?2 AND mr.seq <= ?3
        AND mr.from_space IN (${PULL_SCOPES_SQL})
        AND r.space_id NOT IN (${PULL_SCOPES_SQL})`,
    userId, since, cursor,
  ).map((r) => r.id);
  if (!ids.length) return {};
  const seen = new Set(changes.map((c) => c.record.id));
  const removed = ids.filter((id) => !seen.has(id));
  return removed.length ? { removed } : {};
}

export function snapshot(spaceId: string) {
  const rows = all<Pick<Row, 'data' | 'seq'>>(`SELECT ${COLS} FROM records WHERE space_id = ? ORDER BY seq`, spaceId);
  const records = rows.map(rowToRecord);
  return { records, cursor: records.reduce((m, r) => Math.max(m, r.seq), 0) };
}

export function pruneMids() {
  run(`DELETE FROM processed_mids WHERE at < ?`, Date.now() - 7 * 24 * 3600 * 1000);
}
