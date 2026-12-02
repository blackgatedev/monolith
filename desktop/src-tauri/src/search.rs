//! Universal search index (see `packages/shared/src/bridge.ts` "Universal search").
//!
//! * `search_doc`: one row per indexed record (filters: kind, space, workspace, parent, author, time).
//! * `search_seg`: text segments: title / name / description / body (per top-level block) /
//!   property (rendered value text).
//! * `fts_tri` (trigram: substring + fuzzy) and `fts_word` (unicode61: word ranking), both
//!   external-content over `search_seg`. Kept current inside the same transaction as every write.

use crate::store::plain_text;
use crate::util::{AppResult, S};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

/// Bump to force a full rebuild on next launch (schema/rendering changes).
pub const INDEX_VERSION: i64 = 3;

pub const SCHEMA: &str = r#"
DROP TABLE IF EXISTS fts;
CREATE TABLE IF NOT EXISTS search_doc(
  rid INTEGER PRIMARY KEY,
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  space_id TEXT NOT NULL,
  workspace_id TEXT,
  parent_id TEXT,
  created_by TEXT,
  updated_by TEXT,
  updated_at INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL DEFAULT '',
  has_image INTEGER NOT NULL DEFAULT 0,
  schema_hash TEXT
);
CREATE INDEX IF NOT EXISTS search_doc_parent ON search_doc(parent_id);
CREATE INDEX IF NOT EXISTS search_doc_space ON search_doc(space_id);
CREATE INDEX IF NOT EXISTS search_doc_kind ON search_doc(kind, workspace_id);
CREATE INDEX IF NOT EXISTS search_doc_updated ON search_doc(updated_at);
CREATE TABLE IF NOT EXISTS search_seg(
  sid INTEGER PRIMARY KEY,
  rid INTEGER NOT NULL,
  field TEXT NOT NULL,
  prop TEXT,
  block INTEGER,
  text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS search_seg_rid ON search_seg(rid);
CREATE INDEX IF NOT EXISTS search_seg_prop ON search_seg(prop) WHERE prop IS NOT NULL;
CREATE VIRTUAL TABLE IF NOT EXISTS fts_tri USING fts5(text, content='search_seg', content_rowid='sid', tokenize='trigram');
CREATE VIRTUAL TABLE IF NOT EXISTS fts_word USING fts5(text, content='search_seg', content_rowid='sid', tokenize='unicode61 remove_diacritics 2');
"#;

// ── Request / response ─────────────────────────────────────────────────────

fn some<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

#[derive(Debug, Default, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRequest {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub phrases: Vec<String>,
    pub kinds: Option<Vec<String>>,
    pub space_ids: Option<Vec<String>>,
    /// None = all; Some(None) = personal only; Some(Some(id)) = that workspace.
    #[serde(default, deserialize_with = "some")]
    pub workspace_id: Option<Option<String>>,
    pub created_by: Option<Vec<String>>,
    pub updated_after: Option<f64>,
    pub updated_before: Option<f64>,
    pub database_ids: Option<Vec<String>>,
    pub props: Option<HashMap<String, String>>,
    pub has_image: Option<bool>,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub field: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub property: Option<String>,
    pub text: String,
    pub ranges: Vec<[usize; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block_index: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub space_id: String,
    pub parent_id: Option<String>,
    pub score: f64,
    pub matches: Vec<SearchMatch>,
    pub updated_at: i64,
    pub updated_by: String,
}

// ── Indexing ───────────────────────────────────────────────────────────────

/// Per-transaction caches (parent databases, spaces, people names).
#[derive(Default)]
pub struct IndexCtx {
    parents: HashMap<String, Option<Map<String, Value>>>,
    spaces: HashMap<String, Option<String>>,
    people: Option<HashMap<String, String>>,
    /// Database ids whose rows must be re-rendered after the current record.
    pending_children: Vec<(i64, String)>,
}

fn get_rec(tx: &Connection, id: &str) -> AppResult<Option<Map<String, Value>>> {
    let s: Option<String> = tx
        .prepare_cached("SELECT data FROM records WHERE id=?1")
        .s()?
        .query_row(params![id], |r| r.get(0))
        .optional()
        .s()?;
    Ok(s.and_then(|s| match serde_json::from_str(&s) {
        Ok(Value::Object(m)) => Some(m),
        _ => None,
    }))
}

impl IndexCtx {
    fn parent(&mut self, tx: &Connection, id: &str) -> AppResult<Option<&Map<String, Value>>> {
        if !self.parents.contains_key(id) {
            let r = get_rec(tx, id)?;
            self.parents.insert(id.to_string(), r);
        }
        Ok(self.parents.get(id).and_then(|o| o.as_ref()))
    }

    fn space_workspace(&mut self, tx: &Connection, space_id: &str) -> AppResult<Option<String>> {
        if let Some(w) = self.spaces.get(space_id) {
            return Ok(w.clone());
        }
        let w = get_rec(tx, space_id)?.and_then(|s| s.get("workspaceId").and_then(|v| v.as_str()).map(String::from));
        self.spaces.insert(space_id.to_string(), w.clone());
        Ok(w)
    }

    /// kv `search.people` (or `members.names`): { userId: displayName }, maintained by the UI.
    fn person(&mut self, tx: &Connection, id: &str) -> String {
        if self.people.is_none() {
            let mut map = HashMap::new();
            for key in ["search.people", "members.names"] {
                let v: Option<String> =
                    tx.query_row("SELECT value FROM kv WHERE key=?1", params![key], |r| r.get(0)).optional().ok().flatten();
                if let Some(Value::Object(m)) = v.and_then(|s| serde_json::from_str(&s).ok()) {
                    for (k, v) in m {
                        let name = v.as_str().map(String::from).or_else(|| v.get("name").and_then(|n| n.as_str()).map(String::from));
                        if let Some(n) = name {
                            map.insert(k, n);
                        }
                    }
                }
            }
            self.people = Some(map);
        }
        self.people.as_ref().and_then(|m| m.get(id).cloned()).unwrap_or_else(|| id.to_string())
    }

    /// Records changed in this batch may be parents/spaces of later records.
    fn invalidate(&mut self, id: &str) {
        self.parents.remove(id);
        self.spaces.remove(id);
    }
}

fn s<'a>(m: &'a Map<String, Value>, k: &str) -> &'a str {
    m.get(k).and_then(|v| v.as_str()).unwrap_or("")
}

fn has_image(content: Option<&Value>) -> bool {
    fn walk(v: &Value) -> bool {
        match v {
            Value::Object(o) => {
                o.get("type").and_then(|t| t.as_str()) == Some("image") || o.get("content").map(walk).unwrap_or(false)
            }
            Value::Array(a) => a.iter().any(walk),
            _ => false,
        }
    }
    content.map(walk).unwrap_or(false)
}

pub fn format_date(ms: i64) -> String {
    use chrono::TimeZone;
    match chrono::Local.timestamp_millis_opt(ms).single() {
        Some(d) => d.format("%Y-%m-%d %b %-d %B").to_string(),
        None => String::new(),
    }
}

fn option_name(def: &Value, id: &str) -> String {
    def.get("options")
        .and_then(|o| o.as_array())
        .and_then(|a| a.iter().find(|o| o.get("id").and_then(|i| i.as_str()) == Some(id)))
        .and_then(|o| o.get("name").and_then(|n| n.as_str()))
        .unwrap_or(id)
        .to_string()
}

/// Render one row property value as searchable text (None = not indexed).
fn render_prop(ctx: &mut IndexCtx, tx: &Connection, def: &Value, v: &Value) -> Option<String> {
    let name = def.get("name").and_then(|n| n.as_str()).unwrap_or("");
    let ty = def.get("type").and_then(|t| t.as_str()).unwrap_or("");
    let text = match (ty, v) {
        (_, Value::Null) => return None,
        ("title" | "createdTime" | "updatedTime" | "createdBy" | "updatedBy" | "relation" | "files", _) => return None,
        ("select" | "status", Value::String(id)) => option_name(def, id),
        ("multiSelect", Value::Array(ids)) => {
            ids.iter().filter_map(|i| i.as_str()).map(|i| option_name(def, i)).collect::<Vec<_>>().join(", ")
        }
        ("person", Value::Array(ids)) => {
            ids.iter().filter_map(|i| i.as_str()).map(|i| ctx.person(tx, i)).collect::<Vec<_>>().join(", ")
        }
        ("person", Value::String(id)) => ctx.person(tx, id),
        ("checkbox", Value::Bool(b)) => {
            if *b {
                name.to_string()
            } else {
                return None;
            }
        }
        ("date", Value::Object(d)) => {
            let start = d.get("start").and_then(|x| x.as_f64()).map(|f| format_date(f as i64)).unwrap_or_default();
            match d.get("end").and_then(|x| x.as_f64()) {
                Some(e) => format!("{start} {}", format_date(e as i64)),
                None => start,
            }
        }
        (_, Value::String(t)) => t.clone(),
        (_, Value::Number(n)) => n.to_string(),
        (_, Value::Bool(b)) => {
            if *b {
                name.to_string()
            } else {
                return None;
            }
        }
        (_, Value::Array(a)) => a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", "),
        _ => return None,
    };
    let t = text.trim();
    (!t.is_empty()).then(|| t.to_string())
}

fn remove_doc(tx: &Transaction, rid: i64) -> AppResult<()> {
    {
        let mut sel = tx.prepare_cached("SELECT sid, text FROM search_seg WHERE rid=?1").s()?;
        let rows: Vec<(i64, String)> =
            sel.query_map(params![rid], |r| Ok((r.get(0)?, r.get(1)?))).s()?.collect::<Result<_, _>>().s()?;
        let mut d1 = tx.prepare_cached("INSERT INTO fts_tri(fts_tri, rowid, text) VALUES('delete', ?1, ?2)").s()?;
        let mut d2 = tx.prepare_cached("INSERT INTO fts_word(fts_word, rowid, text) VALUES('delete', ?1, ?2)").s()?;
        for (sid, text) in rows {
            d1.execute(params![sid, text]).s()?;
            d2.execute(params![sid, text]).s()?;
        }
    }
    tx.prepare_cached("DELETE FROM search_seg WHERE rid=?1").s()?.execute(params![rid]).s()?;
    tx.prepare_cached("DELETE FROM search_doc WHERE rid=?1").s()?.execute(params![rid]).s()?;
    Ok(())
}

fn add_seg(tx: &Transaction, rid: i64, field: &str, prop: Option<&str>, block: Option<i64>, text: &str) -> AppResult<()> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(());
    }
    let sid: i64 = tx
        .prepare_cached("INSERT INTO search_seg(rid, field, prop, block, text) VALUES(?1,?2,?3,?4,?5) RETURNING sid")
        .s()?
        .query_row(params![rid, field, prop, block, text], |r| r.get(0))
        .s()?;
    tx.prepare_cached("INSERT INTO fts_tri(rowid, text) VALUES(?1, ?2)").s()?.execute(params![sid, text]).s()?;
    tx.prepare_cached("INSERT INTO fts_word(rowid, text) VALUES(?1, ?2)").s()?.execute(params![sid, text]).s()?;
    Ok(())
}

fn hash_value(v: Option<&Value>) -> String {
    match v {
        Some(v) if !v.is_null() => crate::util::sha256_hex(serde_json::to_string(v).unwrap_or_default().as_bytes()),
        _ => String::new(),
    }
}

/// (Re)index one record. Must be called inside the write transaction, after the row is upserted.
pub fn index_record(tx: &Transaction, ctx: &mut IndexCtx, rid: i64, rec: &Map<String, Value>) -> AppResult<()> {
    let id = s(rec, "id").to_string();
    ctx.invalidate(&id);
    let old_hash: Option<String> = tx
        .prepare_cached("SELECT schema_hash FROM search_doc WHERE rid=?1")
        .s()?
        .query_row(params![rid], |r| r.get(0))
        .optional()
        .s()?
        .flatten();
    remove_doc(tx, rid)?;
    if rec.get("deleted").and_then(|v| v.as_bool()).unwrap_or(false) {
        return Ok(());
    }
    let ty = s(rec, "type");
    let space_id = s(rec, "spaceId").to_string();
    let mut parent_id: Option<String> = None;
    let mut workspace_id: Option<String> = None;
    let mut schema_hash: Option<String> = None;
    let mut image = false;
    let (kind, title) = match ty {
        "page" => {
            parent_id = rec.get("parentId").and_then(|v| v.as_str()).map(String::from);
            image = has_image(rec.get("content")) || rec.get("banner").and_then(|b| b.get("type")).and_then(|t| t.as_str()) == Some("image");
            let is_db = s(rec, "kind") == "database";
            let parent_db = match &parent_id {
                Some(p) => ctx.parent(tx, p)?.filter(|m| s(m, "kind") == "database" && s(m, "type") == "page").cloned(),
                None => None,
            };
            let kind = if is_db {
                schema_hash = Some(hash_value(rec.get("database")));
                "database"
            } else if parent_db.is_some() {
                "row"
            } else {
                "page"
            };
            if let (Some(db), Some(Value::Object(props))) = (&parent_db, rec.get("props")) {
                let defs: Vec<Value> =
                    db.get("database").and_then(|d| d.get("properties")).and_then(|p| p.as_array()).cloned().unwrap_or_default();
                for def in &defs {
                    let pid = def.get("id").and_then(|i| i.as_str()).unwrap_or("");
                    if let Some(v) = props.get(pid) {
                        if let Some(text) = render_prop(ctx, tx, def, v) {
                            let pname = def.get("name").and_then(|n| n.as_str()).unwrap_or(pid).to_string();
                            add_seg(tx, rid, "property", Some(&pname), None, &text)?;
                        }
                    }
                }
            }
            if let Some(Value::Array(blocks)) = rec.get("content").and_then(|c| c.get("content")) {
                for (i, b) in blocks.iter().enumerate() {
                    add_seg(tx, rid, "body", None, Some(i as i64), &plain_text(b))?;
                }
            }
            let title = s(rec, "title").to_string();
            add_seg(tx, rid, "title", None, None, &title)?;
            (kind, title)
        }
        "space" | "workspace" => {
            workspace_id = if ty == "workspace" { Some(id.clone()) } else { rec.get("workspaceId").and_then(|v| v.as_str()).map(String::from) };
            let name = s(rec, "name").to_string();
            add_seg(tx, rid, "name", None, None, &name)?;
            add_seg(tx, rid, "description", None, None, s(rec, "description"))?;
            (ty, name)
        }
        "asset" => {
            image = s(rec, "mime").starts_with("image/");
            let name = s(rec, "name").to_string();
            add_seg(tx, rid, "name", None, None, &name)?;
            ("file", name)
        }
        _ => return Ok(()),
    };
    if ty == "page" && workspace_id.is_none() {
        // Kept for completeness; filters resolve workspaces through the space doc.
        workspace_id = ctx.space_workspace(tx, &space_id)?;
    }
    tx.prepare_cached(
        "INSERT INTO search_doc(rid,id,kind,space_id,workspace_id,parent_id,created_by,updated_by,updated_at,title,has_image,schema_hash)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
    )
    .s()?
    .execute(params![
        rid,
        id,
        kind,
        space_id,
        workspace_id,
        parent_id,
        s(rec, "createdBy"),
        s(rec, "updatedBy"),
        rec.get("updatedAt").and_then(|v| v.as_f64()).unwrap_or(0.0) as i64,
        title,
        image,
        schema_hash
    ])
    .s()?;
    // Schema changed (or database became/stopped being one): re-render its rows.
    let new_hash = schema_hash.unwrap_or_default();
    if old_hash.unwrap_or_default() != new_hash {
        ctx.pending_children.push((rid, id));
    }
    Ok(())
}

/// Re-render rows of databases whose schema changed during this batch.
pub fn flush_children(tx: &Transaction, ctx: &mut IndexCtx) -> AppResult<()> {
    let mut guard = 0;
    while let Some((_, db_id)) = ctx.pending_children.pop() {
        guard += 1;
        if guard > 100_000 {
            break;
        }
        ctx.invalidate(&db_id);
        let rows: Vec<(i64, String)> = {
            let mut st = tx
                .prepare_cached("SELECT r.rid, r.data FROM records r WHERE r.rid IN (SELECT rid FROM search_doc WHERE parent_id=?1)")
                .s()?;
            let v = st.query_map(params![db_id], |r| Ok((r.get(0)?, r.get(1)?))).s()?.collect::<Result<_, _>>().s()?;
            v
        };
        for (rid, data) in rows {
            if let Ok(Value::Object(m)) = serde_json::from_str::<Value>(&data) {
                // Rows are pages, never databases with their own children here unless nested; that's handled by the loop.
                index_record(tx, ctx, rid, &m)?;
            }
        }
    }
    Ok(())
}

/// Rebuild everything (index version change, `search.reindex`).
pub fn rebuild(tx: &Transaction) -> AppResult<usize> {
    tx.execute_batch(
        "DELETE FROM search_seg; DELETE FROM search_doc;
         INSERT INTO fts_tri(fts_tri) VALUES('delete-all'); INSERT INTO fts_word(fts_word) VALUES('delete-all');",
    )
    .s()?;
    let rows: Vec<(i64, String)> = {
        let mut st = tx.prepare("SELECT rid, data FROM records WHERE deleted=0 AND type IN ('page','space','workspace','asset') ORDER BY (json_extract(data,'$.kind')='database') DESC, rid").s()?;
        let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).s()?.collect::<Result<_, _>>().s()?;
        v
    };
    let mut ctx = IndexCtx::default();
    let n = rows.len();
    for (rid, data) in rows {
        if let Ok(Value::Object(m)) = serde_json::from_str::<Value>(&data) {
            index_record(tx, &mut ctx, rid, &m)?;
        }
    }
    // Databases were indexed first, so rows already saw their schema.
    ctx.pending_children.clear();
    Ok(n)
}

// ── Querying ───────────────────────────────────────────────────────────────

fn fts_quote(t: &str) -> String {
    format!("\"{}\"", t.replace('"', "\"\""))
}

fn field_weight(field: &str) -> f64 {
    match field {
        "title" | "name" => 4.0,
        "property" => 2.0,
        _ => 1.0,
    }
}

/// Case-insensitive occurrences of `needles` in `text`, as char-index ranges.
fn find_ranges(text: &str, needles: &[String]) -> Vec<(usize, usize)> {
    let hay: Vec<char> = text.chars().flat_map(|c| c.to_lowercase().next()).collect();
    let mut out = Vec::new();
    for n in needles {
        let nd: Vec<char> = n.chars().flat_map(|c| c.to_lowercase().next()).collect();
        if nd.is_empty() || nd.len() > hay.len() {
            continue;
        }
        let mut i = 0;
        while i + nd.len() <= hay.len() {
            if hay[i..i + nd.len()] == nd[..] {
                out.push((i, i + nd.len()));
                i += nd.len();
            } else {
                i += 1;
            }
        }
    }
    out.sort();
    // merge overlaps
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for r in out {
        match merged.last_mut() {
            Some(l) if r.0 <= l.1 => l.1 = l.1.max(r.1),
            _ => merged.push(r),
        }
    }
    merged
}

/// Build a snippet around the first match; ranges converted to UTF-16 offsets in the snippet.
pub fn make_snippet(text: &str, needles: &[String], long: bool) -> (String, Vec<[usize; 2]>) {
    let chars: Vec<char> = text.chars().collect();
    let ranges = find_ranges(text, needles);
    let (before, total) = if long { (40usize, 160usize) } else { (60, 200) };
    let start = match ranges.first() {
        Some(&(s, _)) if chars.len() > total => s.saturating_sub(before),
        _ => 0,
    };
    let end = (start + total).min(chars.len());
    let mut snippet = String::new();
    let prefix = start > 0;
    if prefix {
        snippet.push('…');
    }
    let body: String = chars[start..end].iter().collect::<String>().replace(['\n', '\r'], " ");
    snippet.push_str(&body);
    if end < chars.len() {
        snippet.push('…');
    }
    let offset_chars = if prefix { 1 } else { 0 };
    let snip_chars: Vec<char> = snippet.chars().collect();
    let u16_at = |ci: usize| -> usize { snip_chars[..ci.min(snip_chars.len())].iter().map(|c| c.len_utf16()).sum() };
    let out = ranges
        .into_iter()
        .filter(|&(s, e)| s >= start && e <= end)
        .map(|(s, e)| [u16_at(s - start + offset_chars), u16_at(e - start + offset_chars)])
        .collect();
    (snippet, out)
}

struct Filters {
    sql: String,
    args: Vec<Box<dyn rusqlite::ToSql>>,
}

fn build_filters(req: &SearchRequest) -> Filters {
    let mut sql = String::new();
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    let push_list = |sql: &mut String, args: &mut Vec<Box<dyn rusqlite::ToSql>>, col: &str, vals: &[String]| {
        args.push(Box::new(serde_json::to_string(vals).unwrap_or_default()));
        sql.push_str(&format!(" AND {col} IN (SELECT value FROM json_each(?{}))", args.len() + 100));
    };
    if let Some(k) = &req.kinds {
        if !k.is_empty() {
            push_list(&mut sql, &mut args, "d.kind", k);
        }
    }
    if let Some(sp) = &req.space_ids {
        if !sp.is_empty() {
            push_list(&mut sql, &mut args, "d.space_id", sp);
        }
    }
    if let Some(cb) = &req.created_by {
        if !cb.is_empty() {
            push_list(&mut sql, &mut args, "d.created_by", cb);
        }
    }
    if let Some(db) = &req.database_ids {
        if !db.is_empty() {
            push_list(&mut sql, &mut args, "d.parent_id", db);
            sql.push_str(" AND d.kind='row'");
        }
    }
    match &req.workspace_id {
        None => {}
        Some(Some(w)) => {
            args.push(Box::new(w.clone()));
            let n = args.len() + 100;
            sql.push_str(&format!(
                " AND (d.workspace_id = ?{n} AND d.kind IN ('workspace','space') OR d.space_id IN (SELECT id FROM search_doc WHERE kind='space' AND workspace_id = ?{n}))"
            ));
        }
        Some(None) => {
            sql.push_str(
                " AND d.kind != 'workspace' AND (d.space_id LIKE 'user:%' OR d.space_id IN (SELECT id FROM search_doc WHERE kind='space' AND workspace_id IS NULL))",
            );
        }
    }
    if let Some(a) = req.updated_after {
        args.push(Box::new(a as i64));
        sql.push_str(&format!(" AND d.updated_at > ?{}", args.len() + 100));
    }
    if let Some(b) = req.updated_before {
        args.push(Box::new(b as i64));
        sql.push_str(&format!(" AND d.updated_at < ?{}", args.len() + 100));
    }
    if let Some(h) = req.has_image {
        sql.push_str(if h { " AND d.has_image=1" } else { " AND d.has_image=0" });
    }
    if let Some(props) = &req.props {
        for (name, val) in props {
            args.push(Box::new(name.to_lowercase()));
            let a = args.len() + 100;
            let esc = val.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
            args.push(Box::new(format!("%{esc}%")));
            let b = args.len() + 100;
            sql.push_str(&format!(
                " AND EXISTS (SELECT 1 FROM search_seg p WHERE p.rid=d.rid AND p.field='property' AND lower(p.prop)=?{a} AND p.text LIKE ?{b} ESCAPE '\\')"
            ));
        }
    }
    Filters { sql, args }
}

struct SegHit {
    rid: i64,
    sid: i64,
    field: String,
    prop: Option<String>,
    block: Option<i64>,
    text: String,
    score: f64,
}

fn run_seg_query(conn: &Connection, table: &str, match_q: &str, f: &Filters, boost: f64, cap: usize) -> AppResult<Vec<SegHit>> {
    // Phase 1: candidate (sid, bm25). Unfiltered queries hit FTS5's fast `ORDER BY rank LIMIT` path.
    let ranked = table != "fts_tri";
    let sql = if f.sql.is_empty() && !ranked {
        format!("SELECT rowid, -1.0 FROM {table} WHERE {table} MATCH ?100 LIMIT {cap}")
    } else if !ranked {
        format!(
            "SELECT {table}.rowid, -1.0 FROM {table}
             JOIN search_seg s ON s.sid = {table}.rowid
             JOIN search_doc d ON d.rid = s.rid
             WHERE {table} MATCH ?100 {} LIMIT {cap}",
            f.sql
        )
    } else if f.sql.is_empty() {
        format!("SELECT rowid, rank FROM {table} WHERE {table} MATCH ?100 ORDER BY rank LIMIT {cap}")
    } else {
        format!(
            "SELECT {table}.rowid, {table}.rank FROM {table}
             JOIN search_seg s ON s.sid = {table}.rowid
             JOIN search_doc d ON d.rid = s.rid
             WHERE {table} MATCH ?100 {} ORDER BY {table}.rank LIMIT {cap}",
            f.sql
        )
    };
    let cands: Vec<(i64, f64)> = {
        let Ok(mut st) = conn.prepare_cached(&sql) else { return Ok(vec![]) };
        let mut params: Vec<(String, &dyn rusqlite::ToSql)> = vec![("?100".into(), &match_q as &dyn rusqlite::ToSql)];
        for (i, a) in f.args.iter().enumerate() {
            params.push((format!("?{}", i + 101), a.as_ref()));
        }
        let named: Vec<(&str, &dyn rusqlite::ToSql)> = params.iter().map(|(k, v)| (k.as_str(), *v)).collect();
        let v: Vec<(i64, f64)> = match st.query_map(named.as_slice(), |r| Ok((r.get(0)?, r.get(1)?))) {
            Ok(rows) => rows.flatten().collect(),
            Err(_) => return Ok(vec![]), // malformed MATCH expression: no hits from this table
        };
        v
    };
    // Phase 2: segment details for the candidates only.
    let mut st = conn.prepare_cached("SELECT rid, field, prop, block, text FROM search_seg WHERE sid=?1").s()?;
    let mut out = Vec::with_capacity(cands.len());
    for (sid, bm) in cands {
        let row = st
            .query_row(params![sid], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get(2)?, r.get(3)?, r.get::<_, String>(4)?)))
            .optional()
            .s()?;
        if let Some((rid, field, prop, block, text)) = row {
            let base = if ranked { (-bm).max(0.01) } else { 1.0 / (1.0 + text.chars().count() as f64 / 60.0) };
            out.push(SegHit { rid, sid, score: base * field_weight(&field) * boost, field, prop, block, text });
        }
    }
    Ok(out)
}

/// Docs where every term matches some segment (not necessarily the same one).
fn doc_and(conn: &Connection, terms: &[String], f: &Filters, limit: usize) -> AppResult<Vec<SegHit>> {
    let inter = (1..=terms.len())
        .map(|i| format!("SELECT s.rid FROM fts_word JOIN search_seg s ON s.sid = fts_word.rowid WHERE fts_word MATCH ?{i}"))
        .collect::<Vec<_>>()
        .join(" INTERSECT ");
    let sql = if f.sql.is_empty() {
        format!("SELECT rid FROM ({inter}) LIMIT {}", limit * 2)
    } else {
        format!("SELECT rid FROM ({inter}) WHERE rid IN (SELECT d.rid FROM search_doc d WHERE 1=1 {}) LIMIT {}", f.sql, limit * 2)
    };
    let rids: Vec<i64> = {
        let Ok(mut st) = conn.prepare_cached(&sql) else { return Ok(vec![]) };
        let mut params: Vec<(String, &dyn rusqlite::ToSql)> = Vec::new();
        for (i, t) in terms.iter().enumerate() {
            params.push((format!("?{}", i + 1), t as &dyn rusqlite::ToSql));
        }
        for (i, a) in f.args.iter().enumerate() {
            params.push((format!("?{}", i + 101), a.as_ref()));
        }
        let named: Vec<(&str, &dyn rusqlite::ToSql)> = params.iter().map(|(k, v)| (k.as_str(), *v)).collect();
        let v: Vec<i64> = match st.query_map(named.as_slice(), |r| r.get(0)) {
            Ok(rows) => rows.flatten().collect(),
            Err(_) => return Ok(vec![]),
        };
        v
    };
    if rids.is_empty() {
        return Ok(vec![]);
    }
    let rid_json = serde_json::to_string(&rids).s()?;
    let mut out = Vec::new();
    let mut st = conn
        .prepare_cached(
            "SELECT s.sid, s.rid, s.field, s.prop, s.block, s.text, fts_word.rank FROM fts_word
             JOIN search_seg s ON s.sid = fts_word.rowid
             WHERE fts_word MATCH ?1 AND s.rid IN (SELECT value FROM json_each(?2))",
        )
        .s()?;
    for t in terms {
        let rows = st.query_map(params![t, rid_json], |r| {
            let field: String = r.get(2)?;
            let bm: f64 = r.get(6)?;
            Ok(SegHit {
                sid: r.get(0)?,
                rid: r.get(1)?,
                score: (-bm).max(0.01) * field_weight(&field),
                field,
                prop: r.get(3)?,
                block: r.get(4)?,
                text: r.get(5)?,
            })
        });
        if let Ok(rows) = rows {
            out.extend(rows.flatten());
        }
    }
    Ok(out)
}

fn pack(a: char, b: char, c: char) -> u64 {
    ((a as u64) << 42) | ((b as u64) << 21) | (c as u64)
}

fn packed_trigrams(s: &str) -> Vec<u64> {
    let c: Vec<char> = s.chars().flat_map(|c| c.to_lowercase().next()).collect();
    let mut v: Vec<u64> = c.windows(3).map(|w| pack(w[0], w[1], w[2])).collect();
    v.sort_unstable();
    v.dedup();
    v
}

#[allow(dead_code)]
fn trigrams(s: &str) -> Vec<String> {
    let c: Vec<char> = s.to_lowercase().chars().collect();
    if c.len() < 3 {
        return vec![];
    }
    let mut v: Vec<String> = c.windows(3).map(|w| w.iter().collect()).collect();
    v.sort();
    v.dedup();
    v
}

/// Max query terms (whitespace tokens) considered; the rest of a pasted text is ignored.
pub const MAX_TERMS: usize = 16;

pub fn query(conn: &Connection, req: &SearchRequest) -> AppResult<Vec<SearchHit>> {
    let limit = req.limit.unwrap_or(50).clamp(1, 500);
    // Bounded: every term is one more FTS lookup (and an INTERSECT arm in `doc_and`) while the
    // store lock is held; a pasted paragraph used to lock the DB for >10 s. Terms past the cap
    // also collided with the `?101..` filter parameters.
    let tokens: Vec<String> =
        req.text.split_whitespace().map(|t| t.trim_matches('"').to_string()).filter(|t| !t.is_empty()).take(MAX_TERMS).collect();
    let phrases: Vec<String> =
        req.phrases.iter().map(|p| p.trim().to_string()).filter(|p| !p.is_empty()).take(MAX_TERMS / 2).collect();
    let mut needles: Vec<String> = tokens.iter().chain(phrases.iter()).cloned().collect();
    needles.sort_by_key(|n| std::cmp::Reverse(n.chars().count()));
    let f = build_filters(req);
    let cap = (limit * 8).max(200);
    let mut segs: Vec<SegHit> = Vec::new();

    if needles.is_empty() {
        // Filter-only query: newest first; property segments matching `props` become the matches.
        let sql = format!("SELECT d.rid FROM search_doc d WHERE 1=1 {} ORDER BY d.updated_at DESC LIMIT {limit}", f.sql);
        let mut st = conn.prepare_cached(&sql).s()?;
        let params: Vec<(String, &dyn rusqlite::ToSql)> =
            f.args.iter().enumerate().map(|(i, a)| (format!("?{}", i + 101), a.as_ref())).collect();
        let named: Vec<(&str, &dyn rusqlite::ToSql)> = params.iter().map(|(k, v)| (k.as_str(), *v)).collect();
        let rids: Vec<i64> = st.query_map(named.as_slice(), |r| r.get(0)).s()?.flatten().collect();
        let n = rids.len().max(1) as f64;
        for (i, rid) in rids.into_iter().enumerate() {
            segs.push(SegHit { rid, sid: -1, field: String::new(), prop: None, block: None, text: String::new(), score: 1.0 - i as f64 / (n * 2.0) });
        }
    } else {
        // 1) word index (prefix match on last/all tokens) for bm25 ranking
        // Type-ahead: only the last token is a prefix; earlier ones are complete words.
        let word_q: Vec<String> = tokens
            .iter()
            .enumerate()
            .map(|(i, t)| if i + 1 == tokens.len() { format!("{}*", fts_quote(t)) } else { fts_quote(t) })
            .chain(phrases.iter().map(|p| fts_quote(p)))
            .collect();
        segs.extend(run_seg_query(conn, "fts_word", &word_q.join(" "), &f, 1.5, cap)?);
        // 2) trigram index for substrings (needs ≥3 chars per term)
        let short_terms = needles.iter().any(|t| t.chars().count() < 3);
        let tri_terms: Vec<String> = if short_terms {
            // "rown f": search the raw text as one substring when any term is too short for trigrams
            let raw = req.text.trim();
            if raw.chars().count() >= 3 && phrases.is_empty() { vec![fts_quote(raw)] } else { vec![] }
        } else {
            needles.iter().map(|t| fts_quote(t)).collect()
        };
        // Word hits already saturate the candidate budget: substring pass adds nothing rankable.
        let word_docs = segs.iter().map(|h| h.rid).collect::<HashSet<_>>().len();
        if !tri_terms.is_empty() && word_docs < limit {
            segs.extend(run_seg_query(conn, "fts_tri", &tri_terms.join(" "), &f, 1.0, cap)?);
        }
        // 2b) terms spread over different segments of one doc (title has one word, body another)
        let n_terms = word_q.len();
        if n_terms > 1 && segs.iter().map(|h| h.rid).collect::<HashSet<_>>().len() < limit {
            segs.extend(doc_and(conn, &word_q, &f, limit)?);
        }
        // 3) typo tolerance: nothing found -> titles/names where every query token shares at least
        //    half of its trigrams (scanned in Rust: much cheaper than an OR-of-trigrams FTS query).
        if segs.is_empty() && req.text.chars().count() >= 4 && phrases.is_empty() {
            let tok_grams: Vec<Vec<u64>> = tokens.iter().map(|t| packed_trigrams(t)).filter(|g| !g.is_empty()).collect();
            if !tok_grams.is_empty() {
                let sql = format!("SELECT d.rid, d.kind, d.title FROM search_doc d WHERE d.title != '' {}", f.sql);
                let mut st = conn.prepare_cached(&sql).s()?;
                let params: Vec<(String, &dyn rusqlite::ToSql)> =
                    f.args.iter().enumerate().map(|(i, a)| (format!("?{}", i + 101), a.as_ref())).collect();
                let named: Vec<(&str, &dyn rusqlite::ToSql)> = params.iter().map(|(k, v)| (k.as_str(), *v)).collect();
                let mut rows = st.query(named.as_slice()).s()?;
                let mut seen = [false; 64];
                while let Some(r) = rows.next().s()? {
                    let title_ref = r.get_ref(2).s()?.as_str().unwrap_or("");
                    let lower: Vec<char> = title_ref.chars().flat_map(|c| c.to_lowercase().next()).collect();
                    if lower.len() < 3 {
                        continue;
                    }
                    let mut sim_sum = 0.0;
                    let mut ok = true;
                    for g in &tok_grams {
                        seen[..g.len().min(64)].iter_mut().for_each(|x| *x = false);
                        let mut share = 0usize;
                        for w in lower.windows(3) {
                            let k = pack(w[0], w[1], w[2]);
                            if let Some(pos) = g.iter().position(|x| *x == k) {
                                if pos < 64 && !seen[pos] {
                                    seen[pos] = true;
                                    share += 1;
                                }
                            }
                        }
                        if share * 5 < g.len() * 2 {
                            ok = false;
                            break;
                        }
                        sim_sum += share as f64 / g.len() as f64;
                    }
                    if !ok {
                        continue;
                    }
                    let rid: i64 = r.get(0).s()?;
                    let kind: String = r.get(1).s()?;
                    let field = if matches!(kind.as_str(), "page" | "row" | "database") { "title" } else { "name" };
                    let sim = sim_sum / tok_grams.len() as f64;
                    segs.push(SegHit {
                        rid,
                        sid: i64::MAX - rid,
                        field: field.into(),
                        prop: None,
                        block: None,
                        text: title_ref.to_string(),
                        score: sim * field_weight(field) / (1.0 + (lower.len() as f64 / 40.0)),
                    });
                }
            }
        }
    }

    // Group by doc: score = best segment + 10% of the rest (distinct segments only).
    let mut by_doc: HashMap<i64, Vec<SegHit>> = HashMap::new();
    for h in segs {
        let v = by_doc.entry(h.rid).or_default();
        if let Some(existing) = v.iter_mut().find(|e| e.sid == h.sid && h.sid >= 0) {
            if h.score > existing.score {
                existing.score = h.score;
            }
        } else {
            v.push(h);
        }
    }
    let mut docs: Vec<(i64, f64, Vec<SegHit>)> = by_doc
        .into_iter()
        .map(|(rid, mut v)| {
            v.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
            let score = v.first().map(|x| x.score).unwrap_or(0.0) + v.iter().skip(1).map(|x| x.score * 0.1).sum::<f64>();
            (rid, score, v)
        })
        .collect();
    docs.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    docs.truncate(limit);

    let mut out = Vec::with_capacity(docs.len());
    let mut doc_st = conn
        .prepare_cached("SELECT id, kind, title, space_id, parent_id, updated_at, COALESCE(updated_by,'') FROM search_doc WHERE rid=?1")
        .s()?;
    for (rid, score, segs) in docs {
        let Some((id, kind, title, space_id, parent_id, updated_at, updated_by)) = doc_st
            .query_row(params![rid], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, Option<String>>(4)?, r.get::<_, i64>(5)?, r.get::<_, String>(6)?))
            })
            .optional()
            .s()?
        else {
            continue;
        };
        let mut matches = Vec::new();
        for sg in segs.into_iter().filter(|s| s.sid >= 0).take(3) {
            let (text, ranges) = make_snippet(&sg.text, &needles, sg.field == "body" || sg.field == "description");
            matches.push(SearchMatch {
                field: sg.field.clone(),
                property: if sg.field == "property" { sg.prop.clone() } else { None },
                text,
                ranges,
                block_index: if sg.field == "body" { sg.block } else { None },
            });
        }
        if matches.is_empty() {
            if let Some(props) = &req.props {
                // filter-only: surface the matching property values
                let mut st = conn.prepare_cached("SELECT prop, text FROM search_seg WHERE rid=?1 AND field='property'").s()?;
                let rows: Vec<(String, String)> = st.query_map(params![rid], |r| Ok((r.get(0)?, r.get(1)?))).s()?.flatten().collect();
                for (p, t) in rows {
                    if let Some((_, v)) = props.iter().find(|(k, _)| k.eq_ignore_ascii_case(&p)) {
                        let (text, ranges) = make_snippet(&t, std::slice::from_ref(v), false);
                        matches.push(SearchMatch { field: "property".into(), property: Some(p), text, ranges, block_index: None });
                    }
                }
                matches.truncate(3);
            }
        }
        out.push(SearchHit {
            id,
            kind,
            title,
            space_id,
            parent_id,
            score: (score * 1000.0).round() / 1000.0,
            matches,
            updated_at,
            updated_by,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;
    use serde_json::json;

    fn mu(id: &str, space: &str, kind: &str, patch: Value) -> Value {
        json!({"mid": format!("m-{id}-{}", crate::util::new_id()), "type": kind, "id": id, "spaceId": space, "patch": patch, "ts": 1_700_000_000_000i64, "clientId": "c"})
    }

    fn doc(blocks: &[&str]) -> Value {
        json!({"type":"doc","content": blocks.iter().map(|b| json!({"type":"paragraph","content":[{"type":"text","text": b}]})).collect::<Vec<_>>()})
    }

    fn req(text: &str) -> SearchRequest {
        SearchRequest { text: text.into(), ..Default::default() }
    }

    fn seed() -> Store {
        let s = Store::open_in_memory().unwrap();
        let schema = json!({"properties":[
            {"id":"title","name":"Name","type":"title"},
            {"id":"st","name":"Status","type":"status","options":[{"id":"o1","name":"Bugged","color":"red"},{"id":"o2","name":"Done","color":"green"}]},
            {"id":"due","name":"Due","type":"date"},
            {"id":"ok","name":"Shipped","type":"checkbox"}
        ],"views":[],"activeViewId":""});
        s.mutate(vec![
            mu("ws1", "ws:ws1", "workspace", json!({"name":"Blackgate","description":"Security company"})),
            mu("sp1", "sp1", "space", json!({"name":"Engineering","description":"Team space","storage":"local","workspaceId":"ws1"})),
            mu("sp2", "sp2", "space", json!({"name":"Personal","description":"","storage":"local","workspaceId":null})),
            mu("db1", "sp1", "page", json!({"title":"Bugs","kind":"database","database":schema,"parentId":null,"createdBy":"u1"})),
            mu("r1", "sp1", "page", json!({"title":"Login loops","kind":"page","parentId":"db1","props":{"st":"o1","due":{"start":1_764_633_600_000i64,"allDay":true},"ok":true},"content":doc(&["Steps to reproduce","Token refresh fails"]),"createdBy":"u2"})),
            mu("p1", "sp2", "page", json!({"title":"Grocery list","kind":"page","parentId":null,"content":doc(&["milk and eggs","caf\u{e9} au lait"]),"createdBy":"u1"})),
            mu("a1", "sp2", "asset", json!({"name":"diagram-final.png","mime":"image/png","sha256":"ab"})),
        ], "local").unwrap();
        s
    }

    #[test]
    fn finds_titles_blocks_props_and_names() {
        let s = seed();
        let h = s.search_query(&req("refresh")).unwrap();
        assert_eq!(h[0].id, "r1");
        assert_eq!(h[0].kind, "row");
        assert_eq!(h[0].parent_id.as_deref(), Some("db1"));
        let m = &h[0].matches[0];
        assert_eq!(m.field, "body");
        assert_eq!(m.block_index, Some(1));
        assert_eq!(&m.text[m.ranges[0][0]..m.ranges[0][1]], "refresh");

        let h = s.search_query(&req("bugged")).unwrap();
        assert_eq!(h[0].id, "r1");
        assert_eq!(h[0].matches[0].property.as_deref(), Some("Status"));
        assert!(s.search_query(&req("December")).unwrap().iter().any(|h| h.id == "r1"));
        assert!(s.search_query(&req("shipped")).unwrap().iter().any(|h| h.id == "r1"));
        assert_eq!(s.search_query(&req("rocery")).unwrap()[0].id, "p1");
        assert_eq!(s.search_query(&req("cafe")).unwrap()[0].id, "p1");
        assert_eq!(s.search_query(&req("blackgate")).unwrap()[0].kind, "workspace");
        assert_eq!(s.search_query(&req("diagram")).unwrap()[0].kind, "file");
        assert_eq!(s.search_query(&req("grocrey list")).unwrap().first().map(|h| h.id.as_str()), Some("p1"));
        assert_eq!(s.search_query(&req("bugs")).unwrap()[0].id, "db1");
        assert_eq!(s.search("milk", 5).unwrap()[0].id, "p1");
    }

    #[test]
    fn filters() {
        let s = seed();
        let mut r = req("");
        r.props = Some([("status".to_string(), "bugged".to_string())].into());
        let h = s.search_query(&r).unwrap();
        assert_eq!(h.len(), 1);
        assert_eq!(h[0].matches[0].property.as_deref(), Some("Status"));

        let mut r = req("e");
        r.workspace_id = Some(Some("ws1".into()));
        let ids: HashSet<String> = s.search_query(&r).unwrap().into_iter().map(|h| h.id).collect();
        assert!(ids.contains("sp1") && !ids.contains("p1") && !ids.contains("sp2"), "{ids:?}");

        let mut r = req("");
        r.workspace_id = Some(None);
        let ids: HashSet<String> = s.search_query(&r).unwrap().into_iter().map(|h| h.id).collect();
        assert!(ids.contains("p1") && !ids.contains("r1") && !ids.contains("ws1"), "{ids:?}");

        let mut r = req("");
        r.kinds = Some(vec!["row".into()]);
        r.database_ids = Some(vec!["db1".into()]);
        assert_eq!(s.search_query(&r).unwrap().len(), 1);

        let mut r = req("");
        r.created_by = Some(vec!["u1".into()]);
        r.kinds = Some(vec!["page".into(), "database".into()]);
        assert_eq!(s.search_query(&r).unwrap().len(), 2);

        let mut r = req("");
        r.has_image = Some(true);
        assert_eq!(s.search_query(&r).unwrap()[0].id, "a1");

        let mut r = req("lait");
        r.phrases = vec!["au lait".into()];
        assert_eq!(s.search_query(&r).unwrap()[0].id, "p1");
    }

    #[test]
    fn schema_change_rerenders_rows_and_deletes_unindex() {
        let s = seed();
        let mut db = s.get("db1").unwrap().unwrap();
        db["database"]["properties"][1]["options"][0]["name"] = json!("Broken");
        s.mutate(vec![mu("db1", "sp1", "page", json!({"database": db["database"]}))], "local").unwrap();
        assert!(s.search_query(&req("bugged")).unwrap().is_empty());
        assert_eq!(s.search_query(&req("broken")).unwrap()[0].id, "r1");
        s.mutate(vec![mu("p1", "sp2", "page", json!({"deleted": true}))], "local").unwrap();
        assert!(s.search_query(&req("grocery")).unwrap().is_empty());
        s.apply_remote(vec![json!({"id":"r9","type":"page","spaceId":"sp1","parentId":"db9","title":"Orphan","props":{"x":"ox"},"deleted":false})]).unwrap();
        assert_eq!(s.search_query(&req("orphan")).unwrap()[0].kind, "page");
        s.apply_remote(vec![json!({"id":"db9","type":"page","spaceId":"sp1","kind":"database","title":"DB9","deleted":false,
            "database":{"properties":[{"id":"x","name":"Phase","type":"select","options":[{"id":"ox","name":"Alpha","color":"blue"}]}],"views":[],"activeViewId":""}})]).unwrap();
        let h = s.search_query(&req("alpha")).unwrap();
        assert_eq!(h[0].id, "r9");
        assert_eq!(h[0].kind, "row");
        let (n, _) = s.reindex().unwrap();
        assert!(n >= 7);
        assert_eq!(s.search_query(&req("alpha")).unwrap()[0].id, "r9");
    }

    #[test]
    fn snippet_ranges_are_utf16() {
        let (t, r) = make_snippet("\u{1F600} hello world", &["world".into()], false);
        let u: Vec<u16> = t.encode_utf16().collect();
        assert_eq!(String::from_utf16(&u[r[0][0]..r[0][1]]).unwrap(), "world");
    }

    #[test]
    fn pasted_paragraph_is_bounded() {
        let s = seed();
        // 300 common words plus filters: used to run 300 FTS lookups + a 300-arm INTERSECT under
        // the store lock (10 s on 10k pages) and bind term #101 over the first filter param.
        let text = format!("grocery {}", "milk ".repeat(300));
        let mut r = req(&text);
        r.kinds = Some(vec!["page".into()]);
        let h = s.search_query(&r).unwrap();
        assert_eq!(h.first().map(|h| h.id.as_str()), Some("p1"));
    }

    #[test]
    fn ten_k_pages_query_fast() {
        let s = Store::open_in_memory().unwrap();
        let words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima"];
        let muts: Vec<Value> = (0..10_000)
            .map(|i| {
                let w = |k: usize| words[(i * 7 + k * 3) % words.len()];
                mu(&format!("p{i}"), "sp", "page", json!({
                    "title": format!("{} {} note {i}", w(0), w(1)),
                    "content": doc(&[&format!("{} {} {} meeting summary {i}", w(2), w(3), w(4)), &format!("action items for {} and {}", w(5), w(6))]),
                }))
            })
            .collect();
        s.mutate(muts, "local").unwrap();
        for q in ["meeting", "foxtrot golf", "note 4242", "ummary", "zzzz"] {
            let r = req(q);
            let _ = s.search_query(&r).unwrap();
            let t = std::time::Instant::now();
            let h = s.search_query(&r).unwrap();
            let el = t.elapsed();
            eprintln!("search {q:?}: {} hits in {el:?}", h.len());
            if !cfg!(debug_assertions) {
                assert!(el.as_millis() < 15, "{q:?} took {el:?}");
            }
        }
    }
}
