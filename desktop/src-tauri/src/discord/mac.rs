//! macOS backend of the Discord integration (the page side is `hook.js`).
//!
//! `mod.rs` talks to the web app in DevTools-protocol terms: `cdp(method, params)` for calls and
//! `observe(name, params)` for events. WebView2 speaks that protocol itself. WKWebView does not, so
//! this module answers the handful of methods `mod.rs` uses with WebKit means and turns what the
//! page hook reports into the same events. The stream decoder, the REST router, the reducer and the
//! action planner are shared with Windows unchanged.
//!
//! | protocol                                   | here                                              |
//! |--------------------------------------------|---------------------------------------------------|
//! | `Network.webSocket*`, `Network.response*`  | reported by the hook (incoming data only)         |
//! | `Network.getResponseBody`                  | the body the hook kept for that request           |
//! | `Page.frameNavigated`, `navigatedWithin…`  | reported by the hook (load, history API)          |
//! | `Page.navigate`                            | `Webview::navigate`                               |
//! | `Runtime.evaluate` / `releaseObject`       | `evaluateJavaScript`, objects kept by handle      |
//! | `Input.dispatchMouseEvent` / `KeyEvent`    | DOM events dispatched by the hook                 |
//! | `Input.insertText`                         | the `insertText` editing command                  |
//! | `DOM.setFileInputFiles`                    | bytes handed to the app's own file input          |
//! | `Emulation.setFocusEmulationEnabled`, …    | the hook keeps the page "visible and focused"     |
//!
//! As on Windows, nothing here logs message content, and the remote page gets no Tauri IPC: the hook
//! can only post observation events to `on_message`.

use super::*;

/// The page hook, added as an initialization script of the Discord webview.
pub const HOOK: &str = include_str!("hook.js");
/// `window.webkit.messageHandlers.<SINK>` in the page.
const SINK: &str = "monolith";
/// Raw bytes per `files.chunk` call (base64 makes it a third longer).
const FILE_CHUNK: usize = 384 * 1024;

/// A Safari user agent. WKWebView's own omits the `Version/… Safari/…` part, and the web app then
/// does not recognise the browser.
pub fn user_agent() -> String {
    let safari = match crate::mac::os_version() {
        (major, minor) if major >= 26 => format!("{major}.{minor}"),
        (15, _) => "18.6".to_string(),
        _ => "17.6".to_string(),
    };
    format!("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/{safari} Safari/605.1.15")
}

/// Route the hook's messages to the observer. Called once, right after the webview is created.
pub fn install<R: Runtime>(app: &AppHandle<R>, w: &Webview<R>) {
    let app = app.clone();
    let r = w.with_webview(move |pw| {
        let sink = Box::new(move |message: String| on_message(&app, &message));
        if let Err(e) = unsafe { crate::mac::add_script_sink(pw.controller(), SINK, sink) } {
            tracing::warn!("discord: page messages unavailable: {e}");
        }
    });
    if let Err(e) = r {
        tracing::warn!("discord native handlers: {e}");
    }
}

/// One message from the hook: `<event name>\n<params as JSON>`.
fn on_message<R: Runtime>(app: &AppHandle<R>, message: &str) {
    let Some((name, params)) = message.split_once('\n') else { return };
    if name == "Monolith.notification" {
        if let Ok(p) = serde_json::from_str::<Value>(params) {
            notification(app, &p);
        }
        return;
    }
    // Only the events mod.rs subscribes to on Windows are let through.
    if let Some(known) = CDP_EVENTS.iter().find(|e| **e == name) {
        observe(app, known, params.to_string());
    }
}

/// The web app asked for a desktop notification: show it as a Monolith popup (the app decides what
/// notifies, honouring the user's Discord notification settings).
fn notification<R: Runtime>(app: &AppHandle<R>, p: &Value) {
    if !kv_bool(app, KV_NOTIFY, true) {
        return;
    }
    let field = |k: &str| p.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let page_id = field("id");
    if page_id.is_empty() || page_id.len() > 24 || !page_id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return;
    }
    let (mut title, mut body) = (field("title"), field("body"));
    cut(&mut title, 120);
    cut(&mut body, 400);
    let mut icon = Some(field("icon")).filter(|s| !s.is_empty());
    clean_img(&mut icon);
    let id = ["discord-", page_id.as_str()].concat();
    let _ = app.emit_to("main", "discord://notification", json!({ "id": id, "title": title, "body": body, "iconUrl": icon }));
}

/// A Monolith popup for one of the app's notifications was clicked: tell the app, which opens that
/// conversation.
pub fn report_clicked<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let Some(page_id) = id.strip_prefix("discord-") else { return };
    if page_id.is_empty() || !page_id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return;
    }
    if let Some(w) = webview(app) {
        let script = ["window.__mnl&&window.__mnl.clicked(", &quoted(page_id), ")"].concat();
        let _ = w.eval(script);
    }
}

/// Answer one protocol call. `tx` gets the result object as JSON text, like the WebView2 path.
pub fn call<R: Runtime>(w: &Webview<R>, method: String, params: String, tx: oneshot::Sender<Result<String, String>>) {
    let w = w.clone();
    tauri::async_runtime::spawn(async move {
        let _ = tx.send(run(&w, &method, &params).await);
    });
}

fn quoted(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into())
}

/// Run `body` (statements ending in `return <value>;`) in the page. `Ok(None)` means the script threw.
/// Errors never carry page content.
async fn page<R: Runtime>(w: &Webview<R>, body: &str) -> Result<Option<Value>, String> {
    let script = [
        "(function(){try{var v=(function(){",
        body,
        "})();return JSON.stringify({ok:true,v:v===undefined?null:v})}catch(e){return JSON.stringify({ok:false})}})()",
    ]
    .concat();
    let (tx, rx) = oneshot::channel::<String>();
    let tx = parking_lot::Mutex::new(Some(tx));
    w.eval_with_callback(script, move |out| {
        if let Some(tx) = tx.lock().take() {
            let _ = tx.send(out);
        }
    })
    .map_err(|_| "webview unavailable".to_string())?;
    let out = tokio::time::timeout(Duration::from_secs(12), rx).await.map_err(|_| "page script timed out".to_string())?.map_err(|_| "page script dropped".to_string())?;
    // WebKit hands back the script's value as JSON; the value is itself the JSON text built above.
    let text = match serde_json::from_str::<Value>(&out) {
        Ok(Value::String(s)) => s,
        _ => return Ok(None),
    };
    let mut reply: Value = serde_json::from_str(&text).map_err(|_| "page script: bad reply".to_string())?;
    if reply.get("ok").and_then(|o| o.as_bool()) != Some(true) {
        return Ok(None);
    }
    Ok(Some(reply.get_mut("v").map(Value::take).unwrap_or(Value::Null)))
}

/// A hook call that reports success as `true`.
async fn done<R: Runtime>(w: &Webview<R>, body: String, what: &'static str) -> Result<String, String> {
    match page(w, &body).await? {
        Some(Value::Bool(true)) => Ok("{}".into()),
        _ => Err([what, " failed"].concat()),
    }
}

async fn run<R: Runtime>(w: &Webview<R>, method: &str, params: &str) -> Result<String, String> {
    let p: Value = serde_json::from_str(params).unwrap_or(Value::Null);
    let text = |k: &str| p.get(k).and_then(|v| v.as_str()).unwrap_or("");
    match method {
        // The hook keeps the page in the "visible, focused, active" state these ask for.
        "Network.enable" | "Page.enable" | "Emulation.setFocusEmulationEnabled" | "Page.setWebLifecycleState" => Ok("{}".into()),
        "Page.navigate" => {
            let url: url::Url = text("url").parse().map_err(|_| "Page.navigate: bad url".to_string())?;
            w.navigate(url).map_err(|_| "Page.navigate failed".to_string())?;
            // Without the hook nothing is observed and nothing says so: make that visible in the log.
            let w = w.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(20)).await;
                let missing = "return location.hostname.slice(-11)==='discord.com'&&!window.__mnl;";
                if let Ok(Some(Value::Bool(true))) = page(&w, missing).await {
                    tracing::warn!("discord: the page hook is not installed, so nothing can be observed");
                }
            });
            Ok("{}".into())
        }
        "Runtime.evaluate" => {
            let by_value = p.get("returnByValue").and_then(|v| v.as_bool()).unwrap_or(true);
            let body = if by_value {
                ["return (", text("expression"), ");"].concat()
            } else {
                ["var o=(", text("expression"), ");return o?window.__mnl.hold(o):null;"].concat()
            };
            Ok(match page(w, &body).await? {
                None => json!({ "exceptionDetails": {} }),
                Some(v) if by_value => json!({ "result": { "value": v } }),
                Some(Value::String(handle)) => json!({ "result": { "objectId": handle } }),
                Some(_) => json!({ "result": {} }),
            }
            .to_string())
        }
        "Runtime.releaseObject" => {
            let _ = page(w, &["return window.__mnl.release(", &quoted(text("objectId")), ");"].concat()).await;
            Ok("{}".into())
        }
        "Network.getResponseBody" => {
            match page(w, &["return window.__mnl.body(", &quoted(text("requestId")), ");"].concat()).await? {
                Some(Value::String(body)) => Ok(json!({ "body": body, "base64Encoded": false }).to_string()),
                _ => Err("Network.getResponseBody failed".into()),
            }
        }
        "Input.dispatchMouseEvent" => {
            let coordinate = |k: &str| p.get(k).and_then(|v| v.as_f64()).filter(|v| v.is_finite());
            let (Some(x), Some(y)) = (coordinate("x"), coordinate("y")) else { return Err("Input.dispatchMouseEvent: no target".into()) };
            let body = ["return window.__mnl.mouse(", &quoted(text("type")), ",", &x.to_string(), ",", &y.to_string(), ",", &quoted(text("button")), ");"].concat();
            done(w, body, "Input.dispatchMouseEvent").await
        }
        "Input.dispatchKeyEvent" => done(w, ["return window.__mnl.key(", &p.to_string(), ");"].concat(), "Input.dispatchKeyEvent").await,
        "Input.insertText" => done(w, ["return window.__mnl.text(", &quoted(text("text")), ");"].concat(), "Input.insertText").await,
        "DOM.setFileInputFiles" => attach(w, &p).await,
        _ => Err([method, " is not available on macOS"].concat()),
    }
}

/// `DOM.setFileInputFiles`: WebKit cannot point a file input at paths, so the files are streamed into
/// the page and set on the app's own input, which then uploads them with its own code.
async fn attach<R: Runtime>(w: &Webview<R>, p: &Value) -> Result<String, String> {
    const WHAT: &str = "DOM.setFileInputFiles";
    let target = p.get("objectId").and_then(|v| v.as_str()).ok_or("DOM.setFileInputFiles: no target")?;
    let paths: Vec<&str> = p.get("files").and_then(|f| f.as_array()).map(|a| a.iter().filter_map(|v| v.as_str()).collect()).unwrap_or_default();
    if paths.is_empty() {
        return Err("DOM.setFileInputFiles: no files".into());
    }
    done(w, "return window.__mnl.files.reset();".into(), WHAT).await?;
    for path in paths {
        let bytes = tokio::fs::read(path).await.map_err(|_| "DOM.setFileInputFiles: unreadable file".to_string())?;
        let name = std::path::Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "file".into());
        let mime = mime_guess::from_path(path).first_or_octet_stream().essence_str().to_string();
        done(w, ["return window.__mnl.files.begin(", &quoted(&name), ",", &quoted(&mime), ");"].concat(), WHAT).await?;
        for chunk in bytes.chunks(FILE_CHUNK) {
            done(w, ["return window.__mnl.files.chunk(\"", &b64_encode(chunk), "\");"].concat(), WHAT).await?;
        }
        done(w, "return window.__mnl.files.end();".into(), WHAT).await?;
    }
    done(w, ["return window.__mnl.files.commit(", &quoted(target), ");"].concat(), WHAT).await
}

/// Standard base64 with padding.
pub fn b64_encode(data: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        out.push(ALPHABET[(n >> 18) as usize & 63] as char);
        out.push(ALPHABET[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { ALPHABET[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { ALPHABET[n as usize & 63] as char } else { '=' });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_round_trip() {
        for sample in [&b""[..], b"f", b"fo", b"foo", b"foob", b"fooba", b"foobar", &[0u8, 255, 128, 7, 200][..]] {
            assert_eq!(codec::b64_decode(&b64_encode(sample)).as_deref(), Some(sample));
        }
        assert_eq!(b64_encode(b"foobar"), "Zm9vYmFy");
        assert_eq!(b64_encode(b"foob"), "Zm9vYg==");
    }

    #[test]
    fn user_agent_names_safari() {
        let ua = user_agent();
        assert!(ua.contains("Version/") && ua.ends_with("Safari/605.1.15"), "{ua}");
    }

    /// The hook mirrors two tables that live in Rust: the gateway host rule (codec.rs) and the REST
    /// routes (routes.rs). Keep its regular expressions in step with them.
    #[test]
    fn hook_covers_the_rust_tables() {
        assert!(HOOK.contains(r"gateway[a-z0-9-]*\.discord\.gg"));
        for piece in ["channels", "messages", "search", "pins", "guilds", "profile", "@me"] {
            assert!(HOOK.contains(piece), "REST route piece {piece} missing from hook.js");
        }
        for event in CDP_EVENTS {
            assert!(HOOK.contains(event), "{event} is never reported by hook.js");
        }
        // Request-side data stays out of reach, as on Windows.
        for banned in ["setRequestHeader", "getAllResponseHeaders", "requestWillBeSent", "localStorage", "document.cookie"] {
            assert!(!HOOK.contains(banned), "hook.js must not touch {banned}");
        }
    }
}
