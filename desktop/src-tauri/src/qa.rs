//! Commands that exist only in builds with the `qa` cargo feature (the CI smoke run, see
//! scripts/mac-smoke.sh). Release builds never contain them. They let the QA script exercise native
//! paths that normally sit behind a dialog.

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

/// The first bytes of a file the QA script produced (to check a PDF really is one).
#[tauri::command]
pub async fn qa_file_head(path: String) -> AppResult<String> {
    let bytes = tokio::fs::read(&path).await.s()?;
    Ok(String::from_utf8_lossy(&bytes[..bytes.len().min(8)]).to_string())
}

/// `MONOLITH_QA_QUIET=1` (set by `SMOKE_LOCAL=1`): the run shares the screen with a person at work,
/// so the app starts without taking focus and keeps rendering while other windows cover it.
#[cfg(target_os = "macos")]
pub fn quiet() -> bool {
    std::env::var_os("MONOLITH_QA_QUIET").is_some()
}

/// WebKit pauses animation frames in a window nobody can see, which would stall the QA script. The
/// switch is not public API, which is one more reason it exists only in QA builds.
#[cfg(target_os = "macos")]
pub fn render_while_covered<R: Runtime>(webview: &tauri::Webview<R>) {
    use objc2::{msg_send, runtime::{AnyObject, Bool}, sel};
    let _ = webview.with_webview(|pw| unsafe {
        let view: *mut AnyObject = pw.inner().cast();
        let known: Bool = msg_send![view, respondsToSelector: sel!(_setWindowOcclusionDetectionEnabled:)];
        if known.as_bool() {
            let _: () = msg_send![view, _setWindowOcclusionDetectionEnabled: Bool::NO];
        }
    });
}
