//! iOS: what answers in place of the desktop-only modules.
//!
//! A phone has no tray, no launch at sign-in and no always-on-top popup windows, so `shell.rs` and
//! `notify.rs` are not compiled there (nor is `discord/`, see `discord_none.rs`). The page still calls the
//! same commands on every platform; these stand-ins answer them the way the page already handles
//! ("not hidden", "popup not shown", "not available"), so no caller needs a platform check to stay
//! safe. What the phone interface shows instead is decided in `desktop/src/lib/platform.ts`.

/// Stand-in for `shell.rs`: there is no background mode to hold, and iOS ends apps itself.
pub mod shell {
    use crate::util::AppResult;
    use tauri::{AppHandle, Runtime};

    pub fn holding_hidden<R: Runtime>(_app: &AppHandle<R>) -> bool {
        false
    }

    pub fn notifications_paused<R: Runtime>(_app: &AppHandle<R>) -> bool {
        false
    }

    /// Nothing to turn a close into: the app has one window and iOS owns its lifetime.
    pub fn on_close_requested<R: Runtime>(_window: &tauri::Window<R>) -> bool {
        false
    }

    #[tauri::command]
    pub async fn app_launched_hidden() -> AppResult<bool> {
        Ok(false)
    }

    #[tauri::command]
    pub async fn app_autostart_get() -> AppResult<bool> {
        Ok(false)
    }

    #[tauri::command]
    pub async fn app_autostart_set(on: bool) -> AppResult<bool> {
        let _ = on;
        Ok(false)
    }

    #[tauri::command]
    pub async fn app_tray_get() -> AppResult<bool> {
        Ok(false)
    }

    #[tauri::command]
    pub async fn app_tray_set(on: bool) -> AppResult<bool> {
        let _ = on;
        Ok(false)
    }

    #[tauri::command]
    pub async fn app_tray_tooltip(text: String) -> AppResult<()> {
        let _ = text;
        Ok(())
    }

    #[tauri::command]
    pub async fn app_quit_ready() -> AppResult<()> {
        Ok(())
    }

    /// iOS apps are not quit from inside; the page never offers it there.
    #[tauri::command]
    pub async fn app_quit() -> AppResult<()> {
        Ok(())
    }
}

/// Stand-in for `notify.rs`: no popup windows. `shown: false` makes the page fall back to its
/// in-app notice, which is what a phone shows while the app is open.
pub mod notify {
    use crate::util::AppResult;
    use serde::Serialize;
    use serde_json::Value;

    #[derive(Default)]
    pub struct NotifyState;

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

    #[tauri::command]
    pub async fn notify_show(n: Value) -> AppResult<ShowResult> {
        let _ = n;
        Ok(ShowResult { shown: false, reason: Some("disabled") })
    }

    #[tauri::command]
    pub async fn notify_focus_state() -> AppResult<FocusState> {
        Ok(FocusState { focus_assist: "off", fullscreen: false, presentation: false, app_focused: true })
    }

    #[tauri::command]
    pub async fn notify_dismiss_all() -> AppResult<()> {
        Ok(())
    }

    #[tauri::command]
    pub async fn notify_card_ready(slot: usize) -> AppResult<Option<Value>> {
        let _ = slot;
        Ok(None)
    }

    #[tauri::command]
    pub async fn notify_card_layout(slot: usize) -> AppResult<()> {
        let _ = slot;
        Ok(())
    }

    #[tauri::command]
    pub async fn notify_card_dismiss(slot: usize) -> AppResult<()> {
        let _ = slot;
        Ok(())
    }

    #[tauri::command]
    pub async fn notify_clicked(id: String) -> AppResult<()> {
        let _ = id;
        Ok(())
    }
}
