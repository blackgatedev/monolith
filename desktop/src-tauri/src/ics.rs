//! ICS feed fetching for calendar subscriptions (`bridge.calendar.fetchIcs`).
//!
//! The webview can't fetch arbitrary origins (CORS), so the UI asks Rust. Because the local MCP
//! endpoint can also trigger fetches, the URL is guarded: http/https only (webcal → https), no
//! credentials, no localhost / private / link-local / CGNAT addresses — checked on the literal host,
//! on every redirect hop, and on every DNS answer (defeats DNS rebinding). Debug builds allow
//! private hosts so the local test server works.
//!
//! Feed URLs embed private tokens: nothing here logs or returns the URL (errors use `without_url`).

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::header::{HeaderValue, ETAG, IF_MODIFIED_SINCE, IF_NONE_MATCH, LAST_MODIFIED};
use serde::Serialize;
use url::{Host, Url};

pub const MAX_BYTES: usize = 10 * 1024 * 1024;
pub const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_REDIRECTS: usize = 10;

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IcsFetchResult {
    pub status: u16,
    pub body: String,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
}

/// webcal(s):// → https://, then validate. Never echoes the URL in errors.
pub fn normalize_url(raw: &str) -> Result<Url, String> {
    let s = raw.trim();
    let lower = s.to_ascii_lowercase();
    let s = if lower.starts_with("webcal://") {
        format!("https://{}", &s[9..])
    } else if lower.starts_with("webcals://") {
        format!("https://{}", &s[10..])
    } else {
        s.to_string()
    };
    let url = Url::parse(&s).map_err(|_| "That doesn't look like a valid calendar URL.".to_string())?;
    match url.scheme() {
        "http" | "https" => {}
        _ => return Err("Only http(s) and webcal calendar links are supported.".into()),
    }
    if url.host().is_none() {
        return Err("That doesn't look like a valid calendar URL.".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Calendar URLs with embedded credentials aren't supported.".into());
    }
    Ok(url)
}

/// Loopback, private, link-local, CGNAT, unspecified, multicast, broadcast, documentation and reserved ranges.
pub fn ip_is_blocked(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let o = v.octets();
            v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_unspecified()
                || v.is_broadcast()
                || v.is_multicast()
                || v.is_documentation()
                || o[0] == 0
                || o[0] >= 240
                || (o[0] == 100 && (o[1] & 0xc0) == 64) // 100.64.0.0/10 CGNAT
                || (o[0] == 192 && o[1] == 0 && o[2] == 0) // 192.0.0.0/24
                || (o[0] == 198 && (o[1] & 0xfe) == 18) // 198.18.0.0/15 benchmarking
        }
        IpAddr::V6(v) => {
            if let Some(v4) = v.to_ipv4_mapped() {
                return ip_is_blocked(IpAddr::V4(v4));
            }
            let s = v.segments();
            v.is_loopback()
                || v.is_unspecified()
                || v.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00 // fc00::/7 unique local
                || (s[0] & 0xffc0) == 0xfe80 // fe80::/10 link local
                || (s[0] == 0x2001 && s[1] == 0x0db8) // documentation
                || (s[0] == 0x0064 && s[1] == 0xff9b) // NAT64 (could reach private v4)
        }
    }
}

/// Checks scheme and literal host. DNS answers are checked by [`GuardedResolver`].
pub fn check_url(url: &Url, allow_private: bool) -> Result<(), String> {
    match url.scheme() {
        "http" | "https" => {}
        _ => return Err("Only http(s) and webcal calendar links are supported.".into()),
    }
    if allow_private {
        return Ok(());
    }
    let blocked = || Err::<(), String>("That address points to this computer or a private network, which isn't allowed for calendar subscriptions.".into());
    match url.host() {
        Some(Host::Domain(d)) => {
            let d = d.trim_end_matches('.').to_ascii_lowercase();
            if d == "localhost" || d.ends_with(".localhost") || d.ends_with(".local") || d.ends_with(".internal") || d.ends_with(".home.arpa") || !d.contains('.') {
                return blocked();
            }
            // numeric forms the URL parser didn't normalize (e.g. "0x7f.1") are rejected outright
            if d.parse::<IpAddr>().is_ok() {
                return blocked();
            }
            Ok(())
        }
        Some(Host::Ipv4(ip)) => if ip_is_blocked(IpAddr::V4(ip)) { blocked() } else { Ok(()) },
        Some(Host::Ipv6(ip)) => if ip_is_blocked(IpAddr::V6(ip)) { blocked() } else { Ok(()) },
        None => Err("That doesn't look like a valid calendar URL.".into()),
    }
}

/// System resolver that drops private answers (so a public name can't rebind to 127.0.0.1).
struct GuardedResolver;
impl Resolve for GuardedResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0)).await?.collect();
            let ok: Vec<SocketAddr> = addrs.into_iter().filter(|a| !ip_is_blocked(a.ip())).collect();
            if ok.is_empty() {
                return Err("blocked: the host resolves only to private addresses".into());
            }
            Ok(Box::new(ok.into_iter()) as Addrs)
        })
    }
}

fn friendly(e: reqwest::Error) -> String {
    let e = e.without_url();
    if e.is_timeout() {
        return "The calendar server didn't respond within 20 seconds.".into();
    }
    if e.is_redirect() {
        return "The calendar link redirected too many times or to a blocked address.".into();
    }
    let msg = format!("{e}");
    let chain = {
        let mut s = String::new();
        let mut src: Option<&dyn std::error::Error> = std::error::Error::source(&e);
        while let Some(x) = src {
            s.push_str(&format!(" {x}"));
            src = x.source();
        }
        s
    };
    if chain.contains("blocked:") {
        return "That address points to this computer or a private network, which isn't allowed for calendar subscriptions.".into();
    }
    if e.is_connect() {
        return if chain.to_ascii_lowercase().contains("dns") || chain.contains("resolve") || chain.contains("No such host") {
            "Couldn't find that calendar server. Check the link and your connection.".into()
        } else {
            "Couldn't connect to the calendar server. Check your connection.".into()
        };
    }
    format!("Calendar request failed: {msg}")
}

pub async fn fetch(raw_url: &str, etag: Option<String>, last_modified: Option<String>, allow_private: bool) -> Result<IcsFetchResult, String> {
    let url = normalize_url(raw_url)?;
    check_url(&url, allow_private)?;
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let policy = reqwest::redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() >= MAX_REDIRECTS {
            attempt.error("too many redirects")
        } else if check_url(attempt.url(), allow_private).is_err() {
            attempt.error("blocked: redirect to a private address")
        } else {
            attempt.follow()
        }
    });
    let mut builder = reqwest::Client::builder()
        .user_agent(concat!("Monolith-Calendar/", env!("CARGO_PKG_VERSION")))
        .timeout(TIMEOUT)
        .connect_timeout(Duration::from_secs(10))
        .redirect(policy)
        .no_proxy();
    if !allow_private {
        builder = builder.dns_resolver(Arc::new(GuardedResolver));
    }
    let client = builder.build().map_err(friendly)?;
    let mut req = client.get(url).header("Accept", "text/calendar, text/plain;q=0.9, */*;q=0.5");
    if let Some(v) = etag.as_deref().filter(|s| !s.is_empty()).and_then(|s| HeaderValue::from_str(s).ok()) {
        req = req.header(IF_NONE_MATCH, v);
    }
    if let Some(v) = last_modified.as_deref().filter(|s| !s.is_empty()).and_then(|s| HeaderValue::from_str(s).ok()) {
        req = req.header(IF_MODIFIED_SINCE, v);
    }
    let mut resp = req.send().await.map_err(friendly)?;
    let status = resp.status().as_u16();
    let header = |r: &reqwest::Response, h| r.headers().get(h).and_then(|v: &HeaderValue| v.to_str().ok()).map(|s| s.to_string());
    let etag = header(&resp, ETAG);
    let last_modified = header(&resp, LAST_MODIFIED);
    if status == 304 || !(200..300).contains(&status) {
        return Ok(IcsFetchResult { status, body: String::new(), etag, last_modified });
    }
    if resp.content_length().is_some_and(|n| n as usize > MAX_BYTES) {
        return Err("The calendar is larger than 10 MB.".into());
    }
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(friendly)? {
        if buf.len() + chunk.len() > MAX_BYTES {
            return Err("The calendar is larger than 10 MB.".into());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(IcsFetchResult { status, body: String::from_utf8_lossy(&buf).into_owned(), etag, last_modified })
}

/// Host only, for logs (the path/query hold the token).
fn log_host(raw: &str) -> String {
    normalize_url(raw).ok().and_then(|u| u.host_str().map(|h| h.to_string())).unwrap_or_else(|| "invalid".into())
}

#[tauri::command]
pub async fn ics_fetch(url: String, etag: Option<String>, last_modified: Option<String>) -> Result<IcsFetchResult, String> {
    let allow_private = cfg!(debug_assertions);
    let host = log_host(&url);
    let res = fetch(&url, etag, last_modified, allow_private).await;
    match &res {
        Ok(r) => tracing::info!("ics fetch {host}: {} ({} bytes)", r.status, r.body.len()),
        Err(e) => tracing::warn!("ics fetch {host}: {e}"),
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn guard(u: &str, allow: bool) -> Result<(), String> {
        let url = normalize_url(u)?;
        check_url(&url, allow)
    }

    #[test]
    fn url_guard_schemes() {
        assert!(guard("https://calendar.example.com/feed.ics", false).is_ok());
        assert!(guard("http://calendar.example.com/feed.ics", false).is_ok());
        assert_eq!(normalize_url("webcal://calendar.example.com/a.ics").unwrap().as_str(), "https://calendar.example.com/a.ics");
        assert_eq!(normalize_url("WEBCALS://calendar.example.com/a.ics").unwrap().scheme(), "https");
        assert!(guard("file:///C:/Windows/win.ini", false).is_err());
        assert!(guard("file:///etc/passwd", true).is_err(), "file: is never allowed, even in debug");
        assert!(guard("ftp://calendar.example.com/a.ics", true).is_err());
        assert!(guard("javascript:alert(1)", true).is_err());
        assert!(guard("not a url", false).is_err());
        assert!(guard("https://john:pw@calendar.example.com/a.ics", true).is_err());
    }

    #[test]
    fn url_guard_blocks_private_hosts() {
        for u in [
            "http://localhost/a.ics", "http://LOCALHOST./a.ics", "http://api.localhost/a.ics", "http://printer.local/a.ics", "http://intranet/a.ics",
            "http://127.0.0.1:8080/a.ics", "http://127.1/a.ics", "http://0x7f000001/a.ics", "http://2130706433/a.ics", "http://0.0.0.0/a.ics",
            "http://10.1.2.3/a.ics", "http://172.16.0.1/a.ics", "http://192.168.1.10/a.ics", "http://169.254.169.254/latest/meta-data",
            "http://100.64.0.1/a.ics", "http://[::1]/a.ics", "http://[fd00::1]/a.ics", "http://[fe80::1]/a.ics", "http://[::ffff:127.0.0.1]/a.ics",
            "http://[::ffff:10.0.0.1]/a.ics", "http://metadata.google.internal/a.ics",
        ] {
            assert!(guard(u, false).is_err(), "should block {u}");
            assert!(guard(u, true).is_ok() || u.contains("intranet") , "debug builds allow private {u}");
        }
        assert!(guard("https://93.184.216.34/a.ics", false).is_ok());
        assert!(guard("https://[2606:4700::1111]/a.ics", false).is_ok());
    }

    #[test]
    fn ip_ranges() {
        assert!(ip_is_blocked("127.0.0.1".parse().unwrap()));
        assert!(ip_is_blocked("100.127.255.255".parse().unwrap()));
        assert!(!ip_is_blocked("100.128.0.1".parse().unwrap()));
        assert!(!ip_is_blocked("8.8.8.8".parse().unwrap()));
        assert!(ip_is_blocked("64:ff9b::7f00:1".parse().unwrap()));
        assert!(!ip_is_blocked("2001:4860:4860::8888".parse().unwrap()));
    }

    /// Minimal HTTP server: answers 304 when If-None-Match matches, else 200 + ETag; `/big` streams > 10 MB; `/redir` → `/feed.ics`.
    fn serve(n: usize) -> u16 {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for _ in 0..n {
                let (mut s, _) = match l.accept() { Ok(x) => x, Err(_) => return };
                let mut buf = [0u8; 4096];
                let k = s.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..k]).to_string();
                let path = req.split_whitespace().nth(1).unwrap_or("/").to_string();
                if path == "/big" {
                    let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/calendar\r\nConnection: close\r\n\r\n");
                    let chunk = vec![b'X'; 1 << 20];
                    for _ in 0..11 { if s.write_all(&chunk).is_err() { break; } }
                } else if path == "/redir" {
                    let _ = s.write_all(b"HTTP/1.1 302 Found\r\nLocation: /feed.ics\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                } else if req.to_ascii_lowercase().contains("if-none-match: \"v1\"") {
                    let _ = s.write_all(b"HTTP/1.1 304 Not Modified\r\nETag: \"v1\"\r\nConnection: close\r\n\r\n");
                } else {
                    let body = "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n";
                    let _ = s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/calendar\r\nETag: \"v1\"\r\nLast-Modified: Tue, 01 Dec 2026 00:00:00 GMT\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes());
                }
            }
        });
        port
    }

    #[tokio::test]
    async fn fetch_local_server() {
        let port = serve(6);
        let base = format!("http://127.0.0.1:{port}");
        // release-mode guard refuses loopback before any request
        assert!(fetch(&format!("{base}/feed.ics"), None, None, false).await.is_err());
        let r = fetch(&format!("{base}/feed.ics"), None, None, true).await.unwrap();
        assert_eq!(r.status, 200);
        assert!(r.body.starts_with("BEGIN:VCALENDAR"));
        assert_eq!(r.etag.as_deref(), Some("\"v1\""));
        assert!(r.last_modified.is_some());
        let r = fetch(&format!("{base}/feed.ics"), Some("\"v1\"".into()), None, true).await.unwrap();
        assert_eq!(r.status, 304);
        assert!(r.body.is_empty());
        let r = fetch(&format!("{base}/redir"), None, None, true).await.unwrap();
        assert_eq!(r.status, 200, "redirects are followed");
        let e = fetch(&format!("{base}/big"), None, None, true).await.unwrap_err();
        assert!(e.contains("10 MB"), "{e}");
        assert!(!e.contains("127.0.0.1"), "errors never echo the URL");
    }
}
