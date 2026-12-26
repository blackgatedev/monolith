//! Main-thread health: a watchdog that pings the UI thread every 250 ms and logs stalls, plus
//! per-second counters of IPC commands and Rust→JS events (the UI thread delivers both).
//!
//! Always on: stalls over 200 ms are logged (`tracing` warn). With `MONOLITH_TRACE=<file.log>` all
//! logs also go to that file and per-second IPC/event rates are written, so release builds
//! (no console) can be profiled.

use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Runtime};

pub const STALL_LOG_MS: u128 = 200;
const PING_EVERY: Duration = Duration::from_millis(250);

static IPC: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
static EVENTS: OnceLock<Mutex<HashMap<&'static str, (u64, u64)>>> = OnceLock::new();
static SECTION: Mutex<&'static str> = Mutex::new("idle");
static MAX_STALL_MS: AtomicU64 = AtomicU64::new(0);
static STALLS: AtomicU64 = AtomicU64::new(0);

pub fn enabled() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var_os("MONOLITH_TRACE").is_some())
}

/// File sink for `tracing` when `MONOLITH_TRACE=<path>` is set (release builds have no console).
pub fn log_file() -> Option<std::path::PathBuf> {
    let v = std::env::var_os("MONOLITH_TRACE")?;
    let p = std::path::PathBuf::from(&v);
    if p.extension().is_some() {
        Some(p)
    } else {
        Some(std::env::temp_dir().join("monolith-trace.log"))
    }
}

pub fn ipc(cmd: &str) {
    let m = IPC.get_or_init(Default::default);
    *m.lock().entry(cmd.to_string()).or_default() += 1;
}

pub fn event(name: &'static str, bytes: usize) {
    let m = EVENTS.get_or_init(Default::default);
    let mut g = m.lock();
    let e = g.entry(name).or_default();
    e.0 += 1;
    e.1 += bytes as u64;
}

/// Label the main-thread work in progress so a stall report says what was running.
pub struct Section {
    prev: &'static str,
    name: &'static str,
    t0: Instant,
}

impl Section {
    pub fn enter(name: &'static str) -> Self {
        let prev = std::mem::replace(&mut *SECTION.lock(), name);
        Self { prev, name, t0: Instant::now() }
    }
}

impl Drop for Section {
    fn drop(&mut self) {
        *SECTION.lock() = self.prev;
        let ms = self.t0.elapsed().as_millis();
        if ms >= 50 {
            tracing::warn!(target: "monolith_lib::trace", "section {} took {ms} ms", self.name);
        }
    }
}

pub fn stats() -> (u64, u64) {
    (STALLS.load(Ordering::Relaxed), MAX_STALL_MS.load(Ordering::Relaxed))
}

fn top<K: std::fmt::Display>(m: &HashMap<K, u64>, n: usize) -> String {
    let mut v: Vec<_> = m.iter().collect();
    v.sort_by(|a, b| b.1.cmp(a.1));
    v.into_iter().take(n).map(|(k, c)| format!("{k}={c}")).collect::<Vec<_>>().join(" ")
}

/// Start the watchdog (and, in trace mode, the per-second rate reporter).
pub fn start<R: Runtime>(app: AppHandle<R>) {
    std::thread::Builder::new()
        .name("main-watchdog".into())
        .spawn(move || {
            let mut last_report = Instant::now();
            loop {
                std::thread::sleep(PING_EVERY);
                let (tx, rx) = std::sync::mpsc::channel::<()>();
                let t0 = Instant::now();
                if app.run_on_main_thread(move || { let _ = tx.send(()); }).is_err() {
                    break; // event loop gone (exit)
                }
                // Wait as long as it takes, reporting while it's stuck.
                let mut waited = 0u32;
                loop {
                    match rx.recv_timeout(Duration::from_millis(1000)) {
                        Ok(()) => break,
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                            waited += 1;
                            // Stack samples at 1 s, 3 s, then every 10 s while blocked.
                            if waited == 1 || waited == 3 || waited % 10 == 0 {
                                let ipc = IPC.get().map(|m| top(&m.lock(), 6)).unwrap_or_default();
                                let chain = crate::stack::main_thread_wait_chain().unwrap_or_default();
                                let stack = crate::stack::main_thread_stack().map(|v| v.join("
    ")).unwrap_or_default();
                                tracing::warn!(target: "monolith_lib::trace", "main thread blocked {waited} s (section: {}) recent ipc: {ipc}
  wait chain: {chain}
    {stack}", *SECTION.lock());
                            }
                        }
                        Err(_) => return,
                    }
                }
                let ms = t0.elapsed().as_millis();
                if ms > STALL_LOG_MS {
                    STALLS.fetch_add(1, Ordering::Relaxed);
                    MAX_STALL_MS.fetch_max(ms as u64, Ordering::Relaxed);
                    let ipc = IPC.get().map(|m| top(&m.lock(), 6)).unwrap_or_default();
                    tracing::warn!(target: "monolith_lib::trace", "main thread stall {ms} ms (section: {}) ipc this second: {ipc}", *SECTION.lock());
                }
                if enabled() && last_report.elapsed() >= Duration::from_secs(1) {
                    last_report = Instant::now();
                    let ipc = IPC.get().map(|m| std::mem::take(&mut *m.lock())).unwrap_or_default();
                    let ev = EVENTS.get().map(|m| std::mem::take(&mut *m.lock())).unwrap_or_default();
                    let total: u64 = ipc.values().sum();
                    let evs: Vec<String> = ev.iter().map(|(k, (n, b))| format!("{k}={n}/{}KB", b / 1024)).collect();
                    #[cfg(windows)]
                    let msgs = crate::stack::msghook::take_report();
                    #[cfg(not(windows))]
                    let msgs = String::new();
                    if total > 0 || !evs.is_empty() || !msgs.is_empty() {
                        tracing::info!(target: "monolith_lib::trace", "rate/s ipc={total} [{}] events [{}] winmsgs [{msgs}] ping={ms}ms", top(&ipc, 8), evs.join(" "));
                    }
                } else if !enabled() {
                    // keep counters bounded when not reporting
                    if let Some(m) = IPC.get() {
                        if last_report.elapsed() >= Duration::from_secs(1) {
                            m.lock().clear();
                            last_report = Instant::now();
                        }
                    }
                }
            }
        })
        .ok();
}

/// Injects `window.__MONOLITH_TRACE__` in trace mode (enables the JS IPC counter). Builds with the
/// `qa` cargo feature also inject `MONOLITH_QA_SCRIPT` (QA automation); release builds never do.
pub fn qa_plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let mut b = tauri::plugin::Builder::new("monolith-qa");
    let mut script = String::new();
    if enabled() {
        // JS-side IPC tracing lives in the app (localStorage.monolithTraceIpc + __mn.ipcTrace()).
        script.push_str("window.__MONOLITH_TRACE__ = true;
");
    }
    #[cfg(feature = "qa")]
    if let Some(p) = std::env::var_os("MONOLITH_QA_SCRIPT") {
        if let Ok(s) = std::fs::read_to_string(p) {
            script.push_str(&s);
        }
    }
    if !script.is_empty() {
        b = b.js_init_script(script);
    }
    // A QA run on someone's own Mac must not stall because another app covers the window.
    #[cfg(all(feature = "qa", target_os = "macos"))]
    if crate::qa::quiet() {
        b = b.on_webview_ready(|webview| crate::qa::render_while_covered(&webview));
    }
    b.build()
}

#[tauri::command]
pub fn trace_log(line: String) {
    tracing::info!(target: "monolith_lib::trace", "{line}");
}
