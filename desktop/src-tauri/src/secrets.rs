//! OS keyring (Windows Credential Manager / macOS Keychain / Secret Service). Never synced.

use crate::util::{AppResult, S};

pub const SERVICE: &str = "app.monolith.desktop";

fn entry(key: &str) -> AppResult<keyring::Entry> {
    keyring::Entry::new(SERVICE, key).s()
}

pub fn get(key: &str) -> AppResult<Option<String>> {
    match entry(key)?.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn set(key: &str, value: &str) -> AppResult<()> {
    entry(key)?.set_password(value).s()
}

pub fn delete(key: &str) -> AppResult<()> {
    match entry(key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub async fn secrets_get(key: String) -> AppResult<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || get(&key)).await.s()?
}

#[tauri::command]
pub async fn secrets_set(key: String, value: String) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || set(&key, &value)).await.s()?
}

#[tauri::command]
pub async fn secrets_delete(key: String) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || delete(&key)).await.s()?
}
