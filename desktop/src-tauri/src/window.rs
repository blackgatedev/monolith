//! Window helpers that are simpler in Rust than via the JS API: show-after-paint and the
//! native file picker (bytes handed to JS through one-shot tokens, so no fs scope is exposed).

use crate::util::{new_id, AppResult, S};
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Runtime, State};

#[derive(Default)]
pub struct PickedFiles(pub(crate) parking_lot::Mutex<HashMap<String, Vec<u8>>>);

#[derive(Serialize)]
pub struct PickedFile {
    pub token: String,
    pub name: String,
    pub mime: String,
    pub size: usize,
}

pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    // Started hidden at sign-in: stay in the background until the user opens it.
    if crate::shell::holding_hidden(app) {
        return;
    }
    if let Some(w) = app.get_window("main") {
        if !w.is_visible().unwrap_or(true) {
            let _ = w.show();
            let _ = w.set_focus();
        }
    }
}

#[tauri::command]
pub async fn win_show<R: Runtime>(app: AppHandle<R>) -> AppResult<()> {
    show_main(&app);
    Ok(())
}

/// Map `accept` entries (".png", "image/*", "text/markdown") to dialog extensions. Empty = any file.
fn extensions(accept: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for a in accept {
        let a = a.trim().to_ascii_lowercase();
        let exts: Vec<String> = if let Some(e) = a.strip_prefix('.') {
            vec![e.to_string()]
        } else if a == "*" || a == "*/*" {
            return vec![];
        } else if a == "image/*" {
            ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico", "heic"].map(String::from).to_vec()
        } else if a == "video/*" {
            ["mp4", "webm", "mov", "mkv", "m4v"].map(String::from).to_vec()
        } else if a == "audio/*" {
            ["mp3", "wav", "ogg", "m4a", "flac", "aac"].map(String::from).to_vec()
        } else if let Some(list) = mime_guess::get_mime_extensions_str(&a) {
            list.iter().map(|s| s.to_string()).collect()
        } else {
            vec![]
        };
        for e in exts {
            if !out.contains(&e) {
                out.push(e);
            }
        }
    }
    out
}

#[tauri::command]
pub async fn win_pick_file<R: Runtime>(
    app: AppHandle<R>,
    accept: Vec<String>,
    multiple: Option<bool>,
    picked: State<'_, std::sync::Arc<PickedFiles>>,
) -> AppResult<Vec<PickedFile>> {
    use tauri_plugin_dialog::DialogExt;
    let exts = extensions(&accept);
    let multiple = multiple.unwrap_or(false);
    let paths: Vec<PathBuf> = tauri::async_runtime::spawn_blocking(move || {
        let mut d = app.dialog().file();
        if !exts.is_empty() {
            let refs: Vec<&str> = exts.iter().map(|s| s.as_str()).collect();
            d = d.add_filter("Supported files", &refs);
        }
        let files = if multiple { d.blocking_pick_files() } else { d.blocking_pick_file().map(|f| vec![f]) };
        files.unwrap_or_default().into_iter().filter_map(|f| f.into_path().ok()).collect()
    })
    .await
    .s()?;
    let mut out = Vec::new();
    for p in paths {
        let bytes = tokio::fs::read(&p).await.s()?;
        let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "file".into());
        let mime = mime_guess::from_path(&p).first_or_octet_stream().essence_str().to_string();
        let token = new_id();
        out.push(PickedFile { token: token.clone(), name, mime, size: bytes.len() });
        picked.0.lock().insert(token, bytes);
    }
    Ok(out)
}

#[tauri::command]
pub async fn win_take_file(token: String, picked: State<'_, std::sync::Arc<PickedFiles>>) -> AppResult<tauri::ipc::Response> {
    let bytes = picked.0.lock().remove(&token).ok_or("unknown file token")?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn app_platform() -> &'static str {
    match std::env::consts::OS {
        "windows" => "windows",
        "macos" => "macos",
        "ios" => "ios",
        _ => "linux",
    }
}
