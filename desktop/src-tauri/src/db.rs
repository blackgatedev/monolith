//! Tauri commands for the local store (`db_*`, `outbox_*`, `kv_*`).

use crate::store::{DbQuery, SearchHit, Store};
use crate::util::AppResult;
use serde_json::Value;
use std::sync::Arc;
use tauri::ipc::Response;
use tauri::State;

type St<'a> = State<'a, Arc<Store>>;

/// Records are returned as a pre-built JSON string (no per-record re-serialization).
#[tauri::command]
pub async fn db_query(q: DbQuery, store: St<'_>) -> AppResult<Response> {
    Ok(Response::new(store.query_json(&q)?))
}

#[tauri::command]
pub async fn db_get(id: String, store: St<'_>) -> AppResult<Response> {
    Ok(Response::new(store.get_json(&id)?.unwrap_or_else(|| "null".into())))
}

#[tauri::command]
pub async fn db_mutate(mutations: Vec<Value>, source: Option<String>, store: St<'_>) -> AppResult<Vec<Value>> {
    let source = match source.as_deref() {
        Some(s @ ("local" | "remote" | "mcp" | "restore")) => s.to_string(),
        _ => "local".into(),
    };
    store.mutate(mutations, &source)
}

#[tauri::command]
pub async fn db_apply_remote(records: Vec<Value>, store: St<'_>) -> AppResult<()> {
    store.apply_remote(records)
}

#[tauri::command]
pub async fn db_search(text: String, limit: Option<usize>, store: St<'_>) -> AppResult<Vec<SearchHit>> {
    store.search(&text, limit.unwrap_or(20))
}

#[tauri::command]
pub async fn outbox_peek(limit: usize, store: St<'_>) -> AppResult<Vec<Value>> {
    store.outbox_peek(limit)
}

#[tauri::command]
pub async fn outbox_ack(mids: Vec<String>, store: St<'_>) -> AppResult<()> {
    store.outbox_ack(&mids)
}

#[tauri::command]
pub async fn outbox_fail(mids: Vec<String>, store: St<'_>) -> AppResult<()> {
    store.outbox_fail(&mids)
}

#[tauri::command]
pub async fn outbox_count(store: St<'_>) -> AppResult<i64> {
    store.outbox_count()
}

#[tauri::command]
pub async fn kv_get(key: String, store: St<'_>) -> AppResult<Option<Value>> {
    store.kv_get(&key)
}

#[tauri::command]
pub async fn kv_set(key: String, value: Option<Value>, store: St<'_>) -> AppResult<()> {
    store.kv_set(&key, &value.unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn search_query(req: crate::search::SearchRequest, store: St<'_>) -> AppResult<Vec<crate::search::SearchHit>> {
    store.search_query(&req)
}

#[tauri::command]
pub async fn search_reindex(store: St<'_>) -> AppResult<Value> {
    let s = store.inner().clone();
    let (n, ms) = tauri::async_runtime::spawn_blocking(move || s.reindex()).await.map_err(|e| e.to_string())??;
    Ok(serde_json::json!({ "records": n, "ms": ms as u64 }))
}
