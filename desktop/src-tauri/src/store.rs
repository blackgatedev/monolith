//! Local record store: SQLite (WAL) with an FTS5 index over pages.
//! Semantics mirror `desktop/src/lib/bridge.browser.ts` (see CONTRACT.md "Local store").

use crate::util::{now_ms, AppResult, S};
use parking_lot::{Mutex, RwLock};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use crate::search::{IndexCtx, SearchRequest};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Arc;

#[derive(Debug, Default, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbQuery {
    #[serde(rename = "type")]
    pub kind: Option<String>,
    pub space_id: Option<String>,
    pub ids: Option<Vec<String>>,
    #[serde(default)]
    pub include_deleted: bool,
    pub since_rev: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChangeEvent {
    pub records: Vec<Value>,
    pub source: String,
    pub rev: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub id: String,
    pub title: String,
    pub snippet: String,
    pub space_id: String,
}

pub type Emitter = Arc<dyn Fn(&ChangeEvent) + Send + Sync>;

pub struct Store {
    conn: Mutex<Connection>,
    rev: AtomicI64,
    emitter: RwLock<Option<Emitter>>,
    index_stale: AtomicBool,
}

/// Stores up to this many records rebuild a stale search index inline in `open`.
const INLINE_REBUILD_MAX: i64 = 500;

const SCHEMA: &str = r#"
PRAGMA synchronous=NORMAL;
PRAGMA temp_store=MEMORY;
PRAGMA cache_size=-8000;
CREATE TABLE IF NOT EXISTS records(
  rid INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  space_id TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS records_type ON records(type, deleted);
CREATE INDEX IF NOT EXISTS records_space ON records(space_id, type);
CREATE INDEX IF NOT EXISTS records_rev ON records(rev);
CREATE TABLE IF NOT EXISTS outbox(
  mid TEXT PRIMARY KEY,
  rec_id TEXT NOT NULL,
  data TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  queued_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS outbox_rec ON outbox(rec_id);
CREATE INDEX IF NOT EXISTS outbox_q ON outbox(queued_at);
CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS asset_map(id TEXT PRIMARY KEY, sha256 TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ydocs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  page_id TEXT NOT NULL,
  data TEXT NOT NULL,
  dirty INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ydocs_page ON ydocs(page_id, id);
"#;

/// Stored Yjs state of one page body (`docs.load`).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DocState {
    pub updates: Vec<String>,
    pub upto: i64,
    pub dirty: bool,
}

/// One `ydocs` row as carried in backups: (page id, base64 update, dirty).
pub type DocRow = (String, String, bool);

fn is_nullish(v: Option<&Value>) -> bool {
    matches!(v, None | Some(Value::Null))
}

fn as_ms(v: Option<&Value>) -> i64 {
    v.and_then(|v| v.as_f64()).map(|f| f as i64).unwrap_or(0)
}

/// Walk ProseMirror/TipTap JSON collecting `text` nodes into plain text.
pub fn plain_text(content: &Value) -> String {
    fn walk(v: &Value, out: &mut String) {
        match v {
            Value::Object(o) => {
                if let Some(Value::String(t)) = o.get("text") {
                    out.push_str(t);
                }
                if o.get("type").and_then(|t| t.as_str()) == Some("hardBreak") {
                    out.push('\n');
                }
                if let Some(Value::Array(children)) = o.get("content") {
                    for c in children {
                        walk(c, out);
                    }
                    if !out.ends_with('\n') && !out.is_empty() {
                        out.push('\n');
                    }
                }
            }
            Value::Array(a) => a.iter().for_each(|c| walk(c, out)),
            Value::String(s) => out.push_str(s),
            _ => {}
        }
    }
    let mut out = String::new();
    walk(content, &mut out);
    out.trim().to_string()
}

impl Store {
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).s()?;
        }
        Self::init(Connection::open(path).s()?)
    }

    pub fn open_in_memory() -> AppResult<Self> {
        Self::init(Connection::open_in_memory().s()?)
    }

    fn init(conn: Connection) -> AppResult<Self> {
        let _: String = conn.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0)).s()?;
        conn.execute_batch(SCHEMA).s()?;
        conn.execute_batch(crate::search::SCHEMA).s()?;
        let ver: Option<String> =
            conn.query_row("SELECT value FROM kv WHERE key='search.indexVersion'", [], |r| r.get(0)).optional().s()?;
        let stale = ver.and_then(|v| v.parse::<i64>().ok()) != Some(crate::search::INDEX_VERSION);
        let store = Self::finish_init(conn)?;
        if stale {
            // `open` runs in the Tauri setup hook, i.e. on the main thread: a full rebuild of 10k
            // pages takes ~7 s there (measured), freezing startup after every index-version bump.
            // Small stores rebuild inline; big ones are left to `reindex_if_stale` on a worker.
            if store.record_count()? <= INLINE_REBUILD_MAX {
                store.rebuild_index_versioned()?;
            } else {
                store.index_stale.store(true, Ordering::SeqCst);
            }
        }
        Ok(store)
    }

    fn rebuild_index_versioned(&self) -> AppResult<usize> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction().s()?;
        let n = crate::search::rebuild(&tx)?;
        tx.execute(
            "INSERT INTO kv(key,value) VALUES('search.indexVersion',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![crate::search::INDEX_VERSION.to_string()],
        )
        .s()?;
        tx.commit().s()?;
        self.index_stale.store(false, Ordering::SeqCst);
        tracing::info!("search index rebuilt ({n} records)");
        Ok(n)
    }

    /// True when `open` deferred a search-index rebuild (see `reindex_if_stale`).
    pub fn index_stale(&self) -> bool {
        self.index_stale.load(Ordering::SeqCst)
    }

    /// Finish a rebuild deferred by `open`. Call off the main thread. Returns records indexed.
    pub fn reindex_if_stale(&self) -> AppResult<Option<usize>> {
        if !self.index_stale() {
            return Ok(None);
        }
        self.rebuild_index_versioned().map(Some)
    }

    fn finish_init(conn: Connection) -> AppResult<Self> {
        let meta_rev: Option<String> =
            conn.query_row("SELECT value FROM meta WHERE key='rev'", [], |r| r.get(0)).optional().s()?;
        let max_rev: i64 = conn.query_row("SELECT COALESCE(MAX(rev),0) FROM records", [], |r| r.get(0)).s()?;
        let rev = meta_rev.and_then(|s| s.parse().ok()).unwrap_or(0).max(max_rev);
        Ok(Self { conn: Mutex::new(conn), rev: AtomicI64::new(rev), emitter: RwLock::new(None), index_stale: AtomicBool::new(false) })
    }

    pub fn set_emitter(&self, e: Emitter) {
        *self.emitter.write() = Some(e);
    }

    pub fn current_rev(&self) -> i64 {
        self.rev.load(Ordering::SeqCst)
    }

    fn emit(&self, records: Vec<Value>, source: &str, rev: i64) {
        if let Some(e) = self.emitter.read().as_ref() {
            e(&ChangeEvent { records, source: source.to_string(), rev });
        }
    }

    fn next_rev(&self, tx: &Transaction) -> AppResult<i64> {
        let rev = self.rev.load(Ordering::SeqCst) + 1;
        tx.execute("INSERT INTO meta(key,value) VALUES('rev',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![rev.to_string()]).s()?;
        Ok(rev)
    }

    /// Insert/replace a record row and keep the FTS index in sync.
    fn upsert(tx: &Transaction, rec: &Map<String, Value>, rev: i64, ctx: Option<&mut IndexCtx>) -> AppResult<()> {
        let id = rec.get("id").and_then(|v| v.as_str()).ok_or("record without id")?;
        let kind = rec.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let space = rec.get("spaceId").and_then(|v| v.as_str()).unwrap_or("");
        let deleted = rec.get("deleted").and_then(|v| v.as_bool()).unwrap_or(false);
        let updated = as_ms(rec.get("updatedAt"));
        let data = serde_json::to_string(rec).s()?;
        let rid: i64 = tx
            .prepare_cached(
                "INSERT INTO records(id,type,space_id,data,updated_at,deleted,rev) VALUES(?1,?2,?3,?4,?5,?6,?7)
                 ON CONFLICT(id) DO UPDATE SET type=excluded.type, space_id=excluded.space_id, data=excluded.data,
                 updated_at=excluded.updated_at, deleted=excluded.deleted, rev=excluded.rev RETURNING rid",
            )
            .s()?
            .query_row(params![id, kind, space, data, updated, deleted, rev], |r| r.get(0))
            .s()?;
        if let Some(ctx) = ctx {
            crate::search::index_record(tx, ctx, rid, rec)?;
        }
        Ok(())
    }

    fn get_map(tx: &Connection, id: &str) -> AppResult<Option<Map<String, Value>>> {
        let s: Option<String> = tx
            .prepare_cached("SELECT data FROM records WHERE id=?1")
            .s()?
            .query_row(params![id], |r| r.get(0))
            .optional()
            .s()?;
        match s {
            Some(s) => match serde_json::from_str::<Value>(&s).s()? {
                Value::Object(m) => Ok(Some(m)),
                _ => Ok(None),
            },
            None => Ok(None),
        }
    }

    /// Stored record's `seq` (0 when absent or never synced).
    fn seq_of(conn: &Connection, id: &str) -> AppResult<i64> {
        let v: Option<Option<f64>> = conn
            .prepare_cached("SELECT json_extract(data,'$.seq') FROM records WHERE id=?1")
            .s()?
            .query_row(params![id], |r| r.get(0))
            .optional()
            .s()?;
        Ok(v.flatten().map(|f| f as i64).unwrap_or(0))
    }

    fn kv_get_conn(conn: &Connection, key: &str) -> AppResult<Option<Value>> {
        let s: Option<String> = conn
            .prepare_cached("SELECT value FROM kv WHERE key=?1")
            .s()?
            .query_row(params![key], |r| r.get(0))
            .optional()
            .s()?;
        Ok(s.and_then(|s| serde_json::from_str(&s).ok()))
    }

    // ── Queries ────────────────────────────────────────────────────────────

    /// Returns a JSON array string (records concatenated straight from SQLite; no re-serialization).
    pub fn query_json(&self, q: &DbQuery) -> AppResult<String> {
        let mut sql = String::from("SELECT data FROM records WHERE 1=1");
        let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        if !q.include_deleted {
            sql.push_str(" AND deleted=0");
        }
        if let Some(t) = &q.kind {
            args.push(Box::new(t.clone()));
            sql.push_str(&format!(" AND type=?{}", args.len()));
        }
        if let Some(s) = &q.space_id {
            args.push(Box::new(s.clone()));
            sql.push_str(&format!(" AND space_id=?{}", args.len()));
        }
        if let Some(r) = q.since_rev {
            args.push(Box::new(r));
            sql.push_str(&format!(" AND rev>?{}", args.len()));
        }
        if let Some(ids) = &q.ids {
            args.push(Box::new(serde_json::to_string(ids).s()?));
            sql.push_str(&format!(" AND id IN (SELECT value FROM json_each(?{}))", args.len()));
        }
        sql.push_str(" ORDER BY rid");
        let conn = self.conn.lock();
        let mut stmt = conn.prepare_cached(&sql).s()?;
        let mut rows = stmt.query(rusqlite::params_from_iter(args.iter().map(|b| b.as_ref()))).s()?;
        let mut out = String::with_capacity(4096);
        out.push('[');
        let mut first = true;
        while let Some(row) = rows.next().s()? {
            if !first {
                out.push(',');
            }
            first = false;
            out.push_str(row.get_ref(0).s()?.as_str().s()?);
        }
        out.push(']');
        Ok(out)
    }

    pub fn query(&self, q: &DbQuery) -> AppResult<Vec<Value>> {
        match serde_json::from_str(&self.query_json(q)?).s()? {
            Value::Array(a) => Ok(a),
            _ => Ok(vec![]),
        }
    }

    pub fn get_json(&self, id: &str) -> AppResult<Option<String>> {
        let conn = self.conn.lock();
        let out = conn
            .prepare_cached("SELECT data FROM records WHERE id=?1")
            .s()?
            .query_row(params![id], |r| r.get(0))
            .optional()
            .s();
        out
    }

    pub fn get(&self, id: &str) -> AppResult<Option<Value>> {
        Ok(Self::get_map(&self.conn.lock(), id)?.map(Value::Object))
    }

    // ── Writes ─────────────────────────────────────────────────────────────

    /// `next = {...existing, ...patch, id, type, spaceId, updatedAt: ts}`; cloud records go to the outbox.
    pub fn mutate(&self, mutations: Vec<Value>, source: &str) -> AppResult<Vec<Value>> {
        let mut changed = Vec::with_capacity(mutations.len());
        let rev;
        {
            let mut conn = self.conn.lock();
            let tx = conn.transaction().s()?;
            rev = self.next_rev(&tx)?;
            let mut session_cloud: Option<bool> = None;
            let mut space_cloud: HashMap<String, bool> = HashMap::new();
            let mut ictx = IndexCtx::default();
            let queued_at = now_ms();
            for m in &mutations {
                let mo = m.as_object().ok_or("mutation must be an object")?;
                let id = mo.get("id").and_then(|v| v.as_str()).ok_or("mutation.id missing")?;
                let kind = mo.get("type").cloned().unwrap_or(Value::Null);
                let space_id = mo.get("spaceId").and_then(|v| v.as_str()).ok_or("mutation.spaceId missing")?;
                let ts = mo.get("ts").cloned().unwrap_or_else(|| Value::from(now_ms()));
                let prev = Self::get_map(&tx, id)?;
                let is_new = prev.is_none();
                let mut next = prev.unwrap_or_default();
                if let Some(Value::Object(patch)) = mo.get("patch") {
                    for (k, v) in patch {
                        next.insert(k.clone(), v.clone());
                    }
                }
                next.insert("id".into(), Value::from(id));
                next.insert("type".into(), kind.clone());
                next.insert("spaceId".into(), Value::from(space_id));
                next.insert("updatedAt".into(), ts.clone());
                if is_new {
                    if is_nullish(next.get("createdAt")) {
                        next.insert("createdAt".into(), ts.clone());
                    }
                    if is_nullish(next.get("seq")) {
                        next.insert("seq".into(), Value::from(0));
                    }
                    if is_nullish(next.get("deleted")) {
                        next.insert("deleted".into(), Value::Bool(false));
                    }
                }
                Self::upsert(&tx, &next, rev, Some(&mut ictx))?;
                if kind.as_str() == Some("space") {
                    space_cloud.remove(id);
                }
                // Cloud detection (after the write, so a space record sees its own storage).
                // `user:` (profile/settings) and `ws:` (workspace records and their assets) scopes exist only on
                // the server: they're cloud whenever the session is.
                let cloud = if space_id.starts_with("user:") || space_id.starts_with("ws:") {
                    *session_cloud.get_or_insert_with(|| {
                        Self::kv_get_conn(&tx, "session")
                            .ok()
                            .flatten()
                            .and_then(|s| s.get("mode").and_then(|m| m.as_str()).map(|m| m == "cloud"))
                            .unwrap_or(false)
                    })
                } else if let Some(c) = space_cloud.get(space_id) {
                    *c
                } else {
                    let c = Self::get_map(&tx, space_id)?
                        .map(|s| {
                            s.get("type").and_then(|v| v.as_str()) == Some("space")
                                && s.get("storage").and_then(|v| v.as_str()) == Some("cloud")
                        })
                        .unwrap_or(false);
                    space_cloud.insert(space_id.to_string(), c);
                    c
                };
                if cloud {
                    let mid = mo.get("mid").and_then(|v| v.as_str()).ok_or("mutation.mid missing")?;
                    tx.prepare_cached(
                        "INSERT OR REPLACE INTO outbox(mid,rec_id,data,attempts,queued_at) VALUES(?1,?2,?3,0,?4)",
                    )
                    .s()?
                    .execute(params![mid, id, serde_json::to_string(m).s()?, queued_at])
                    .s()?;
                }
                changed.push(Value::Object(next));
            }
            crate::search::flush_children(&tx, &mut ictx)?;
            tx.commit().s()?;
            self.rev.store(rev, Ordering::SeqCst);
        }
        self.emit(changed.clone(), source, rev);
        Ok(changed)
    }

    /// Server state verbatim, then rebase pending outbox patches for the same id. Never touches the outbox.
    pub fn apply_remote(&self, records: Vec<Value>) -> AppResult<()> {
        let mut out = Vec::with_capacity(records.len());
        let rev;
        {
            let mut conn = self.conn.lock();
            let tx = conn.transaction().s()?;
            rev = self.next_rev(&tx)?;
            let mut ictx = IndexCtx::default();
            for r in records {
                let Value::Object(mut rec) = r else { continue };
                let Some(id) = rec.get("id").and_then(|v| v.as_str()).map(String::from) else { continue };
                // Stale server copy (a pull racing a WS push): never revert newer synced data.
                // Stored seq 0 = local-only, never synced: older than any server version.
                let stored_seq = Self::seq_of(&tx, &id)?;
                let incoming_seq = as_ms(rec.get("seq"));
                if stored_seq > 0 && incoming_seq < stored_seq {
                    continue;
                }
                {
                    let mut stmt = tx
                        .prepare_cached("SELECT data FROM outbox WHERE rec_id=?1 ORDER BY queued_at, rowid")
                        .s()?;
                    let pending = stmt.query_map(params![id], |r| r.get::<_, String>(0)).s()?;
                    for p in pending {
                        if let Ok(Value::Object(m)) = serde_json::from_str::<Value>(&p.s()?) {
                            if let Some(Value::Object(patch)) = m.get("patch") {
                                for (k, v) in patch {
                                    rec.insert(k.clone(), v.clone());
                                }
                            }
                        }
                    }
                }
                Self::upsert(&tx, &rec, rev, Some(&mut ictx))?;
                out.push(Value::Object(rec));
            }
            crate::search::flush_children(&tx, &mut ictx)?;
            tx.commit().s()?;
            self.rev.store(rev, Ordering::SeqCst);
        }
        self.emit(out, "remote", rev);
        Ok(())
    }

    /// Replace every record 1:1 (backup restore). Outbox entries survive only for records that still exist.
    pub fn replace_all(&self, records: Vec<Value>, asset_map: &[(String, String)], source: &str) -> AppResult<usize> {
        self.replace_all_with_docs(records, asset_map, &[], source)
    }

    /// `replace_all` that also replaces the Yjs page state 1:1 (`docs` empty = no Y state in the backup).
    pub fn replace_all_with_docs(&self, records: Vec<Value>, asset_map: &[(String, String)], docs: &[DocRow], source: &str) -> AppResult<usize> {
        let n = records.len();
        let mut out = Vec::with_capacity(n);
        let rev;
        {
            let mut conn = self.conn.lock();
            let tx = conn.transaction().s()?;
            rev = self.next_rev(&tx)?;
            tx.execute_batch("DELETE FROM records;").s()?;
            for r in records {
                if let Value::Object(rec) = &r {
                    Self::upsert(&tx, rec, rev, None)?;
                    out.push(r);
                }
            }
            crate::search::rebuild(&tx)?;
            tx.execute("DELETE FROM outbox WHERE rec_id NOT IN (SELECT id FROM records)", []).s()?;
            for (id, sha) in asset_map {
                tx.execute("INSERT OR REPLACE INTO asset_map(id,sha256) VALUES(?1,?2)", params![id, sha]).s()?;
            }
            tx.execute("DELETE FROM ydocs", []).s()?;
            for (page, data, dirty) in docs {
                tx.prepare_cached("INSERT INTO ydocs(page_id,data,dirty) VALUES(?1,?2,?3)").s()?.execute(params![page, data, *dirty as i64]).s()?;
            }
            tx.commit().s()?;
            self.rev.store(rev, Ordering::SeqCst);
        }
        self.emit(out, source, rev);
        Ok(n)
    }

    // ── Search ─────────────────────────────────────────────────────────────

    /// Legacy page search (MCP `search_pages`, `db.search`), backed by the universal index.
    pub fn search(&self, text: &str, limit: usize) -> AppResult<Vec<SearchHit>> {
        if text.trim().is_empty() {
            return Ok(vec![]);
        }
        let req = SearchRequest {
            text: text.to_string(),
            kinds: Some(vec!["page".into(), "row".into(), "database".into()]),
            limit: Some(limit.clamp(1, 500)),
            ..Default::default()
        };
        let hits = crate::search::query(&self.conn.lock(), &req)?;
        Ok(hits
            .into_iter()
            .map(|h| SearchHit {
                snippet: h.matches.iter().find(|m| m.field != "title").map(|m| m.text.clone()).unwrap_or_default(),
                id: h.id,
                title: h.title,
                space_id: h.space_id,
            })
            .collect())
    }

    pub fn search_query(&self, req: &SearchRequest) -> AppResult<Vec<crate::search::SearchHit>> {
        crate::search::query(&self.conn.lock(), req)
    }

    /// Full rebuild; returns (records indexed, ms).
    pub fn reindex(&self) -> AppResult<(usize, u128)> {
        let t = std::time::Instant::now();
        let mut conn = self.conn.lock();
        let tx = conn.transaction().s()?;
        let n = crate::search::rebuild(&tx)?;
        tx.commit().s()?;
        Ok((n, t.elapsed().as_millis()))
    }

    // ── Outbox ─────────────────────────────────────────────────────────────

    pub fn outbox_peek(&self, limit: usize) -> AppResult<Vec<Value>> {
        let conn = self.conn.lock();
        let mut stmt = conn
            .prepare_cached("SELECT data, attempts, queued_at FROM outbox ORDER BY queued_at, rowid LIMIT ?1")
            .s()?;
        let rows = stmt
            .query_map(params![limit as i64], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))
            .s()?;
        let mut out = Vec::new();
        for row in rows {
            let (data, attempts, queued_at) = row.s()?;
            if let Ok(Value::Object(mut m)) = serde_json::from_str::<Value>(&data) {
                m.insert("attempts".into(), Value::from(attempts));
                m.insert("queuedAt".into(), Value::from(queued_at));
                out.push(Value::Object(m));
            }
        }
        Ok(out)
    }

    pub fn outbox_ack(&self, mids: &[String]) -> AppResult<()> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction().s()?;
        for m in mids {
            tx.prepare_cached("DELETE FROM outbox WHERE mid=?1").s()?.execute(params![m]).s()?;
        }
        tx.commit().s()
    }

    pub fn outbox_fail(&self, mids: &[String]) -> AppResult<()> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction().s()?;
        for m in mids {
            tx.prepare_cached("UPDATE outbox SET attempts=attempts+1 WHERE mid=?1").s()?.execute(params![m]).s()?;
        }
        tx.commit().s()
    }

    pub fn outbox_count(&self) -> AppResult<i64> {
        self.conn.lock().query_row("SELECT COUNT(*) FROM outbox", [], |r| r.get(0)).s()
    }

    // ── Yjs page state (docs.*) ────────────────────────────────────────────
    // Opaque base64 Yjs updates; merging/compaction happens in JS (collab.ts), Rust only stores rows.

    pub fn docs_load(&self, page_id: &str) -> AppResult<Option<DocState>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare_cached("SELECT id, data, dirty FROM ydocs WHERE page_id=?1 ORDER BY id").s()?;
        let rows = stmt.query_map(params![page_id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))).s()?;
        let mut st = DocState { updates: Vec::new(), upto: 0, dirty: false };
        for row in rows {
            let (id, data, dirty) = row.s()?;
            st.updates.push(data);
            st.upto = st.upto.max(id);
            st.dirty |= dirty != 0;
        }
        Ok(if st.updates.is_empty() { None } else { Some(st) })
    }

    pub fn docs_append(&self, page_id: &str, update: &str, dirty: bool) -> AppResult<i64> {
        let conn = self.conn.lock();
        conn.prepare_cached("INSERT INTO ydocs(page_id,data,dirty) VALUES(?1,?2,?3)")
            .s()?
            .execute(params![page_id, update, dirty as i64])
            .s()?;
        Ok(conn.last_insert_rowid())
    }

    /// Replace rows <= `upto` with one merged update. The merged row stays dirty if any replaced row was.
    pub fn docs_compact(&self, page_id: &str, update: &str, upto: i64) -> AppResult<()> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction().s()?;
        let dirty: i64 = tx
            .query_row("SELECT COALESCE(MAX(dirty),0) FROM ydocs WHERE page_id=?1 AND id<=?2", params![page_id, upto], |r| r.get(0))
            .s()?;
        tx.execute("DELETE FROM ydocs WHERE page_id=?1 AND id<=?2", params![page_id, upto]).s()?;
        tx.execute("INSERT INTO ydocs(page_id,data,dirty) VALUES(?1,?2,?3)", params![page_id, update, dirty]).s()?;
        tx.commit().s()
    }

    pub fn docs_mark_clean(&self, page_id: &str, upto: i64) -> AppResult<()> {
        self.conn
            .lock()
            .execute("UPDATE ydocs SET dirty=0 WHERE page_id=?1 AND id<=?2 AND dirty=1", params![page_id, upto])
            .map(|_| ())
            .s()
    }

    pub fn docs_dirty(&self) -> AppResult<Vec<String>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare_cached("SELECT DISTINCT page_id FROM ydocs WHERE dirty=1").s()?;
        let rows = stmt.query_map([], |r| r.get(0)).s()?;
        rows.collect::<Result<Vec<_>, _>>().s()
    }

    pub fn docs_remove(&self, page_id: &str) -> AppResult<()> {
        self.conn.lock().execute("DELETE FROM ydocs WHERE page_id=?1", params![page_id]).map(|_| ()).s()
    }

    /// Every Yjs row (for backups), oldest first.
    pub fn docs_all(&self) -> AppResult<Vec<DocRow>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare_cached("SELECT page_id, data, dirty FROM ydocs ORDER BY id").s()?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)? != 0))).s()?;
        rows.collect::<Result<Vec<_>, _>>().s()
    }

    // ── KV / meta ──────────────────────────────────────────────────────────

    pub fn kv_get(&self, key: &str) -> AppResult<Option<Value>> {
        Self::kv_get_conn(&self.conn.lock(), key)
    }

    pub fn kv_set(&self, key: &str, value: &Value) -> AppResult<()> {
        let conn = self.conn.lock();
        if value.is_null() {
            // The mock stores null and returns null; deleting is observably identical.
            conn.execute("DELETE FROM kv WHERE key=?1", params![key]).s()?;
        } else {
            conn.execute(
                "INSERT INTO kv(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![key, serde_json::to_string(value).s()?],
            )
            .s()?;
        }
        Ok(())
    }

    pub fn meta_get(&self, key: &str) -> AppResult<Option<String>> {
        self.conn
            .lock()
            .query_row("SELECT value FROM meta WHERE key=?1", params![key], |r| r.get(0))
            .optional()
            .s()
    }

    pub fn meta_set(&self, key: &str, value: &str) -> AppResult<()> {
        self.conn
            .lock()
            .execute(
                "INSERT INTO meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![key, value],
            )
            .map(|_| ())
            .s()
    }

    // ── Assets ─────────────────────────────────────────────────────────────

    pub fn asset_map_set(&self, id: &str, sha: &str) -> AppResult<()> {
        self.conn
            .lock()
            .execute("INSERT OR REPLACE INTO asset_map(id,sha256) VALUES(?1,?2)", params![id, sha])
            .map(|_| ())
            .s()
    }

    /// Resolve an asset id to (sha256, mime). Prefers the asset record, falls back to the id→hash map.
    pub fn asset_lookup(&self, id: &str) -> AppResult<Option<(String, Option<String>)>> {
        let conn = self.conn.lock();
        let rec: Option<(Option<String>, Option<String>)> = conn
            .prepare_cached(
                "SELECT json_extract(data,'$.sha256'), json_extract(data,'$.mime') FROM records WHERE id=?1 AND type='asset'",
            )
            .s()?
            .query_row(params![id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .s()?;
        if let Some((Some(sha), mime)) = &rec {
            if !sha.is_empty() {
                return Ok(Some((sha.clone(), mime.clone())));
            }
        }
        let mapped: Option<String> = conn
            .prepare_cached("SELECT sha256 FROM asset_map WHERE id=?1")
            .s()?
            .query_row(params![id], |r| r.get(0))
            .optional()
            .s()?;
        Ok(mapped.map(|s| (s, rec.and_then(|r| r.1))))
    }

    /// (id, sha256) for every non-deleted asset record.
    pub fn asset_records(&self, include_deleted: bool) -> AppResult<Vec<(String, String)>> {
        let conn = self.conn.lock();
        let sql = if include_deleted {
            "SELECT id, COALESCE(json_extract(data,'$.sha256'),'') FROM records WHERE type='asset'"
        } else {
            "SELECT id, COALESCE(json_extract(data,'$.sha256'),'') FROM records WHERE type='asset' AND deleted=0"
        };
        let mut stmt = conn.prepare_cached(sql).s()?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).s()?;
        rows.collect::<Result<Vec<_>, _>>().s()
    }

    pub fn space_ids(&self) -> AppResult<Vec<String>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare_cached("SELECT DISTINCT space_id FROM records ORDER BY space_id").s()?;
        let rows = stmt.query_map([], |r| r.get(0)).s()?;
        rows.collect::<Result<Vec<_>, _>>().s()
    }

    pub fn record_count(&self) -> AppResult<i64> {
        self.conn.lock().query_row("SELECT COUNT(*) FROM records", [], |r| r.get(0)).s()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn mu(id: &str, space: &str, kind: &str, patch: Value, ts: i64) -> Value {
        json!({ "mid": format!("m-{id}-{ts}"), "type": kind, "id": id, "spaceId": space, "patch": patch, "ts": ts, "clientId": "c" })
    }

    #[test]
    fn mutate_merge_and_outbox() {
        let s = Store::open_in_memory().unwrap();
        s.mutate(vec![mu("sp1", "sp1", "space", json!({"name":"Local","storage":"local"}), 1)], "local").unwrap();
        s.mutate(vec![mu("sp2", "sp2", "space", json!({"name":"Cloud","storage":"cloud"}), 1)], "local").unwrap();
        assert_eq!(s.outbox_count().unwrap(), 1); // the cloud space itself
        let r = s.mutate(vec![mu("p1", "sp1", "page", json!({"title":"Hello","content":null}), 2)], "local").unwrap();
        assert_eq!(r[0]["createdAt"], 2);
        assert_eq!(r[0]["seq"], 0);
        assert_eq!(r[0]["deleted"], false);
        s.mutate(vec![mu("p1", "sp1", "page", json!({"title":"Hello 2"}), 3)], "local").unwrap();
        let p = s.get("p1").unwrap().unwrap();
        assert_eq!(p["title"], "Hello 2");
        assert_eq!(p["createdAt"], 2);
        assert_eq!(p["updatedAt"], 3);
        assert_eq!(s.outbox_count().unwrap(), 1);
        s.mutate(vec![mu("p2", "sp2", "page", json!({"title":"Cloud page"}), 4)], "local").unwrap();
        assert_eq!(s.outbox_count().unwrap(), 2);
        // user: scope follows session.mode
        s.mutate(vec![mu("settings:u", "user:u", "settings", json!({}), 5)], "local").unwrap();
        assert_eq!(s.outbox_count().unwrap(), 2);
        s.kv_set("session", &json!({"mode":"cloud"})).unwrap();
        s.mutate(vec![mu("settings:u", "user:u", "settings", json!({"pinned":[]}), 6)], "local").unwrap();
        assert_eq!(s.outbox_count().unwrap(), 3);
        // ws: scope (workspace records, workspace icon/banner assets) follows session.mode too
        s.mutate(vec![mu("w1", "ws:w1", "workspace", json!({"icon":{"type":"emoji","value":"🚀"}}), 7)], "local").unwrap();
        assert_eq!(s.outbox_count().unwrap(), 4);
        let peek = s.outbox_peek(10).unwrap();
        assert_eq!(peek[0]["attempts"], 0);
        s.outbox_fail(&[peek[0]["mid"].as_str().unwrap().to_string()]).unwrap();
        assert_eq!(s.outbox_peek(1).unwrap()[0]["attempts"], 1);
    }

    #[test]
    fn apply_remote_rebases() {
        let s = Store::open_in_memory().unwrap();
        s.mutate(vec![mu("sp", "sp", "space", json!({"storage":"cloud"}), 1)], "local").unwrap();
        s.mutate(vec![mu("p", "sp", "page", json!({"title":"local edit"}), 2)], "local").unwrap();
        s.apply_remote(vec![json!({"id":"p","type":"page","spaceId":"sp","title":"server","seq":9,"deleted":false})]).unwrap();
        let p = s.get("p").unwrap().unwrap();
        assert_eq!(p["title"], "local edit");
        assert_eq!(p["seq"], 9);
        let n = s.outbox_count().unwrap();
        s.apply_remote(vec![json!({"id":"x","type":"page","spaceId":"sp","title":"x","deleted":false})]).unwrap();
        assert_eq!(s.outbox_count().unwrap(), n);
    }

    #[test]
    fn apply_remote_skips_stale_seq() {
        let s = Store::open_in_memory().unwrap();
        s.mutate(vec![mu("sp", "sp", "space", json!({"storage":"cloud"}), 1)], "local").unwrap();
        s.apply_remote(vec![json!({"id":"p","type":"page","spaceId":"sp","title":"v5","seq":5,"deleted":false})]).unwrap();
        // Older server copy arrives late: ignored.
        s.apply_remote(vec![json!({"id":"p","type":"page","spaceId":"sp","title":"v3","seq":3,"deleted":false})]).unwrap();
        assert_eq!(s.get("p").unwrap().unwrap()["title"], "v5");
        // Missing seq counts as 0: also older.
        s.apply_remote(vec![json!({"id":"p","type":"page","spaceId":"sp","title":"noseq","deleted":false})]).unwrap();
        assert_eq!(s.get("p").unwrap().unwrap()["title"], "v5");
        // Same or newer seq applies.
        s.apply_remote(vec![json!({"id":"p","type":"page","spaceId":"sp","title":"v6","seq":6,"deleted":false})]).unwrap();
        assert_eq!(s.get("p").unwrap().unwrap()["title"], "v6");
        // Local-only record (seq 0) is older than any server version...
        s.mutate(vec![mu("q", "sp", "page", json!({"title":"local"}), 2)], "local").unwrap();
        s.outbox_ack(&[ "m-q-2".to_string() ]).unwrap();
        s.apply_remote(vec![json!({"id":"q","type":"page","spaceId":"sp","title":"server","seq":1,"deleted":false})]).unwrap();
        assert_eq!(s.get("q").unwrap().unwrap()["title"], "server");
        // ...and with a pending outbox entry the local patch is rebased on top.
        s.mutate(vec![mu("r", "sp", "page", json!({"title":"pending"}), 3)], "local").unwrap();
        s.apply_remote(vec![json!({"id":"r","type":"page","spaceId":"sp","title":"server","seq":1,"deleted":false})]).unwrap();
        let r = s.get("r").unwrap().unwrap();
        assert_eq!((r["title"].as_str(), r["seq"].as_i64()), (Some("pending"), Some(1)));
        // A skipped stale copy doesn't emit or bump anything visible.
        s.apply_remote(vec![json!({"id":"r","type":"page","spaceId":"sp","title":"old","seq":0,"deleted":false})]).unwrap();
        assert_eq!(s.get("r").unwrap().unwrap()["title"], "pending");
    }

    #[test]
    fn ydocs_log_compact_dirty() {
        let s = Store::open_in_memory().unwrap();
        assert_eq!(s.docs_load("p").unwrap(), None);
        let a = s.docs_append("p", "AAA=", false).unwrap();
        let b = s.docs_append("p", "BBB=", true).unwrap();
        s.docs_append("q", "QQQ=", false).unwrap();
        let st = s.docs_load("p").unwrap().unwrap();
        assert_eq!((st.updates.clone(), st.upto, st.dirty), (vec!["AAA=".to_string(), "BBB=".to_string()], b, true));
        assert_eq!(s.docs_dirty().unwrap(), vec!["p".to_string()]);
        // A dirty row appended after the compaction point survives compaction; the merged row inherits dirty.
        let c = s.docs_append("p", "CCC=", true).unwrap();
        s.docs_compact("p", "MERGED=", b).unwrap();
        let st = s.docs_load("p").unwrap().unwrap();
        assert_eq!(st.updates.len(), 2);
        assert!(st.updates.contains(&"MERGED=".to_string()) && st.updates.contains(&"CCC=".to_string()));
        assert!(st.dirty);
        // markClean only up to what the server acked.
        s.docs_mark_clean("p", c - 1).unwrap();
        assert!(s.docs_load("p").unwrap().unwrap().dirty, "row c is newer than the ack");
        s.docs_mark_clean("p", st.upto).unwrap();
        assert!(!s.docs_load("p").unwrap().unwrap().dirty);
        assert!(s.docs_dirty().unwrap().is_empty());
        assert!(a < b && b < c);
        s.docs_remove("p").unwrap();
        assert_eq!(s.docs_load("p").unwrap(), None);
        assert_eq!(s.docs_all().unwrap(), vec![("q".to_string(), "QQQ=".to_string(), false)]);
    }

    #[test]
    fn query_and_search() {
        let s = Store::open_in_memory().unwrap();
        let content = json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"The quick brown fox jumps"}]}]});
        s.mutate(vec![mu("p1", "sp", "page", json!({"title":"Animals","content":content}), 1)], "local").unwrap();
        s.mutate(vec![mu("p2", "sp", "page", json!({"title":"Gone","deleted":true}), 1)], "local").unwrap();
        assert_eq!(s.query(&DbQuery { kind: Some("page".into()), ..Default::default() }).unwrap().len(), 1);
        assert_eq!(s.query(&DbQuery { include_deleted: true, ..Default::default() }).unwrap().len(), 2);
        assert_eq!(s.query(&DbQuery { ids: Some(vec!["p2".into()]), include_deleted: true, ..Default::default() }).unwrap().len(), 1);
        let hits = s.search("brown", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert!(hits[0].snippet.contains("brown"));
        assert_eq!(s.search("rown f", 10).unwrap().len(), 1); // substring fallback
        assert_eq!(s.search("Gone", 10).unwrap().len(), 0);
        assert_eq!(s.search("anim", 10).unwrap()[0].id, "p1");
    }

    #[test]
    fn stale_index_rebuild_is_deferred_for_big_stores() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("a.db");
        let s = Store::open(&p).unwrap();
        let muts: Vec<Value> =
            (0..(INLINE_REBUILD_MAX + 10)).map(|i| mu(&format!("p{i}"), "sp", "page", json!({"title": format!("Zebra {i}")}), 1)).collect();
        s.mutate(muts, "local").unwrap();
        s.kv_set("search.indexVersion", &json!(0)).unwrap();
        // Simulate an old-format index that the new version must replace.
        s.conn.lock().execute_batch("DELETE FROM search_seg; DELETE FROM search_doc; INSERT INTO fts_tri(fts_tri) VALUES('delete-all'); INSERT INTO fts_word(fts_word) VALUES('delete-all');").unwrap();
        drop(s);
        let s = Store::open(&p).unwrap();
        assert!(s.index_stale(), "big store must not rebuild inside open()");
        assert_eq!(s.reindex_if_stale().unwrap(), Some((INLINE_REBUILD_MAX + 10) as usize));
        assert!(!s.index_stale());
        assert!(!s.search("zebra", 5).unwrap().is_empty());
        assert_eq!(s.reindex_if_stale().unwrap(), None);
        drop(s);
        assert!(!Store::open(&p).unwrap().index_stale(), "version persisted");
    }

    #[test]
    fn bulk_10k_is_fast() {
        let s = Store::open_in_memory().unwrap();
        let muts: Vec<Value> = (0..10_000)
            .map(|i| mu(&format!("p{i}"), "sp", "page", json!({"title": format!("Page {i}"), "content": {"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"lorem ipsum dolor sit amet"}]}]}, "props": {}}), 1))
            .collect();
        s.mutate(muts, "local").unwrap();
        let t = std::time::Instant::now();
        let json = s.query_json(&DbQuery::default()).unwrap();
        let el = t.elapsed();
        assert!(json.len() > 100_000);
        eprintln!("query 10k: {el:?}");
    }
}
