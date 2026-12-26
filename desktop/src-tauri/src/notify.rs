//! Custom desktop popups ("frosted glass"). A pool of up to 4 small windows (`notify-0..3`), one per
//! card, each with real acrylic blur of the desktop behind it, rounded corners and no activation.
//! Rust owns the stack: the card pages (`desktop/src/notify/`) report their height, and Rust pins
//! the stack to the bottom-right of the work area of the main window's monitor and animates moves.
//!
//! Windows: acrylic through the accent policy, DWM corners, WS_EX_NOACTIVATE. macOS: a transparent
//! window over an always-active HUD material (NSVisualEffectView) with the same 8 px corners, never
//! key, on every Space; Focus and fullscreen come from `mac::attention`.

use crate::store::Store;
use crate::util::AppResult;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const LABEL: &str = "notify";
/// Must match `additionalBrowserArgs` of the main window in tauri.conf.json (WebView2 shares one
/// environment, and mismatched args make window creation fail).
pub const BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";


#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FocusState {
    pub focus_assist: &'static str,
    pub fullscreen: bool,
    pub presentation: bool,
    pub app_focused: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShowResult {
    pub shown: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowOpts {
    #[serde(default)]
    pub respect_focus: bool,
}

/// OS-level attention state (independent of our own window).
#[derive(Debug, Clone, Copy, Default)]
pub struct SysFocus {
    pub focus_assist: &'static str,
    pub fullscreen: bool,
    pub presentation: bool,
    /// Windows "quiet time" (QUNS_QUIET_TIME) or notifications globally off.
    pub quiet: bool,
}

#[cfg(windows)]
mod win {
    use super::SysFocus;
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
    use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    use windows_sys::Win32::UI::Shell::SHQueryUserNotificationState;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, HWND_TOPMOST, SWP_NOACTIVATE,
        SWP_SHOWWINDOW, SWP_ASYNCWINDOWPOS, SWP_HIDEWINDOW, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };

    #[link(name = "ntdll")]
    extern "system" {
        fn NtQueryWnfStateData(
            state_name: *const u64,
            type_id: *const c_void,
            explicit_scope: *const c_void,
            change_stamp: *mut u32,
            buffer: *mut c_void,
            buffer_size: *mut u32,
        ) -> i32;
    }

    const WNF_SHEL_QUIETHOURS_ACTIVE_PROFILE_CHANGED: u64 = 0x0D83_063E_A3BF_1C75;
    // QUERY_USER_NOTIFICATION_STATE
    const QUNS_BUSY: i32 = 2;
    const QUNS_RUNNING_D3D_FULL_SCREEN: i32 = 3;
    const QUNS_PRESENTATION_MODE: i32 = 4;
    const QUNS_QUIET_TIME: i32 = 6;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// Focus Assist profile: 0 off, 1 priority only, 2 alarms only.
    fn wnf_quiet_hours() -> Option<u32> {
        let mut stamp = 0u32;
        let mut buf = 0u32;
        let mut size = std::mem::size_of::<u32>() as u32;
        let status = unsafe {
            NtQueryWnfStateData(
                &WNF_SHEL_QUIETHOURS_ACTIVE_PROFILE_CHANGED,
                std::ptr::null(),
                std::ptr::null(),
                &mut stamp,
                &mut buf as *mut u32 as *mut c_void,
                &mut size,
            )
        };
        (status >= 0 && size >= 4).then_some(buf)
    }

    /// Windows 11 "Do not disturb" / notifications off: NOC_GLOBAL_SETTING_TOASTS_ENABLED = 0.
    fn toasts_disabled() -> bool {
        let key = wide(r"Software\Microsoft\Windows\CurrentVersion\Notifications\Settings");
        let val = wide("NOC_GLOBAL_SETTING_TOASTS_ENABLED");
        let mut data = 1u32;
        let mut size = 4u32;
        let rc = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                val.as_ptr(),
                RRF_RT_REG_DWORD,
                std::ptr::null_mut(),
                &mut data as *mut u32 as *mut c_void,
                &mut size,
            )
        };
        rc == 0 && data == 0
    }

    pub fn sys_focus() -> SysFocus {
        let mut f = SysFocus {
            focus_assist: match wnf_quiet_hours() {
                Some(0) => "off",
                Some(1) => "priority",
                Some(2) => "alarms",
                _ => "unknown",
            },
            ..Default::default()
        };
        if toasts_disabled() && matches!(f.focus_assist, "off" | "unknown") {
            f.focus_assist = "priority";
        }
        let mut state = 0i32;
        if unsafe { SHQueryUserNotificationState(&mut state) } >= 0 {
            match state {
                QUNS_BUSY | QUNS_RUNNING_D3D_FULL_SCREEN => f.fullscreen = true,
                QUNS_PRESENTATION_MODE => f.presentation = true,
                QUNS_QUIET_TIME => f.quiet = true,
                _ => {}
            }
        }
        f
    }

    pub fn make_non_activating(hwnd: HWND) {
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let want = (ex & !(WS_EX_APPWINDOW as isize)) | (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW) as isize;
            if want != ex {
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, want);
            }
        }
    }

    /// Work area (physical px) of `anchor`'s monitor and its DPI scale.
    pub fn work_area(anchor: HWND) -> Option<(super::Rect, f64)> {
        unsafe {
            let mon = MonitorFromWindow(anchor, MONITOR_DEFAULTTONEAREST);
            let mut mi: MONITORINFO = std::mem::zeroed();
            mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            if GetMonitorInfoW(mon, &mut mi) == 0 {
                return None;
            }
            let (mut dx, mut dy) = (96u32, 96u32);
            if GetDpiForMonitor(mon, MDT_EFFECTIVE_DPI, &mut dx, &mut dy) < 0 {
                dx = 96;
            }
            let r = mi.rcWork;
            Some((super::Rect { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top }, dx as f64 / 96.0))
        }
    }

    /// Move/size without activating, asynchronously (posted to the window's thread; the caller
    /// never waits). Z-order is only touched when showing.
    pub fn set_rect(hwnd: HWND, x: i32, y: i32, w: i32, h: i32, show: bool) {
        let flags = SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS | if show { SWP_SHOWWINDOW } else { SWP_NOZORDER };
        unsafe {
            SetWindowPos(hwnd, HWND_TOPMOST, x, y, w, h, flags);
        }
    }

    #[repr(C)]
    struct AccentPolicy {
        state: u32,
        flags: u32,
        gradient: u32, // AABBGGRR
        animation: u32,
    }
    #[repr(C)]
    struct CompositionData {
        attrib: u32,
        data: *mut c_void,
        size: usize,
    }
    type SetWca = unsafe extern "system" fn(HWND, *mut CompositionData) -> i32;

    /// Undocumented and absent from user32.lib: resolve it at runtime.
    fn set_wca() -> Option<SetWca> {
        use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress, LoadLibraryW};
        unsafe {
            let name = wide("user32.dll");
            let mut m = GetModuleHandleW(name.as_ptr());
            if m.is_null() {
                m = LoadLibraryW(name.as_ptr());
            }
            if m.is_null() {
                return None;
            }
            let f = GetProcAddress(m, c"SetWindowCompositionAttribute".as_ptr() as *const u8)?;
            Some(std::mem::transmute::<unsafe extern "system" fn() -> isize, SetWca>(f))
        }
    }

    /// Real blur of the desktop behind the window. Uses the accent-policy acrylic, not the
    /// Windows 11 system backdrop: system backdrops render as a flat colour while the window is
    /// inactive, and popups are never activated. Acrylic, then plain blur as the fallback.
    pub fn frosted(hwnd: HWND) -> &'static str {
        const WCA_ACCENT_POLICY: u32 = 19;
        // Dark tint (AABBGGRR, alpha ~220/255): white text must read over light wallpapers and apps.
        let tint: u32 = 0xDC1A1616;
        let Some(set) = set_wca() else { return "none" };
        for (state, name) in [(4u32, "acrylic"), (3u32, "blur")] {
            let mut policy = AccentPolicy { state, flags: 0, gradient: tint, animation: 0 };
            let mut data = CompositionData {
                attrib: WCA_ACCENT_POLICY,
                data: &mut policy as *mut _ as *mut c_void,
                size: std::mem::size_of::<AccentPolicy>(),
            };
            if unsafe { set(hwnd, &mut data) } != 0 {
                return name;
            }
        }
        "none"
    }

    /// Windows 11 rounded corners for the undecorated card window.
    pub fn round_corners(hwnd: HWND) {
        use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND};
        let pref = DWMWCP_ROUND;
        unsafe {
            DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE as u32, &pref as *const _ as *const c_void, std::mem::size_of_val(&pref) as u32);
        }
    }

    pub fn hide(hwnd: HWND) {
        unsafe {
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_HIDEWINDOW | SWP_ASYNCWINDOWPOS | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
            );
        }
    }
}

pub fn sys_focus() -> SysFocus {
    #[cfg(windows)]
    {
        win::sys_focus()
    }
    #[cfg(target_os = "macos")]
    {
        let a = crate::mac::attention();
        SysFocus {
            focus_assist: match a.focus {
                Some(true) => "priority",
                Some(false) => "off",
                None => "unknown",
            },
            fullscreen: a.fullscreen,
            presentation: a.presenting,
            quiet: false,
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        SysFocus { focus_assist: "unknown", ..Default::default() }
    }
}

/// Decide whether a popup may show. Priority-only Focus Assist counts as suppress.
/// Monolith being the focused window never suppresses: popups show whether or not you're in the app.
/// (A fullscreen foreground window that is Monolith itself doesn't count as "busy" either.)
pub fn suppression(f: &SysFocus, app_focused: bool, respect_focus: bool) -> Option<&'static str> {
    if !respect_focus {
        return None;
    }
    if matches!(f.focus_assist, "priority" | "alarms") || f.quiet {
        return Some("focusAssist");
    }
    if f.fullscreen && !app_focused {
        return Some("fullscreen");
    }
    if f.presentation {
        return Some("presentation");
    }
    None
}

fn main_focused<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.get_window("main")
        .map(|w| w.is_focused().unwrap_or(false) && w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
        .unwrap_or(false)
}

// ── Popup pool: one small acrylic window per card ─────────────────────────

pub const POOL: usize = 4;
/// macOS: the card page's stand-in for `:hover` (notify.css has both forms).
#[cfg(target_os = "macos")]
const HOVER_ON: &str = "document.documentElement.classList.add('mn-hover')";
#[cfg(target_os = "macos")]
const HOVER_OFF: &str = "document.documentElement.classList.remove('mn-hover')";
const CARD_W: f64 = 360.0;
const MARGIN: f64 = 16.0;
const GAP: f64 = 10.0;

fn label(slot: usize) -> String {
    format!("{LABEL}-{slot}")
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Rect {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

#[derive(Default)]
struct Slot {
    notice: Option<Value>,
    id: Option<String>,
    height: f64,
    laid_out: bool,
    leaving: bool,
    seq: u64,
    pos: Option<Rect>,
    /// When this slot last gave its card up (extra windows close after a minute idle).
    freed_at: Option<std::time::Instant>,
}

#[derive(Default)]
pub struct NotifyState {
    pool: parking_lot::Mutex<Vec<Slot>>,
    seq: AtomicU64,
}

impl NotifyState {
    fn slots(&self) -> parking_lot::MutexGuard<'_, Vec<Slot>> {
        let mut g = self.pool.lock();
        if g.is_empty() {
            g.resize_with(POOL, Slot::default);
        }
        g
    }
}

/// Work area (physical px) of the main window's monitor and its scale factor.
fn work_area<R: Runtime>(app: &AppHandle<R>) -> Option<(Rect, f64)> {
    #[cfg(windows)]
    {
        let anchor = app.get_window("main").and_then(|m| m.hwnd().ok()).map(|h| h.0 as windows_sys::Win32::Foundation::HWND)?;
        win::work_area(anchor)
    }
    #[cfg(not(windows))]
    {
        // A window that is closed to the menu bar may not report a screen: fall back to the primary one.
        let main = app.get_window("main")?;
        let m = main.current_monitor().ok().flatten().or_else(|| main.primary_monitor().ok().flatten())?;
        let a = m.work_area();
        Some((Rect { x: a.position.x, y: a.position.y, w: a.size.width as i32, h: a.size.height as i32 }, m.scale_factor()))
    }
}

/// `scale` is the scale factor of the monitor `r` was computed for (`r` is in its physical pixels).
fn apply<R: Runtime>(w: &WebviewWindow<R>, r: Rect, show: bool, scale: f64) {
    #[cfg(windows)]
    {
        let _ = scale;
        if let Ok(h) = w.hwnd() {
            win::set_rect(h.0 as _, r.x, r.y, r.w, r.h, show);
        }
    }
    // macOS: in points. A physical size or position would be converted with the scale of the screen the
    // card is on right now, which is the wrong one when it moves between a Retina and a non-Retina display.
    #[cfg(target_os = "macos")]
    {
        let s = if scale > 0.0 { scale } else { 1.0 };
        let _ = w.set_size(tauri::LogicalSize::new((r.w as f64 / s).max(1.0), (r.h as f64 / s).max(1.0)));
        let _ = w.set_position(tauri::LogicalPosition::new(r.x as f64 / s, r.y as f64 / s));
        let _ = w.with_webview(move |pw| unsafe {
            if show {
                crate::mac::show_popup(pw.ns_window());
            }
            crate::mac::popup_resized(pw.ns_window());
        });
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = scale;
        let _ = w.set_size(tauri::PhysicalSize::new(r.w.max(1) as u32, r.h.max(1) as u32));
        let _ = w.set_position(tauri::PhysicalPosition::new(r.x, r.y));
        if show {
            let _ = w.show();
        }
    }
}

fn hide_window<R: Runtime>(w: &WebviewWindow<R>) {
    #[cfg(windows)]
    {
        if let Ok(h) = w.hwnd() {
            win::hide(h.0 as _);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = w.hide();
        // A hidden window gets no "pointer left" message: the next card must not start out hovered.
        #[cfg(target_os = "macos")]
        let _ = w.eval(HOVER_OFF);
    }
}

/// Build popup window `slot` (hidden). Acrylic (tinted) → Mica → Blur, rounded, non-activating.
pub fn create<R: Runtime>(app: &AppHandle<R>, slot: usize) -> tauri::Result<WebviewWindow<R>> {
    let lbl = label(slot);
    if let Some(w) = app.get_webview_window(&lbl) {
        return Ok(w);
    }
    #[allow(unused_mut)]
    let mut b = WebviewWindowBuilder::new(app, &lbl, WebviewUrl::App(format!("index.html?notify&slot={slot}").into()))
        .title("Monolith notification")
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .resizable(false)
        .shadow(true)
        .visible(false)
        .inner_size(CARD_W, 96.0)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .transparent(true);
    #[cfg(windows)]
    {
        b = b.additional_browser_args(BROWSER_ARGS);
    }
    #[cfg(target_os = "macos")]
    {
        use tauri::window::{Effect, EffectState, EffectsBuilder};
        // The counterpart of the acrylic accent policy below: real blur of whatever is behind the
        // card, active even though the card never becomes the key window, clipped to its 8 px corners.
        b = b
            .focusable(false)
            .accept_first_mouse(true)
            .visible_on_all_workspaces(true)
            .theme(Some(tauri::Theme::Dark))
            .effects(EffectsBuilder::new().effect(Effect::HudWindow).state(EffectState::Active).radius(8.0).build());
    }
    let w = b.build()?;
    #[cfg(target_os = "macos")]
    {
        // The card page cannot see hover itself there (see mac::style_popup): mirror it as a class.
        let page = w.clone();
        let _ = w.with_webview(move |pw| unsafe {
            let on_hover = Box::new(move |inside: bool| {
                let _ = page.eval(if inside { HOVER_ON } else { HOVER_OFF });
            });
            crate::mac::style_popup(pw.ns_window(), pw.inner(), on_hover);
        });
    }
    #[cfg(windows)]
    if let Ok(h) = w.hwnd() {
        let effect = win::frosted(h.0 as _);
        tracing::info!("notify window {slot}: {effect}");
        win::round_corners(h.0 as _);
        win::make_non_activating(h.0 as _);
    }
    Ok(w)
}

/// Keep ONE popup window warm (created a few seconds after launch, off the critical path) so a single
/// notification still appears instantly. Each popup is a full WebView2 page (~25 MB of RAM plus its
/// surface), so further windows are created only when cards stack up, and close again after a minute
/// idle. `MONOLITH_NO_POPUPS=1` disables popup windows entirely (diagnostics).
pub fn precreate_pool<R: Runtime>(app: &AppHandle<R>) {
    if std::env::var_os("MONOLITH_NO_POPUPS").is_some() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(6)).await;
        if app.get_webview_window(&label(0)).is_none() {
            let t0 = std::time::Instant::now();
            if let Err(e) = create(&app, 0) {
                tracing::error!("notify window 0: {e}");
            }
            tracing::info!("notify window 0 created in {} ms", t0.elapsed().as_millis());
        }
        // Close extra windows that have been idle for a minute.
        loop {
            tokio::time::sleep(Duration::from_secs(20)).await;
            let idle: Vec<usize> = {
                let st = app.state::<Arc<NotifyState>>();
                let slots = st.slots();
                (1..slots.len())
                    .filter(|&i| slots[i].notice.is_none() && !slots[i].leaving && slots[i].freed_at.is_some_and(|t| t.elapsed() >= Duration::from_secs(60)))
                    .collect()
            };
            for i in idle {
                if let Some(w) = app.get_webview_window(&label(i)) {
                    let _ = w.destroy();
                    tracing::info!("notify window {i} closed (idle)");
                }
                let st = app.state::<Arc<NotifyState>>();
                let mut slots = st.slots();
                if let Some(sl) = slots.get_mut(i) {
                    if sl.notice.is_none() {
                        sl.freed_at = None;
                    }
                }
            }
        }
    });
}

fn ensure_window<R: Runtime>(app: &AppHandle<R>, slot: usize) -> Option<WebviewWindow<R>> {
    app.get_webview_window(&label(slot)).or_else(|| create(app, slot).map_err(|e| tracing::error!("notify window {slot}: {e}")).ok())
}

/// What to do to one popup window, computed under the lock and applied after it is released.
enum Op {
    Place { slot: usize, rect: Rect, show: bool },
    Hide { slot: usize },
}

/// Recompute the stack (newest at the bottom) and place each window once at its final slot.
/// Never holds the pool lock across a window call, and every Win32 move is asynchronous
/// (SWP_ASYNCWINDOWPOS), so neither this thread nor the UI thread can block on the other.
/// Slide-in / slide-out / swipe are CSS transforms inside each card's webview.
fn relayout<R: Runtime>(app: &AppHandle<R>) {
    let Some((area, s)) = work_area(app) else { return };
    let st = app.state::<Arc<NotifyState>>().inner().clone();
    let mut ops = Vec::new();
    {
        let mut slots = st.slots();
        for (i, sl) in slots.iter_mut().enumerate() {
            if sl.leaving {
                ops.push(Op::Hide { slot: i });
                *sl = Slot { freed_at: Some(std::time::Instant::now()), ..Slot::default() };
            }
        }
        let mut order: Vec<usize> = (0..slots.len()).filter(|&i| slots[i].laid_out && slots[i].notice.is_some()).collect();
        order.sort_by(|a, b| slots[*b].seq.cmp(&slots[*a].seq));
        let w = (CARD_W * s).round() as i32;
        let right = area.x + area.w - (MARGIN * s).round() as i32;
        let mut bottom = area.y + area.h - (MARGIN * s).round() as i32;
        for i in order {
            let sl = &mut slots[i];
            let h = (sl.height * s).round() as i32;
            let rect = Rect { x: right - w, y: bottom - h, w, h };
            bottom -= h + (GAP * s).round() as i32;
            if sl.pos != Some(rect) {
                ops.push(Op::Place { slot: i, rect, show: sl.pos.is_none() });
                sl.pos = Some(rect);
            }
        }
    }
    for op in ops {
        match op {
            Op::Place { slot, rect, show } => {
                if let Some(w) = app.get_webview_window(&label(slot)) {
                    apply(&w, rect, show, s);
                }
            }
            Op::Hide { slot } => {
                if let Some(w) = app.get_webview_window(&label(slot)) {
                    hide_window(&w);
                    let _ = w.emit_to(label(slot).as_str(), "notify://card", Value::Null);
                }
            }
        }
    }
}

fn dismiss_slot<R: Runtime>(app: &AppHandle<R>, slot: usize, id: Option<&str>) -> bool {
    let st = app.state::<Arc<NotifyState>>();
    let mut slots = st.slots();
    let Some(sl) = slots.get_mut(slot) else { return false };
    if sl.notice.is_none() || (id.is_some() && sl.id.as_deref() != id) {
        return false;
    }
    sl.leaving = true;
    true
}

/// Debug builds: `MONOLITH_DEMO_NOTIFY=1` pops sample notices a few seconds after launch.
#[cfg(debug_assertions)]
pub fn demo<R: Runtime>(app: &AppHandle<R>) {
    if std::env::var_os("MONOLITH_DEMO_NOTIFY").is_none() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let samples = [
            json!({"id":"demo-1","title":"John's Claude Code finished","body":"Fix login loop \u{2192} implemented, tests passing \u{b7} 14m","agentLabel":"Claude Code","accent":"ai","actionLabel":"Open page","sound":true}),
            json!({"id":"demo-2","title":"Backup complete","body":"All spaces backed up locally.","accent":"success"}),
        ];
        for n in samples {
            tokio::time::sleep(Duration::from_millis(2500)).await;
            let r = notify_show(app.clone(), n, Some(ShowOpts { respect_focus: false })).await;
            tracing::info!("demo notice: {r:?}");
        }
    });
}

// ── Commands ───────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn notify_show<R: Runtime>(app: AppHandle<R>, n: Value, opts: Option<ShowOpts>) -> AppResult<ShowResult> {
    let store = app.state::<Arc<Store>>();
    if store.kv_get("notify.enabled")?.and_then(|v| v.as_bool()) == Some(false) || crate::shell::notifications_paused(&app) {
        return Ok(ShowResult { shown: false, reason: Some("disabled") });
    }
    let respect = opts.map(|o| o.respect_focus).unwrap_or(true);
    let focused = main_focused(&app);
    let sys = if respect { tauri::async_runtime::spawn_blocking(sys_focus).await.unwrap_or_default() } else { SysFocus::default() };
    if let Some(reason) = suppression(&sys, focused, respect) {
        return Ok(ShowResult { shown: false, reason: Some(reason) });
    }
    let id = n.get("id").and_then(|v| v.as_str()).ok_or("notice.id missing")?.to_string();
    let st = app.state::<Arc<NotifyState>>().inner().clone();
    let (slot, evicted) = {
        let mut slots = st.slots();
        let existing = slots.iter().position(|s| s.id.as_deref() == Some(id.as_str()) && !s.leaving);
        let free = || slots.iter().position(|s| s.notice.is_none() && !s.leaving);
        let (slot, evicted) = match existing.or_else(free) {
            Some(i) => (i, false),
            None => {
                // Pool full: the oldest card yields its window immediately.
                let i = (0..slots.len()).min_by_key(|&i| slots[i].seq).unwrap_or(0);
                (i, true)
            }
        };
        let seq = st.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let sl = &mut slots[slot];
        if existing.is_none() {
            *sl = Slot { seq, ..Slot::default() };
        }
        sl.notice = Some(n.clone());
        sl.id = Some(id);
        (slot, evicted)
    };
    if std::env::var_os("MONOLITH_NO_POPUPS").is_some() {
        return Ok(ShowResult { shown: false, reason: Some("disabled") });
    }
    let w = ensure_window(&app, slot).ok_or("could not create popup window")?;
    if evicted {
        hide_window(&w);
    }
    // If the page isn't listening yet it pulls the notice via notify_card_ready.
    let _ = w.emit_to(label(slot).as_str(), "notify://card", &n);
    Ok(ShowResult { shown: true, reason: None })
}

#[tauri::command]
pub async fn notify_focus_state<R: Runtime>(app: AppHandle<R>) -> AppResult<FocusState> {
    let sys = tauri::async_runtime::spawn_blocking(sys_focus).await.unwrap_or_default();
    Ok(FocusState {
        focus_assist: if sys.focus_assist.is_empty() { "unknown" } else { sys.focus_assist },
        fullscreen: sys.fullscreen,
        presentation: sys.presentation,
        app_focused: main_focused(&app),
    })
}

#[tauri::command]
pub async fn notify_dismiss_all<R: Runtime>(app: AppHandle<R>) -> AppResult<()> {
    {
        let st = app.state::<Arc<NotifyState>>();
        for s in st.slots().iter_mut().filter(|s| s.notice.is_some()) {
            s.leaving = true;
        }
    }
    relayout(&app);
    Ok(())
}

/// Card page mounted: returns its current notice (if one was assigned before it listened).
#[tauri::command]
pub async fn notify_card_ready<R: Runtime>(app: AppHandle<R>, slot: usize) -> AppResult<Option<Value>> {
    let st = app.state::<Arc<NotifyState>>();
    let n = st.slots().get(slot).filter(|s| !s.leaving).and_then(|s| s.notice.clone());
    Ok(n)
}

/// Card page measured itself (logical px): position the stack; first layout slides the card in.
#[tauri::command]
pub async fn notify_card_layout<R: Runtime>(app: AppHandle<R>, slot: usize, id: String, height: f64) -> AppResult<()> {
    {
        let st = app.state::<Arc<NotifyState>>();
        let mut slots = st.slots();
        let Some(sl) = slots.get_mut(slot) else { return Ok(()) };
        if sl.id.as_deref() != Some(id.as_str()) || sl.leaving {
            return Ok(());
        }
        if sl.laid_out && (sl.height - height).abs() < 0.5 {
            return Ok(());
        }
        sl.height = height.clamp(40.0, 400.0);
        sl.laid_out = true;
    }
    relayout(&app);
    Ok(())
}

/// Timer expiry, ×, or swipe past the threshold.
#[tauri::command]
pub async fn notify_card_dismiss<R: Runtime>(app: AppHandle<R>, slot: usize, id: String) -> AppResult<()> {
    if dismiss_slot(&app, slot, Some(&id)) {
        relayout(&app);
    }
    Ok(())
}

/// A card (or its action button) was clicked: dismiss it, focus the main window, tell it where to go.
#[tauri::command]
pub async fn notify_clicked<R: Runtime>(app: AppHandle<R>, id: String, action: bool, target: Option<Value>) -> AppResult<()> {
    let slot = app.state::<Arc<NotifyState>>().slots().iter().position(|s| s.id.as_deref() == Some(id.as_str()));
    if let Some(slot) = slot {
        if dismiss_slot(&app, slot, Some(&id)) {
            relayout(&app);
        }
    }
    if let Some(m) = app.get_window("main") {
        let _ = m.unminimize();
        let _ = m.show();
        let _ = m.set_focus();
    }
    app.emit_to("main", "notify://click", json!({ "id": id, "action": action, "target": target.unwrap_or(Value::Null) }))
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suppression_rules() {
        let off = SysFocus { focus_assist: "off", ..Default::default() };
        assert_eq!(suppression(&off, false, true), None);
        assert_eq!(suppression(&off, true, true), None, "in-app still pops up");
        assert_eq!(suppression(&off, true, false), None);
        let pri = SysFocus { focus_assist: "priority", ..Default::default() };
        assert_eq!(suppression(&pri, false, true), Some("focusAssist"));
        let fs = SysFocus { focus_assist: "off", fullscreen: true, ..Default::default() };
        assert_eq!(suppression(&fs, false, true), Some("fullscreen"));
        assert_eq!(suppression(&fs, true, true), None, "Monolith itself fullscreen");
        let pr = SysFocus { focus_assist: "unknown", presentation: true, ..Default::default() };
        assert_eq!(suppression(&pr, false, true), Some("presentation"));
        let _ = sys_focus();
    }

}
