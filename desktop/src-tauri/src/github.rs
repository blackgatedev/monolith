//! GitHub integration (desktop/src/integrations/github).
//!
//! The access token lives in the OS keyring under [`TOKEN_KEY`] and never crosses into JS: every API
//! call goes through [`github_request`] / [`github_download`], which attach it here. Sign-in paths:
//! - OAuth **device flow** ([`github_device_start`] / [`github_device_poll`]): github.com/login/* has no
//!   CORS, so it has to run natively. No client secret is involved.
//! - **GitHub CLI** import ([`github_import_gh`]): runs `gh auth token` and stores the result.
//! - **Pasted** personal access token ([`github_set_token`]).
//!
//! Requests only go to `https://api.github.com`. Redirects (Actions log archives) may only land on
//! GitHub/Azure blob hosts, and reqwest drops the Authorization header when the host changes.
//! Nothing here logs a token or a request body.

use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::Duration;

use reqwest::header::{HeaderMap, HeaderName, HeaderValue, ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use serde::{Deserialize, Serialize};

use crate::secrets;
use crate::util::{AppResult, S};

pub const TOKEN_KEY: &str = "github.token";

/// Each Monolith workspace has its own GitHub sign-in. Personal (None) keeps [`TOKEN_KEY`]; a workspace uses
/// `github.token@ws:<id>`. JS sets this whenever the active workspace changes.
static WORKSPACE: std::sync::RwLock<Option<String>> = std::sync::RwLock::new(None);

fn token_key() -> String {
    match WORKSPACE.read().ok().and_then(|w| w.clone()) {
        Some(ws) => format!("{TOKEN_KEY}@ws:{ws}"),
        None => TOKEN_KEY.to_string(),
    }
}

pub fn valid_workspace(ws: &str) -> bool {
    (1..=128).contains(&ws.len()) && ws.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

#[tauri::command]
pub fn github_set_workspace(workspace: Option<String>) -> AppResult<()> {
    if let Some(ws) = &workspace {
        if !valid_workspace(ws) {
            return Err("Invalid workspace id.".into());
        }
    }
    *WORKSPACE.write().map_err(|_| "Workspace lock poisoned.".to_string())? = workspace;
    Ok(())
}
const API: &str = "https://api.github.com";
const MAX_BYTES: usize = 25 * 1024 * 1024;
const MAX_DOWNLOAD: usize = 200 * 1024 * 1024;
const UA: &str = concat!("Monolith-Desktop/", env!("CARGO_PKG_VERSION"));

/// Headers JS may set. Authorization is always ours.
const ALLOWED_REQ_HEADERS: &[&str] = &["accept", "if-none-match", "if-modified-since", "content-type", "x-github-api-version"];
/// Headers handed back to JS (caching, paging, rate limit, scopes).
const RETURNED_HEADERS: &[&str] = &[
    "etag", "link", "last-modified", "content-type", "x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset",
    "x-ratelimit-used", "x-ratelimit-resource", "x-oauth-scopes", "x-accepted-oauth-scopes", "x-github-sso", "retry-after",
];

fn ensure_crypto() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

/// Hosts a redirect may land on (log archives, release assets, raw content).
pub fn redirect_host_ok(host: &str) -> bool {
    let h = host.trim_end_matches('.').to_ascii_lowercase();
    h == "api.github.com"
        || h == "github.com"
        || h.ends_with(".githubusercontent.com")
        || h.ends_with(".github.com")
        || h.ends_with(".blob.core.windows.net")
}

fn client() -> AppResult<&'static reqwest::Client> {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    if let Some(c) = C.get() {
        return Ok(c);
    }
    ensure_crypto();
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        let ok = attempt.url().scheme() == "https" && attempt.url().host_str().is_some_and(redirect_host_ok);
        if attempt.previous().len() >= 8 {
            attempt.error("too many redirects")
        } else if ok {
            attempt.follow()
        } else {
            attempt.error("redirect to an unexpected host")
        }
    });
    let c = reqwest::Client::builder()
        .user_agent(UA)
        .timeout(Duration::from_secs(60))
        .connect_timeout(Duration::from_secs(12))
        .redirect(policy)
        .build()
        .map_err(|e| e.without_url().to_string())?;
    Ok(C.get_or_init(|| c))
}

/// `/repos/x/y` or `https://api.github.com/repos/x/y` → full API URL. Anything else is refused.
pub fn api_url(path: &str) -> AppResult<String> {
    let p = path.trim();
    let full = if let Some(rest) = p.strip_prefix(API) {
        format!("{API}{rest}")
    } else if p.starts_with('/') && !p.starts_with("//") {
        format!("{API}{p}")
    } else {
        return Err("Only api.github.com paths are allowed.".into());
    };
    let url = url::Url::parse(&full).map_err(|_| "Invalid GitHub API path.".to_string())?;
    if url.host_str() != Some("api.github.com") || url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Err("Only api.github.com paths are allowed.".into());
    }
    Ok(url.to_string())
}

pub fn valid_token(t: &str) -> bool {
    let t = t.trim();
    (20..=512).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.')
}

async fn token() -> AppResult<String> {
    let t = tauri::async_runtime::spawn_blocking(|| secrets::get(&token_key())).await.s()??;
    t.ok_or_else(|| "Not signed in to GitHub.".to_string())
}

async fn store_token(t: String) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || secrets::set(&token_key(), t.trim())).await.s()?
}

fn friendly(e: reqwest::Error) -> String {
    let e = e.without_url();
    if e.is_timeout() {
        "GitHub didn't respond in time.".into()
    } else if e.is_connect() {
        "Couldn't reach GitHub. Check your connection.".into()
    } else if e.is_redirect() {
        "GitHub redirected to an unexpected address.".into()
    } else {
        format!("GitHub request failed: {e}")
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhRequest {
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub body: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GhResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: String,
}

fn build(req: &GhRequest, tok: &str) -> AppResult<reqwest::RequestBuilder> {
    let url = api_url(&req.path)?;
    let method = match req.method.to_ascii_uppercase().as_str() {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        "PATCH" => reqwest::Method::PATCH,
        "PUT" => reqwest::Method::PUT,
        "DELETE" => reqwest::Method::DELETE,
        _ => return Err("Unsupported method.".into()),
    };
    let mut h = HeaderMap::new();
    h.insert(ACCEPT, HeaderValue::from_static("application/vnd.github+json"));
    h.insert(HeaderName::from_static("x-github-api-version"), HeaderValue::from_static("2022-11-28"));
    for (k, v) in &req.headers {
        let k = k.to_ascii_lowercase();
        if !ALLOWED_REQ_HEADERS.contains(&k.as_str()) {
            continue;
        }
        if let (Ok(n), Ok(v)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(v)) {
            h.insert(n, v);
        }
    }
    let mut auth = HeaderValue::from_str(&format!("Bearer {tok}")).map_err(|_| "Stored GitHub token is malformed.".to_string())?;
    auth.set_sensitive(true);
    h.insert(AUTHORIZATION, auth);
    let mut rb = client()?.request(method, url).headers(h);
    if let Some(b) = &req.body {
        if !req.headers.keys().any(|k| k.eq_ignore_ascii_case("content-type")) {
            rb = rb.header(CONTENT_TYPE, "application/json");
        }
        rb = rb.body(b.clone());
    }
    Ok(rb)
}

fn pick_headers(h: &HeaderMap) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for name in RETURNED_HEADERS {
        if let Some(v) = h.get(*name).and_then(|v| v.to_str().ok()) {
            out.insert((*name).to_string(), v.to_string());
        }
    }
    out
}

async fn read_capped(mut resp: reqwest::Response, cap: usize) -> AppResult<Vec<u8>> {
    if resp.content_length().is_some_and(|n| n as usize > cap) {
        return Err("The GitHub response is too large.".into());
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(friendly)? {
        if buf.len() + chunk.len() > cap {
            return Err("The GitHub response is too large.".into());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

/// REST/GraphQL proxy. Non-2xx statuses are returned (not errors) so JS can handle 304/404/422.
#[tauri::command]
pub async fn github_request(req: GhRequest) -> AppResult<GhResponse> {
    let tok = token().await?;
    let resp = build(&req, &tok)?.send().await.map_err(friendly)?;
    let status = resp.status().as_u16();
    let headers = pick_headers(resp.headers());
    let body = if status == 304 { Vec::new() } else { read_capped(resp, MAX_BYTES).await? };
    Ok(GhResponse { status, headers, body: String::from_utf8_lossy(&body).into_owned() })
}

/// Binary GET (Actions log archives, file contents). Follows redirects to blob storage.
#[tauri::command]
pub async fn github_download(path: String) -> AppResult<tauri::ipc::Response> {
    let tok = token().await?;
    let req = GhRequest { method: "GET".into(), path, headers: HashMap::new(), body: None };
    let resp = build(&req, &tok)?.send().await.map_err(friendly)?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(format!("GitHub returned {status}."));
    }
    Ok(tauri::ipc::Response::new(read_capped(resp, MAX_DOWNLOAD).await?))
}

#[tauri::command]
pub async fn github_has_token() -> AppResult<bool> {
    Ok(token().await.is_ok())
}

/// Store a pasted personal access token.
#[tauri::command]
pub async fn github_set_token(token: String) -> AppResult<()> {
    if !valid_token(&token) {
        return Err("That doesn't look like a GitHub token.".into());
    }
    store_token(token).await
}

#[tauri::command]
pub async fn github_sign_out() -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(|| secrets::delete(&token_key())).await.s()?
}

// ── GitHub CLI import ──────────────────────────────────────────────────────

fn gh_candidates() -> Vec<std::path::PathBuf> {
    let mut v = vec![std::path::PathBuf::from(if cfg!(windows) { "gh.exe" } else { "gh" })];
    if cfg!(windows) {
        for var in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
            if let Ok(base) = std::env::var(var) {
                v.push(std::path::Path::new(&base).join("GitHub CLI").join("gh.exe"));
                v.push(std::path::Path::new(&base).join("Programs").join("GitHub CLI").join("gh.exe"));
            }
        }
    } else {
        for p in ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"] {
            v.push(p.into());
        }
    }
    v
}

fn run_gh_token() -> AppResult<String> {
    let mut last = "The GitHub CLI (gh) isn't installed.".to_string();
    for exe in gh_candidates() {
        let mut cmd = std::process::Command::new(&exe);
        cmd.args(["auth", "token", "--hostname", "github.com"]).stdin(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        match cmd.output() {
            Ok(out) if out.status.success() => {
                let t = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if valid_token(&t) {
                    return Ok(t);
                }
                last = "The GitHub CLI didn't return a token.".into();
            }
            Ok(_) => {
                return Err("The GitHub CLI isn't signed in. Run `gh auth login` first.".into());
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => last = "Couldn't run the GitHub CLI.".into(),
        }
    }
    Err(last)
}

/// Copies the GitHub CLI's token into the keyring. Returns nothing: the token stays native.
#[tauri::command]
pub async fn github_import_gh() -> AppResult<()> {
    let t = tauri::async_runtime::spawn_blocking(run_gh_token).await.s()??;
    store_token(t).await
}

/// Whether `gh` is installed and signed in (without reading the token into JS).
#[tauri::command]
pub async fn github_gh_available() -> AppResult<bool> {
    Ok(tauri::async_runtime::spawn_blocking(run_gh_token).await.s()?.is_ok())
}

// ── OAuth device flow ──────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStart {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevicePoll {
    /// ok | pending | slow_down | expired | denied | error
    pub status: String,
    pub interval: Option<u64>,
    pub message: Option<String>,
}

fn valid_client_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
}

async fn login_post(path: &str, form: &[(&str, &str)]) -> AppResult<serde_json::Value> {
    let body: String = url::form_urlencoded::Serializer::new(String::new()).extend_pairs(form.iter()).finish();
    let resp = client()?
        .post(format!("https://github.com/login/{path}"))
        .header(ACCEPT, "application/json")
        .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(friendly)?;
    let status = resp.status().as_u16();
    let body = read_capped(resp, 64 * 1024).await?;
    let v: serde_json::Value = serde_json::from_slice(&body).map_err(|_| format!("GitHub sign-in returned {status}."))?;
    Ok(v)
}

#[tauri::command]
pub async fn github_device_start(client_id: String, scope: String) -> AppResult<DeviceStart> {
    if !valid_client_id(&client_id) {
        return Err("The GitHub OAuth client ID is invalid.".into());
    }
    let v = login_post("device/code", &[("client_id", &client_id), ("scope", &scope)]).await?;
    if let Some(err) = v.get("error").and_then(|e| e.as_str()) {
        let desc = v.get("error_description").and_then(|e| e.as_str()).unwrap_or(err);
        return Err(if err == "device_flow_disabled" {
            "Device flow isn't enabled for this OAuth App.".into()
        } else {
            desc.to_string()
        });
    }
    serde_json::from_value::<DeviceStartRaw>(v)
        .map(|r| DeviceStart { device_code: r.device_code, user_code: r.user_code, verification_uri: r.verification_uri, expires_in: r.expires_in, interval: r.interval.max(5) })
        .map_err(|_| "Unexpected response from GitHub.".to_string())
}

#[derive(Deserialize)]
struct DeviceStartRaw {
    device_code: String,
    user_code: String,
    verification_uri: String,
    expires_in: u64,
    #[serde(default = "five")]
    interval: u64,
}
fn five() -> u64 {
    5
}

/// One poll. On success the token goes straight into the keyring.
#[tauri::command]
pub async fn github_device_poll(client_id: String, device_code: String) -> AppResult<DevicePoll> {
    if !valid_client_id(&client_id) {
        return Err("The GitHub OAuth client ID is invalid.".into());
    }
    let v = login_post(
        "oauth/access_token",
        &[("client_id", &client_id), ("device_code", &device_code), ("grant_type", "urn:ietf:params:oauth:grant-type:device_code")],
    )
    .await?;
    if let Some(t) = v.get("access_token").and_then(|t| t.as_str()) {
        if !valid_token(t) {
            return Ok(DevicePoll { status: "error".into(), interval: None, message: Some("GitHub returned an unexpected token.".into()) });
        }
        store_token(t.to_string()).await?;
        return Ok(DevicePoll { status: "ok".into(), interval: None, message: None });
    }
    let err = v.get("error").and_then(|e| e.as_str()).unwrap_or("error");
    let interval = v.get("interval").and_then(|i| i.as_u64());
    let (status, message) = match err {
        "authorization_pending" => ("pending", None),
        "slow_down" => ("slow_down", None),
        "expired_token" => ("expired", Some("The code expired. Start again.")),
        "access_denied" => ("denied", Some("Sign-in was cancelled.")),
        _ => ("error", v.get("error_description").and_then(|e| e.as_str())),
    };
    Ok(DevicePoll { status: status.into(), interval, message: message.map(|s| s.to_string()) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn api_paths() {
        assert_eq!(api_url("/repos/blackgatedev/monolith").unwrap(), "https://api.github.com/repos/blackgatedev/monolith");
        assert_eq!(api_url("https://api.github.com/graphql").unwrap(), "https://api.github.com/graphql");
        assert!(api_url("https://evil.example.com/x").is_err());
        assert!(api_url("//evil.example.com/x").is_err());
        assert!(api_url("https://api.github.com.evil.example.com/x").is_err());
        assert!(api_url("https://api.github.com@evil.example.com/x").is_err());
        assert!(api_url("repos/x").is_err());
    }

    #[test]
    fn redirect_hosts() {
        assert!(redirect_host_ok("pipelines.actions.githubusercontent.com"));
        assert!(redirect_host_ok("productionresultssa0.blob.core.windows.net"));
        assert!(redirect_host_ok("codeload.github.com"));
        assert!(!redirect_host_ok("example.com"));
        assert!(!redirect_host_ok("githubusercontent.com.example.com"));
    }

    #[test]
    fn tokens() {
        assert!(valid_token("ghp_0123456789abcdefghijABCDEFGHIJ012345"));
        assert!(valid_token("github_pat_11AAAAAAA0123456789_abcdefghijklmnopqrstuvwxyz"));
        assert!(!valid_token("short"));
        assert!(!valid_token("ghp_has space 0123456789abcdefghij"));
        assert!(!valid_token("ghp_newline\n0123456789abcdefghij"));
    }
}
