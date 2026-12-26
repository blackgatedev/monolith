//! File import/export helpers for the UI: folder picker (Markdown folder import), native "save as"
//! for exports (bytes arrive as the raw IPC body, so no fs scope is exposed to JS), and a direct
//! "save as PDF" of the calling webview with no print dialog: WebView2's PrintToPdf on Windows,
//! WKWebView's print operation on macOS.
//!
//! iOS has no "choose a path, then write to it": its sheet copies a file that already exists to the
//! place the user picks (Files, iCloud Drive, another app's folder). Exports are therefore written
//! into the app's Documents folder first and handed to that sheet (`export_staged`). Picking a whole
//! folder and printing straight to a PDF are not offered there.

use crate::util::{AppResult, S};
#[cfg(desktop)]
use crate::{util::new_id, window::PickedFiles};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
#[cfg(desktop)]
use tauri::State;
use tauri::{AppHandle, Runtime};

/// Folder import caps: enough for a large Obsidian vault, small enough to never wedge the UI.
const MAX_FILES: usize = 5000;
const MAX_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
const MAX_DEPTH: usize = 16;

#[derive(Serialize)]
pub struct FolderFile {
    pub token: String,
    /// Path relative to the picked folder, `/`-separated.
    pub path: String,
    pub name: String,
    pub mime: String,
    pub size: u64,
}

#[derive(Serialize)]
pub struct PickedFolder {
    pub name: String,
    pub files: Vec<FolderFile>,
    /// True when the caps above cut the walk short.
    pub truncated: bool,
}

fn wanted(name: &str, exts: &[String]) -> bool {
    if exts.is_empty() {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    match lower.rsplit_once('.') {
        Some((_, e)) => exts.iter().any(|x| x == e),
        None => false,
    }
}

/// Skip hidden folders (.git, .obsidian, .trash) and dependency/build dirs.
fn skip_dir(name: &str) -> bool {
    name.starts_with('.') || matches!(name, "node_modules" | "__MACOSX" | "target")
}

/// Walks `root` breadth-first and returns (relative path, absolute path, size) for wanted files.
pub fn walk_folder(root: &Path, exts: &[String]) -> (Vec<(String, PathBuf, u64)>, bool) {
    let mut out = Vec::new();
    let mut total = 0u64;
    let mut truncated = false;
    let mut queue: std::collections::VecDeque<(PathBuf, String, usize)> = std::collections::VecDeque::new();
    queue.push_back((root.to_path_buf(), String::new(), 0));
    'walk: while let Some((dir, rel, depth)) = queue.pop_front() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        let mut entries: Vec<_> = rd.filter_map(|e| e.ok()).collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let name = e.file_name().to_string_lossy().to_string();
            let Ok(ft) = e.file_type() else { continue };
            let child_rel = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            if ft.is_dir() {
                if depth + 1 < MAX_DEPTH && !skip_dir(&name) {
                    queue.push_back((e.path(), child_rel, depth + 1));
                }
            } else if ft.is_file() && wanted(&name, exts) {
                let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                if out.len() >= MAX_FILES || total + size > MAX_TOTAL_BYTES {
                    truncated = true;
                    break 'walk;
                }
                total += size;
                out.push((child_rel, e.path(), size));
            }
        }
    }
    (out, truncated)
}

/// Native folder picker; files with the given extensions (".md", "png"…) are read into one-shot
/// tokens (taken with `win_take_file`, like `win_pick_file`).
#[cfg(mobile)]
#[tauri::command]
pub async fn win_pick_folder(accept: Vec<String>) -> AppResult<Option<PickedFolder>> {
    let _ = accept;
    Err("Importing a whole folder is not available on iOS. Import the files instead.".into())
}

#[cfg(desktop)]
#[tauri::command]
pub async fn win_pick_folder<R: Runtime>(
    app: AppHandle<R>,
    accept: Vec<String>,
    picked: State<'_, std::sync::Arc<PickedFiles>>,
) -> AppResult<Option<PickedFolder>> {
    use tauri_plugin_dialog::DialogExt;
    let exts: Vec<String> = accept.iter().map(|a| a.trim().trim_start_matches('.').to_ascii_lowercase()).filter(|a| !a.is_empty()).collect();
    let dir = tauri::async_runtime::spawn_blocking(move || app.dialog().file().set_title("Import a folder").blocking_pick_folder())
        .await
        .s()?;
    let Some(root) = dir.and_then(|d| d.into_path().ok()) else { return Ok(None) };
    let walk_root = root.clone();
    let (found, truncated) = tauri::async_runtime::spawn_blocking(move || walk_folder(&walk_root, &exts)).await.s()?;
    let mut files = Vec::with_capacity(found.len());
    for (rel, abs, size) in found {
        let Ok(bytes) = tokio::fs::read(&abs).await else { continue };
        let name = abs.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "file".into());
        let mime = mime_guess::from_path(&abs).first_or_octet_stream().essence_str().to_string();
        let token = new_id();
        picked.0.lock().insert(token.clone(), bytes);
        files.push(FolderFile { token, path: rel, name, mime, size });
    }
    let name = root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "Imported".into());
    Ok(Some(PickedFolder { name, files, truncated }))
}

#[derive(Deserialize, Default)]
pub struct SaveFilter {
    pub name: String,
    pub extensions: Vec<String>,
}

/// Strip characters Windows refuses in file names (the dialog would reject the suggestion).
pub fn sanitize_file_name(name: &str) -> String {
    let s: String = name.chars().map(|c| if c.is_control() || r#"\/:*?"<>|"#.contains(c) { '-' } else { c }).collect();
    let s = s.trim().trim_end_matches('.').to_string();
    if s.is_empty() { "export".into() } else { s.chars().take(180).collect() }
}

fn header(req: &tauri::ipc::Request<'_>, key: &str) -> Option<String> {
    let v = req.headers().get(key)?.to_str().ok()?;
    Some(percent_encoding::percent_decode_str(v).decode_utf8_lossy().to_string())
}

/// QA builds only (CI smoke run): no dialog, exports go straight into the given folder.
#[cfg(feature = "qa")]
fn qa_save_target(name: &str) -> Option<PathBuf> {
    let dir = PathBuf::from(std::env::var_os("MONOLITH_QA_SAVE_DIR")?);
    // Never overwrite an earlier export of the run: "name.pdf", "name 2.pdf", …
    let file = sanitize_file_name(name);
    let (stem, ext) = match file.rsplit_once('.') {
        Some((stem, ext)) => (stem.to_string(), format!(".{ext}")),
        None => (file.clone(), String::new()),
    };
    let free = (1..100).map(|n| dir.join(if n == 1 { file.clone() } else { format!("{stem} {n}{ext}") })).find(|p| !p.exists());
    Some(free.unwrap_or_else(|| dir.join(&file)))
}

#[cfg(not(feature = "qa"))]
fn qa_save_target(_name: &str) -> Option<PathBuf> {
    None
}

/// iOS "save as": `write` puts the finished file into the app's Documents folder under `name`, the
/// system sheet copies it to wherever the user chooses, and the staged copy is removed again.
/// The dialog plugin looks for exactly `Documents/<name>` and only creates an empty file when there
/// is none, which is why the bytes have to be there before the sheet opens.
/// Returns where the copy went, or None when the user cancelled.
#[cfg(target_os = "ios")]
pub(crate) fn export_staged<R: Runtime>(
    app: &AppHandle<R>,
    name: &str,
    write: impl FnOnce(&Path) -> AppResult<()>,
) -> AppResult<Option<String>> {
    use tauri::Manager;
    use tauri_plugin_dialog::DialogExt;
    let name = sanitize_file_name(name);
    let dir = app.path().document_dir().s()?;
    std::fs::create_dir_all(&dir).s()?;
    let staged = dir.join(&name);
    let _ = std::fs::remove_file(&staged);
    write(&staged)?;
    let picked = app.dialog().file().set_file_name(&name).blocking_save_file();
    let _ = std::fs::remove_file(&staged);
    Ok(picked.map(|p| p.to_string()))
}

#[cfg_attr(target_os = "ios", allow(dead_code))]
fn save_dialog<R: Runtime>(app: &AppHandle<R>, title: &str, name: &str, filters: &[SaveFilter]) -> Option<PathBuf> {
    if let Some(target) = qa_save_target(name) {
        return Some(target);
    }
    use tauri_plugin_dialog::DialogExt;
    let mut d = app.dialog().file().set_title(title).set_file_name(sanitize_file_name(name));
    for f in filters {
        let refs: Vec<&str> = f.extensions.iter().map(|s| s.as_str()).collect();
        d = d.add_filter(&f.name, &refs);
    }
    d.blocking_save_file().and_then(|p| p.into_path().ok())
}

/// "Save as" for exports. Body: the raw file bytes. Headers (URI-encoded): `x-name` (suggested file
/// name), `x-title`, `x-filters` (JSON `[{name, extensions}]`). Resolves to the saved path, or null
/// when the user cancels.
#[tauri::command]
pub async fn win_save_file<R: Runtime>(app: AppHandle<R>, request: tauri::ipc::Request<'_>) -> AppResult<Option<String>> {
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => b.clone(),
        tauri::ipc::InvokeBody::Json(_) => return Err("win_save_file expects raw bytes".into()),
    };
    let name = header(&request, "x-name").unwrap_or_else(|| "export".into());
    let title = header(&request, "x-title").unwrap_or_else(|| "Export".into());
    let filters: Vec<SaveFilter> = header(&request, "x-filters").and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    #[cfg(target_os = "ios")]
    if qa_save_target(&name).is_none() {
        let _ = (&title, &filters);
        return tauri::async_runtime::spawn_blocking(move || export_staged(&app, &name, |staged| std::fs::write(staged, &bytes).s()))
            .await
            .s()?;
    }
    let path = tauri::async_runtime::spawn_blocking(move || save_dialog(&app, &title, &name, &filters)).await.s()?;
    let Some(path) = path else { return Ok(None) };
    tokio::fs::write(&path, bytes).await.s()?;
    Ok(Some(path.to_string_lossy().to_string()))
}

/// Page setup for `win_print_pdf` (inches).
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct PdfPage {
    pub width: f64,
    pub height: f64,
    pub margin_x: f64,
    pub margin_y: f64,
}

impl Default for PdfPage {
    fn default() -> Self {
        Self { width: 8.5, height: 11.0, margin_x: 0.75, margin_y: 0.7 }
    }
}

/// Asks for a path, then prints the calling webview (its `@media print` rendering) straight to a PDF
/// (WebView2's PrintToPdf, or WKWebView's print operation on macOS): no print dialog. Null when the user cancels. Errors (e.g. a WebView2
/// runtime without PrintToPdf) let the UI fall back to `window.print()`.
#[tauri::command]
pub async fn win_print_pdf<R: Runtime>(
    app: AppHandle<R>,
    window: tauri::Webview<R>,
    name: String,
    page: Option<PdfPage>,
) -> AppResult<Option<String>> {
    // Asked before the save sheet opens: there is no direct PDF printing here, so no file to offer.
    if cfg!(mobile) {
        return Err("PDF export is not available in the iOS app yet. Export as Word or Markdown instead.".into());
    }
    let page = page.unwrap_or_default();
    let filters = [SaveFilter { name: "PDF document".into(), extensions: vec!["pdf".into()] }];
    let path = tauri::async_runtime::spawn_blocking(move || save_dialog(&app, "Export as PDF", &name, &filters)).await.s()?;
    let Some(path) = path else { return Ok(None) };
    print_to_pdf(&window, &path, page).await?;
    Ok(Some(path.to_string_lossy().to_string()))
}

#[cfg(windows)]
pub(crate) async fn print_to_pdf<R: Runtime>(w: &tauri::Webview<R>, path: &Path, page: PdfPage) -> AppResult<()> {
    use std::sync::Arc;
    type Tx = tokio::sync::oneshot::Sender<Result<bool, String>>;
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<bool, String>>();
    let tx: Arc<parking_lot::Mutex<Option<Tx>>> = Arc::new(parking_lot::Mutex::new(Some(tx)));
    let send = {
        let tx = tx.clone();
        move |r: Result<bool, String>| {
            if let Some(t) = tx.lock().take() {
                let _ = t.send(r);
            }
        }
    };
    let target = path.to_string_lossy().to_string();
    let send2 = send.clone();
    w.with_webview(move |pw| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2Environment6, ICoreWebView2_7, COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
        };
        use windows_core::{Interface, HSTRING};
        let run = || -> windows_core::Result<()> {
            let core = pw.controller().CoreWebView2()?;
            let wv: ICoreWebView2_7 = core.cast()?;
            let env: ICoreWebView2Environment6 = pw.environment().cast()?;
            let s = env.CreatePrintSettings()?;
            s.SetOrientation(COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT)?;
            s.SetPageWidth(page.width)?;
            s.SetPageHeight(page.height)?;
            s.SetMarginTop(page.margin_y)?;
            s.SetMarginBottom(page.margin_y)?;
            s.SetMarginLeft(page.margin_x)?;
            s.SetMarginRight(page.margin_x)?;
            s.SetScaleFactor(1.0)?;
            s.SetShouldPrintBackgrounds(true)?;
            s.SetShouldPrintHeaderAndFooter(false)?;
            let done = send2.clone();
            let handler = webview2_com::PrintToPdfCompletedHandler::create(Box::new(move |hr, ok| {
                done(hr.map(|_| ok).map_err(|e| e.to_string()));
                Ok(())
            }));
            wv.PrintToPdf(&HSTRING::from(target.as_str()), &s, &handler)
        };
        if let Err(e) = run() {
            send2(Err(e.to_string()));
        }
    })
    .s()?;
    match tokio::time::timeout(std::time::Duration::from_secs(120), rx).await {
        Ok(Ok(Ok(true))) => Ok(()),
        Ok(Ok(Ok(false))) => Err("PDF printing failed".into()),
        Ok(Ok(Err(e))) => Err(e),
        Ok(Err(_)) => Err("PDF printing was cancelled".into()),
        Err(_) => {
            send(Err("timeout".into()));
            Err("PDF printing timed out".into())
        }
    }
}

/// macOS: WKWebView's print operation, saved to the file with no print or progress panel.
#[cfg(target_os = "macos")]
pub(crate) async fn print_to_pdf<R: Runtime>(w: &tauri::Webview<R>, path: &Path, page: PdfPage) -> AppResult<()> {
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    let target = path.to_string_lossy().to_string();
    let page = crate::mac::PdfPage { width: page.width, height: page.height, margin_x: page.margin_x, margin_y: page.margin_y };
    w.with_webview(move |pw| unsafe {
        crate::mac::print_pdf(
            pw.inner(),
            &target,
            page,
            Box::new(move |result| {
                let _ = tx.send(result);
            }),
        );
    })
    .s()?;
    match tokio::time::timeout(std::time::Duration::from_secs(120), rx).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("PDF printing was cancelled".into()),
        Err(_) => Err("PDF printing timed out".into()),
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
pub(crate) async fn print_to_pdf<R: Runtime>(_w: &tauri::Webview<R>, _path: &Path, _page: PdfPage) -> AppResult<()> {
    Err("Direct PDF export is only available on Windows and macOS".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_names() {
        assert_eq!(sanitize_file_name("a/b:c*?.docx"), "a-b-c--.docx");
        assert_eq!(sanitize_file_name("  ...  "), "export");
        assert_eq!(sanitize_file_name("Notes."), "Notes");
    }

    #[test]
    fn walks_folders_with_filters_and_skips_hidden() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("sub/deeper")).unwrap();
        std::fs::create_dir_all(root.join(".obsidian")).unwrap();
        std::fs::write(root.join("a.md"), "# A").unwrap();
        std::fs::write(root.join("sub/b.MD"), "# B").unwrap();
        std::fs::write(root.join("sub/deeper/c.png"), [0u8; 4]).unwrap();
        std::fs::write(root.join("sub/skip.exe"), [0u8; 4]).unwrap();
        std::fs::write(root.join(".obsidian/app.md"), "x").unwrap();
        let exts = vec!["md".to_string(), "png".to_string()];
        let (files, truncated) = walk_folder(root, &exts);
        let mut rels: Vec<String> = files.into_iter().map(|f| f.0).collect();
        rels.sort();
        assert_eq!(rels, vec!["a.md", "sub/b.MD", "sub/deeper/c.png"]);
        assert!(!truncated);
    }
}
