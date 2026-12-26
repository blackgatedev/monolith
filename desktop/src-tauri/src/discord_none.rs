//! macOS and iOS: what answers in place of `discord/`, which is only part of the Windows app.
//!
//! The interface leaves Discord out on these platforms (`CAN.discord` in `desktop/src/lib/platform.ts`).
//! The command names stay registered, and each one says that there is no Discord here if it is called.

use crate::util::AppResult;
use serde_json::Value;

pub const LABEL: &str = "discord";
const UNAVAILABLE: &str = "Discord is not available on this platform";

#[derive(Default)]
pub struct DiscordState;

fn unavailable<T>() -> AppResult<T> {
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn discord_status() -> AppResult<Value> {
    unavailable()
}

#[tauri::command]
pub async fn discord_start() -> AppResult<Value> {
    unavailable()
}

#[tauri::command]
pub async fn discord_stop() -> AppResult<()> {
    Ok(())
}

/// The page tells every platform which workspace is active; with no Discord there is nothing to switch.
#[tauri::command]
pub async fn discord_set_workspace(workspace: Option<String>) -> AppResult<()> {
    let _ = workspace;
    Ok(())
}

#[tauri::command]
pub async fn discord_show() -> AppResult<()> {
    unavailable()
}

#[tauri::command]
pub async fn discord_hide() -> AppResult<()> {
    Ok(())
}

#[tauri::command]
pub async fn discord_snapshot() -> AppResult<Value> {
    unavailable()
}

#[tauri::command]
pub async fn discord_messages() -> AppResult<Vec<Value>> {
    unavailable()
}

#[tauri::command]
pub async fn discord_act() -> AppResult<()> {
    unavailable()
}

#[tauri::command]
pub async fn discord_attach() -> AppResult<()> {
    unavailable()
}

#[tauri::command]
pub async fn discord_logout() -> AppResult<()> {
    Ok(())
}

#[tauri::command]
pub async fn discord_notification_clicked() -> AppResult<()> {
    Ok(())
}

#[tauri::command]
pub async fn discord_devtools() -> AppResult<()> {
    unavailable()
}
