//! Power / session events (`power://event` with 'suspend' | 'resume' | 'lock' | 'unlock') and the
//! device name. On Windows the main window is subclassed for WM_POWERBROADCAST and
//! WM_WTSSESSION_CHANGE (after WTSRegisterSessionNotification). On macOS the same four events come
//! from NSWorkspace (sleep / wake) and the distributed notification centre (screen lock / unlock).

use tauri::{AppHandle, Runtime, WebviewWindow};

#[cfg(windows)]
mod win {
    use std::sync::OnceLock;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};

    const WM_POWERBROADCAST: u32 = 0x0218;
    const PBT_APMSUSPEND: usize = 0x0004;
    const PBT_APMRESUMEAUTOMATIC: usize = 0x0012;
    const WM_WTSSESSION_CHANGE: u32 = 0x02B1;
    const WTS_SESSION_LOCK: usize = 0x7;
    const WTS_SESSION_UNLOCK: usize = 0x8;
    const NOTIFY_FOR_THIS_SESSION: u32 = 0;
    const SUBCLASS_ID: usize = 0x4D4E_5057; // "MNPW"

    #[link(name = "wtsapi32")]
    extern "system" {
        fn WTSRegisterSessionNotification(hwnd: HWND, flags: u32) -> i32;
    }

    pub static SINK: OnceLock<Box<dyn Fn(&'static str) + Send + Sync>> = OnceLock::new();

    unsafe extern "system" fn proc_(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM, _id: usize, _data: usize) -> LRESULT {
        let ev = match (msg, wp) {
            (WM_POWERBROADCAST, PBT_APMSUSPEND) => Some("suspend"),
            (WM_POWERBROADCAST, PBT_APMRESUMEAUTOMATIC) => Some("resume"),
            (WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK) => Some("lock"),
            (WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK) => Some("unlock"),
            _ => None,
        };
        if let (Some(ev), Some(sink)) = (ev, SINK.get()) {
            sink(ev);
        }
        unsafe { DefSubclassProc(hwnd, msg, wp, lp) }
    }

    pub fn install(hwnd: HWND) {
        unsafe {
            SetWindowSubclass(hwnd, Some(proc_), SUBCLASS_ID, 0);
            WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION);
        }
    }
}

/// Must run on the main thread (from `setup`).
pub fn install<R: Runtime>(app: &AppHandle<R>, main: &WebviewWindow<R>) {
    #[cfg(windows)]
    {
        use tauri::Emitter;
        let handle = app.clone();
        let _ = win::SINK.set(Box::new(move |ev| {
            tracing::info!("power event: {ev}");
            let _ = handle.emit("power://event", ev);
        }));
        if let Ok(h) = main.hwnd() {
            win::install(h.0 as _);
        }
    }
    #[cfg(target_os = "macos")]
    {
        use tauri::Emitter;
        let _ = main;
        let handle = app.clone();
        crate::mac::observe_power(move |ev| {
            tracing::info!("power event: {ev}");
            let _ = handle.emit("power://event", ev);
        });
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (app, main);
    }
}

/// "DESKTOP-7F3K2QL" → "Windows desktop", "JOHN-LAPTOP" → "John Laptop", "studio-pc" → "Studio PC".
pub fn prettify_hostname(raw: &str) -> String {
    let raw = raw.trim().trim_end_matches(".local").trim_end_matches(".lan");
    let raw = raw.split('.').next().unwrap_or(raw);
    if raw.is_empty() {
        return "This computer".into();
    }
    let upper = raw.to_ascii_uppercase();
    for (prefix, label) in [("DESKTOP-", "Windows desktop"), ("LAPTOP-", "Windows laptop"), ("WIN-", "Windows PC")] {
        if let Some(rest) = upper.strip_prefix(prefix) {
            // Auto-generated names have a random alphanumeric suffix with digits.
            if rest.len() >= 5 && rest.chars().all(|c| c.is_ascii_alphanumeric()) && rest.chars().any(|c| c.is_ascii_digit()) {
                return label.into();
            }
        }
    }
    raw.split(['-', '_', ' '])
        .filter(|w| !w.is_empty())
        .map(|w| {
            let lw = w.to_ascii_lowercase();
            match lw.as_str() {
                "pc" | "mbp" | "imac" | "nuc" => {
                    if lw == "imac" { "iMac".to_string() } else { lw.to_ascii_uppercase() }
                }
                "macbook" => "MacBook".into(),
                _ => {
                    let mut c = lw.chars();
                    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
                }
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(not(target_os = "ios"))]
fn raw_hostname() -> String {
    for k in ["COMPUTERNAME", "HOSTNAME"] {
        if let Ok(v) = std::env::var(k) {
            if !v.trim().is_empty() {
                return v;
            }
        }
    }
    std::fs::read_to_string("/etc/hostname")
        .ok()
        .or_else(|| std::process::Command::new("hostname").output().ok().map(|o| String::from_utf8_lossy(&o.stdout).to_string()))
        .unwrap_or_default()
}

/// Async so it runs off the main thread (sync commands run on the UI thread in Tauri 2, and the
/// non-Windows fallback spawns `hostname`).
#[tauri::command]
pub async fn app_device_name() -> String {
    tauri::async_runtime::spawn_blocking(device_name).await.unwrap_or_else(|_| "This computer".into())
}

fn device_name() -> String {
    // A Mac already has a name written for people ("Ada’s MacBook Pro"): use it as it is.
    #[cfg(target_os = "macos")]
    if let Some(name) = crate::mac::computer_name() {
        return name.chars().take(80).collect();
    }
    // iOS no longer tells apps the name its owner gave the device, and there is no hostname to
    // read: name the kind of device (the page refines this to "iPad" from what the webview reports).
    #[cfg(target_os = "ios")]
    {
        let sim = std::env::var("SIMULATOR_MODEL_IDENTIFIER").unwrap_or_default();
        return if sim.starts_with("iPad") { "iPad".into() } else { "iPhone".into() };
    }
    #[cfg(not(target_os = "ios"))]
    prettify_hostname(&raw_hostname())
}

#[cfg(test)]
mod tests {
    use super::prettify_hostname as p;

    #[test]
    fn hostnames() {
        assert_eq!(p("DESKTOP-7F3K2QL"), "Windows desktop");
        assert_eq!(p("LAPTOP-AB12CD3E"), "Windows laptop");
        assert_eq!(p("STUDIO-PC"), "Studio PC");
        assert_eq!(p("johns-macbook-pro.local"), "Johns MacBook Pro");
        assert_eq!(p(""), "This computer");
    }
}
