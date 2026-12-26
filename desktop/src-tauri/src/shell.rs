//! Background mode: launch at sign-in (`--hidden`), system tray, close-to-tray and explicit quit.
//!
//! * Autostart (registry Run key / LaunchAgent via tauri-plugin-autostart) starts the app with
//!   `--hidden`: the main window stays hidden (the webview still loads, so sync, notifications, the
//!   local MCP and calendar feeds run) until the user opens it from the tray or launches again.
//! * Closing the main window hides it while "Keep running in the tray" is on (default on).
//! * Tray → Quit is the real exit: the webview flushes Y-state and the outbox
//!   (`app://quit-requested` → `app_quit_ready`), then the process exits (on-exit backup runs).
//! * Registry writes are limited to the production identifier, so test builds never register
//!   themselves at sign-in.
//! * macOS: the "tray" is the menu bar icon; the Dock icon and a second launch reopen a window that
//!   was closed to it (`RunEvent::Reopen` in lib.rs), and ⌘Q in the app menu takes the same flushing
//!   exit as the tray's Quit. Quit from the Dock menu, logout and shutdown end the app through AppKit
//!   directly: the exit backup still runs, the webview flush does not (like a session end on Windows).

use crate::store::Store;
use crate::util::{now_ms, AppResult};
use serde_json::json;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime, Window, Wry};
use tokio::sync::oneshot;

pub const HIDDEN_ARG: &str = "--hidden";
const KV_AUTOSTART: &str = "app.autostart";
const KV_TRAY: &str = "app.tray";
const KV_TRAY_NOTICE: &str = "app.trayNoticeShown";
const PAUSE_MS: i64 = 60 * 60 * 1000;
const QUIT_FLUSH_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Default)]
pub struct ShellState {
    launched_hidden: AtomicBool,
    /// Still in background mode: page-load / `win_show` must not reveal the window.
    holding_hidden: AtomicBool,
    quitting: AtomicBool,
    paused_until: AtomicI64,
    quit_ack: parking_lot::Mutex<Option<oneshot::Sender<()>>>,
}

/// Tray handles (Wry-typed, so kept apart from the generic state).
#[derive(Default)]
pub struct TrayHandles {
    tray: parking_lot::Mutex<Option<TrayIcon<Wry>>>,
    pause: parking_lot::Mutex<Option<MenuItem<Wry>>>,
}

pub fn launched_hidden_from_args() -> bool {
    std::env::args().skip(1).any(|a| a == HIDDEN_ARG)
}

fn state<R: Runtime>(app: &AppHandle<R>) -> Option<Arc<ShellState>> {
    app.try_state::<Arc<ShellState>>().map(|s| s.inner().clone())
}

/// True while a `--hidden` launch hasn't been opened by the user yet.
pub fn holding_hidden<R: Runtime>(app: &AppHandle<R>) -> bool {
    state(app).map(|s| s.holding_hidden.load(Ordering::SeqCst)).unwrap_or(false)
}

pub fn is_quitting<R: Runtime>(app: &AppHandle<R>) -> bool {
    state(app).map(|s| s.quitting.load(Ordering::SeqCst)).unwrap_or(false)
}

pub fn notifications_paused<R: Runtime>(app: &AppHandle<R>) -> bool {
    state(app).map(|s| s.paused_until.load(Ordering::SeqCst) > now_ms()).unwrap_or(false)
}

fn kv_bool<R: Runtime>(app: &AppHandle<R>, key: &str) -> Option<bool> {
    app.try_state::<Arc<Store>>()?.kv_get(key).ok().flatten().and_then(|v| v.as_bool())
}

pub fn tray_enabled<R: Runtime>(app: &AppHandle<R>) -> bool {
    kv_bool(app, KV_TRAY).unwrap_or(true)
}

/// The main window as a plain `Window`: `get_webview_window("main")` returns None while the window
/// hosts a second (child) webview, e.g. the Discord panel.
fn main_window<R: Runtime>(app: &AppHandle<R>) -> Option<Window<R>> {
    app.get_window("main")
}

/// Tell WebView2 whether the page is on screen. A hidden *window* alone doesn't: the document
/// stayed `visible` and requestAnimationFrame kept running at ~240 Hz (≈17 % of a core) while
/// the app sat in the tray. With IsVisible=false Chromium reports `document.hidden`, stops rAF
/// and throttles timers.
pub fn set_webview_visible<R: Runtime>(w: &Window<R>, on: bool) {
    #[cfg(windows)]
    {
        if let Some(wv) = w.app_handle().get_webview("main") {
            let _ = wv.with_webview(move |pw| unsafe {
                let _ = pw.controller().SetIsVisible(on);
                set_memory_target(&pw, !on);
            });
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (w, on);
    }
}

/// Ask WebView2 to trim a webview's memory (caches, GPU tiles, heap) while it isn't on screen, or to go
/// back to normal. Scripts keep running at the low level, so background work is unaffected.
#[cfg(windows)]
pub unsafe fn set_memory_target(pw: &tauri::webview::PlatformWebview, low: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows_core::Interface;
    if let Ok(c) = pw.controller().CoreWebView2().and_then(|c| c.cast::<ICoreWebView2_19>()) {
        let level = if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
        let _ = c.SetMemoryUsageTargetLevel(level);
    }
}

/// Hide the main window to the background (tray) and suspend page rendering.
pub fn hide_main<R: Runtime>(w: &Window<R>) {
    let _ = w.hide();
    set_webview_visible(w, false);
}

/// Leave background mode and bring the main window up (tray, second launch).
pub fn reveal<R: Runtime>(app: &AppHandle<R>) {
    let was_hidden = state(app).map(|s| s.holding_hidden.swap(false, Ordering::SeqCst)).unwrap_or(false);
    if let Some(w) = main_window(app) {
        set_webview_visible(&w, true);
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        if was_hidden {
            let _ = w.emit_to("main", "app://revealed", ());
        }
    }
}

fn toggle<R: Runtime>(app: &AppHandle<R>) {
    let Some(w) = main_window(app) else { return };
    let shown = w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false);
    if shown && w.is_focused().unwrap_or(false) {
        hide_main(&w);
    } else {
        reveal(app);
    }
}

fn set_pause_label(app: &AppHandle<Wry>, paused: bool) {
    if let Some(h) = app.try_state::<TrayHandles>() {
        if let Some(item) = h.pause.lock().as_ref() {
            let _ = item.set_text(if paused { "Resume notifications" } else { "Pause notifications for 1 h" });
        }
    }
}

fn toggle_pause(app: &AppHandle<Wry>) {
    let Some(st) = state(app) else { return };
    if st.paused_until.load(Ordering::SeqCst) > now_ms() {
        st.paused_until.store(0, Ordering::SeqCst);
        set_pause_label(app, false);
        let _ = app.emit_to("main", "tray://action", "resumeNotifications");
        return;
    }
    let until = now_ms() + PAUSE_MS;
    st.paused_until.store(until, Ordering::SeqCst);
    set_pause_label(app, true);
    let _ = app.emit_to("main", "tray://action", "pauseNotifications");
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(PAUSE_MS as u64)).await;
        if let Some(st) = state(&app) {
            if st.paused_until.load(Ordering::SeqCst) == until {
                st.paused_until.store(0, Ordering::SeqCst);
                set_pause_label(&app, false);
                let _ = app.emit_to("main", "tray://action", "resumeNotifications");
            }
        }
    });
}

/// The real exit: let the webview flush Y-state + outbox (bounded), then exit (exit backup runs).
pub fn quit<R: Runtime>(app: &AppHandle<R>) {
    let Some(st) = state(app) else {
        app.exit(0);
        return;
    };
    if st.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    let (tx, rx) = oneshot::channel();
    *st.quit_ack.lock() = Some(tx);
    let _ = app.emit_to("main", "app://quit-requested", ());
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let acked = tokio::time::timeout(QUIT_FLUSH_TIMEOUT, rx).await.is_ok();
        tracing::info!("quit: webview flush {}", if acked { "done" } else { "timed out" });
        app.exit(0);
    });
}

/// Main-window close request: hide to the tray (unless quitting or tray mode is off).
/// Returns true when the close was turned into a hide.
pub fn on_close_requested<R: Runtime>(window: &tauri::Window<R>) -> bool {
    let app = window.app_handle();
    if window.label() != "main" || is_quitting(app) || !tray_enabled(app) {
        return false;
    }
    match main_window(app) {
        Some(w) => hide_main(&w),
        None => {
            let _ = window.hide();
        }
    }
    if kv_bool(app, KV_TRAY_NOTICE) != Some(true) {
        if let Some(store) = app.try_state::<Arc<Store>>() {
            let _ = store.kv_set(KV_TRAY_NOTICE, &json!(true));
        }
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let (title, body) = if cfg!(target_os = "macos") {
                ("Monolith is still in the menu bar", "Sync, notifications and AI tools keep working. Quit from the menu bar icon or with ⌘Q.")
            } else {
                ("Monolith is still running in the tray", "Sync, notifications and AI tools keep working. Quit from the tray icon.")
            };
            let n = json!({
                "id": "tray-notice", "title": title,
                "body": body,
                "accent": "default", "durationMs": 8000,
            });
            let _ = crate::notify::notify_show(app, n, Some(crate::notify::ShowOpts { respect_focus: false })).await;
        });
    }
    true
}

fn production<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.config().identifier == crate::aitools::PRODUCTION_IDENTIFIER || std::env::var_os("MONOLITH_ALLOW_AUTOSTART").is_some()
}

/// Apply the autostart preference to the OS (production identifier only).
fn apply_autostart<R: Runtime>(app: &AppHandle<R>, on: bool) -> AppResult<()> {
    if !production(app) {
        tracing::info!("autostart {on}: not registered for non-production identifier {}", app.config().identifier);
        return Ok(());
    }
    use tauri_plugin_autostart::ManagerExt;
    let al = app.autolaunch();
    let r = if on { al.enable() } else { al.disable() };
    r.map_err(|e| e.to_string())
}

/// Called from setup.
pub fn setup(app: &AppHandle<Wry>) -> tauri::Result<()> {
    let st = Arc::new(ShellState::default());
    let hidden = launched_hidden_from_args();
    st.launched_hidden.store(hidden, Ordering::SeqCst);
    st.holding_hidden.store(hidden, Ordering::SeqCst);
    app.manage(st);
    app.manage(TrayHandles::default());
    if hidden {
        if let Some(w) = main_window(app) {
            set_webview_visible(&w, false);
        }
    }

    // Re-register at each launch when enabled, so the Run key follows the exe after updates.
    if kv_bool(app, KV_AUTOSTART) == Some(true) {
        if let Err(e) = apply_autostart(app, true) {
            tracing::warn!("autostart refresh failed: {e}");
        }
    }

    let open = MenuItem::with_id(app, "open", "Open Monolith", true, None::<&str>)?;
    let sync = MenuItem::with_id(app, "sync", "Sync now", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "Pause notifications for 1 h", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Monolith", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &sep1, &sync, &pause, &sep2, &quit_item])?;
    // The menu bar wants a template image (alpha only; macOS tints it for light and dark bars).
    #[cfg(target_os = "macos")]
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-mac.png"))?;
    #[cfg(not(target_os = "macos"))]
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;
    #[cfg(target_os = "macos")]
    let tray = TrayIconBuilder::with_id("main").icon_templated(icon);
    #[cfg(not(target_os = "macos"))]
    let tray = TrayIconBuilder::with_id("main").icon(icon);
    let tray = tray
        .tooltip("Monolith")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, ev| match ev.id().as_ref() {
            "open" => reveal(app),
            "sync" => {
                let _ = app.emit_to("main", "tray://action", "syncNow");
            }
            "pause" => toggle_pause(app),
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, ev| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                toggle(tray.app_handle());
            }
        })
        .build(app)?;
    let h = app.state::<TrayHandles>();
    *h.tray.lock() = Some(tray);
    *h.pause.lock() = Some(pause);
    #[cfg(target_os = "macos")]
    mac_menu(app)?;
    Ok(())
}

/// The macOS menu bar. Monolith's own shortcuts stay in the page (the same keys as on Windows, with
/// ⌘ for Ctrl, and the page sees a key before the menu does); this adds what every Mac app has. The
/// Edit menu is what makes ⌘C / ⌘V / ⌘X / ⌘A work in a webview, and Quit goes through `quit`, so ⌘Q
/// flushes like the tray's Quit instead of ending the process at once.
#[cfg(target_os = "macos")]
fn mac_menu(app: &AppHandle<Wry>) -> tauri::Result<()> {
    use tauri::menu::{AboutMetadata, MenuBuilder, SubmenuBuilder};
    let quit_item = MenuItem::with_id(app, "app-quit", "Quit Monolith", true, Some("CmdOrCtrl+Q"))?;
    let app_menu = SubmenuBuilder::new(app, "Monolith")
        .about(Some(AboutMetadata::default()))
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit_item)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().fullscreen().separator().close_window().build()?;
    let menu = MenuBuilder::new(app).items(&[&app_menu, &edit, &window]).build()?;
    app.set_menu(menu)?;
    app.on_menu_event(|app, ev| {
        if ev.id().as_ref() == "app-quit" {
            quit(app);
        }
    });
    Ok(())
}

// ── Commands ───────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn app_launched_hidden<R: Runtime>(app: AppHandle<R>) -> AppResult<bool> {
    Ok(state(&app).map(|s| s.launched_hidden.load(Ordering::SeqCst) && s.holding_hidden.load(Ordering::SeqCst)).unwrap_or(false))
}

/// Saved preference (the OS registration mirrors it for the production app).
#[tauri::command]
pub async fn app_autostart_get<R: Runtime>(app: AppHandle<R>) -> AppResult<bool> {
    Ok(kv_bool(&app, KV_AUTOSTART).unwrap_or(false))
}

#[tauri::command]
pub async fn app_autostart_set<R: Runtime>(app: AppHandle<R>, on: bool) -> AppResult<bool> {
    let store = app.state::<Arc<Store>>().inner().clone();
    store.kv_set(KV_AUTOSTART, &json!(on))?;
    let a = app.clone();
    tauri::async_runtime::spawn_blocking(move || apply_autostart(&a, on)).await.map_err(|e| e.to_string())??;
    Ok(on)
}

#[tauri::command]
pub async fn app_tray_get<R: Runtime>(app: AppHandle<R>) -> AppResult<bool> {
    Ok(tray_enabled(&app))
}

#[tauri::command]
pub async fn app_tray_set<R: Runtime>(app: AppHandle<R>, on: bool) -> AppResult<bool> {
    app.state::<Arc<Store>>().kv_set(KV_TRAY, &json!(on))?;
    Ok(on)
}

/// Tray tooltip, e.g. "Monolith · Synced" (fed by the sync engine's status).
#[tauri::command]
pub async fn app_tray_tooltip(app: AppHandle<Wry>, text: String) -> AppResult<()> {
    if let Some(h) = app.try_state::<TrayHandles>() {
        if let Some(t) = h.tray.lock().as_ref() {
            let _ = t.set_tooltip(Some(text.chars().take(120).collect::<String>()));
        }
    }
    Ok(())
}

/// The webview finished its pre-quit flush.
#[tauri::command]
pub async fn app_quit_ready<R: Runtime>(app: AppHandle<R>) -> AppResult<()> {
    if let Some(st) = state(&app) {
        if let Some(tx) = st.quit_ack.lock().take() {
            let _ = tx.send(());
        }
    }
    Ok(())
}

/// In-app "Quit" (same path as the tray).
#[tauri::command]
pub async fn app_quit<R: Runtime>(app: AppHandle<R>) -> AppResult<()> {
    quit(&app);
    Ok(())
}

