//! Low memory mode: WebView2 renders in software, so there is no GPU process holding graphics in RAM.
//! On integrated GPUs that's roughly 350 MB saved; animated banners fall back to static gradients.
//!
//! WebView2 reads its browser arguments once, when the first webview is created, so the setting lives
//! in a marker file read before Tauri starts, and takes effect on the next launch.
//!
//! Windows only. WebKit (macOS, iOS) always draws through its GPU process and has no switch for it, so
//! there the commands answer "not available" and Settings leaves the row out.
#[cfg(windows)]
use std::path::PathBuf;

#[cfg(windows)]
const MARKER: &str = "low-memory";
#[cfg(windows)]
const ENV: &str = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";

/// `%APPDATA%\app.monolith.desktop\low-memory` (Tauri's app_data_dir), available before the app exists.
#[cfg(windows)]
fn marker() -> Option<PathBuf> {
    let base = std::env::var_os("APPDATA").map(PathBuf::from)?;
    Some(base.join("app.monolith.desktop").join(MARKER))
}

#[cfg(windows)]
pub fn enabled() -> bool {
    marker().is_some_and(|p| p.exists())
}

/// Call first thing in `run()`, before any webview exists. Every webview in the process (main window and
/// notification popups) gets the same arguments, which WebView2 requires for a shared environment.
#[cfg(windows)]
pub fn apply_at_startup() {
    if !enabled() {
        return;
    }
    let base = std::env::var(ENV).unwrap_or_else(|_| crate::notify::BROWSER_ARGS.to_string());
    if !base.split_whitespace().any(|a| a == "--disable-gpu") {
        std::env::set_var(ENV, format!("{base} --disable-gpu"));
    }
    tracing::info!("low memory mode: software rendering");
}

#[derive(serde::Serialize)]
pub struct LowMemory {
    /// Saved preference (applies from the next launch).
    pub enabled: bool,
    /// What this running instance actually uses.
    pub active: bool,
}

/// `None` where the mode does not exist (anything but Windows).
#[tauri::command]
pub fn perf_low_memory() -> Option<LowMemory> {
    #[cfg(windows)]
    {
        Some(LowMemory {
            enabled: enabled(),
            active: std::env::var(ENV).is_ok_and(|v| v.split_whitespace().any(|a| a == "--disable-gpu")),
        })
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[cfg(not(windows))]
#[tauri::command]
pub fn perf_set_low_memory(enabled: bool) -> Result<(), String> {
    let _ = enabled;
    Err("Low memory mode is only available on Windows".into())
}

#[cfg(windows)]
#[tauri::command]
pub fn perf_set_low_memory(enabled: bool) -> Result<(), String> {
    let path = marker().ok_or("no app data directory")?;
    if enabled {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        std::fs::write(&path, b"1").map_err(|e| e.to_string())
    } else {
        match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }
}
