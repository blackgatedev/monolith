//! Discord in Monolith's own interface, by observing and driving the official web app.
//!
//! * The official Discord web app (`https://discord.com/app`, the user's normal login) runs unmodified in
//!   a child webview with its own WebView2 profile. It is visible only for login, challenges (captcha,
//!   verification) and "show in Discord"; otherwise it stays alive offscreen at a real size.
//! * **Observe** (host-level CDP via `CallDevToolsProtocolMethod` / `GetDevToolsProtocolEventReceiver`,
//!   invisible to the page): `Network.webSocketFrameReceived` on the gateway socket (server → client only,
//!   inflated with one persistent zlib/zstd context per socket, see `codec.rs`) and the bodies of the REST
//!   responses the app fetched (`routes.rs`). Request data (which carries the Authorization header) is never
//!   subscribed to, read, stored or forwarded. Events are trimmed (`trim.rs`), reduced into `store.rs` and
//!   forwarded to the main webview as `discord://event`.
//! * **Act** by driving the real app's UI (`actions.rs`): routing, genuine CDP key/mouse input, the app's own
//!   file input. Monolith never calls Discord's API and never handles the token.
//! * The remote page gets no Tauri IPC (ACL + the label guard in lib.rs). Nothing here logs message content.

pub mod actions;
pub mod codec;
pub mod routes;
pub mod store;
pub mod trim;

use crate::store::Store;
use crate::util::{now_ms, AppResult, S};
use actions::{Action, Expect, Keys};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::webview::{NewWindowResponse, PermissionKind, PermissionResponse};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Runtime, Webview, WebviewUrl};
use tokio::sync::{mpsc, oneshot};

pub const LABEL: &str = "discord";
const HOME: &str = "https://discord.com/app";
/// WebView2 profile name (hex of these bytes) inside Monolith's user data folder.
const PROFILE: [u8; 16] = *b"monolith-discord";

/// Each Monolith workspace signs in to Discord separately: Personal (None) keeps [`PROFILE`], a workspace gets
/// its own WebView2 profile derived from its id. JS sets this before starting and whenever the workspace changes.
static WORKSPACE: std::sync::RwLock<Option<String>> = std::sync::RwLock::new(None);

fn profile() -> [u8; 16] {
    let Some(ws) = WORKSPACE.read().ok().and_then(|w| w.clone()) else { return PROFILE };
    // Two FNV-1a 64-bit hashes with different offsets → a stable 16-byte identifier per workspace.
    let fnv = |seed: u64| {
        let mut h = seed;
        for b in b"monolith-discord:".iter().chain(ws.as_bytes()) {
            h ^= *b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        h
    };
    let mut out = [0u8; 16];
    out[..8].copy_from_slice(&fnv(0xcbf29ce484222325).to_le_bytes());
    out[8..].copy_from_slice(&fnv(0x84222325cbf29ce4).to_le_bytes());
    out
}

pub const KV_NOTIFY: &str = "discord.notify";

/// CDP events we subscribe to. Deliberately NOT `Network.requestWillBeSent*` / `webSocketFrameSent`
/// (they carry the Authorization header / IDENTIFY token).
pub const CDP_EVENTS: &[&str] = &[
    "Network.webSocketCreated", "Network.webSocketFrameReceived", "Network.webSocketClosed", "Network.responseReceived", "Network.loadingFinished",
    "Page.frameNavigated", "Page.navigatedWithinDocument",
];

#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub created: bool,
    pub visible: bool,
    /// READY observed: the native client can render.
    pub logged_in: bool,
    /// The app is on its login/register page.
    pub needs_login: bool,
    pub path: String,
    pub unread: bool,
    pub mentions: u32,
    /// Our own voice state (channel id, self mute/deaf), for the call bar.
    pub voice: Option<Value>,
}

#[derive(Default)]
pub struct DiscordState {
    status: parking_lot::Mutex<Status>,
    store: parking_lot::Mutex<store::DcStore>,
    obs: parking_lot::Mutex<Option<mpsc::UnboundedSender<(&'static str, String)>>>,
    waiters: parking_lot::Mutex<Vec<(u64, Expect, oneshot::Sender<()>)>>,
    wid: AtomicU64,
    seq: AtomicU64,
    act: tokio::sync::Mutex<()>,
    size: parking_lot::Mutex<Option<(u32, u32)>>,
    /// Bumped per created webview; the background trim loop of an older webview stops when it changes.
    trim_gen: AtomicU64,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

fn state<R: Runtime>(app: &AppHandle<R>) -> Arc<DiscordState> {
    match app.try_state::<Arc<DiscordState>>() {
        Some(s) => s.inner().clone(),
        None => {
            let s = Arc::new(DiscordState::default());
            app.manage(s.clone());
            s
        }
    }
}

fn webview<R: Runtime>(app: &AppHandle<R>) -> Option<Webview<R>> {
    app.get_webview(LABEL)
}

pub fn kv_bool<R: Runtime>(app: &AppHandle<R>, key: &str, default: bool) -> bool {
    app.try_state::<Arc<Store>>().and_then(|s| s.kv_get(key).ok().flatten()).and_then(|v| v.as_bool()).unwrap_or(default)
}

fn emit_status<R: Runtime>(app: &AppHandle<R>) {
    let st = state(app);
    let s = {
        let mut s = st.status.lock();
        s.created = webview(app).is_some();
        s.clone()
    };
    let _ = app.emit_to("main", "discord://status", s);
}

// ── Pure helpers (unit-tested) ─────────────────────────────────────────────

/// Hosts the app may navigate to in its own webview (login needs hCaptcha and Cloudflare challenges).
pub fn allowed_host(host: &str) -> bool {
    let h = host.trim_end_matches('.').to_ascii_lowercase();
    let is = |d: &str| h == d || h.ends_with(&format!(".{d}"));
    is("discord.com") || is("discordapp.com") || is("discordapp.net") || h == "discord.gg" || h == "discord.new"
        || is("discord.media") || is("hcaptcha.com") || h == "challenges.cloudflare.com"
}

/// "(3) Discord | #general | Server" → mentions 3; "• Discord | …" → unread.
pub fn parse_title(t: &str) -> (bool, u32) {
    let t = t.trim_start();
    if let Some(rest) = t.strip_prefix('(') {
        if let Some((n, _)) = rest.split_once(')') {
            if let Ok(n) = n.trim().trim_end_matches('+').parse::<u32>() {
                return (true, n.min(9999));
            }
        }
    }
    (t.starts_with('•') || t.starts_with('●'), 0)
}

fn cut(s: &mut String, n: usize) {
    if let Some((i, _)) = s.char_indices().nth(n) {
        s.truncate(i);
    }
}

fn clean_img(u: &mut Option<String>) {
    let ok = u.as_deref().and_then(|s| url::Url::parse(s).ok()).is_some_and(|p| {
        p.scheme() == "https"
            && p.host_str().is_some_and(|h| {
                let h = h.to_ascii_lowercase();
                h.ends_with(".discordapp.com") || h.ends_with(".discordapp.net") || h == "discord.com" || h.ends_with(".discord.com")
            })
    });
    if !ok {
        *u = None;
    } else if let Some(s) = u.as_mut() {
        cut(s, 400);
    }
}

/// What a navigation tells us: login page, or the channel route `/channels/<g>/<c>`.
#[derive(Debug, PartialEq)]
pub enum Route {
    Login,
    Channel { guild: String, channel: Option<String> },
    Other,
}

pub fn classify_url(u: &str) -> Route {
    let Ok(p) = url::Url::parse(u) else { return Route::Other };
    if p.scheme() != "https" || !p.host_str().is_some_and(|h| h == "discord.com" || h.ends_with(".discord.com")) {
        return Route::Other;
    }
    let seg: Vec<&str> = p.path().trim_matches('/').split('/').collect();
    match seg.as_slice() {
        ["login", ..] | ["register", ..] | ["reset", ..] => Route::Login,
        ["channels", g, rest @ ..] if *g == "@me" || actions::snowflake(g) => {
            Route::Channel { guild: g.to_string(), channel: rest.first().filter(|c| actions::snowflake(c)).map(|c| c.to_string()) }
        }
        _ => Route::Other,
    }
}

/// Upload file names: keep a safe basename (the app shows it and Discord stores it).
pub fn safe_name(n: &str) -> String {
    let base = n.rsplit(['/', '\\']).next().unwrap_or("");
    let mut s: String = base.chars().filter(|c| !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*')).collect();
    s = s.trim().trim_matches('.').to_string();
    cut(&mut s, 120);
    if s.is_empty() {
        "file".into()
    } else {
        s
    }
}

// ── Observation pipeline ───────────────────────────────────────────────────

#[derive(Deserialize)]
struct WsCreated {
    #[serde(rename = "requestId")]
    id: String,
    url: String,
}
#[derive(Deserialize)]
struct WsFrame {
    #[serde(rename = "requestId")]
    id: String,
    response: WsPayload,
}
#[derive(Deserialize)]
struct WsPayload {
    opcode: u8,
    #[serde(rename = "payloadData")]
    data: String,
}
#[derive(Deserialize)]
struct ReqId {
    #[serde(rename = "requestId")]
    id: String,
}
/// Only url + status are read from `Network.responseReceived` (its headers are ignored).
#[derive(Deserialize)]
struct RespReceived {
    #[serde(rename = "requestId")]
    id: String,
    #[serde(rename = "type", default)]
    kind: String,
    response: RespMeta,
}
#[derive(Deserialize)]
struct RespMeta {
    url: String,
    status: u16,
}
#[derive(Deserialize)]
struct Navigated {
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    frame: Option<FrameMeta>,
    #[serde(rename = "frameId", default)]
    frame_id: Option<String>,
}
#[derive(Deserialize)]
struct FrameMeta {
    url: String,
    #[serde(rename = "parentId", default)]
    parent_id: Option<String>,
}

/// Called on the UI thread for every subscribed CDP event: hand off to the observer task.
fn observe<R: Runtime>(app: &AppHandle<R>, name: &'static str, params: String) {
    if let Some(tx) = state(app).obs.lock().as_ref() {
        let _ = tx.send((name, params));
    }
}

fn start_observer<R: Runtime>(app: &AppHandle<R>) {
    let st = state(app);
    let (tx, mut rx) = mpsc::unbounded_channel::<(&'static str, String)>();
    *st.obs.lock() = Some(tx);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut sockets: HashMap<String, (codec::SocketKind, codec::Inflater)> = HashMap::new();
        let mut bodies: HashMap<String, routes::Observed> = HashMap::new();
        while let Some((name, params)) = rx.recv().await {
            match name {
                "Network.webSocketCreated" => {
                    let Ok(c) = serde_json::from_str::<WsCreated>(&params) else { continue };
                    if let Some(kind) = codec::gateway_socket(&c.url) {
                        if !kind.json {
                            tracing::warn!("discord: gateway uses a non-JSON encoding; not decoded");
                            continue;
                        }
                        match codec::Inflater::new(kind.compress) {
                            Ok(inf) => {
                                sockets.retain(|_, _| false); // one gateway at a time
                                sockets.insert(c.id, (kind, inf));
                            }
                            Err(e) => tracing::warn!("discord: inflater: {e}"),
                        }
                    }
                }
                "Network.webSocketFrameReceived" => {
                    let Ok(f) = serde_json::from_str::<WsFrame>(&params) else { continue };
                    let Some((_, inf)) = sockets.get_mut(&f.id) else { continue };
                    let bytes = match f.response.opcode {
                        2 => match codec::b64_decode(&f.response.data) {
                            Some(b) => b,
                            None => continue,
                        },
                        1 => f.response.data.into_bytes(),
                        _ => continue,
                    };
                    match inf.push(&bytes) {
                        Ok(Some(text)) => {
                            let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
                            if v.get("op").and_then(|o| o.as_u64()) == Some(0) {
                                if let (Some(t), Some(d)) = (v.get("t").and_then(|t| t.as_str()), v.get("d")) {
                                    if let Some(td) = trim::event(t, d) {
                                        on_event(&app, t, td);
                                    }
                                }
                            }
                        }
                        Ok(None) => {}
                        Err(e) => {
                            tracing::warn!("discord: gateway frame decode failed: {e}");
                            sockets.remove(&f.id);
                        }
                    }
                }
                "Network.webSocketClosed" => {
                    if let Ok(r) = serde_json::from_str::<ReqId>(&params) {
                        sockets.remove(&r.id);
                    }
                }
                "Network.responseReceived" => {
                    let Ok(r) = serde_json::from_str::<RespReceived>(&params) else { continue };
                    if r.kind != "XHR" && r.kind != "Fetch" {
                        continue;
                    }
                    // Method isn't in this event; non-GET bodies of the same paths fail to parse as pages.
                    if let Some(o) = routes::route("GET", r.response.status, &r.response.url) {
                        if bodies.len() > 256 {
                            bodies.clear();
                        }
                        bodies.insert(r.id, o);
                    }
                }
                "Network.loadingFinished" => {
                    let Ok(r) = serde_json::from_str::<ReqId>(&params) else { continue };
                    let Some(o) = bodies.remove(&r.id) else { continue };
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let Ok(res) = cdp(&app, "Network.getResponseBody", json!({ "requestId": r.id })).await else { return };
                        let raw = res.get("body").and_then(|b| b.as_str()).unwrap_or("");
                        let text = if res.get("base64Encoded").and_then(|b| b.as_bool()).unwrap_or(false) {
                            codec::b64_decode(raw).and_then(|b| String::from_utf8(b).ok()).unwrap_or_default()
                        } else {
                            raw.to_string()
                        };
                        if text.len() > 16 * 1024 * 1024 {
                            return;
                        }
                        let Ok(body) = serde_json::from_str::<Value>(&text) else { return };
                        if let Some((t, d)) = routes::to_event(&o, &body) {
                            on_event(&app, &t, d);
                        }
                    });
                }
                "Page.frameNavigated" | "Page.navigatedWithinDocument" => {
                    let Ok(n) = serde_json::from_str::<Navigated>(&params) else { continue };
                    let url = match (&n.frame, &n.url) {
                        (Some(f), _) if f.parent_id.is_none() => f.url.clone(),
                        (None, Some(u)) if n.frame_id.is_some() => u.clone(),
                        _ => continue,
                    };
                    on_navigated(&app, &url);
                }
                _ => {}
            }
        }
    });
}

fn on_navigated<R: Runtime>(app: &AppHandle<R>, url: &str) {
    let st = state(app);
    let route = classify_url(url);
    {
        let mut s = st.status.lock();
        s.path = url::Url::parse(url).map(|u| u.path().chars().take(120).collect()).unwrap_or_default();
        match &route {
            Route::Login => {
                s.needs_login = true;
                s.logged_in = false;
            }
            Route::Channel { .. } => s.needs_login = false,
            Route::Other => {}
        }
    }
    if route == Route::Login {
        st.store.lock().clear();
    }
    if let Route::Channel { guild, channel } = route {
        let _ = app.emit_to("main", "discord://route", json!({ "guildId": guild, "channelId": channel }));
    }
    emit_status(app);
}

/// A trimmed event: reduce, resolve action waiters, forward to the UI.
fn on_event<R: Runtime>(app: &AppHandle<R>, t: &str, d: Value) {
    let st = state(app);
    let me = {
        let mut store = st.store.lock();
        store.apply(t, &d);
        store.me_id()
    };
    if t == "READY" {
        let mut s = st.status.lock();
        s.logged_in = true;
        s.needs_login = false;
    }
    if t == "READY" || t == "VOICE_STATE_UPDATE" || t == "READY_SUPPLEMENTAL" {
        let v = st.store.lock().my_voice().cloned();
        st.status.lock().voice = v;
        emit_status(app);
    }
    {
        let mut w = st.waiters.lock();
        let mut i = 0;
        while i < w.len() {
            if w[i].1.matches(t, &d, me.as_deref()) {
                let (_, _, tx) = w.remove(i);
                let _ = tx.send(());
            } else {
                i += 1;
            }
        }
    }
    let _ = app.emit_to("main", "discord://event", json!({ "t": t, "d": d }));
}

// ── CDP plumbing ───────────────────────────────────────────────────────────

/// Call a CDP method on the Discord webview and return its result object.
pub async fn cdp<R: Runtime>(app: &AppHandle<R>, method: &str, params: Value) -> AppResult<Value> {
    let w = webview(app).ok_or("Discord isn't running")?;
    let (tx, rx) = oneshot::channel::<Result<String, String>>();
    #[cfg(windows)]
    win::call(&w, method.to_string(), params.to_string(), tx);
    #[cfg(not(windows))]
    {
        let _ = (w, params);
        let _ = tx.send(Err("not supported on this platform".into()));
    }
    let res = tokio::time::timeout(Duration::from_secs(15), rx).await.map_err(|_| format!("{method} timed out"))?.map_err(|_| "cdp dropped".to_string())??;
    serde_json::from_str(&res).map_err(|_| format!("{method}: bad result"))
}

/// `Runtime.evaluate` in the page, returning the value (scripts come from `actions.rs`).
async fn eval<R: Runtime>(app: &AppHandle<R>, expr: String) -> AppResult<Value> {
    let r = cdp(app, "Runtime.evaluate", json!({ "expression": expr, "returnByValue": true, "awaitPromise": true, "userGesture": true })).await?;
    if r.get("exceptionDetails").is_some() {
        return Err("page script failed".into());
    }
    Ok(r.pointer("/result/value").cloned().unwrap_or(Value::Null))
}

async fn wait_until<R: Runtime>(app: &AppHandle<R>, expr: &str, ms: u64) -> bool {
    let end = now_ms() + ms as i64;
    loop {
        if eval(app, expr.to_string()).await.ok().and_then(|v| v.as_bool()).unwrap_or(false) {
            return true;
        }
        if now_ms() > end {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
}

async fn wait_value<R: Runtime>(app: &AppHandle<R>, expr: &str, ms: u64) -> Option<Value> {
    let end = now_ms() + ms as i64;
    loop {
        if let Ok(v) = eval(app, expr.to_string()).await {
            if !v.is_null() && v != Value::Bool(false) {
                return Some(v);
            }
        }
        if now_ms() > end {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
}

async fn mouse<R: Runtime>(app: &AppHandle<R>, at: &Value, button: &str, hover_only: bool) -> AppResult<()> {
    let (x, y) = (at.get("x").and_then(|v| v.as_f64()).ok_or("no target")?, at.get("y").and_then(|v| v.as_f64()).ok_or("no target")?);
    cdp(app, "Input.dispatchMouseEvent", json!({ "type": "mouseMoved", "x": x, "y": y })).await?;
    if hover_only {
        return Ok(());
    }
    cdp(app, "Input.dispatchMouseEvent", json!({ "type": "mousePressed", "x": x, "y": y, "button": button, "buttons": if button == "right" { 2 } else { 1 }, "clickCount": 1 })).await?;
    cdp(app, "Input.dispatchMouseEvent", json!({ "type": "mouseReleased", "x": x, "y": y, "button": button, "buttons": 0, "clickCount": 1 })).await?;
    Ok(())
}

async fn keys<R: Runtime>(app: &AppHandle<R>, plan: &[Keys]) -> AppResult<()> {
    for k in plan {
        match k {
            Keys::Text(t) => {
                cdp(app, "Input.insertText", json!({ "text": t })).await?;
            }
            other => {
                for ev in actions::key_events(other) {
                    cdp(app, "Input.dispatchKeyEvent", ev).await?;
                }
            }
        }
    }
    Ok(())
}

fn register(st: &DiscordState, e: Expect) -> oneshot::Receiver<()> {
    let (tx, rx) = oneshot::channel();
    let id = st.wid.fetch_add(1, Ordering::SeqCst);
    let mut w = st.waiters.lock();
    w.retain(|(_, _, tx)| !tx.is_closed());
    w.push((id, e, tx));
    rx
}

/// Make the app show channel `c` of guild `g` (its own router), then scroll to the bottom so it treats
/// the channel as viewed and acks it like the official client.
async fn go<R: Runtime>(app: &AppHandle<R>, g: &str, c: Option<&str>, m: Option<&str>, composer: bool) -> AppResult<()> {
    let path = actions::channel_path(g, c, m);
    let target = actions::channel_path(g, c, None);
    let here = eval(app, actions::path_script()).await?.as_str().unwrap_or("").to_string();
    if here != path && !(m.is_none() && here.starts_with(&target)) {
        if eval(app, actions::overlay_open_script()).await?.as_bool() == Some(true) {
            keys(app, &[Keys::Escape]).await?;
        }
        eval(app, actions::nav_script(g, c, m)).await?;
    }
    let at = actions::at_script(&if m.is_some() { path.clone() } else { target.clone() }, composer && c.is_some());
    if !wait_until(app, &at, 8000).await {
        return Err("Discord didn't open that channel".into());
    }
    if m.is_none() && c.is_some() {
        let _ = eval(app, actions::scroll_bottom_script()).await;
    }
    Ok(())
}

async fn focus<R: Runtime>(app: &AppHandle<R>, name: &str) -> AppResult<()> {
    let at = wait_value(app, &actions::center_named(name), 3000).await.ok_or("Discord's text box isn't available")?;
    mouse(app, &at, "left", false).await?;
    if eval(app, actions::focus_script(name)).await?.as_bool() != Some(true) {
        return Err("couldn't focus Discord's text box".into());
    }
    Ok(())
}

async fn context_menu<R: Runtime>(app: &AppHandle<R>, c: &str, m: &str, item: &str) -> AppResult<()> {
    let at = wait_value(app, &actions::center_script(&actions::message_selectors(c, m)), 3000).await.ok_or("message not loaded in Discord")?;
    mouse(app, &at, "right", false).await?;
    let item_at = wait_value(app, &actions::center_named(item), 2000).await.ok_or("Discord's message menu didn't offer that")?;
    mouse(app, &item_at, "left", false).await
}

async fn perform<R: Runtime>(app: &AppHandle<R>, a: &Action) -> AppResult<()> {
    match a {
        Action::Navigate { guild_id, channel_id, message_id } => go(app, guild_id, channel_id.as_deref(), message_id.as_deref(), false).await,
        Action::Draft { guild_id, channel_id, text } => {
            go(app, guild_id, Some(channel_id), None, true).await?;
            focus(app, "composer").await?;
            keys(app, &actions::type_plan(text, false)).await
        }
        Action::Send { guild_id, channel_id, text, reply_to } => {
            go(app, guild_id, Some(channel_id), None, true).await?;
            if let Some(r) = reply_to {
                context_menu(app, channel_id, r, "menuReply").await?;
            }
            focus(app, "composer").await?;
            keys(app, &actions::type_plan(text, true)).await
        }
        Action::Edit { guild_id, channel_id, message_id, text } => {
            go(app, guild_id, Some(channel_id), None, true).await?;
            context_menu(app, channel_id, message_id, "menuEdit").await?;
            focus(app, "editBox").await?;
            keys(app, &actions::type_plan(text, true)).await
        }
        Action::Delete { guild_id, channel_id, message_id } => {
            go(app, guild_id, Some(channel_id), None, true).await?;
            context_menu(app, channel_id, message_id, "menuDelete").await?;
            let at = wait_value(app, &actions::center_named("confirm"), 2000).await.ok_or("Discord didn't ask to confirm")?;
            mouse(app, &at, "left", false).await
        }
        Action::React { guild_id, channel_id, message_id, emoji, name } => {
            go(app, guild_id, Some(channel_id), None, true).await?;
            if let Ok(at) = eval(app, actions::reaction_script(channel_id, message_id, emoji)).await {
                if !at.is_null() {
                    return mouse(app, &at, "left", false).await;
                }
            }
            let msg = wait_value(app, &actions::center_script(&actions::message_selectors(channel_id, message_id)), 3000).await.ok_or("message not loaded in Discord")?;
            mouse(app, &msg, "left", true).await?;
            let add = wait_value(app, &actions::center_named("addReaction"), 2000).await.ok_or("Discord's reaction button isn't available")?;
            mouse(app, &add, "left", false).await?;
            focus(app, "emojiSearch").await?;
            keys(app, &[Keys::Text(name.clone().unwrap_or_else(|| emoji.clone())), Keys::Enter]).await
        }
        Action::LoadOlder { guild_id, channel_id } => {
            go(app, guild_id, Some(channel_id), None, false).await?;
            if eval(app, actions::scroll_up_script()).await?.as_bool() != Some(true) {
                return Err("Discord's message list isn't available".into());
            }
            Ok(())
        }
        Action::Pins { guild_id, channel_id } => {
            go(app, guild_id, Some(channel_id), None, false).await?;
            let at = wait_value(app, &actions::center_named("pinsButton"), 3000).await.ok_or("Discord's pins button isn't available")?;
            mouse(app, &at, "left", false).await
        }
        Action::Search { guild_id, channel_id, query } => {
            go(app, guild_id, Some(channel_id), None, false).await?;
            focus(app, "searchBox").await?;
            keys(app, &[Keys::SelectAll, Keys::Backspace, Keys::Text(query.clone()), Keys::Enter]).await
        }
        Action::VoiceJoin { guild_id, channel_id } => {
            go(app, guild_id, None, None, false).await?;
            let at = wait_value(app, &actions::center_script(&actions::channel_selectors(guild_id, channel_id)), 4000).await.ok_or("voice channel not found in Discord")?;
            mouse(app, &at, "left", false).await
        }
        Action::VoiceMute | Action::VoiceDeafen | Action::VoiceLeave => {
            let name = match a {
                Action::VoiceMute => "mute",
                Action::VoiceDeafen => "deafen",
                _ => "disconnect",
            };
            let at = wait_value(app, &actions::center_named(name), 2000).await.ok_or("Discord's voice controls aren't available")?;
            mouse(app, &at, "left", false).await
        }
    }
}

// ── Webview lifecycle ──────────────────────────────────────────────────────

fn open_external<R: Runtime>(app: &AppHandle<R>, url: &url::Url) {
    if !matches!(url.scheme(), "http" | "https") {
        return;
    }
    use tauri_plugin_opener::OpenerExt;
    let (app, u) = (app.clone(), url.to_string());
    tauri::async_runtime::spawn(async move {
        if let Err(e) = app.opener().open_url(u, None::<&str>) {
            tracing::warn!("open external failed: {e}");
        }
    });
}

fn permission(kind: PermissionKind) -> PermissionResponse {
    match kind {
        // Voice/video run in the real app.
        PermissionKind::Microphone | PermissionKind::Camera | PermissionKind::Notifications | PermissionKind::Autoplay | PermissionKind::ClipboardRead => {
            PermissionResponse::Allow
        }
        PermissionKind::Geolocation | PermissionKind::Midi | PermissionKind::Sensors | PermissionKind::FileSystemAccess | PermissionKind::LocalFonts | PermissionKind::WindowManagement => {
            PermissionResponse::Deny
        }
        _ => PermissionResponse::Default,
    }
}

const DEFAULT_SIZE: (u32, u32) = (1280, 820);

/// Offscreen placement at a real size: the page keeps a normal layout (actions need coordinates) and
/// stays "visible" to WebView2, so the app behaves like a foreground tab.
fn offscreen<R: Runtime>(app: &AppHandle<R>) -> tauri::Rect {
    let (w, h) = state(app).size.lock().unwrap_or(DEFAULT_SIZE);
    tauri::Rect { position: PhysicalPosition::new(-(w as i32) - 64, 0).into(), size: PhysicalSize::new(w, h).into() }
}

/// Media hosts the hidden page doesn't need: Monolith's own UI loads avatars, attachments and embeds itself.
const OFFSCREEN_BLOCK: &[&str] = &[
    "*://cdn.discordapp.com/*",
    "*://media.discordapp.net/*",
    "*://images-ext-*.discordapp.net/*",
    "*://*.giphy.com/*",
    "*://*.tenor.com/*",
];

/// Offscreen: block media downloads and ask Chromium to drop caches. Shown: load everything again.
async fn offscreen_mode<R: Runtime>(app: &AppHandle<R>, hidden: bool) {
    let urls: Vec<&str> = if hidden { OFFSCREEN_BLOCK.to_vec() } else { Vec::new() };
    if let Err(e) = cdp(app, "Network.setBlockedURLs", json!({ "urls": urls })).await {
        tracing::info!("discord: setBlockedURLs: {e}");
    }
    if hidden {
        let _ = cdp(app, "Memory.simulatePressureNotification", json!({ "level": "critical" })).await;
    }
}

/// While the app stays offscreen, nudge Chromium to release memory every 10 minutes (its heap only grows).
fn start_trim_loop<R: Runtime>(app: &AppHandle<R>) {
    let gen = state(app).trim_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(600)).await;
            if state(&app).trim_gen.load(Ordering::SeqCst) != gen || webview(&app).is_none() {
                break;
            }
            if !state(&app).status.lock().visible {
                let _ = cdp(&app, "Memory.simulatePressureNotification", json!({ "level": "critical" })).await;
            }
        }
    });
}

/// Offscreen the app only feeds Monolith's own UI: let WebView2 trim its caches and GPU tiles meanwhile.
fn low_memory<R: Runtime>(w: &Webview<R>, low: bool) {
    #[cfg(windows)]
    let _ = w.with_webview(move |pw| unsafe { crate::shell::set_memory_target(&pw, low) });
    #[cfg(not(windows))]
    let _ = (w, low);
}

fn rect(b: Bounds) -> tauri::Rect {
    tauri::Rect {
        position: PhysicalPosition::new(b.x.round() as i32, b.y.round() as i32).into(),
        size: PhysicalSize::new(b.width.round().max(1.0) as u32, b.height.round().max(1.0) as u32).into(),
    }
}

fn ensure<R: Runtime>(app: &AppHandle<R>) -> AppResult<Webview<R>> {
    if let Some(w) = webview(app) {
        return Ok(w);
    }
    let main = app.get_window("main").ok_or("main window missing")?;
    start_observer(app);
    let (a1, a2, a3) = (app.clone(), app.clone(), app.clone());
    let builder = tauri::webview::WebviewBuilder::new(LABEL, WebviewUrl::External("about:blank".parse().s()?))
        // Same WebView2 environment as the main window (args must match), separate profile.
        .additional_browser_args(crate::notify::BROWSER_ARGS)
        .profile_identifier(profile())
        .background_color(tauri::window::Color(7, 7, 7, 255))
        .zoom_hotkeys_enabled(true)
        .on_navigation(move |url| {
            if url.scheme() == "about" {
                return true;
            }
            if matches!(url.scheme(), "http" | "https") && url.host_str().is_some_and(allowed_host) {
                return true;
            }
            open_external(&a1, url);
            false
        })
        .on_new_window(move |url, _features| {
            open_external(&a2, &url);
            NewWindowResponse::Deny
        })
        .on_document_title_changed(move |_w, title| {
            let (unread, mentions) = parse_title(&title);
            {
                let st = state(&a3);
                let mut s = st.status.lock();
                s.unread = unread;
                s.mentions = mentions;
            }
            emit_status(&a3);
        })
        .on_permission_request(|_, kind| permission(kind));
    let r = offscreen(app);
    let (pos, size): (PhysicalPosition<i32>, PhysicalSize<u32>) = match (r.position, r.size) {
        (tauri::Position::Physical(p), tauri::Size::Physical(s)) => (p, s),
        _ => (PhysicalPosition::new(-2000, 0), PhysicalSize::new(DEFAULT_SIZE.0, DEFAULT_SIZE.1)),
    };
    let w = main.add_child(builder, pos, size).s()?;
    #[cfg(windows)]
    win::install(app, &w);
    low_memory(&w, true); // starts offscreen
    start_trim_loop(app);
    // Attach CDP before the app loads so READY and the first REST pages are observed, keep the page
    // "focused" and lifecycle-active, then load the app.
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        for (m, p) in [
            // Only REST JSON bodies are read back (getResponseBody); 16 MB total is plenty and caps the renderer's buffer.
            ("Network.enable", json!({ "maxTotalBufferSize": 16_000_000, "maxResourceBufferSize": 4_000_000 })),
            ("Page.enable", json!({})),
            ("Emulation.setFocusEmulationEnabled", json!({ "enabled": true })),
            ("Page.setWebLifecycleState", json!({ "state": "active" })),
            ("Network.setBlockedURLs", json!({ "urls": OFFSCREEN_BLOCK })),
            ("Page.navigate", json!({ "url": HOME })),
        ] {
            if let Err(e) = cdp(&app2, m, p).await {
                tracing::warn!("discord: {m}: {e}");
            }
        }
    });
    emit_status(app);
    Ok(w)
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::cell::RefCell;
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2DevToolsProtocolEventReceiver, ICoreWebView2Notification, ICoreWebView2_24};
    use windows_core::{Interface, HSTRING, PWSTR};

    thread_local! {
        /// Shown Discord notifications (UI thread only), so a click can be reported back to the app.
        static NOTES: RefCell<Vec<(String, ICoreWebView2Notification)>> = const { RefCell::new(Vec::new()) };
        /// CDP event receivers, kept alive for the webview's lifetime.
        static RECEIVERS: RefCell<Vec<ICoreWebView2DevToolsProtocolEventReceiver>> = const { RefCell::new(Vec::new()) };
    }

    unsafe fn pw(f: impl FnOnce(*mut PWSTR) -> windows_core::Result<()>) -> String {
        let mut p = PWSTR::null();
        if f(&mut p).is_ok() && !p.is_null() {
            webview2_com::take_pwstr(p)
        } else {
            String::new()
        }
    }

    pub fn call<R: Runtime>(w: &Webview<R>, method: String, params: String, tx: oneshot::Sender<Result<String, String>>) {
        let tx = Arc::new(parking_lot::Mutex::new(Some(tx)));
        let t1 = tx.clone();
        let r = w.with_webview(move |pv| unsafe {
            let fail = |m: &str| {
                if let Some(tx) = t1.lock().take() {
                    let _ = tx.send(Err(m.to_string()));
                }
            };
            let Ok(core) = pv.controller().CoreWebView2() else { return fail("webview gone") };
            let t2 = t1.clone();
            let res = core.CallDevToolsProtocolMethod(
                &HSTRING::from(method.as_str()),
                &HSTRING::from(params),
                &webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr, json| {
                    if let Some(tx) = t2.lock().take() {
                        // The error text names the method only; params/results may hold message text.
                        let _ = tx.send(if hr.is_ok() { Ok(json) } else { Err(format!("{method} failed")) });
                    }
                    Ok(())
                })),
            );
            if res.is_err() {
                fail("cdp call failed");
            }
        });
        if r.is_err() {
            if let Some(tx) = tx.lock().take() {
                let _ = tx.send(Err("webview unavailable".into()));
            }
        }
    }

    pub fn install<R: Runtime>(app: &AppHandle<R>, w: &Webview<R>) {
        let app = app.clone();
        let r = w.with_webview(move |pv| unsafe {
            let Ok(core) = pv.controller().CoreWebView2() else { return };
            let mut tok = 0i64;
            for name in CDP_EVENTS {
                let Ok(recv) = core.GetDevToolsProtocolEventReceiver(&HSTRING::from(*name)) else { continue };
                let a = app.clone();
                let n: &'static str = name;
                let _ = recv.add_DevToolsProtocolEventReceived(
                    &webview2_com::DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let js = pw(|p| args.ParameterObjectAsJson(p));
                        observe(&a, n, js);
                        Ok(())
                    })),
                    &mut tok,
                );
                RECEIVERS.with(|r| r.borrow_mut().push(recv));
            }
            // Discord's own desktop notifications → Monolith popups (the app decides what notifies,
            // honouring the user's Discord notification settings).
            match core.cast::<ICoreWebView2_24>() {
                Ok(c24) => {
                    let a = app.clone();
                    let _ = c24.add_NotificationReceived(
                        &webview2_com::NotificationReceivedEventHandler::create(Box::new(move |_, args| {
                            let Some(args) = args else { return Ok(()) };
                            if !kv_bool(&a, KV_NOTIFY, true) {
                                return Ok(());
                            }
                            let n = args.Notification()?;
                            let title = pw(|p| n.Title(p));
                            let body = pw(|p| n.Body(p));
                            let icon = pw(|p| n.IconUri(p));
                            args.SetHandled(true)?;
                            let _ = n.ReportShown();
                            let id = format!("discord-{}", state(&a).seq.fetch_add(1, Ordering::SeqCst) + 1);
                            NOTES.with(|m| {
                                let mut m = m.borrow_mut();
                                m.push((id.clone(), n));
                                if m.len() > 32 {
                                    m.remove(0);
                                }
                            });
                            let mut icon = Some(icon).filter(|s| !s.is_empty());
                            clean_img(&mut icon);
                            let (mut title, mut body) = (title, body);
                            cut(&mut title, 120);
                            cut(&mut body, 400);
                            let _ = a.emit_to("main", "discord://notification", json!({ "id": id, "title": title, "body": body, "iconUrl": icon }));
                            Ok(())
                        })),
                        &mut tok,
                    );
                }
                Err(_) => tracing::info!("WebView2 runtime without NotificationReceived: Discord uses default notifications"),
            }
        });
        if let Err(e) = r {
            tracing::warn!("discord native handlers: {e}");
        }
    }

    pub fn clear() {
        RECEIVERS.with(|r| r.borrow_mut().clear());
        NOTES.with(|m| m.borrow_mut().clear());
    }

    /// Must run on the UI thread.
    pub fn report_clicked(id: &str) {
        NOTES.with(|m| {
            let mut m = m.borrow_mut();
            if let Some(i) = m.iter().position(|(k, _)| k == id) {
                let (_, n) = m.remove(i);
                unsafe {
                    let _ = n.ReportClicked();
                }
            }
        });
    }
}

fn teardown<R: Runtime>(app: &AppHandle<R>) {
    let st = state(app);
    *st.obs.lock() = None;
    st.store.lock().clear();
    st.waiters.lock().clear();
    *st.status.lock() = Status::default();
    #[cfg(windows)]
    let _ = app.run_on_main_thread(win::clear);
}

fn uploads_dir<R: Runtime>(app: &AppHandle<R>) -> AppResult<std::path::PathBuf> {
    Ok(app.path().app_cache_dir().s()?.join("discord-uploads"))
}

/// Remove staged uploads older than an hour (the app has read them by then).
fn sweep_uploads(dir: &std::path::Path, all: bool) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|d| d > Duration::from_secs(3600));
        if all || old {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

// ── Commands (main webview only; see the guard in lib.rs) ──────────────────

#[tauri::command]
pub async fn discord_status<R: Runtime>(app: AppHandle<R>) -> AppResult<Status> {
    let st = state(&app);
    let mut s = st.status.lock().clone();
    s.created = webview(&app).is_some();
    Ok(s)
}

/// Start the app hidden (first open, or at startup with background notifications on).
#[tauri::command]
pub async fn discord_start<R: Runtime>(app: AppHandle<R>) -> AppResult<Status> {
    ensure(&app)?;
    discord_status(app).await
}

/// Show the real app over `bounds` (login, challenges, "show in Discord", calls).
#[tauri::command]
pub async fn discord_show<R: Runtime>(app: AppHandle<R>, bounds: Bounds) -> AppResult<()> {
    let w = ensure(&app)?;
    let st = state(&app);
    *st.size.lock() = Some((bounds.width.round().max(320.0) as u32, bounds.height.round().max(240.0) as u32));
    w.set_bounds(rect(bounds)).s()?;
    w.show().s()?;
    low_memory(&w, false);
    offscreen_mode(&app, false).await;
    st.status.lock().visible = true;
    emit_status(&app);
    Ok(())
}

/// Back to the native UI: the app keeps running offscreen at a real size.
#[tauri::command]
pub async fn discord_hide<R: Runtime>(app: AppHandle<R>) -> AppResult<()> {
    if let Some(w) = webview(&app) {
        w.set_bounds(offscreen(&app)).s()?;
        low_memory(&w, true);
        let _ = cdp(&app, "Page.setWebLifecycleState", json!({ "state": "active" })).await;
        offscreen_mode(&app, true).await;
        state(&app).status.lock().visible = false;
        emit_status(&app);
    }
    Ok(())
}

#[tauri::command]
pub async fn discord_snapshot<R: Runtime>(app: AppHandle<R>) -> AppResult<Value> {
    Ok(state(&app).store.lock().snapshot())
}

#[tauri::command]
pub async fn discord_messages<R: Runtime>(app: AppHandle<R>, channel_id: String) -> AppResult<Vec<Value>> {
    if !actions::snowflake(&channel_id) {
        return Err("invalid id".into());
    }
    Ok(state(&app).store.lock().messages(&channel_id))
}

/// Perform a user action by driving the official app, verified by the event it produces.
#[tauri::command]
pub async fn discord_act<R: Runtime>(app: AppHandle<R>, action: Action) -> AppResult<()> {
    action.validate()?;
    let st = state(&app);
    if !st.status.lock().logged_in {
        return Err("Discord isn't connected".into());
    }
    let _one_at_a_time = st.act.lock().await;
    let wait = actions::expect_for(&action).map(|e| register(&st, e));
    perform(&app, &action).await?;
    if let Some(rx) = wait {
        let secs = if matches!(action, Action::Search { .. }) { 15 } else { 10 };
        tokio::time::timeout(Duration::from_secs(secs), rx).await.map_err(|_| "Discord didn't confirm that action".to_string())?.map_err(|_| "cancelled".to_string())?;
        if matches!(action, Action::Pins { .. } | Action::Search { .. }) {
            // Close the app's popout again (it stays open in the hidden view otherwise).
            let _ = keys(&app, &[Keys::Escape]).await;
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AttachMeta {
    guild_id: String,
    channel_id: String,
    files: Vec<AttachFile>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AttachFile {
    name: String,
    size: usize,
}

const MAX_UPLOAD: usize = 500 * 1024 * 1024;

/// Hand files to the app's own composer file input (`DOM.setFileInputFiles`). Raw body = concatenated
/// bytes; header `x-discord-meta` = URI-encoded JSON {guildId, channelId, files:[{name,size}]}. The user
/// then sends with the composer (Enter), so the upload is done by Discord's own code.
#[tauri::command]
pub async fn discord_attach<R: Runtime>(app: AppHandle<R>, request: tauri::ipc::Request<'_>) -> AppResult<()> {
    let meta = request.headers().get("x-discord-meta").and_then(|v| v.to_str().ok()).ok_or("missing meta")?;
    let meta = percent_encoding::percent_decode_str(meta).decode_utf8().map_err(|_| "bad meta")?;
    let meta: AttachMeta = serde_json::from_str(&meta).map_err(|_| "bad meta")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("expected raw bytes".into()) };
    if !(meta.guild_id == "@me" || actions::snowflake(&meta.guild_id)) || !actions::snowflake(&meta.channel_id) || meta.files.is_empty() || meta.files.len() > 10 {
        return Err("invalid attachment request".into());
    }
    let total: usize = meta.files.iter().map(|f| f.size).sum();
    if total != bytes.len() || total > MAX_UPLOAD {
        return Err("attachment size mismatch".into());
    }
    if !state(&app).status.lock().logged_in {
        return Err("Discord isn't connected".into());
    }
    let root = uploads_dir(&app)?;
    sweep_uploads(&root, false);
    let dir = root.join(nanoid::nanoid!(12, &nanoid::alphabet::SAFE));
    std::fs::create_dir_all(&dir).s()?;
    let mut paths = Vec::new();
    let mut off = 0usize;
    for f in &meta.files {
        let p = dir.join(safe_name(&f.name));
        std::fs::write(&p, &bytes[off..off + f.size]).s()?;
        off += f.size;
        paths.push(p.to_string_lossy().to_string());
    }
    let st = state(&app);
    let _one_at_a_time = st.act.lock().await;
    go(&app, &meta.guild_id, Some(&meta.channel_id), None, true).await?;
    let r = cdp(&app, "Runtime.evaluate", json!({ "expression": actions::file_input_expr(), "returnByValue": false })).await?;
    let obj = r.pointer("/result/objectId").and_then(|o| o.as_str()).ok_or("Discord's upload button isn't available")?.to_string();
    let res = cdp(&app, "DOM.setFileInputFiles", json!({ "files": paths, "objectId": obj })).await;
    let _ = cdp(&app, "Runtime.releaseObject", json!({ "objectId": obj })).await;
    res.map(|_| ())
}

/// Sign out: close the app and wipe its profile (cookies, storage, cache).
#[tauri::command]
pub async fn discord_logout<R: Runtime>(app: AppHandle<R>) -> AppResult<()> {
    if let Some(w) = webview(&app) {
        let _ = w.clear_all_browsing_data();
        w.close().s()?;
    }
    teardown(&app);
    tokio::time::sleep(Duration::from_millis(400)).await;
    if let Err(e) = app.remove_profile(profile()).await {
        tracing::info!("discord profile removal: {e}");
    }
    if let Ok(d) = uploads_dir(&app) {
        sweep_uploads(&d, true);
    }
    emit_status(&app);
    Ok(())
}

/// The active Monolith workspace changed: close the running app so the next start uses that workspace's profile.
#[tauri::command]
pub async fn discord_set_workspace<R: Runtime>(app: AppHandle<R>, workspace: Option<String>) -> AppResult<()> {
    if workspace.as_deref().is_some_and(|w| !crate::github::valid_workspace(w)) {
        return Err("Invalid workspace id.".into());
    }
    {
        let mut cur = WORKSPACE.write().map_err(|_| "Workspace lock poisoned.".to_string())?;
        if *cur == workspace {
            return Ok(());
        }
        *cur = workspace;
    }
    if let Some(w) = webview(&app) {
        w.close().s()?;
    }
    teardown(&app);
    emit_status(&app);
    Ok(())
}

/// Stop the app (background notifications turned off and the user left Discord).
#[tauri::command]
pub async fn discord_stop<R: Runtime>(app: AppHandle<R>) -> AppResult<()> {
    if let Some(w) = webview(&app) {
        w.close().s()?;
    }
    teardown(&app);
    emit_status(&app);
    Ok(())
}

/// A Monolith popup for a Discord notification was clicked: let the app open that conversation (we then
/// follow its route).
#[tauri::command]
pub async fn discord_notification_clicked<R: Runtime>(app: AppHandle<R>, id: String) -> AppResult<()> {
    if !id.starts_with("discord-") || id.len() > 40 {
        return Err("invalid id".into());
    }
    #[cfg(windows)]
    app.run_on_main_thread(move || win::report_clicked(&id)).s()?;
    #[cfg(not(windows))]
    let _ = (app, id);
    Ok(())
}

#[tauri::command]
pub async fn discord_devtools<R: Runtime>(app: AppHandle<R>) -> AppResult<()> {
    #[cfg(debug_assertions)]
    if let Some(w) = webview(&app) {
        w.open_devtools();
    }
    let _ = app;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts() {
        for h in ["discord.com", "ptb.discord.com", "cdn.discordapp.com", "media.discordapp.net", "discord.gg", "newassets.hcaptcha.com", "challenges.cloudflare.com", "DISCORD.COM."] {
            assert!(allowed_host(h), "{h}");
        }
        for h in ["evil.com", "discord.com.evil.com", "notdiscord.com", "cloudflare.com", "discord.gift", "xdiscordapp.com"] {
            assert!(!allowed_host(h), "{h}");
        }
    }

    #[test]
    fn titles() {
        assert_eq!(parse_title("(3) Discord | #general | Server"), (true, 3));
        assert_eq!(parse_title("• Discord | Friends"), (true, 0));
        assert_eq!(parse_title("Discord | #general"), (false, 0));
    }

    #[test]
    fn urls() {
        assert_eq!(classify_url("https://discord.com/login?redirect_to=%2Fapp"), Route::Login);
        assert_eq!(classify_url("https://discord.com/channels/1/2"), Route::Channel { guild: "1".into(), channel: Some("2".into()) });
        assert_eq!(classify_url("https://discord.com/channels/@me"), Route::Channel { guild: "@me".into(), channel: None });
        assert_eq!(classify_url("https://evil.com/channels/1/2"), Route::Other);
        assert_eq!(classify_url("https://discord.com/channels/x/2"), Route::Other);
    }

    #[test]
    fn names() {
        assert_eq!(safe_name("C:\\x\\..\\report.pdf"), "report.pdf");
        assert_eq!(safe_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_name("a<b>:c?.png"), "abc.png");
        assert_eq!(safe_name("..."), "file");
    }

    /// Token-never-logged guard: no log/format macro in this module tree may mention tokens or the
    /// Authorization header, and no request-side CDP event is subscribed.
    #[test]
    fn token_never_logged() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/discord");
        let macros = ["tracing::", "println!", "eprintln!", "dbg!", "log::", "format!", "panic!"];
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let src = std::fs::read_to_string(e.path()).unwrap_or_default();
            if !e.path().extension().is_some_and(|x| x == "rs") {
                continue;
            }
            for (i, line) in src.lines().enumerate() {
                let l = line.to_ascii_lowercase();
                if macros.iter().any(|m| l.contains(m)) {
                    for bad in ["token", "authorization", "auth_token", "password"] {
                        assert!(!l.contains(bad), "{}:{}: log/format mentions {bad}", e.path().display(), i + 1);
                    }
                }
            }
        }
        for ev in CDP_EVENTS {
            assert!(!ev.contains("requestWillBeSent") && !ev.contains("FrameSent") && !ev.contains("ExtraInfo"), "{ev}");
        }
    }
}
