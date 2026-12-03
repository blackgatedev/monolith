//! Content-addressed asset store (`assets/<sha[0..2]>/<sha>`) plus the `monolith://` URI scheme.

use crate::store::Store;
use crate::util::{new_id, now_ms, sha256_hex, AppResult, S};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::http::{header, Request, Response, StatusCode};
use tauri::ipc::InvokeBody;
use tauri::{Manager, Runtime, State, UriSchemeContext, UriSchemeResponder};

pub struct AssetStore {
    root: PathBuf,
}

impl AssetStore {
    pub fn new(root: PathBuf) -> AppResult<Self> {
        std::fs::create_dir_all(&root).s()?;
        Ok(Self { root })
    }

    pub fn path(&self, sha: &str) -> AppResult<PathBuf> {
        if sha.len() < 8 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(format!("invalid asset hash: {sha}"));
        }
        let sha = sha.to_ascii_lowercase();
        Ok(self.root.join(&sha[..2]).join(&sha))
    }

    pub fn exists(&self, sha: &str) -> bool {
        self.path(sha).map(|p| p.is_file()).unwrap_or(false)
    }

    /// Write bytes under their sha256 (no-op if already present). Atomic via temp file + rename.
    pub fn write(&self, bytes: &[u8]) -> AppResult<String> {
        let sha = sha256_hex(bytes);
        self.write_known(&sha, bytes)?;
        Ok(sha)
    }

    fn write_known(&self, sha: &str, bytes: &[u8]) -> AppResult<()> {
        let path = self.path(sha)?;
        if path.is_file() {
            return Ok(());
        }
        let dir = path.parent().ok_or("bad asset path")?;
        std::fs::create_dir_all(dir).s()?;
        let tmp = dir.join(format!(".{}.{}.tmp", sha, new_id()));
        std::fs::write(&tmp, bytes).s()?;
        if let Err(e) = std::fs::rename(&tmp, &path) {
            let _ = std::fs::remove_file(&tmp);
            if !path.is_file() {
                return Err(e.to_string());
            }
        }
        Ok(())
    }

    /// Write bytes that must hash to `sha` (used by import and putBytes for known records).
    pub fn write_verified(&self, sha: &str, bytes: &[u8]) -> AppResult<()> {
        let actual = sha256_hex(bytes);
        if !actual.eq_ignore_ascii_case(sha) {
            return Err(format!("asset hash mismatch: expected {sha}, got {actual}"));
        }
        self.write_known(&actual, bytes)
    }

    pub fn read(&self, sha: &str) -> AppResult<Option<Vec<u8>>> {
        let p = self.path(sha)?;
        match std::fs::read(&p) {
            Ok(b) => Ok(Some(b)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PutMeta {
    pub space_id: String,
    pub name: String,
    pub mime: String,
    pub id: Option<String>,
}

fn session_user(store: &Store) -> String {
    store
        .kv_get("session")
        .ok()
        .flatten()
        .and_then(|s| s.pointer("/user/id").and_then(|v| v.as_str()).map(String::from))
        .unwrap_or_else(|| "local".into())
}

/// Store bytes and write the asset record through the normal mutate path (outbox/cloud aware).
pub fn put_asset(store: &Store, assets: &AssetStore, meta: PutMeta, bytes: &[u8]) -> AppResult<Value> {
    let sha = assets.write(bytes)?;
    let id = meta.id.unwrap_or_else(new_id);
    store.asset_map_set(&id, &sha)?;
    let now = now_ms();
    let user = session_user(store);
    let rec = json!({
        "id": id, "type": "asset", "spaceId": meta.space_id, "createdAt": now, "updatedAt": now,
        "createdBy": user, "updatedBy": user, "deleted": false, "seq": 0,
        "name": meta.name, "mime": meta.mime, "size": bytes.len(), "sha256": sha,
    });
    let m = json!({
        "mid": uuid::Uuid::new_v4().to_string(), "type": "asset", "id": id, "spaceId": meta.space_id,
        "patch": rec, "ts": now, "clientId": store.kv_get("clientId").ok().flatten().unwrap_or(Value::from("local")),
    });
    let out = store.mutate(vec![m], "local")?;
    Ok(out.into_iter().next().unwrap_or(rec))
}

fn raw_body(request: &tauri::ipc::Request<'_>) -> AppResult<Vec<u8>> {
    match request.body() {
        InvokeBody::Raw(b) => Ok(b.clone()),
        InvokeBody::Json(Value::Array(a)) => {
            // Fallback when the caller sent a plain number array.
            Ok(a.iter().map(|v| v.as_u64().unwrap_or(0) as u8).collect())
        }
        _ => Err("expected a raw byte body".into()),
    }
}

fn header_json<T: for<'de> Deserialize<'de>>(request: &tauri::ipc::Request<'_>, name: &str) -> AppResult<T> {
    let v = request.headers().get(name).ok_or_else(|| format!("missing header {name}"))?;
    let decoded = percent_encoding::percent_decode(v.as_bytes()).decode_utf8().s()?;
    serde_json::from_str(&decoded).s()
}

// ── Commands ───────────────────────────────────────────────────────────────

/// Body: raw bytes. Header `x-monolith-meta`: URI-encoded JSON `{spaceId, name, mime, id?}`.
#[tauri::command]
pub async fn assets_put(
    request: tauri::ipc::Request<'_>,
    store: State<'_, Arc<Store>>,
    assets: State<'_, Arc<AssetStore>>,
) -> AppResult<Value> {
    let bytes = raw_body(&request)?;
    let meta: PutMeta = header_json(&request, "x-monolith-meta")?;
    let (s, a) = (store.inner().clone(), assets.inner().clone());
    // Hashing + file write + SQLite: off the async workers.
    tauri::async_runtime::spawn_blocking(move || put_asset(&s, &a, meta, &bytes)).await.s()?
}

/// Body: raw bytes. Header `x-monolith-meta`: URI-encoded JSON `{id}`.
#[tauri::command]
pub async fn assets_put_bytes(
    request: tauri::ipc::Request<'_>,
    store: State<'_, Arc<Store>>,
    assets: State<'_, Arc<AssetStore>>,
) -> AppResult<()> {
    #[derive(Deserialize)]
    struct M {
        id: String,
    }
    let bytes = raw_body(&request)?;
    let M { id } = header_json(&request, "x-monolith-meta")?;
    let (store, assets) = (store.inner().clone(), assets.inner().clone());
    tauri::async_runtime::spawn_blocking(move || match store.asset_lookup(&id)? {
        Some((sha, _)) => assets.write_verified(&sha, &bytes),
        None => {
            let sha = assets.write(&bytes)?;
            store.asset_map_set(&id, &sha)
        }
    })
    .await
    .s()?
}

#[tauri::command]
pub async fn assets_read(
    asset_id: String,
    store: State<'_, Arc<Store>>,
    assets: State<'_, Arc<AssetStore>>,
) -> AppResult<tauri::ipc::Response> {
    let (store, assets) = (store.inner().clone(), assets.inner().clone());
    let bytes = tauri::async_runtime::spawn_blocking(move || -> AppResult<Vec<u8>> {
        let (sha, _) = store.asset_lookup(&asset_id)?.ok_or("not_found")?;
        assets.read(&sha)?.ok_or_else(|| "not_found".into())
    })
    .await
    .s()??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn assets_has(asset_id: String, store: State<'_, Arc<Store>>, assets: State<'_, Arc<AssetStore>>) -> AppResult<bool> {
    let (store, assets) = (store.inner().clone(), assets.inner().clone());
    tauri::async_runtime::spawn_blocking(move || Ok(store.asset_lookup(&asset_id)?.map(|(sha, _)| assets.exists(&sha)).unwrap_or(false)))
        .await
        .s()?
}

#[tauri::command]
pub async fn assets_missing(store: State<'_, Arc<Store>>, assets: State<'_, Arc<AssetStore>>) -> AppResult<Vec<String>> {
    let (store, assets) = (store.inner().clone(), assets.inner().clone());
    // One stat() per asset: can be thousands of syscalls.
    tauri::async_runtime::spawn_blocking(move || {
        Ok(store
            .asset_records(false)?
            .into_iter()
            .filter(|(_, sha)| !sha.is_empty() && !assets.exists(sha))
            .map(|(id, _)| id)
            .collect())
    })
    .await
    .s()?
}

// ── monolith:// protocol ───────────────────────────────────────────────────

fn text_response(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(msg.as_bytes().to_vec())
        .unwrap()
}

/// Image/PDF type from magic bytes.
fn sniff_mime(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(&[0x89, b'P', b'N', b'G']) {
        return Some("image/png");
    }
    if b.starts_with(&[0xff, 0xd8]) {
        return Some("image/jpeg");
    }
    if b.starts_with(b"GIF8") {
        return Some("image/gif");
    }
    if b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if b.starts_with(b"%PDF") {
        return Some("application/pdf");
    }
    let head = String::from_utf8_lossy(&b[..b.len().min(512)]).trim_start().to_ascii_lowercase();
    if head.starts_with("<svg") || (head.starts_with("<?xml") && head.contains("<svg")) {
        return Some("image/svg+xml");
    }
    None
}

fn serve(store: &Store, assets: &AssetStore, req: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let path = req.uri().path();
    let Some(id) = path.strip_prefix("/asset/") else { return text_response(StatusCode::NOT_FOUND, "not found") };
    let id = percent_encoding::percent_decode_str(id.trim_end_matches('/')).decode_utf8_lossy().to_string();
    let Ok(Some((sha, mime))) = store.asset_lookup(&id) else { return text_response(StatusCode::NOT_FOUND, "unknown asset") };
    let Ok(Some(bytes)) = assets.read(&sha) else { return text_response(StatusCode::NOT_FOUND, "asset bytes missing") };
    // `mime` is record data (user/sync controlled). An invalid header value (e.g. a newline) made
    // the `.body(..).unwrap()` below panic, which aborts the whole app in release builds.
    // Bytes fetched on demand for an asset whose record this device doesn't hold (another member's space icon
    // or avatar) have no recorded mime: sniff it, or an SVG icon wouldn't render.
    let mime = mime
        .filter(|m| !m.is_empty() && m != "application/octet-stream")
        .or_else(|| sniff_mime(&bytes).map(String::from))
        .and_then(|m| header::HeaderValue::from_str(m.trim()).ok())
        .unwrap_or_else(|| header::HeaderValue::from_static("application/octet-stream"));
    let total = bytes.len();
    let builder = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
        .header(header::ETAG, format!("\"{sha}\""))
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    // Minimal single-range support so <video>/<audio> can seek.
    if let Some(range) = req.headers().get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if let Some(spec) = range.strip_prefix("bytes=") {
            let mut parts = spec.splitn(2, '-');
            let start_s = parts.next().unwrap_or("").trim();
            let end_s = parts.next().unwrap_or("").trim();
            let (start, end) = if start_s.is_empty() {
                let n: usize = end_s.parse().unwrap_or(0).min(total);
                (total - n, total.saturating_sub(1))
            } else {
                let s: usize = start_s.parse().unwrap_or(0);
                let e: usize = end_s.parse().unwrap_or(total.saturating_sub(1)).min(total.saturating_sub(1));
                (s, e)
            };
            if total == 0 || start > end || start >= total {
                return Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{total}"))
                    .body(Vec::new())
                    .unwrap();
            }
            return builder
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total}"))
                .body(bytes[start..=end].to_vec())
                .unwrap();
        }
    }
    builder.status(StatusCode::OK).body(bytes).unwrap()
}

pub fn protocol<R: Runtime>(ctx: UriSchemeContext<'_, R>, req: Request<Vec<u8>>, responder: UriSchemeResponder) {
    // Custom protocols are registered on every webview; the remote Discord panel gets no assets.
    if ctx.webview_label() == crate::discord::LABEL {
        responder.respond(text_response(StatusCode::FORBIDDEN, "forbidden"));
        return;
    }
    let app = ctx.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.try_state::<Arc<Store>>();
        let assets = app.try_state::<Arc<AssetStore>>();
        let res = match (store, assets) {
            (Some(s), Some(a)) => serve(&s, &a, &req),
            _ => text_response(StatusCode::SERVICE_UNAVAILABLE, "starting"),
        };
        responder.respond(res);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sniffs_mime_of_assets_without_record() {
        assert_eq!(sniff_mime(&[0x89, b'P', b'N', b'G', 13, 10]), Some("image/png"));
        assert_eq!(sniff_mime(b"  <svg xmlns='http://www.w3.org/2000/svg'/>"), Some("image/svg+xml"));
        assert_eq!(sniff_mime(b"<?xml version='1.0'?><svg/>"), Some("image/svg+xml"));
        assert_eq!(sniff_mime(b"hello"), None);
    }

    #[test]
    fn protocol_survives_hostile_mime_and_ranges() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::open_in_memory().unwrap();
        let assets = AssetStore::new(tmp.path().join("assets")).unwrap();
        let bytes: Vec<u8> = (0..1000u32).map(|i| i as u8).collect();
        for (id, mime) in [("a1", "image/png\r\nx-evil: 1"), ("a2", "bad\u{7f}"), ("a3", "")] {
            put_asset(&store, &assets, PutMeta { space_id: "sp".into(), name: "f".into(), mime: mime.into(), id: Some(id.into()) }, &bytes).unwrap();
            let req = Request::builder().uri(format!("http://monolith.localhost/asset/{id}")).body(Vec::new()).unwrap();
            let res = serve(&store, &assets, &req);
            assert_eq!(res.status(), StatusCode::OK);
            assert_eq!(res.headers()[header::CONTENT_TYPE], "application/octet-stream");
            assert_eq!(res.body().len(), 1000);
        }
        for (range, status, len) in [("bytes=10-19", 206, 10), ("bytes=-5", 206, 5), ("bytes=990-", 206, 10), ("bytes=5000-", 416, 0), ("bytes=9-3", 416, 0), ("bytes=x-y", 206, 1000)] {
            let req = Request::builder().uri("http://monolith.localhost/asset/a1").header(header::RANGE, range).body(Vec::new()).unwrap();
            let res = serve(&store, &assets, &req);
            assert_eq!((res.status().as_u16(), res.body().len()), (status, len), "{range}");
        }
    }
}
