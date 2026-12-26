//! Local MCP endpoint (Streamable HTTP, JSON responses only) on 127.0.0.1.
//! The tools themselves run in the webview (shared TS code): `tools/call` is forwarded as an
//! `mcp://call` event and answered through the `mcp_reply` command.

use crate::store::Store;
use crate::util::{random_token, AppResult, S};
use axum::body::Bytes;
use axum::extract::State as AxState;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::Router;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tokio::sync::oneshot;

/// Mirrors `mcpInstructions()` in packages/shared/src/mcp-tools.ts (kept under ~40 tokens).
const MCP_INSTRUCTIONS: &str = "Monolith notes/tasks. Use only when the user asks about their Monolith content. monolith_read {op:\"help\"} lists ops.";
const CALL_TIMEOUT: Duration = Duration::from_secs(30);
const PROTOCOL_VERSIONS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];
const KV_ENABLED: &str = "mcp.enabled";
const KV_PORT: &str = "mcp.port";
const SECRET_TOKEN: &str = "mcp.token";

#[derive(Debug, Clone, Serialize)]
pub struct McpStatus {
    pub enabled: bool,
    pub url: Option<String>,
    pub token: Option<String>,
    pub port: Option<u16>,
}

struct Running {
    port: u16,
    token: String,
    shutdown: oneshot::Sender<()>,
}

#[derive(Default)]
pub struct Mcp {
    running: tokio::sync::Mutex<Option<Running>>,
    pending: parking_lot::Mutex<HashMap<String, oneshot::Sender<Value>>>,
    tools: parking_lot::RwLock<Option<Value>>,
    /// Mcp-Session-Id -> initialize `clientInfo`.
    sessions: parking_lot::Mutex<HashMap<String, Value>>,
}

/// Per-request context: who is calling, and a session id to issue on initialize.
struct Ctx {
    client: Value,
    new_session: Option<String>,
}

/// Abstracts "send this call to the frontend" so the HTTP layer is testable without a webview.
pub trait CallSink: Send + Sync + 'static {
    fn send(&self, call_id: &str, tool: &str, args: &Value, client: &Value) -> Result<(), String>;
}

struct AppSink<R: Runtime>(AppHandle<R>);
impl<R: Runtime> CallSink for AppSink<R> {
    fn send(&self, call_id: &str, tool: &str, args: &Value, client: &Value) -> Result<(), String> {
        self.0.emit("mcp://call", json!({ "callId": call_id, "tool": tool, "args": args, "client": client })).s()
    }
}

#[derive(Clone)]
struct Shared {
    mcp: Arc<Mcp>,
    token: String,
    sink: Arc<dyn CallSink>,
}

impl Mcp {
    pub fn register_tools(&self, defs: Value) {
        *self.tools.write() = Some(defs);
    }

    pub fn reply(&self, call_id: &str, result: Value) -> bool {
        match self.pending.lock().remove(call_id) {
            Some(tx) => tx.send(result).is_ok(),
            None => false,
        }
    }

    /// Ask the frontend to run `tool`; resolves with its `{ok, value|error}` reply.
    async fn call(&self, sink: &dyn CallSink, tool: &str, args: Value, client: &Value) -> Result<Value, String> {
        let call_id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending.lock().insert(call_id.clone(), tx);
        if let Err(e) = sink.send(&call_id, tool, &args, client) {
            self.pending.lock().remove(&call_id);
            return Err(e);
        }
        match tokio::time::timeout(CALL_TIMEOUT, rx).await {
            Ok(Ok(v)) => {
                if v.get("ok").and_then(|o| o.as_bool()) == Some(true) {
                    Ok(v.get("value").cloned().unwrap_or(Value::Null))
                } else {
                    Err(v.get("error").and_then(|e| e.as_str()).unwrap_or("tool failed").to_string())
                }
            }
            Ok(Err(_)) => Err("call cancelled".into()),
            Err(_) => {
                self.pending.lock().remove(&call_id);
                Err("timed out waiting for the Monolith app (30 s)".into())
            }
        }
    }

    async fn tool_defs(&self, sink: &dyn CallSink, client: &Value) -> Result<Value, String> {
        if let Some(t) = self.tools.read().clone() {
            return Ok(t);
        }
        let defs = self.call(sink, "__list__", Value::Null, client).await?;
        if defs.is_array() {
            *self.tools.write() = Some(defs.clone());
        }
        Ok(defs)
    }

    pub async fn status(&self) -> McpStatus {
        match &*self.running.lock().await {
            Some(r) => McpStatus {
                enabled: true,
                url: Some(format!("http://127.0.0.1:{}/mcp", r.port)),
                token: Some(r.token.clone()),
                port: Some(r.port),
            },
            None => McpStatus { enabled: false, url: None, token: None, port: None },
        }
    }

    /// Bind (preferring `port`), serve until stopped. Returns the bound port.
    pub async fn start(self: &Arc<Self>, sink: Arc<dyn CallSink>, port: Option<u16>, token: String) -> AppResult<u16> {
        let mut running = self.running.lock().await;
        if let Some(r) = running.as_ref() {
            return Ok(r.port);
        }
        let listener = match port {
            Some(p) if p != 0 => match tokio::net::TcpListener::bind(("127.0.0.1", p)).await {
                Ok(l) => l,
                Err(_) => tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.s()?,
            },
            _ => tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.s()?,
        };
        let bound = listener.local_addr().s()?.port();
        let shared = Shared { mcp: self.clone(), token: token.clone(), sink };
        let app = Router::new().route("/mcp", post(handle).get(not_allowed).delete(not_allowed)).with_state(shared);
        let (tx, rx) = oneshot::channel::<()>();
        tauri::async_runtime::spawn(async move {
            let res = axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    let _ = rx.await;
                })
                .await;
            if let Err(e) = res {
                tracing::error!("mcp server error: {e}");
            }
        });
        tracing::info!("local MCP listening on 127.0.0.1:{bound}");
        *running = Some(Running { port: bound, token, shutdown: tx });
        Ok(bound)
    }

    pub async fn stop(&self) {
        if let Some(r) = self.running.lock().await.take() {
            let _ = r.shutdown.send(());
        }
    }
}

async fn not_allowed() -> impl IntoResponse {
    (StatusCode::METHOD_NOT_ALLOWED, [("allow", "POST")], "Use POST (JSON-RPC)")
}

fn rpc_error(id: Value, code: i64, msg: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": msg } })
}

fn tool_result(value: Value) -> Value {
    if value.get("content").map(|c| c.is_array()).unwrap_or(false) {
        return value; // already an MCP CallToolResult
    }
    let text = match &value {
        Value::String(s) => s.clone(),
        v => serde_json::to_string_pretty(v).unwrap_or_default(),
    };
    json!({ "content": [{ "type": "text", "text": text }], "isError": false })
}

async fn dispatch(sh: &Shared, msg: Value, ctx: &mut Ctx) -> Option<Value> {
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("").to_string();
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    // Notifications (no id) and stray responses get no reply.
    let id = id?;
    if method.is_empty() {
        return if msg.get("result").is_some() || msg.get("error").is_some() {
            None
        } else {
            Some(rpc_error(id, -32600, "Invalid Request"))
        };
    }
    let result: Result<Value, (i64, String)> = match method.as_str() {
        "initialize" => {
            let requested = params.get("protocolVersion").and_then(|v| v.as_str()).unwrap_or("");
            let version = if PROTOCOL_VERSIONS.contains(&requested) { requested } else { PROTOCOL_VERSIONS[0] };
            if let Some(ci) = params.get("clientInfo").filter(|c| c.is_object()) {
                let client = json!({
                    "name": ci.get("name").and_then(|v| v.as_str()).unwrap_or("unknown"),
                    "version": ci.get("version").and_then(|v| v.as_str()).unwrap_or(""),
                });
                let sid = uuid::Uuid::new_v4().simple().to_string();
                let mut sessions = sh.mcp.sessions.lock();
                if sessions.len() > 256 {
                    sessions.clear();
                }
                sessions.insert(sid.clone(), client.clone());
                ctx.client = client;
                ctx.new_session = Some(sid);
            }
            Ok(json!({
                "protocolVersion": version,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "monolith", "title": "Monolith (local)", "version": env!("CARGO_PKG_VERSION") },
                "instructions": MCP_INSTRUCTIONS
            }))
        }
        "ping" => Ok(json!({})),
        "tools/list" => sh.mcp.tool_defs(sh.sink.as_ref(), &ctx.client).await.map(|t| json!({ "tools": t })).map_err(|e| (-32603, e)),
        "tools/call" => {
            let name = params.get("name").and_then(|n| n.as_str()).unwrap_or("");
            if name.is_empty() || name.starts_with("__") {
                Err((-32602, "Invalid params: missing tool name".into()))
            } else {
                let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
                match sh.mcp.call(sh.sink.as_ref(), name, args, &ctx.client).await {
                    Ok(v) => Ok(tool_result(v)),
                    Err(e) => Ok(json!({ "content": [{ "type": "text", "text": e }], "isError": true })),
                }
            }
        }
        "resources/list" => Ok(json!({ "resources": [] })),
        "prompts/list" => Ok(json!({ "prompts": [] })),
        _ => Err((-32601, format!("Method not found: {method}"))),
    };
    Some(match result {
        Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
        Err((code, m)) => rpc_error(id, code, &m),
    })
}

fn origin_ok(headers: &HeaderMap) -> bool {
    match headers.get("origin").and_then(|o| o.to_str().ok()) {
        None => true,
        Some(o) => {
            let o = o.trim_end_matches('/');
            o == "null"
                || ["http://127.0.0.1", "http://localhost", "https://127.0.0.1", "https://localhost"]
                    .iter()
                    .any(|p| o == *p || o.starts_with(&format!("{p}:")))
        }
    }
}

async fn handle(AxState(sh): AxState<Shared>, headers: HeaderMap, body: Bytes) -> Response {
    let json_ct = [("content-type", "application/json")];
    if !origin_ok(&headers) {
        return (StatusCode::FORBIDDEN, "forbidden origin").into_response();
    }
    let auth = headers.get("authorization").and_then(|a| a.to_str().ok()).unwrap_or("");
    let ok = auth
        .strip_prefix("Bearer ")
        .map(|t| constant_eq(t.trim().as_bytes(), sh.token.as_bytes()))
        .unwrap_or(false);
    if !ok {
        return (StatusCode::UNAUTHORIZED, [("www-authenticate", "Bearer")], "unauthorized").into_response();
    }
    let msg: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => return (StatusCode::BAD_REQUEST, json_ct, rpc_error(Value::Null, -32700, "Parse error").to_string()).into_response(),
    };
    let sid = headers.get("mcp-session-id").and_then(|v| v.to_str().ok()).map(String::from);
    let known = sid.as_ref().and_then(|s| sh.mcp.sessions.lock().get(s).cloned());
    let client = known.unwrap_or_else(|| {
        headers
            .get("user-agent")
            .and_then(|v| v.to_str().ok())
            .map(|ua| json!({ "name": ua, "version": "" }))
            .unwrap_or(Value::Null)
    });
    let mut ctx = Ctx { client, new_session: None };
    let reply = match msg {
        Value::Array(batch) => {
            let mut out = Vec::new();
            for m in batch {
                if let Some(r) = dispatch(&sh, m, &mut ctx).await {
                    out.push(r);
                }
            }
            if out.is_empty() {
                None
            } else {
                Some(Value::Array(out))
            }
        }
        m => dispatch(&sh, m, &mut ctx).await,
    };
    let mut res = match reply {
        Some(r) => (StatusCode::OK, json_ct, r.to_string()).into_response(),
        None => StatusCode::ACCEPTED.into_response(),
    };
    if let Some(sid) = ctx.new_session {
        if let Ok(v) = axum::http::HeaderValue::from_str(&sid) {
            res.headers_mut().insert("mcp-session-id", v);
        }
    }
    res
}

fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// ── Tauri glue ─────────────────────────────────────────────────────────────

fn token_or_create() -> AppResult<String> {
    if let Ok(Some(t)) = crate::secrets::get(SECRET_TOKEN) {
        if !t.is_empty() {
            return Ok(t);
        }
    }
    let t = random_token(40);
    crate::secrets::set(SECRET_TOKEN, &t)?;
    Ok(t)
}

pub async fn start_with_app<R: Runtime>(app: &AppHandle<R>) -> AppResult<McpStatus> {
    let mcp = app.state::<Arc<Mcp>>().inner().clone();
    let store = app.state::<Arc<Store>>().inner().clone();
    let token = tauri::async_runtime::spawn_blocking(token_or_create).await.s()??;
    let port = store.kv_get(KV_PORT)?.and_then(|v| v.as_u64()).map(|p| p as u16);
    let bound = mcp.start(Arc::new(AppSink(app.clone())), port, token).await?;
    if port != Some(bound) {
        store.kv_set(KV_PORT, &json!(bound))?;
    }
    let status = mcp.status().await;
    sync_hook_endpoint(app, &status);
    Ok(status)
}

/// Agent hooks (`Monolith.exe hook …`) find the running app through this file. Present only while
/// the local MCP server runs; it also carries the hook master toggle and share mode.
pub fn sync_hook_endpoint<R: Runtime>(app: &AppHandle<R>, status: &McpStatus) {
    let Ok(dir) = app.path().app_data_dir() else { return };
    match (&status.url, &status.token) {
        (Some(url), Some(token)) if status.enabled => {
            let store = app.state::<Arc<Store>>();
            let (hooks, share) = crate::aitools::hook_settings(&store);
            let ep = crate::hook::EndpointFile { url: url.clone(), token: token.clone(), hooks, share };
            if let Err(e) = crate::hook::write_endpoint(&dir, &ep) {
                tracing::warn!("hook endpoint file: {e}");
            }
        }
        _ => crate::hook::remove_endpoint(&dir),
    }
}

/// Called from setup: start the server if it was enabled last session.
pub fn autostart<R: Runtime>(app: &AppHandle<R>) {
    let enabled = app
        .state::<Arc<Store>>()
        .kv_get(KV_ENABLED)
        .ok()
        .flatten()
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if enabled {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = start_with_app(&app).await {
                tracing::error!("mcp autostart failed: {e}");
            }
        });
    }
}

#[tauri::command]
pub async fn mcp_status(mcp: State<'_, Arc<Mcp>>) -> AppResult<McpStatus> {
    Ok(mcp.status().await)
}

#[tauri::command]
pub async fn mcp_set_enabled<R: Runtime>(app: AppHandle<R>, enabled: bool) -> AppResult<McpStatus> {
    // The local endpoint serves AI tools running on the same computer; a phone has none, so
    // nothing ever listens there (the setting is not shown either).
    if cfg!(mobile) {
        let _ = enabled;
        return Ok(app.state::<Arc<Mcp>>().status().await);
    }
    let store = app.state::<Arc<Store>>().inner().clone();
    store.kv_set(KV_ENABLED, &json!(enabled))?;
    if enabled {
        start_with_app(&app).await
    } else {
        let mcp = app.state::<Arc<Mcp>>().inner().clone();
        mcp.stop().await;
        let status = mcp.status().await;
        sync_hook_endpoint(&app, &status);
        Ok(status)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplyArgs {
    pub ok: bool,
    pub value: Option<Value>,
    pub error: Option<String>,
}

#[tauri::command]
pub async fn mcp_reply(call_id: String, result: ReplyArgs, mcp: State<'_, Arc<Mcp>>) -> AppResult<()> {
    let v = if result.ok {
        json!({ "ok": true, "value": result.value.unwrap_or(Value::Null) })
    } else {
        json!({ "ok": false, "error": result.error.unwrap_or_else(|| "tool failed".into()) })
    };
    mcp.reply(&call_id, v);
    Ok(())
}

/// Cache the frontend's tool definitions (`McpToolDef[]`) for `tools/list`.
#[tauri::command]
pub async fn mcp_register_tools(defs: Value, mcp: State<'_, Arc<Mcp>>) -> AppResult<()> {
    if !defs.is_array() {
        return Err("defs must be an array".into());
    }
    mcp.register_tools(defs);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Weak;

    /// Fake frontend: answers every call on a background task.
    struct EchoSink(parking_lot::Mutex<Weak<Mcp>>);
    impl CallSink for EchoSink {
        fn send(&self, call_id: &str, tool: &str, args: &Value, client: &Value) -> Result<(), String> {
            let mcp = self.0.lock().upgrade().ok_or("gone")?;
            let (id, tool, args) = (call_id.to_string(), tool.to_string(), json!({"args": args, "client": client}));
            tokio::spawn(async move {
                let v = if tool == "fail" {
                    json!({"ok": false, "error": "boom"})
                } else {
                    json!({"ok": true, "value": {"tool": tool, "args": args}})
                };
                mcp.reply(&id, v);
            });
            Ok(())
        }
    }

    async fn post(port: u16, token: &str, body: Value) -> (u16, String) {
        let (st, _, b) = post_s(port, token, body, None).await;
        (st, b)
    }

    async fn post_s(port: u16, token: &str, body: Value, sid: Option<&str>) -> (u16, String, String) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let body = body.to_string();
        let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let req = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\n{}Content-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            sid.map(|s| format!("Mcp-Session-Id: {s}\r\n")).unwrap_or_default(),
            body.len()
        );
        s.write_all(req.as_bytes()).await.unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).await.unwrap();
        let status: u16 = out[9..12].parse().unwrap();
        let head = out.split("\r\n\r\n").next().unwrap_or("").to_string();
        let body = out.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
        (status, head, body)
    }

    #[tokio::test]
    async fn json_rpc_surface() {
        let mcp = Arc::new(Mcp::default());
        let sink = Arc::new(EchoSink(parking_lot::Mutex::new(Arc::downgrade(&mcp))));
        mcp.register_tools(json!([{"name":"list_spaces","description":"d","inputSchema":{"type":"object"}}]));
        let port = mcp.start(sink, None, "tok".into()).await.unwrap();

        let (st, _) = post(port, "bad", json!({"jsonrpc":"2.0","id":1,"method":"ping"})).await;
        assert_eq!(st, 401);
        let (st, head, b) = post_s(port, "tok", json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","clientInfo":{"name":"claude-code","version":"9.9"}}}), None).await;
        assert_eq!(st, 200);
        assert!(b.contains("2025-03-26"), "{b}");
        let sid = head.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("mcp-session-id: ").map(|s| s.trim().to_string())).expect("session id");
        let (_, _, b) = post_s(port, "tok", json!({"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"x"}}), Some(&sid)).await;
        assert!(b.contains("claude-code") && b.contains("9.9"), "{b}");
        let (st, _) = post(port, "tok", json!({"jsonrpc":"2.0","method":"notifications/initialized"})).await;
        assert_eq!(st, 202);
        let (_, b) = post(port, "tok", json!({"jsonrpc":"2.0","id":2,"method":"tools/list"})).await;
        assert!(b.contains("list_spaces"));
        let (_, b) = post(port, "tok", json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_spaces","arguments":{"x":1}}})).await;
        let v: Value = serde_json::from_str(&b).unwrap();
        assert_eq!(v["result"]["isError"], false);
        assert!(v["result"]["content"][0]["text"].as_str().unwrap().contains("list_spaces"));
        let (_, b) = post(port, "tok", json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"fail"}})).await;
        let v: Value = serde_json::from_str(&b).unwrap();
        assert_eq!(v["result"]["isError"], true);
        let (_, b) = post(port, "tok", json!({"jsonrpc":"2.0","id":5,"method":"nope"})).await;
        assert!(b.contains("-32601"));
        mcp.stop().await;
    }
}
