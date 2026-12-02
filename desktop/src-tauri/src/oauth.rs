//! One-shot OAuth loopback receiver on 127.0.0.1:<random>.

use crate::util::{AppResult, S};
use serde::Serialize;
use std::collections::HashMap;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Runtime};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Serialize, Default)]
pub struct OAuthCode {
    pub port: u16,
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
}

const PAGE: &str = r##"<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Monolith</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
html,body{margin:0;height:100%;background:#000;color:#fff;font-family:"Geist","Inter",system-ui,-apple-system,"Segoe UI",sans-serif}
main{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:28px;animation:in .56s cubic-bezier(.22,1,.36,1) both}
.mark{display:flex;align-items:center;gap:18px}
.word{font-size:44px;font-weight:700;font-style:italic;letter-spacing:-.02em}
.slash{width:2px;height:44px;background:#fff;transform:skewX(-14deg);opacity:.9}
h1{margin:0;font-size:18px;font-weight:500;letter-spacing:.01em}
p{margin:0;color:rgba(255,255,255,.55);font-size:14px}
svg{filter:drop-shadow(0 0 14px rgba(255,255,255,.45))}
@keyframes in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
</style></head><body><main>
<div class="mark">
<svg width="56" height="56" viewBox="-130 -115 260 230" aria-hidden="true"><path fill="#fff" d="M44,-112 C20,-30 30,-10 124,-4 C30,0 10,20 -44,112 C-20,30 -30,10 -128,4 C-30,0 -10,-20 44,-112Z"/></svg>
<div class="slash"></div><div class="word">monolith</div></div>
<h1>__TITLE__</h1><p>__BODY__</p>
</main></body></html>"##;

fn page(ok: bool) -> String {
    if ok {
        PAGE.replace("__TITLE__", "You're signed in.").replace("__BODY__", "You can close this tab and return to Monolith.")
    } else {
        PAGE.replace("__TITLE__", "Sign-in was not completed.").replace("__BODY__", "You can close this tab and try again in Monolith.")
    }
}

fn decode(s: &str) -> String {
    percent_encoding::percent_decode_str(&s.replace('+', " ")).decode_utf8_lossy().to_string()
}

fn parse_query(target: &str) -> HashMap<String, String> {
    let q = target.split_once('?').map(|(_, q)| q).unwrap_or("");
    q.split('&')
        .filter(|p| !p.is_empty())
        .map(|p| {
            let (k, v) = p.split_once('=').unwrap_or((p, ""));
            (decode(k), decode(v))
        })
        .collect()
}

async fn respond(stream: &mut tokio::net::TcpStream, status: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// Accept connections until one carries `code` or `error`.
async fn serve_once(listener: TcpListener, port: u16) -> OAuthCode {
    loop {
        let Ok((mut stream, _)) = listener.accept().await else { continue };
        let mut buf = vec![0u8; 16 * 1024];
        let mut n = 0;
        while n < buf.len() {
            match tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf[n..])).await {
                Ok(Ok(0)) | Err(_) | Ok(Err(_)) => break,
                Ok(Ok(k)) => {
                    n += k;
                    if buf[..n].windows(4).any(|w| w == b"\r\n\r\n") {
                        break;
                    }
                }
            }
        }
        let head = String::from_utf8_lossy(&buf[..n]);
        let mut parts = head.lines().next().unwrap_or("").split_whitespace();
        let (method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or("/"));
        if method != "GET" {
            respond(&mut stream, "405 Method Not Allowed", "").await;
            continue;
        }
        let q = parse_query(target);
        if q.contains_key("code") || q.contains_key("error") {
            let ok = q.contains_key("code");
            respond(&mut stream, "200 OK", &page(ok)).await;
            return OAuthCode {
                port,
                code: q.get("code").cloned(),
                state: q.get("state").cloned(),
                error: q.get("error").map(|e| q.get("error_description").map(|d| format!("{e}: {d}")).unwrap_or_else(|| e.clone())),
            };
        }
        respond(&mut stream, "404 Not Found", "").await;
    }
}

#[tauri::command]
pub async fn oauth_loopback_start<R: Runtime>(app: AppHandle<R>) -> AppResult<u16> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.s()?;
    let port = listener.local_addr().s()?.port();
    tauri::async_runtime::spawn(async move {
        let result = match tokio::time::timeout(TIMEOUT, serve_once(listener, port)).await {
            Ok(r) => r,
            Err(_) => OAuthCode { port, error: Some("timeout".into()), ..Default::default() },
        };
        let _ = app.emit("oauth://code", result);
    });
    Ok(port)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn receives_code() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let h = tokio::spawn(serve_once(listener, port));
        for path in ["/favicon.ico", "/?code=a%2Fb+c&state=xyz"] {
            let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            s.write_all(format!("GET {path} HTTP/1.1\r\nHost: x\r\n\r\n").as_bytes()).await.unwrap();
            let mut out = String::new();
            s.read_to_string(&mut out).await.unwrap();
            if path.contains("code") {
                assert!(out.contains("close this tab"));
            }
        }
        let r = h.await.unwrap();
        assert_eq!(r.code.as_deref(), Some("a/b c"));
        assert_eq!(r.state.as_deref(), Some("xyz"));
    }
}
