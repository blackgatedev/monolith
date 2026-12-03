import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { config } from './config.ts';

export const db = new DatabaseSync(config.dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  PRAGMA temp_store = MEMORY;
  PRAGMA cache_size = -65536;
`);

const SCHEMA_VERSION = 1;

db.exec(`
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
INSERT OR IGNORE INTO meta (k, v) VALUES ('seq', 0), ('schema', ${SCHEMA_VERSION});

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  avatar_asset_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  replaced_by TEXT
);
CREATE INDEX IF NOT EXISTS refresh_family ON refresh_tokens(family_id);
CREATE INDEX IF NOT EXISTS refresh_user ON refresh_tokens(user_id);

CREATE TABLE IF NOT EXISTS personal_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS pat_user ON personal_tokens(user_id);

-- Server-controlled facts about cloud spaces (the synced record mirrors these).
CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  invite_code TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS members (
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','editor','viewer')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, user_id)
);
CREATE INDEX IF NOT EXISTS members_user ON members(user_id);

CREATE TABLE IF NOT EXISTS join_requests (
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, user_id)
);

CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  space_id TEXT NOT NULL,
  data TEXT NOT NULL,
  field_ts TEXT NOT NULL,
  seq INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS records_seq ON records(seq);
CREATE INDEX IF NOT EXISTS records_space_seq ON records(space_id, seq);
CREATE INDEX IF NOT EXISTS records_space_type ON records(space_id, type);

CREATE TABLE IF NOT EXISTS processed_mids (
  mid TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  record_id TEXT,
  ok INTEGER NOT NULL,
  seq INTEGER,
  error TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mids_at ON processed_mids(at);
`);

// ── Wave 2: workspaces, notifications ───────────────────────────────────────
db.exec(`
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  invite_code TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','member','guest')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS wsm_user ON workspace_members(user_id);
CREATE TABLE IF NOT EXISTS workspace_requests (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE TABLE IF NOT EXISTS workspace_invites (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS wsi_user ON workspace_invites(user_id);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX IF NOT EXISTS notif_user ON notifications(user_id, created_at);
-- One row per signed-in device (= refresh-token family).
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  platform TEXT NOT NULL,
  app_version TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  last_activity TEXT
);
CREATE INDEX IF NOT EXISTS devices_user ON devices(user_id);
`);

function addColumn(table: string, col: string, ddl: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}
addColumn('spaces', 'workspace_id', `workspace_id TEXT REFERENCES workspaces(id)`);
addColumn('spaces', 'visibility', `visibility TEXT NOT NULL DEFAULT 'private'`);
db.exec(`CREATE INDEX IF NOT EXISTS spaces_ws ON spaces(workspace_id)`);

// ── Prepared statement cache ────────────────────────────────────────────────
const cache = new Map<string, StatementSync>();
export function q(sql: string): StatementSync {
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    cache.set(sql, s);
  }
  return s;
}

export function get<T>(sql: string, ...params: (string | number | null)[]): T | undefined {
  return q(sql).get(...params) as T | undefined;
}
export function all<T>(sql: string, ...params: (string | number | null)[]): T[] {
  return q(sql).all(...params) as T[];
}
export function run(sql: string, ...params: (string | number | null)[]) {
  return q(sql).run(...params);
}

let depth = 0;
let pending: (() => void)[] = [];

/** Run `fn` after the current transaction commits (immediately if none is open). */
export function afterCommit(fn: () => void) {
  if (depth > 0) pending.push(fn);
  else fn();
}

/** Synchronous transaction (nested calls join the outer one). */
export function tx<T>(fn: () => T): T {
  if (depth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  depth++;
  let out: T;
  try {
    out = fn();
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    pending = [];
    throw e;
  } finally {
    depth--;
  }
  const run = pending;
  pending = [];
  for (const cb of run) {
    try {
      cb();
    } catch (e) {
      console.error('afterCommit hook failed', e);
    }
  }
  return out;
}

export function nextSeq(): number {
  const row = get<{ v: number }>(`UPDATE meta SET v = v + 1 WHERE k = 'seq' RETURNING v`);
  return Number(row!.v);
}
export function currentSeq(): number {
  return Number(get<{ v: number }>(`SELECT v FROM meta WHERE k = 'seq'`)!.v);
}

export function dbSizeBytes(): number {
  const r = get<{ s: number }>(`SELECT page_count * page_size AS s FROM pragma_page_count(), pragma_page_size()`);
  return Number(r?.s ?? 0);
}

// ── AI sessions (persisted presence history) ────────────────────────────────
db.exec(`
CREATE TABLE IF NOT EXISTS ai_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent TEXT NOT NULL,
  page_id TEXT,
  space_id TEXT,
  workspace_id TEXT,
  data TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX IF NOT EXISTS ai_user_agent ON ai_sessions(user_id, agent);
CREATE INDEX IF NOT EXISTS ai_page ON ai_sessions(page_id);
CREATE INDEX IF NOT EXISTS ai_workspace ON ai_sessions(workspace_id);
CREATE INDEX IF NOT EXISTS ai_updated ON ai_sessions(updated_at);
`);
// Session visibility (AiSession.scope). Older rows keep their old visibility: space/workspace → 'workspace', else private.
addColumn('ai_sessions', 'scope', `scope TEXT`);
db.exec(`
UPDATE ai_sessions SET scope = CASE WHEN space_id IS NOT NULL OR workspace_id IS NOT NULL THEN 'workspace' ELSE 'owner' END WHERE scope IS NULL;
UPDATE ai_sessions SET data = json_set(data, '$.scope', scope) WHERE json_extract(data, '$.scope') IS NULL;
`);

// Email-domain auto-join was removed from the contract: strip the field from stored workspace records.
db.exec(`
UPDATE records SET data = json_remove(data, '$.allowedEmailDomains'), field_ts = json_remove(field_ts, '$.allowedEmailDomains')
 WHERE type = 'workspace' AND json_type(data, '$.allowedEmailDomains') IS NOT NULL;
`);

// ── Membership version: bumped by triggers on any membership/user change (cache invalidation) ──
db.exec(`INSERT OR IGNORE INTO meta (k, v) VALUES ('mver', 0);`);
for (const t of ['members', 'workspace_members', 'users']) {
  for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS mver_${t}_${op.toLowerCase()} AFTER ${op} ON ${t}
             BEGIN UPDATE meta SET v = v + 1 WHERE k = 'mver'; END;`);
  }
}
// Implicit access also changes with space visibility/workspace, workspace deletion and the workspace's openSpaceRole.
db.exec(`
CREATE TRIGGER IF NOT EXISTS mver_spaces_access AFTER UPDATE OF visibility, workspace_id, deleted ON spaces
  BEGIN UPDATE meta SET v = v + 1 WHERE k = 'mver'; END;
CREATE TRIGGER IF NOT EXISTS mver_workspaces_deleted AFTER UPDATE OF deleted ON workspaces
  BEGIN UPDATE meta SET v = v + 1 WHERE k = 'mver'; END;
CREATE TRIGGER IF NOT EXISTS mver_ws_open_role AFTER UPDATE OF data ON records
  WHEN NEW.type = 'workspace' AND json_extract(NEW.data, '$.openSpaceRole') IS NOT json_extract(OLD.data, '$.openSpaceRole')
  BEGIN UPDATE meta SET v = v + 1 WHERE k = 'mver'; END;
`);
export const membershipVersion = () => Number(get<{ v: number }>(`SELECT v FROM meta WHERE k = 'mver'`)!.v);

/** Memoize a membership-derived value; entries are dropped whenever membership changes. */
export function memberCache<T>() {
  let ver = -1;
  const map = new Map<string, T>();
  return (key: string, compute: () => T): T => {
    const v = membershipVersion();
    if (v !== ver) {
      map.clear();
      ver = v;
    }
    let hit = map.get(key);
    if (hit === undefined) {
      hit = compute();
      if (map.size > 10_000) map.clear();
      map.set(key, hit);
    }
    return hit;
  };
}
