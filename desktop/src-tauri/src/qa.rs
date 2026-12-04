//! Commands that exist only in builds with the `qa` cargo feature (the CI smoke run, see
//! scripts/mac-smoke.sh). Release builds never contain them. They let the QA script exercise native
//! paths that normally sit behind a dialog or a signed-in Discord session.

use crate::util::{AppResult, S};
use std::path::Path;
use tauri::Runtime;

/// Export the calling webview to `path` with no save dialog. Returns the size of the PDF.
#[tauri::command]
pub async fn qa_print_pdf<R: Runtime>(window: tauri::Webview<R>, path: String) -> AppResult<u64> {
    let path = Path::new(&path);
    let _ = std::fs::remove_file(path);
    crate::files::print_to_pdf(&window, path, crate::files::PdfPage::default()).await?;
    // The print system may still be flushing the file when the operation reports back.
    for _ in 0..40 {
        if let Ok(meta) = std::fs::metadata(path) {
            if meta.len() > 0 {
                return Ok(meta.len());
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    Err("no PDF was written".into())
}

/// One raw protocol call on the Discord webview (the same entry point the action layer uses).
#[cfg(desktop)]
#[tauri::command]
pub async fn qa_discord_cdp<R: Runtime>(app: tauri::AppHandle<R>, method: String, params: serde_json::Value) -> AppResult<serde_json::Value> {
    crate::discord::cdp(&app, &method, params).await
}

/// The first bytes of a file the QA script produced (to check a PDF really is one).
#[tauri::command]
pub async fn qa_file_head(path: String) -> AppResult<String> {
    let bytes = tokio::fs::read(&path).await.s()?;
    Ok(String::from_utf8_lossy(&bytes[..bytes.len().min(8)]).to_string())
}
