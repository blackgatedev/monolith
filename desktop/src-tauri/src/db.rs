//! Tauri commands for the local store (`db_*`, `outbox_*`, `kv_*`).

use crate::store::{DbQuery, SearchHit, Store};
use crate::util::AppResult;
use serde_json::Value;
use std::sync::Arc;
use tauri::ipc::Response;
use tauri::State;

type St<'a> = State<'a, Arc<Store>>;

/// Run a store call on the blocking pool. Every store call takes the single SQLite connection's
/// mutex and may wait behind a long write (bulk mutate, restore, reindex); doing that directly in
/// an `async` command parks a tokio worker, and a handful of them starve every other async
/// command, event and the MCP server.
async fn blocking<T: Send + 'static>(store: &St<'_>, f: impl FnOnce(&Store) -> AppResult<T> + Send + 'static) -> AppResult<T> {
    let s = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || f(&s)).await.map_err(|e| e.to_string())?
}

/// Records are returned as a pre-built JSON string (no per-record re-serialization).
#[tauri::command]
pub async fn db_query(q: DbQuery, store: St<'_>) -> AppResult<Response> {
    Ok(Response::new(blocking(&store, move |s| s.query_json(&q)).await?))
}

#[tauri::command]
pub async fn db_get(id: String, store: St<'_>) -> AppResult<Response> {
    Ok(Response::new(blocking(&store, move |s| s.get_json(&id)).await?.unwrap_or_else(|| "null".into())))
}

#[tauri::command]
pub async fn db_mutate(mutations: Vec<Value>, source: Option<String>, store: St<'_>) -> AppResult<Vec<Value>> {
    let source = match source.as_deref() {
        Some(s @ ("local" | "remote" | "mcp" | "restore")) => s.to_string(),
        _ => "local".into(),
    };
    blocking(&store, move |s| s.mutate(mutations, &source)).await
}

#[tauri::command]
pub async fn db_apply_remote(records: Vec<Value>, store: St<'_>) -> AppResult<()> {
    blocking(&store, move |s| s.apply_remote(records)).await
}

#[tauri::command]
pub async fn db_search(text: String, limit: Option<usize>, store: St<'_>) -> AppResult<Vec<SearchHit>> {
    blocking(&store, move |s| s.search(&text, limit.unwrap_or(20))).await
}

#[tauri::command]
pub async fn outbox_peek(limit: usize, store: St<'_>) -> AppResult<Vec<Value>> {
    blocking(&store, move |s| s.outbox_peek(limit)).await
}

#[tauri::command]
pub async fn outbox_ack(mids: Vec<String>, store: St<'_>) -> AppResult<()> {
    blocking(&store, move |s| s.outbox_ack(&mids)).await
}

#[tauri::command]
pub async fn outbox_fail(mids: Vec<String>, store: St<'_>) -> AppResult<()> {
    blocking(&store, move |s| s.outbox_fail(&mids)).await
}

#[tauri::command]
pub async fn outbox_count(store: St<'_>) -> AppResult<i64> {
    blocking(&store, |s| s.outbox_count()).await
}

#[tauri::command]
pub async fn kv_get(key: String, store: St<'_>) -> AppResult<Option<Value>> {
    blocking(&store, move |s| s.kv_get(&key)).await
}

#[tauri::command]
pub async fn kv_set(key: String, value: Option<Value>, store: St<'_>) -> AppResult<()> {
    blocking(&store, move |s| s.kv_set(&key, &value.unwrap_or(Value::Null))).await
}

#[tauri::command]
pub async fn search_query(req: crate::search::SearchRequest, store: St<'_>) -> AppResult<Vec<crate::search::SearchHit>> {
    blocking(&store, move |s| s.search_query(&req)).await
}

#[tauri::command]
pub async fn search_reindex(store: St<'_>) -> AppResult<Value> {
    let (n, ms) = blocking(&store, |s| s.reindex()).await?;
    Ok(serde_json::json!({ "records": n, "ms": ms as u64 }))
}

// ── Yjs page state (`docs.*`) ───────────────────────────────────────────────

#[tauri::command]
pub async fn docs_load(page_id: String, store: St<'_>) -> AppResult<Option<crate::store::DocState>> {
    blocking(&store, move |s| s.docs_load(&page_id)).await
}

#[tauri::command]
pub async fn docs_append(page_id: String, update: String, dirty: bool, store: St<'_>) -> AppResult<i64> {
    blocking(&store, move |s| s.docs_append(&page_id, &update, dirty)).await
}

#[tauri::command]
pub async fn docs_compact(page_id: String, update: String, upto: i64, store: St<'_>) -> AppResult<()> {
    blocking(&store, move |s| s.docs_compact(&page_id, &update, upto)).await
}

#[tauri::command]
pub async fn docs_mark_clean(page_id: String, upto: i64, store: St<'_>) -> AppResult<()> {
    blocking(&store, move |s| s.docs_mark_clean(&page_id, upto)).await
}

#[tauri::command]
pub async fn docs_dirty(store: St<'_>) -> AppResult<Vec<String>> {
    blocking(&store, |s| s.docs_dirty()).await
}

#[tauri::command]
pub async fn docs_remove(page_id: String, store: St<'_>) -> AppResult<()> {
    blocking(&store, move |s| s.docs_remove(&page_id)).await
}
