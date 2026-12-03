//! Discord panel: the official Discord web app (https://discord.com/app) in a native child webview of
//! the main window, laid over the Discord route's content area.
//!
//! * The user signs in to Discord normally (QR code or password). Monolith never sees, extracts or uses
//!   tokens and never calls Discord's API: `inject.js` only themes the page, reads what Discord already
//!   renders (server list, channels, unread badges) and clicks Discord's own elements on request.
//! * Isolation: the webview has its own WebView2 profile (persistent cookies/localStorage, separate from
//!   Monolith's), loads a remote origin (Tauri's ACL rejects every command from remote origins, and the
//!   invoke handler in lib.rs additionally rejects this label), and the asset protocol refuses it.
//! * Page → Rust: `chrome.webview.postMessage(object)` → WebMessageReceived, strictly validated
//!   (schema with unknown fields rejected, length limits, discord.com origin, permalinks only), then
//!   forwarded to the main webview as `discord://snapshot` / `discord://task` events.
//! * Rust → page: `eval` of a fixed `__monolithCmd(<json>)` call built from validated input.
//! * Created lazily on the first visit (startup cost stays zero); hidden (or unloaded, per setting)
//!   when the route changes; can pop out into its own window.

use crate::store::Store;
use crate::util::{now_ms, AppResult, S};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Arc;
use tauri::webview::{NewWindowResponse, PageLoadEvent, PermissionKind, PermissionResponse};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Runtime, Webview, WebviewUrl};

pub const LABEL: &str = "discord";
pub const POPOUT: &str = "discord-popout";
const HOME: &str = "https://discord.com/app";
const LOGIN: &str = "https://discord.com/login";
/// WebView2 profile name (hex of these bytes) inside Monolith's user data folder.
const PROFILE: [u8; 16] = *b"monolith-discord";
const THEME_CSS: &str = include_str!("theme.css");
const INJECT_JS: &str = include_str!("inject.js");
/// Geist (OFL-1.1), latin subset. Loaded with the FontFace API from bytes, so Discord's CSP font-src
/// doesn't apply.
const FONT: &[u8] = include_bytes!("geist-latin-wght-normal.woff2");

pub const KV_KEEP_ALIVE: &str = "discord.keepAlive";
pub const KV_NOTIFY: &str = "discord.notify";
pub const KV_THEME: &str = "discord.theme";
pub const KV_LAYOUT: &str = "discord.layout";

const MAX_MSG: usize = 512 * 1024;
const MAX_TASK_TEXT: usize = 4000;

#[derive(Default)]
pub struct DiscordState {
    popped: AtomicBool,
    status: parking_lot::Mutex<Status>,
    /// Id of the document-created script that carries the current theme/layout config.
    cfg_script: Arc<parking_lot::Mutex<Option<String>>>,
    last_task_ms: AtomicI64,
    last_snap_ms: AtomicI64,
    seq: std::sync::atomic::AtomicU64,
}

#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub created: bool,
    pub popped: bool,
    pub loading: bool,
    pub url: String,
    pub title: String,
    pub unread: bool,
    pub mentions: u32,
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

fn kv<R: Runtime>(app: &AppHandle<R>, key: &str) -> Option<Value> {
    app.try_state::<Arc<Store>>()?.kv_get(key).ok().flatten()
}

pub fn kv_bool<R: Runtime>(app: &AppHandle<R>, key: &str, default: bool) -> bool {
    kv(app, key).and_then(|v| v.as_bool()).unwrap_or(default)
}

fn page_cfg<R: Runtime>(app: &AppHandle<R>) -> Value {
    let classic = kv(app, KV_LAYOUT).and_then(|v| v.as_str().map(|s| s == "classic")).unwrap_or(false);
    json!({ "theme": kv_bool(app, KV_THEME, true), "layout": if classic { "classic" } else { "compact" } })
}

fn emit_status<R: Runtime>(app: &AppHandle<R>) {
    let st = state(app);
    let s = {
        let mut s = st.status.lock();
        s.created = webview(app).is_some();
        s.popped = st.popped.load(Ordering::SeqCst);
        s.clone()
    };
    let _ = app.emit_to("main", "discord://status", s);
}

// ── Pure helpers (unit-tested) ─────────────────────────────────────────────

fn b64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

fn init_script(cfg: &Value) -> String {
    format!(
        "(function(){{'use strict';if(window.top!==window)return;if(window.__monolithCmd)return;\nconst CSS={css};\nconst FONT={font};\nconst CFG={cfg};\n{js}\n}})();",
        css = serde_json::to_string(THEME_CSS).unwrap_or_default(),
        font = serde_json::to_string(&b64(FONT)).unwrap_or_default(),
        cfg = cfg,
        js = INJECT_JS,
    )
}

/// Hosts the panel may navigate to (login needs hCaptcha and Cloudflare challenges).
pub fn allowed_host(host: &str) -> bool {
    let h = host.trim_end_matches('.').to_ascii_lowercase();
    let is = |d: &str| h == d || h.ends_with(&format!(".{d}"));
    is("discord.com") || is("discordapp.com") || is("discordapp.net") || h == "discord.gg" || h == "discord.new"
        || is("discord.media") || is("hcaptcha.com") || h == "challenges.cloudflare.com"
}

/// The page that may talk to Monolith: the Discord app itself (stable, PTB, Canary).
fn is_app_origin(u: &url::Url) -> bool {
    u.scheme() == "https" && matches!(u.host_str(), Some("discord.com" | "ptb.discord.com" | "canary.discord.com"))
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

fn valid_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 20 && s.bytes().all(|b| b.is_ascii_digit())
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

// ── Page → Rust messages ───────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Guild {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    pub unread: bool,
    pub mentions: u32,
    pub dm: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Dm {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    pub unread: bool,
    pub mentions: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GuildInfo {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct VoiceUser {
    pub name: String,
    pub avatar: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Channel {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub unread: bool,
    pub mentions: u32,
    pub muted: bool,
    pub voice: Vec<VoiceUser>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Category {
    pub id: String,
    pub name: String,
    pub collapsed: bool,
    pub channels: Vec<Channel>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HeaderButton {
    pub index: u32,
    pub label: String,
    pub pressed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Header {
    pub name: String,
    pub topic: String,
    pub buttons: Vec<HeaderButton>,
    pub search: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Me {
    pub name: String,
    pub avatar: Option<String>,
    pub muted: bool,
    pub deafened: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Voice {
    pub connected: bool,
    pub label: String,
    pub can_disconnect: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Snapshot {
    pub v: u32,
    pub logged_in: bool,
    pub hooks: bool,
    pub compact: bool,
    pub path: String,
    pub guild_id: Option<String>,
    pub channel_id: Option<String>,
    pub guilds: Vec<Guild>,
    pub dms: Vec<Dm>,
    pub guild: Option<GuildInfo>,
    pub categories: Vec<Category>,
    pub header: Header,
    pub me: Option<Me>,
    pub voice: Option<Voice>,
}

const CHANNEL_KINDS: [&str; 6] = ["text", "voice", "stage", "forum", "announce", "thread"];

/// Schema-check (unknown fields rejected by serde) and clamp a snapshot from the page.
pub fn parse_snapshot(v: Value) -> Result<Snapshot, String> {
    let mut s: Snapshot = serde_json::from_value(v).map_err(|e| e.to_string())?;
    if s.v != 1 {
        return Err("unsupported snapshot version".into());
    }
    cut(&mut s.path, 200);
    if !s.path.starts_with('/') {
        s.path = "/".into();
    }
    s.guild_id = s.guild_id.filter(|g| g == "@me" || valid_id(g));
    s.channel_id = s.channel_id.filter(|c| valid_id(c));
    s.guilds.retain(|g| valid_id(&g.id));
    s.guilds.truncate(200);
    for g in &mut s.guilds {
        cut(&mut g.name, 100);
        clean_img(&mut g.icon);
        g.mentions = g.mentions.min(9999);
    }
    s.dms.retain(|d| valid_id(&d.id));
    s.dms.truncate(60);
    for d in &mut s.dms {
        cut(&mut d.name, 100);
        clean_img(&mut d.icon);
        d.mentions = d.mentions.min(9999);
    }
    s.guild = s.guild.filter(|g| valid_id(&g.id)).map(|mut g| {
        cut(&mut g.name, 100);
        g
    });
    s.categories.truncate(80);
    let mut total = 0usize;
    for c in &mut s.categories {
        cut(&mut c.id, 80);
        cut(&mut c.name, 100);
        c.channels.retain(|ch| valid_id(&ch.id));
        c.channels.truncate(200usize.min(500 - total.min(500)));
        total += c.channels.len();
        for ch in &mut c.channels {
            cut(&mut ch.name, 100);
            if !CHANNEL_KINDS.contains(&ch.kind.as_str()) {
                ch.kind = "text".into();
            }
            ch.mentions = ch.mentions.min(9999);
            ch.voice.truncate(25);
            for u in &mut ch.voice {
                cut(&mut u.name, 60);
                clean_img(&mut u.avatar);
            }
        }
    }
    cut(&mut s.header.name, 100);
    cut(&mut s.header.topic, 300);
    s.header.buttons.truncate(16);
    for b in &mut s.header.buttons {
        cut(&mut b.label, 80);
    }
    if let Some(m) = s.me.as_mut() {
        cut(&mut m.name, 60);
        clean_img(&mut m.avatar);
    }
    if let Some(v) = s.voice.as_mut() {
        cut(&mut v.label, 100);
    }
    Ok(s)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct TaskMsg {
    pub t: String,
    pub text: String,
    pub author: String,
    pub url: String,
}

/// One message type, length limits, discord.com message permalinks only.
pub fn parse_task(v: Value) -> Result<TaskMsg, String> {
    let m: TaskMsg = serde_json::from_value(v).map_err(|e| e.to_string())?;
    if m.t != "task" {
        return Err("wrong type".into());
    }
    if m.text.chars().count() > MAX_TASK_TEXT || m.author.chars().count() > 100 || m.url.len() > 120 {
        return Err("too long".into());
    }
    let u = url::Url::parse(&m.url).map_err(|e| e.to_string())?;
    if u.scheme() != "https" || u.host_str() != Some("discord.com") || u.query().is_some() || u.fragment().is_some() || !u.username().is_empty() || u.port().is_some() {
        return Err("not a discord.com permalink".into());
    }
    let seg: Vec<&str> = u.path().trim_start_matches('/').split('/').collect();
    let ok = seg.len() == 4 && seg[0] == "channels" && (seg[1] == "@me" || valid_id(seg[1])) && valid_id(seg[2]) && valid_id(seg[3]);
    if !ok {
        return Err("not a message permalink".into());
    }
    Ok(TaskMsg { t: m.t, text: m.text.trim().to_string(), author: m.author.trim().to_string(), url: u.to_string() })
}

fn on_page_message<R: Runtime>(app: &AppHandle<R>, source: &str, raw: &str) {
    if raw.len() > MAX_MSG {
        return;
    }
    let Ok(src) = url::Url::parse(source) else { return };
    if !is_app_origin(&src) {
        return;
    }
    let Ok(v) = serde_json::from_str::<Value>(raw) else { return };
    let st = state(app);
    match v.get("t").and_then(|t| t.as_str()) {
        Some("snap") => {
            // The page throttles to ~2/s; this only caps a misbehaving page.
            let now = now_ms();
            if now - st.last_snap_ms.load(Ordering::SeqCst) < 100 {
                return;
            }
            st.last_snap_ms.store(now, Ordering::SeqCst);
            let Some(s) = v.get("s").cloned() else { return };
            match parse_snapshot(s) {
                Ok(s) => {
                    let _ = app.emit_to("main", "discord://snapshot", s);
                }
                Err(e) => tracing::debug!("discord snapshot rejected: {e}"),
            }
        }
        Some("task") => {
            let now = now_ms();
            if now - st.last_task_ms.load(Ordering::SeqCst) < 400 {
                return;
            }
            st.last_task_ms.store(now, Ordering::SeqCst);
            match parse_task(v) {
                Ok(t) => {
                    let _ = app.emit_to("main", "discord://task", json!({ "text": t.text, "author": t.author, "url": t.url }));
                }
                Err(e) => tracing::warn!("discord task message rejected: {e}"),
            }
        }
        _ => {}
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
        PermissionKind::Microphone | PermissionKind::Camera | PermissionKind::Notifications | PermissionKind::Autoplay | PermissionKind::ClipboardRead => {
            PermissionResponse::Allow
        }
        PermissionKind::Geolocation | PermissionKind::Midi | PermissionKind::Sensors | PermissionKind::FileSystemAccess | PermissionKind::LocalFonts | PermissionKind::WindowManagement => {
            PermissionResponse::Deny
        }
        _ => PermissionResponse::Default,
    }
}

fn rect(b: Bounds) -> tauri::Rect {
    tauri::Rect {
        position: PhysicalPosition::new(b.x.round() as i32, b.y.round() as i32).into(),
        size: PhysicalSize::new(b.width.round().max(1.0) as u32, b.height.round().max(1.0) as u32).into(),
    }
}

fn ensure<R: Runtime>(app: &AppHandle<R>, b: Bounds) -> AppResult<Webview<R>> {
    if let Some(w) = webview(app) {
        return Ok(w);
    }
    let main = app.get_window("main").ok_or("main window missing")?;
    let (a1, a2, a3, a4) = (app.clone(), app.clone(), app.clone(), app.clone());
    let builder = tauri::webview::WebviewBuilder::new(LABEL, WebviewUrl::External(HOME.parse().s()?))
        .initialization_script(init_script(&page_cfg(app)))
        // Same WebView2 environment as the main window (args must match), separate profile.
        .additional_browser_args(crate::notify::BROWSER_ARGS)
        .profile_identifier(PROFILE)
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
                s.title = title;
                s.unread = unread;
                s.mentions = mentions;
            }
            emit_status(&a3);
        })
        .on_page_load(move |w, p| {
            {
                let st = state(&a4);
                let mut s = st.status.lock();
                s.loading = p.event() == PageLoadEvent::Started;
                s.url = w.url().map(|u| u.to_string()).unwrap_or_default();
            }
            emit_status(&a4);
        })
        .on_permission_request(|_, kind| permission(kind));
    let w = main.add_child(builder, PhysicalPosition::new(b.x.round() as i32, b.y.round() as i32), PhysicalSize::new(b.width.round().max(1.0) as u32, b.height.round().max(1.0) as u32)).s()?;
    #[cfg(windows)]
    win::install(app, &w);
    {
        let st = state(app);
        let mut s = st.status.lock();
        s.loading = true;
    }
    Ok(w)
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::cell::RefCell;
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Notification, ICoreWebView2_24};
    use windows_core::{Interface, HSTRING, PWSTR};

    thread_local! {
        /// Shown Discord notifications (UI thread only), so a click can be reported back to the page.
        static NOTES: RefCell<Vec<(String, ICoreWebView2Notification)>> = const { RefCell::new(Vec::new()) };
    }

    unsafe fn pw(f: impl FnOnce(*mut PWSTR) -> windows_core::Result<()>) -> String {
        let mut p = PWSTR::null();
        if f(&mut p).is_ok() && !p.is_null() {
            webview2_com::take_pwstr(p)
        } else {
            String::new()
        }
    }

    pub fn install<R: Runtime>(app: &AppHandle<R>, w: &Webview<R>) {
        let app = app.clone();
        let r = w.with_webview(move |pv| unsafe {
            let Ok(core) = pv.controller().CoreWebView2() else { return };
            let mut tok = 0i64;
            let a = app.clone();
            let _ = core.add_WebMessageReceived(
                &webview2_com::WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    let src = pw(|p| args.Source(p));
                    let js = pw(|p| args.WebMessageAsJson(p));
                    on_page_message(&a, &src, &js);
                    Ok(())
                })),
                &mut tok,
            );
            match core.cast::<ICoreWebView2_24>() {
                Ok(c24) => {
                    let a = app.clone();
                    let _ = c24.add_NotificationReceived(
                        &webview2_com::NotificationReceivedEventHandler::create(Box::new(move |_, args| {
                            let Some(args) = args else { return Ok(()) };
                            // Off: WebView2 shows its default Windows toast.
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

    /// Replace the document-created config script so reloads keep the current theme/layout.
    pub fn set_cfg_script<R: Runtime>(w: &Webview<R>, slot: Arc<parking_lot::Mutex<Option<String>>>, js: String) {
        let old = slot.lock().take();
        let _ = w.with_webview(move |pv| unsafe {
            let Ok(core) = pv.controller().CoreWebView2() else { return };
            if let Some(old) = old {
                let _ = core.RemoveScriptToExecuteOnDocumentCreated(&HSTRING::from(old));
            }
            let slot2 = slot.clone();
            let _ = core.AddScriptToExecuteOnDocumentCreated(
                &HSTRING::from(js),
                &webview2_com::AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(move |hr, id| {
                    if hr.is_ok() {
                        *slot2.lock() = Some(id);
                    }
                    Ok(())
                })),
            );
        });
    }
}

fn send<R: Runtime>(app: &AppHandle<R>, cmd: Value) -> AppResult<()> {
    let w = webview(app).ok_or("Discord isn't open")?;
    w.eval(format!("window.__monolithCmd&&window.__monolithCmd({cmd})")).s()
}

/// Re-apply theme/layout from kv, live and for future document loads.
fn apply_cfg<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    let Some(w) = webview(app) else { return Ok(()) };
    let cmd = json!({ "t": "config", "cfg": page_cfg(app) });
    #[cfg(windows)]
    win::set_cfg_script(&w, state(app).cfg_script.clone(), format!("window.__monolithCmd&&window.__monolithCmd({cmd})"));
    w.eval(format!("window.__monolithCmd&&window.__monolithCmd({cmd})")).s()
}

/// Main window `CloseRequested` for the pop-out: put the webview back instead of destroying it.
pub fn on_popout_close<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = pop_in(&app) {
            tracing::warn!("discord pop-in: {e}");
        }
    });
}

fn pop_in<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    let st = state(app);
    if let Some(w) = webview(app) {
        if st.popped.load(Ordering::SeqCst) {
            let _ = w.set_auto_resize(false);
            let main = app.get_window("main").ok_or("main window missing")?;
            w.reparent(&main).s()?;
            let _ = w.hide();
        }
    }
    st.popped.store(false, Ordering::SeqCst);
    if let Some(win) = app.get_window(POPOUT) {
        let _ = win.destroy();
    }
    emit_status(app);
    Ok(())
}

// ── Commands (main webview only; see the guard in lib.rs) ──────────────────

#[tauri::command]
pub async fn discord_status<R: Runtime>(app: AppHandle<R>) -> AppResult<Status> {
    let st = state(&app);
    let mut s = st.status.lock().clone();
    s.created = webview(&app).is_some();
    s.popped = st.popped.load(Ordering::SeqCst);
    Ok(s)
}

/// Create on first use, place over `bounds` (physical px, relative to the window's client area) and
/// show it. `show: false` creates/places it hidden (first load: the UI keeps its loading state on top
/// until the page has painted).
#[tauri::command]
pub async fn discord_open<R: Runtime>(app: AppHandle<R>, bounds: Bounds, show: Option<bool>) -> AppResult<Status> {
    let st = state(&app);
    if st.popped.load(Ordering::SeqCst) {
        if let Some(win) = app.get_window(POPOUT) {
            let _ = win.set_focus();
        }
    } else {
        tracing::debug!("discord open {bounds:?} show={show:?}");
        let fresh = webview(&app).is_none();
        let w = ensure(&app, bounds)?;
        w.set_bounds(rect(bounds)).s()?;
        if show.unwrap_or(true) {
            w.show().s()?;
        } else if fresh {
            w.hide().s()?;
        }
    }
    emit_status(&app);
    discord_status(app).await
}

#[tauri::command]
pub async fn discord_bounds<R: Runtime>(app: AppHandle<R>, bounds: Bounds) -> AppResult<()> {
    if state(&app).popped.load(Ordering::SeqCst) {
        return Ok(());
    }
    if let Some(w) = webview(&app) {
        tracing::debug!("discord bounds {bounds:?}");
        w.set_bounds(rect(bounds)).s()?;
    }
    Ok(())
}

/// Leaving the route (or an overlay opened). `unload` closes the webview (keep-alive off).
#[tauri::command]
pub async fn discord_hide<R: Runtime>(app: AppHandle<R>, unload: Option<bool>) -> AppResult<()> {
    if state(&app).popped.load(Ordering::SeqCst) {
        return Ok(());
    }
    if let Some(w) = webview(&app) {
        tracing::debug!("discord hide unload={unload:?}");
        if unload.unwrap_or(false) {
            w.close().s()?;
            {
                let st = state(&app);
                let mut s = st.status.lock();
                *s = Status::default();
            }
            *state(&app).cfg_script.lock() = None;
            emit_status(&app);
        } else {
            w.hide().s()?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn discord_action<R: Runtime>(app: AppHandle<R>, action: String) -> AppResult<()> {
    let w = webview(&app).ok_or("Discord isn't open")?;
    match action.as_str() {
        "back" => w.eval("history.back()").s(),
        "forward" => w.eval("history.forward()").s(),
        "reload" => w.reload().s(),
        "home" => w.navigate(HOME.parse().s()?).s(),
        "external" => {
            let u = w.url().s()?;
            if u.host_str().is_some_and(allowed_host) {
                open_external(&app, &u);
            }
            Ok(())
        }
        "focus" => w.set_focus().s(),
        #[cfg(debug_assertions)]
        "devtools" => {
            w.open_devtools();
            Ok(())
        }
        _ => Err(format!("unknown action {action}")),
    }
}

#[tauri::command]
pub async fn discord_nav<R: Runtime>(app: AppHandle<R>, guild: String, channel: Option<String>) -> AppResult<()> {
    if guild != "@me" && !valid_id(&guild) {
        return Err("invalid guild".into());
    }
    if channel.as_deref().is_some_and(|c| !valid_id(c)) {
        return Err("invalid channel".into());
    }
    send(&app, json!({ "t": "nav", "guild": guild, "channel": channel }))
}

#[tauri::command]
pub async fn discord_control<R: Runtime>(app: AppHandle<R>, name: String, index: Option<u32>, label: Option<String>, id: Option<String>) -> AppResult<()> {
    const NAMES: [&str; 7] = ["header", "search", "mute", "deafen", "settings", "disconnect", "category"];
    if !NAMES.contains(&name.as_str()) {
        return Err("unknown control".into());
    }
    let mut label = label.unwrap_or_default();
    let mut id = id.unwrap_or_default();
    if label.chars().count() > 80 || id.chars().count() > 80 {
        return Err("too long".into());
    }
    cut(&mut label, 80);
    cut(&mut id, 80);
    send(&app, json!({ "t": "control", "name": name, "index": index.unwrap_or(0).min(64), "label": label, "id": id }))
}

#[tauri::command]
pub async fn discord_resync<R: Runtime>(app: AppHandle<R>) -> AppResult<()> {
    if webview(&app).is_none() {
        return Ok(());
    }
    send(&app, json!({ "t": "resync" }))
}

/// Settings changed (theme / layout): apply live.
#[tauri::command]
pub async fn discord_config<R: Runtime>(app: AppHandle<R>) -> AppResult<()> {
    apply_cfg(&app)
}

/// Sign out: clear Discord's site data (its own profile only), then show the login page.
#[tauri::command]
pub async fn discord_logout<R: Runtime>(app: AppHandle<R>) -> AppResult<()> {
    match webview(&app) {
        Some(w) => {
            w.clear_all_browsing_data().s()?;
            w.navigate(LOGIN.parse().s()?).s()?;
        }
        None => {
            if let Err(e) = app.remove_profile(PROFILE).await {
                tracing::info!("discord profile removal: {e}");
            }
        }
    }
    {
        let st = state(&app);
        let mut s = st.status.lock();
        s.unread = false;
        s.mentions = 0;
    }
    emit_status(&app);
    Ok(())
}

/// A Monolith popup for a Discord notification was clicked: let Discord open that conversation.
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
pub async fn discord_popout<R: Runtime>(app: AppHandle<R>) -> AppResult<Status> {
    let st = state(&app);
    let w = webview(&app).ok_or("Discord isn't open")?;
    if !st.popped.load(Ordering::SeqCst) {
        let win = tauri::window::WindowBuilder::new(&app, POPOUT)
            .title("Discord · Monolith")
            .inner_size(1120.0, 760.0)
            .min_inner_size(640.0, 480.0)
            .background_color(tauri::window::Color(7, 7, 7, 255))
            .build()
            .s()?;
        w.reparent(&win).s()?;
        let size = win.inner_size().s()?;
        w.set_bounds(tauri::Rect { position: PhysicalPosition::new(0, 0).into(), size: size.into() }).s()?;
        w.set_auto_resize(true).s()?;
        w.show().s()?;
        st.popped.store(true, Ordering::SeqCst);
        let _ = win.set_focus();
    } else if let Some(win) = app.get_window(POPOUT) {
        let _ = win.set_focus();
    }
    emit_status(&app);
    discord_status(app).await
}

#[tauri::command]
pub async fn discord_popin<R: Runtime>(app: AppHandle<R>) -> AppResult<Status> {
    pop_in(&app)?;
    discord_status(app).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts() {
        for h in ["discord.com", "ptb.discord.com", "cdn.discordapp.com", "media.discordapp.net", "discord.gg", "discord.new", "newassets.hcaptcha.com", "challenges.cloudflare.com", "DISCORD.COM."] {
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
        assert_eq!(parse_title("(x) Discord"), (false, 0));
    }

    #[test]
    fn base64() {
        assert_eq!(b64(b""), "");
        assert_eq!(b64(b"f"), "Zg==");
        assert_eq!(b64(b"fo"), "Zm8=");
        assert_eq!(b64(b"foo"), "Zm9v");
        assert_eq!(b64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn script_embeds_everything() {
        let s = init_script(&json!({ "theme": true, "layout": "compact" }));
        assert!(s.contains("const CSS=\"") && s.contains("const FONT=\"d09GMg")); // woff2 magic "wOF2"
        assert!(s.contains("__monolithCmd"));
    }

    #[test]
    fn tasks() {
        let ok = json!({ "t": "task", "text": " hello ", "author": "John", "url": "https://discord.com/channels/123/456/789" });
        let t = parse_task(ok).unwrap();
        assert_eq!(t.text, "hello");
        assert!(parse_task(json!({ "t": "task", "text": "", "author": "", "url": "https://discord.com/channels/@me/456/789" })).is_ok());
        for url in [
            "https://evil.com/channels/1/2/3", "http://discord.com/channels/1/2/3", "https://discord.com/channels/1/2", "https://discord.com/channels/1/2/3?x=1",
            "https://discord.com/channels/a/2/3", "https://discord.com/login", "javascript:alert(1)", "https://user@discord.com/channels/1/2/3",
        ] {
            assert!(parse_task(json!({ "t": "task", "text": "x", "author": "y", "url": url })).is_err(), "{url}");
        }
        assert!(parse_task(json!({ "t": "task", "text": "x", "author": "y", "url": "https://discord.com/channels/1/2/3", "extra": 1 })).is_err());
        assert!(parse_task(json!({ "t": "snap", "text": "x", "author": "y", "url": "https://discord.com/channels/1/2/3" })).is_err());
        assert!(parse_task(json!({ "t": "task", "text": "x".repeat(4001), "author": "y", "url": "https://discord.com/channels/1/2/3" })).is_err());
    }

    fn snap() -> Value {
        json!({
            "v": 1, "loggedIn": true, "hooks": true, "compact": true, "path": "/channels/1/2", "guildId": "1", "channelId": "2",
            "guilds": [
                { "id": "1", "name": "Server", "icon": "https://cdn.discordapp.com/icons/1/a.png", "unread": true, "mentions": 2, "dm": false },
                { "id": "bad", "name": "x", "icon": null, "unread": false, "mentions": 0, "dm": false },
                { "id": "3", "name": "n".repeat(500), "icon": "https://evil.com/x.png", "unread": false, "mentions": 100000, "dm": false }
            ],
            "dms": [],
            "guild": { "id": "1", "name": "Server" },
            "categories": [{ "id": "c", "name": "Text", "collapsed": false, "channels": [
                { "id": "2", "name": "general", "kind": "text", "unread": false, "mentions": 0, "muted": false, "voice": [] },
                { "id": "4", "name": "Lounge", "kind": "weird", "unread": false, "mentions": 0, "muted": false, "voice": [{ "name": "John", "avatar": null }] }
            ]}],
            "header": { "name": "#general", "topic": "", "buttons": [{ "index": 0, "label": "Threads", "pressed": false }], "search": true },
            "me": { "name": "John", "avatar": null, "muted": false, "deafened": false },
            "voice": null
        })
    }

    #[test]
    fn snapshots() {
        let s = parse_snapshot(snap()).unwrap();
        assert_eq!(s.guilds.len(), 2);
        assert_eq!(s.guilds[1].name.chars().count(), 100);
        assert_eq!(s.guilds[1].icon, None);
        assert_eq!(s.guilds[1].mentions, 9999);
        assert!(s.guilds[0].icon.is_some());
        assert_eq!(s.categories[0].channels[1].kind, "text");
        let mut bad = snap();
        bad["guilds"][0]["token"] = json!("x");
        assert!(parse_snapshot(bad).is_err(), "unknown fields are rejected");
        let mut v2 = snap();
        v2["v"] = json!(2);
        assert!(parse_snapshot(v2).is_err());
        let mut g = snap();
        g["guildId"] = json!("../x");
        assert_eq!(parse_snapshot(g).unwrap().guild_id, None);
    }
}
