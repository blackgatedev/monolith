//! OneDrive integration through the OneDrive desktop client's local sync folder (`bridge.onedrive`).
//!
//! No Microsoft Graph / OAuth: Windows ships the OneDrive client, which mirrors the cloud into a
//! local folder and handles Files On-Demand (reading a cloud-only placeholder downloads it). So the
//! integration is a guarded file browser plus read / atomic write / change polling over that folder.
//! macOS works the same way with the OneDrive app for Mac: it syncs through File Provider into
//! `~/Library/CloudStorage/OneDrive-*`, and a cloud-only file is a "dataless" file there.
//!
//! SECURITY: the webview may only touch files inside a detected OneDrive root. Every path argument
//! is canonicalized (symlinks / junctions / `..` resolved) and must lie inside a canonicalized root;
//! writes resolve the parent directory the same way and only accept a plain file name. Opening a file
//! with the default app refuses executables and scripts.

use crate::util::{AppResult, S};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// Largest file `onedrive_read` hands to the webview.
pub const MAX_READ_BYTES: u64 = 50 * 1024 * 1024;
/// Largest file `onedrive_write` accepts.
pub const MAX_WRITE_BYTES: usize = 50 * 1024 * 1024;
const POLL_EVERY: Duration = Duration::from_secs(3);
pub const CHANGED_EVENT: &str = "onedrive://changed";

/// Never launched with the default app (they would run code).
const BLOCKED_OPEN_EXTS: &[&str] = &[
    "exe", "com", "bat", "cmd", "msi", "msix", "msp", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta",
    "scr", "pif", "cpl", "lnk", "url", "reg", "inf", "jar", "dll", "sys", "appx", "appxbundle", "application",
    "gadget", "msc", "sct", "shb", "shs", "ws", "xbap", "library-ms", "settingcontent-ms", "sh", "app", "command",
];

/// macOS only: installers, Terminal launchers, Automator and script bundles.
#[cfg(target_os = "macos")]
const BLOCKED_OPEN_EXTS_MAC: &[&str] = &["pkg", "mpkg", "tool", "terminal", "workflow", "action", "scpt", "scptd", "osax", "prefpane"];

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OneDriveRoot {
    /// Stable id for the UI ("personal", "business1", "env:onedrive"…).
    pub id: String,
    /// "Personal", the business account's display name, or a SharePoint library's folder name.
    pub label: String,
    /// "personal" | "business" | "sharepoint"
    pub kind: &'static str,
    pub path: String,
    /// SharePoint: the organization the library belongs to (UI groups roots by it).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OneDriveEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime: i64,
    /// Lowercase extension without the dot ("" for folders / none).
    pub ext: String,
    /// Files On-Demand placeholder whose bytes are only in the cloud (reading downloads it).
    pub cloud_only: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OneDriveStat {
    pub path: String,
    pub exists: bool,
    pub size: u64,
    pub mtime: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedPayload {
    pub path: String,
    pub mtime: i64,
    pub size: u64,
    pub exists: bool,
}

/// Managed state: the watched (linked) files and their last seen (mtime, size).
#[derive(Default)]
pub struct OneDrive {
    watched: parking_lot::Mutex<HashMap<PathBuf, Option<(i64, u64)>>>,
    poller: AtomicBool,
}

// ── Root detection ─────────────────────────────────────────────────────────

/// OneDrive sync roots on this machine, deduplicated by canonical path. Windows: env vars + the
/// OneDrive client's registry accounts. macOS: the OneDrive folders under `~/Library/CloudStorage`.
pub fn detect_roots() -> Vec<OneDriveRoot> {
    let mut found: Vec<OneDriveRoot> = Vec::new();
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME") {
        mac_roots(&mut found, Path::new(&home));
    }
    #[cfg(windows)]
    {
        for (sub, id) in std::iter::once(("Personal".to_string(), "personal".to_string()))
            .chain((1..=9).map(|i| (format!("Business{i}"), format!("business{i}"))))
        {
            let key = format!(r"Software\Microsoft\OneDrive\Accounts\{sub}");
            let Some(folder) = win::reg_string(&key, "UserFolder") else { continue };
            let business = sub.starts_with("Business");
            let label = if business {
                win::reg_string(&key, "DisplayName").filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "Work or school".into())
            } else {
                "Personal".into()
            };
            push_root(&mut found, id.clone(), label, if business { "business" } else { "personal" }, &folder, None);
            if business {
                sharepoint_roots(&mut found, &key, &id);
            }
        }
        for (var, kind) in [("OneDriveConsumer", "personal"), ("OneDriveCommercial", "business"), ("OneDrive", "personal")] {
            if let Ok(v) = std::env::var(var) {
                let label = if kind == "business" { "Work or school" } else { "Personal" };
                push_root(&mut found, format!("env:{}", var.to_ascii_lowercase()), label.into(), kind, &v, None);
            }
        }
    }
    // Dev/QA only: point the integration at a scratch folder instead of the real OneDrive.
    #[cfg(debug_assertions)]
    if let Ok(v) = std::env::var("MONOLITH_ONEDRIVE_ROOT") {
        push_root(&mut found, "dev".into(), "Dev folder".into(), "personal", &v, None);
    }
    found
}

/// SharePoint / Teams libraries synced by a business account. They live outside the "OneDrive - Org" folder
/// (typically `%USERPROFILE%\<Org>\<Site - Library>`): `Accounts\BusinessN\Tenants\<Org>` has one value per
/// synced folder (the value NAME is the path), and `ScopeIdToMountPointPathCache` maps scope ids to mount paths.
/// Shortcuts added to "My files" already sit inside the OneDrive root and are skipped as nested.
#[cfg(windows)]
fn sharepoint_roots(found: &mut Vec<OneDriveRoot>, account_key: &str, account_id: &str) {
    let tenants = format!(r"{account_key}\Tenants");
    for org in win::reg_subkeys(&tenants) {
        for (name, _) in win::reg_values(&format!(r"{tenants}\{org}")) {
            let id = format!("sp:{account_id}:{}", name.to_lowercase());
            push_root(found, id, folder_label(&name), "sharepoint", &name, Some(org.clone()));
        }
    }
    let org_fallback = win::reg_string(account_key, "DisplayName").filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "SharePoint".into());
    for (scope, data) in win::reg_values(&format!(r"{account_key}\ScopeIdToMountPointPathCache")) {
        let Some(path) = data else { continue };
        // the org is the folder above the library when it isn't known from Tenants
        let org = Path::new(&path).parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| org_fallback.clone());
        let id = format!("sp:{account_id}:{}", scope.to_lowercase());
        push_root(found, id, folder_label(&path), "sharepoint", &path, Some(org));
    }
}

/// OneDrive for Mac (File Provider) keeps one folder per account in `~/Library/CloudStorage`:
/// `OneDrive-Personal`, `OneDrive-<Organisation>` for work or school, and
/// `OneDrive-SharedLibraries-<Organisation>` holding one folder per synced SharePoint / Teams library.
/// Installs from before File Provider used `~/OneDrive` and `~/OneDrive - <Organisation>`; where both
/// exist the old ones are links into CloudStorage and drop out as duplicates.
#[cfg(any(target_os = "macos", test))]
fn mac_roots(found: &mut Vec<OneDriveRoot>, home: &Path) {
    let dirs = |p: &Path| -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(p)
            .map(|rd| rd.flatten().filter(|e| e.path().is_dir()).map(|e| e.file_name().to_string_lossy().to_string()).collect())
            .unwrap_or_default();
        v.sort();
        v
    };
    let mut business = 0;
    let mut add_account = |found: &mut Vec<OneDriveRoot>, path: PathBuf, org: Option<&str>| {
        let raw = path.to_string_lossy().to_string();
        match org.map(str::trim).filter(|o| !o.is_empty() && !o.eq_ignore_ascii_case("personal")) {
            None => push_root(found, "personal".into(), "Personal".into(), "personal", &raw, None),
            Some(org) => {
                let before = found.len();
                push_root(found, format!("business{}", business + 1), org.to_string(), "business", &raw, None);
                if found.len() > before {
                    business += 1;
                }
            }
        }
    };
    let storage = home.join("Library").join("CloudStorage");
    for name in dirs(&storage) {
        if let Some(org) = name.strip_prefix("OneDrive-SharedLibraries-") {
            for library in dirs(&storage.join(&name)) {
                let path = storage.join(&name).join(&library).to_string_lossy().to_string();
                let id = format!("sp:{}:{}", org.to_lowercase(), library.to_lowercase());
                push_root(found, id, folder_label(&library), "sharepoint", &path, Some(org.to_string()));
            }
        } else if name == "OneDrive" {
            add_account(found, storage.join(&name), None);
        } else if let Some(org) = name.strip_prefix("OneDrive-") {
            add_account(found, storage.join(&name), Some(org));
        }
    }
    for name in dirs(home) {
        if name == "OneDrive" {
            add_account(found, home.join(&name), None);
        } else if let Some(org) = name.strip_prefix("OneDrive - ") {
            add_account(found, home.join(&name), Some(org));
        }
    }
}

#[cfg_attr(not(any(windows, target_os = "macos", test)), allow(dead_code))]
fn folder_label(path: &str) -> String {
    Path::new(path.trim()).file_name().map(|n| n.to_string_lossy().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| "Library".into())
}

fn push_root(out: &mut Vec<OneDriveRoot>, id: String, label: String, kind: &'static str, raw: &str, group: Option<String>) {
    let raw = raw.trim();
    if raw.is_empty() {
        return;
    }
    let Ok(canon) = std::fs::canonicalize(raw) else { return };
    if !canon.is_dir() {
        return;
    }
    // duplicates, and folders nested inside a known root (already reachable from it)
    if out.iter().any(|r| std::fs::canonicalize(&r.path).map(|rc| canon.starts_with(&rc)).unwrap_or(false)) {
        return;
    }
    out.push(OneDriveRoot { id, label, kind, path: display_path(&canon), group });
}

/// Canonical roots used for containment checks.
fn canonical_roots(roots: &[OneDriveRoot]) -> Vec<PathBuf> {
    roots.iter().filter_map(|r| std::fs::canonicalize(&r.path).ok()).collect()
}

#[cfg(windows)]
mod win {
    use std::ffi::c_void;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegEnumKeyExW, RegEnumValueW, RegGetValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_READ, REG_EXPAND_SZ, REG_SZ, RRF_RT_REG_SZ,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn from_wide(buf: &[u16]) -> String {
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end])
    }

    struct Key(HKEY);
    impl Drop for Key {
        fn drop(&mut self) {
            unsafe { RegCloseKey(self.0) };
        }
    }
    fn open(key: &str) -> Option<Key> {
        let k = wide(key);
        let mut h: HKEY = std::ptr::null_mut();
        let rc = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, k.as_ptr(), 0, KEY_READ, &mut h) };
        (rc == 0).then_some(Key(h))
    }

    /// Names of the subkeys of an HKCU key.
    pub fn reg_subkeys(key: &str) -> Vec<String> {
        let Some(k) = open(key) else { return vec![] };
        let mut out = Vec::new();
        for i in 0..256u32 {
            let mut name = [0u16; 512];
            let mut len = name.len() as u32;
            let rc = unsafe { RegEnumKeyExW(k.0, i, name.as_mut_ptr(), &mut len, std::ptr::null(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut()) };
            if rc != 0 {
                break;
            }
            out.push(from_wide(&name[..len as usize]));
        }
        out
    }

    /// (value name, string data when REG_SZ / REG_EXPAND_SZ) of an HKCU key.
    pub fn reg_values(key: &str) -> Vec<(String, Option<String>)> {
        let Some(k) = open(key) else { return vec![] };
        let mut out = Vec::new();
        for i in 0..1024u32 {
            let mut name = vec![0u16; 2048];
            let mut nlen = name.len() as u32;
            let mut data = vec![0u8; 8192];
            let mut dlen = data.len() as u32;
            let mut ty = 0u32;
            let rc = unsafe { RegEnumValueW(k.0, i, name.as_mut_ptr(), &mut nlen, std::ptr::null(), &mut ty, data.as_mut_ptr(), &mut dlen) };
            if rc == 259 {
                break; // ERROR_NO_MORE_ITEMS
            }
            if rc != 0 {
                continue; // e.g. ERROR_MORE_DATA for an oversized value: skip it
            }
            let s = (ty == REG_SZ || ty == REG_EXPAND_SZ).then(|| {
                let w: Vec<u16> = data[..dlen as usize].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                from_wide(&w)
            });
            out.push((from_wide(&name[..nlen as usize]), s.filter(|s| !s.trim().is_empty())));
        }
        out
    }

    /// HKCU string value, or None.
    pub fn reg_string(key: &str, value: &str) -> Option<String> {
        let (k, v) = (wide(key), wide(value));
        let mut size = 0u32;
        let rc = unsafe { RegGetValueW(HKEY_CURRENT_USER, k.as_ptr(), v.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), std::ptr::null_mut(), &mut size) };
        if rc != 0 || size < 2 {
            return None;
        }
        let mut buf = vec![0u16; (size as usize).div_ceil(2)];
        let rc = unsafe {
            RegGetValueW(HKEY_CURRENT_USER, k.as_ptr(), v.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr() as *mut c_void, &mut size)
        };
        if rc != 0 {
            return None;
        }
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let s = String::from_utf16_lossy(&buf[..end]);
        (!s.trim().is_empty()).then_some(s)
    }
}

// ── Path guard ─────────────────────────────────────────────────────────────

/// `\\?\C:\x` → `C:\x` (keeps `\\?\UNC\…` as `\\…`). Paths shown to / received from JS use this form.
pub fn display_path(p: &Path) -> String {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        s.to_string()
    }
}

fn is_inside(p: &Path, roots: &[PathBuf]) -> bool {
    roots.iter().any(|r| p.starts_with(r))
}

/// Canonicalize an existing path and require it to be inside one of `roots` (already canonical).
/// Symlinks / junctions are resolved first, so a link pointing outside a root is rejected.
pub fn resolve_existing(roots: &[PathBuf], raw: &str) -> AppResult<PathBuf> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err("empty path".into());
    }
    let p = Path::new(raw);
    if !p.is_absolute() {
        return Err("path must be absolute".into());
    }
    let canon = std::fs::canonicalize(p).map_err(|_| "That file or folder doesn’t exist anymore.".to_string())?;
    if !is_inside(&canon, roots) {
        return Err("Path is outside your OneDrive folder.".into());
    }
    Ok(canon)
}

/// Target for a write: the parent must exist inside a root, the file name must be a plain name
/// (no separators, `..`, ADS `:`), and an existing target must itself resolve inside a root
/// (a symlinked file can't redirect the write elsewhere).
pub fn resolve_for_write(roots: &[PathBuf], raw: &str) -> AppResult<PathBuf> {
    let p = Path::new(raw.trim());
    if !p.is_absolute() {
        return Err("path must be absolute".into());
    }
    if p.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
        return Err("invalid path".into());
    }
    let name = p.file_name().and_then(|n| n.to_str()).ok_or("invalid file name")?;
    if name.is_empty() || name.contains(['/', '\\', ':', '\0']) || name == "." || name == ".." {
        return Err("invalid file name".into());
    }
    let parent = p.parent().ok_or("invalid path")?;
    let parent = resolve_existing(roots, &parent.to_string_lossy())?;
    if !parent.is_dir() {
        return Err("parent is not a folder".into());
    }
    let target = parent.join(name);
    if let Ok(meta) = std::fs::symlink_metadata(&target) {
        if meta.is_dir() {
            return Err("a folder with that name exists".into());
        }
        let canon = std::fs::canonicalize(&target).map_err(|_| "invalid path".to_string())?;
        if !is_inside(&canon, roots) {
            return Err("Path is outside your OneDrive folder.".into());
        }
        return Ok(canon);
    }
    Ok(target)
}

// ── Core operations (root-injected, so tests never touch the real OneDrive) ─

fn mtime_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64).unwrap_or(0)
}

#[cfg(windows)]
fn attrs(meta: &std::fs::Metadata) -> u32 {
    use std::os::windows::fs::MetadataExt;
    meta.file_attributes()
}
/// macOS file flags mapped onto the attribute bits used below.
#[cfg(target_os = "macos")]
fn attrs(meta: &std::fs::Metadata) -> u32 {
    use std::os::macos::fs::MetadataExt;
    const UF_HIDDEN: u32 = 0x8000;
    /// File Provider placeholder: the bytes are only in the cloud, and reading the file downloads them.
    const SF_DATALESS: u32 = 0x4000_0000;
    let flags = meta.st_flags();
    let mut a = 0;
    if flags & UF_HIDDEN != 0 {
        a |= ATTR_HIDDEN;
    }
    if flags & SF_DATALESS != 0 {
        a |= ATTR_RECALL_ON_DATA_ACCESS;
    }
    a
}
#[cfg(not(any(windows, target_os = "macos")))]
fn attrs(_meta: &std::fs::Metadata) -> u32 {
    0
}
const ATTR_HIDDEN: u32 = 0x2;
const ATTR_SYSTEM: u32 = 0x4;
const ATTR_OFFLINE: u32 = 0x1000;
const ATTR_RECALL_ON_OPEN: u32 = 0x40000;
const ATTR_RECALL_ON_DATA_ACCESS: u32 = 0x400000;

fn skip_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    name.starts_with('.') || name.starts_with("~$") || lower == "desktop.ini" || lower == "thumbs.db" || lower.ends_with(".tmp")
}

pub fn list_dir(roots: &[PathBuf], raw: &str) -> AppResult<Vec<OneDriveEntry>> {
    let dir = resolve_existing(roots, raw)?;
    if !dir.is_dir() {
        return Err("not a folder".into());
    }
    let mut out = Vec::new();
    for ent in std::fs::read_dir(&dir).s()?.flatten() {
        let name = ent.file_name().to_string_lossy().to_string();
        if skip_name(&name) {
            continue;
        }
        let Ok(meta) = ent.metadata() else { continue };
        let a = attrs(&meta);
        if a & (ATTR_HIDDEN | ATTR_SYSTEM) != 0 {
            continue;
        }
        // Symlinks / junctions are listed only when they resolve inside a root.
        if meta.file_type().is_symlink() {
            match std::fs::canonicalize(ent.path()) {
                Ok(c) if is_inside(&c, roots) => {}
                _ => continue,
            }
        }
        let is_dir = ent.path().is_dir();
        let ext = if is_dir { String::new() } else { Path::new(&name).extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default() };
        out.push(OneDriveEntry {
            path: display_path(&dir.join(&name)),
            name,
            is_dir,
            size: if is_dir { 0 } else { meta.len() },
            mtime: mtime_ms(&meta),
            ext,
            cloud_only: !is_dir && a & (ATTR_OFFLINE | ATTR_RECALL_ON_OPEN | ATTR_RECALL_ON_DATA_ACCESS) != 0,
        });
    }
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

pub fn read_file(roots: &[PathBuf], raw: &str) -> AppResult<Vec<u8>> {
    let p = resolve_existing(roots, raw)?;
    let meta = std::fs::metadata(&p).s()?;
    if !meta.is_file() {
        return Err("not a file".into());
    }
    if meta.len() > MAX_READ_BYTES {
        return Err(format!("That file is too large to open in Monolith (limit {} MB).", MAX_READ_BYTES / 1024 / 1024));
    }
    std::fs::read(&p).s()
}

pub fn stat_file(roots: &[PathBuf], raw: &str) -> AppResult<OneDriveStat> {
    if Path::new(raw.trim()).exists() {
        let p = resolve_existing(roots, raw)?;
        let meta = std::fs::metadata(&p).s()?;
        return Ok(OneDriveStat { path: display_path(&p), exists: true, size: meta.len(), mtime: mtime_ms(&meta) });
    }
    // Missing: still only answer for locations inside OneDrive.
    let target = resolve_for_write(roots, raw)?;
    Ok(OneDriveStat { path: display_path(&target), exists: false, size: 0, mtime: 0 })
}

/// Atomic write: temp file in the same folder, flush, then rename over the target.
pub fn write_file(roots: &[PathBuf], raw: &str, bytes: &[u8]) -> AppResult<OneDriveStat> {
    if bytes.len() > MAX_WRITE_BYTES {
        return Err("file too large".into());
    }
    let target = resolve_for_write(roots, raw)?;
    let parent = target.parent().ok_or("invalid path")?;
    let tmp = parent.join(format!(".~monolith-{}.tmp", crate::util::new_id().replace(['-', '_'], "")));
    let res = (|| -> std::io::Result<()> {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, &target)
    })();
    if let Err(e) = res {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Couldn’t save to OneDrive: {e}"));
    }
    let meta = std::fs::metadata(&target).s()?;
    Ok(OneDriveStat { path: display_path(&target), exists: true, size: meta.len(), mtime: mtime_ms(&meta) })
}

pub fn open_allowed(p: &Path) -> bool {
    let ext = p.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    #[cfg(target_os = "macos")]
    if BLOCKED_OPEN_EXTS_MAC.contains(&ext.as_str()) {
        return false;
    }
    !BLOCKED_OPEN_EXTS.contains(&ext.as_str())
}

fn current_roots() -> Vec<PathBuf> {
    canonical_roots(&detect_roots())
}

fn raw_body(request: &Request<'_>) -> AppResult<Vec<u8>> {
    match request.body() {
        InvokeBody::Raw(b) => Ok(b.clone()),
        InvokeBody::Json(serde_json::Value::Array(a)) => Ok(a.iter().map(|v| v.as_u64().unwrap_or(0) as u8).collect()),
        _ => Err("expected a raw byte body".into()),
    }
}

fn header_path(request: &Request<'_>) -> AppResult<String> {
    let v = request.headers().get("x-monolith-path").ok_or("missing path")?;
    percent_encoding::percent_decode(v.as_bytes()).decode_utf8().map(|s| s.to_string()).s()
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f).await.s()?
}

fn state<R: Runtime>(app: &AppHandle<R>) -> Arc<OneDrive> {
    if app.try_state::<Arc<OneDrive>>().is_none() {
        app.manage(Arc::new(OneDrive::default()));
    }
    app.state::<Arc<OneDrive>>().inner().clone()
}

// ── Commands ───────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn onedrive_roots() -> AppResult<Vec<OneDriveRoot>> {
    blocking(|| Ok(detect_roots())).await
}

#[tauri::command]
pub async fn onedrive_list(path: String) -> AppResult<Vec<OneDriveEntry>> {
    blocking(move || list_dir(&current_roots(), &path)).await
}

#[tauri::command]
pub async fn onedrive_stat(path: String) -> AppResult<OneDriveStat> {
    blocking(move || stat_file(&current_roots(), &path)).await
}

#[tauri::command]
pub async fn onedrive_read(path: String) -> AppResult<tauri::ipc::Response> {
    let bytes = blocking(move || read_file(&current_roots(), &path)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Body: raw bytes. Header `x-monolith-path`: URI-encoded absolute path.
#[tauri::command]
pub async fn onedrive_write<R: Runtime>(app: AppHandle<R>, request: Request<'_>) -> AppResult<OneDriveStat> {
    let bytes = raw_body(&request)?;
    let path = header_path(&request)?;
    let st = blocking(move || write_file(&current_roots(), &path, &bytes)).await?;
    // Our own write is the new baseline: the poller must not report it as an external change.
    let od = state(&app);
    if let Ok(canon) = std::fs::canonicalize(&st.path) {
        let mut w = od.watched.lock();
        if let Some(slot) = w.get_mut(&canon) {
            *slot = Some((st.mtime, st.size));
        }
    }
    Ok(st)
}

/// Replace the set of watched (linked) files. Paths outside OneDrive are ignored.
#[tauri::command]
pub async fn onedrive_watch<R: Runtime>(app: AppHandle<R>, paths: Vec<String>) -> AppResult<usize> {
    let od = state(&app);
    let resolved: Vec<(PathBuf, Option<(i64, u64)>)> = blocking(move || {
        let roots = current_roots();
        Ok(paths
            .iter()
            .filter_map(|p| resolve_existing(&roots, p).ok())
            .map(|p| {
                let seen = std::fs::metadata(&p).ok().map(|m| (mtime_ms(&m), m.len()));
                (p, seen)
            })
            .collect())
    })
    .await?;
    let n = resolved.len();
    {
        let mut w = od.watched.lock();
        let old = std::mem::take(&mut *w);
        for (p, seen) in resolved {
            // keep the previous baseline so a change between two watch() calls is still reported
            let base = old.get(&p).cloned().unwrap_or(seen);
            w.insert(p, base);
        }
    }
    if !od.poller.swap(true, Ordering::SeqCst) {
        start_poller(app.clone(), od.clone());
    }
    Ok(n)
}

fn start_poller<R: Runtime>(app: AppHandle<R>, od: Arc<OneDrive>) {
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(POLL_EVERY);
        loop {
            tick.tick().await;
            let snapshot: Vec<(PathBuf, Option<(i64, u64)>)> = od.watched.lock().iter().map(|(k, v)| (k.clone(), *v)).collect();
            if snapshot.is_empty() {
                continue;
            }
            let od2 = od.clone();
            let changes = tauri::async_runtime::spawn_blocking(move || {
                let mut out = Vec::new();
                for (p, prev) in snapshot {
                    let now = std::fs::metadata(&p).ok().map(|m| (mtime_ms(&m), m.len()));
                    if now != prev {
                        let mut w = od2.watched.lock();
                        // only if nothing (e.g. our own write) updated the baseline meanwhile
                        if let Some(slot) = w.get_mut(&p) {
                            if *slot == prev {
                                *slot = now;
                                out.push(ChangedPayload {
                                    path: display_path(&p),
                                    mtime: now.map(|n| n.0).unwrap_or(0),
                                    size: now.map(|n| n.1).unwrap_or(0),
                                    exists: now.is_some(),
                                });
                            }
                        }
                    }
                }
                out
            })
            .await
            .unwrap_or_default();
            for c in changes {
                let _ = app.emit(CHANGED_EVENT, c);
            }
        }
    });
}

/// Show the file selected in Explorer (Finder on macOS).
#[tauri::command]
pub async fn onedrive_reveal(path: String) -> AppResult<()> {
    let p = blocking(move || resolve_existing(&current_roots(), &path)).await?;
    tauri_plugin_opener::reveal_item_in_dir(display_path(&p)).s()
}

/// Open a file with its default app (never executables / scripts).
#[tauri::command]
pub async fn onedrive_open<R: Runtime>(app: AppHandle<R>, path: String) -> AppResult<()> {
    use tauri_plugin_opener::OpenerExt;
    let p = blocking(move || resolve_existing(&current_roots(), &path)).await?;
    if !p.is_file() || !open_allowed(&p) {
        let files = if cfg!(target_os = "macos") { "Finder" } else { "File Explorer" };
        return Err(format!("Monolith won’t launch programs or scripts. Open it from {files} instead."));
    }
    app.opener().open_path(display_path(&p), None::<&str>).s()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, tempfile::TempDir, Vec<PathBuf>) {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("Notes/Sub")).unwrap();
        std::fs::write(root.path().join("Notes/todo.md"), "# Todo\n- [ ] milk\n").unwrap();
        std::fs::write(root.path().join("Notes/.hidden.md"), "x").unwrap();
        std::fs::write(root.path().join("Notes/desktop.ini"), "x").unwrap();
        std::fs::write(outside.path().join("secret.txt"), "nope").unwrap();
        let roots = vec![std::fs::canonicalize(root.path()).unwrap()];
        (root, outside, roots)
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().to_string()
    }

    #[test]
    fn inside_paths_resolve() {
        let (root, _o, roots) = setup();
        assert!(resolve_existing(&roots, &s(root.path())).is_ok(), "the root itself");
        assert!(resolve_existing(&roots, &s(&root.path().join("Notes/todo.md"))).is_ok());
        // display form (no \\?\ prefix) round-trips
        let disp = display_path(&std::fs::canonicalize(root.path().join("Notes/todo.md")).unwrap());
        assert!(resolve_existing(&roots, &disp).is_ok());
    }

    #[test]
    fn outside_and_traversal_rejected() {
        let (root, outside, roots) = setup();
        assert!(resolve_existing(&roots, &s(&outside.path().join("secret.txt"))).is_err());
        let sneaky = root.path().join("Notes").join("..").join("..").join(outside.path().file_name().unwrap()).join("secret.txt");
        assert!(resolve_existing(&roots, &s(&sneaky)).is_err(), "`..` escape");
        assert!(resolve_existing(&roots, "Notes/todo.md").is_err(), "relative path");
        assert!(resolve_existing(&roots, "").is_err());
        assert!(read_file(&roots, &s(&outside.path().join("secret.txt"))).is_err());
        assert!(list_dir(&roots, &s(outside.path())).is_err());
        assert!(resolve_existing(&[], &s(&root.path().join("Notes/todo.md"))).is_err(), "no roots = nothing allowed");
    }

    #[test]
    fn prefix_sibling_is_not_inside() {
        // "C:\x\OneDrive" must not admit "C:\x\OneDrive-evil"
        let base = tempfile::tempdir().unwrap();
        let r = base.path().join("OneDrive");
        let evil = base.path().join("OneDrive-evil");
        std::fs::create_dir_all(&r).unwrap();
        std::fs::create_dir_all(&evil).unwrap();
        std::fs::write(evil.join("a.md"), "x").unwrap();
        let roots = vec![std::fs::canonicalize(&r).unwrap()];
        assert!(resolve_existing(&roots, &s(&evil.join("a.md"))).is_err());
    }

    #[test]
    fn symlink_escape_rejected() {
        let (root, outside, roots) = setup();
        let link = root.path().join("Notes/escape");
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_dir(outside.path(), &link).is_ok();
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(outside.path(), &link).is_ok();
        if !made {
            eprintln!("symlinks unavailable (no privilege); skipping");
            return;
        }
        assert!(resolve_existing(&roots, &s(&link.join("secret.txt"))).is_err());
        assert!(resolve_for_write(&roots, &s(&link.join("new.md"))).is_err());
        let listed = list_dir(&roots, &s(&root.path().join("Notes"))).unwrap();
        assert!(!listed.iter().any(|e| e.name == "escape"), "escaping links are not listed");
    }

    #[test]
    fn list_skips_hidden_and_sorts_folders_first() {
        let (root, _o, roots) = setup();
        std::fs::write(root.path().join("Notes/Alpha.txt"), "a").unwrap();
        let l = list_dir(&roots, &s(&root.path().join("Notes"))).unwrap();
        let names: Vec<&str> = l.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["Sub", "Alpha.txt", "todo.md"]);
        assert!(l[0].is_dir && l[0].ext.is_empty());
        assert_eq!(l[2].ext, "md");
    }

    #[test]
    fn write_is_atomic_and_guarded() {
        let (root, outside, roots) = setup();
        let target = root.path().join("Notes/todo.md");
        let st = write_file(&roots, &s(&target), b"# Todo\n- [x] milk\n").unwrap();
        assert!(st.exists && st.size == 18);
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "# Todo\n- [x] milk\n");
        // new file in a sub folder
        write_file(&roots, &s(&root.path().join("Notes/Sub/new.md")), b"hi").unwrap();
        assert_eq!(read_file(&roots, &s(&root.path().join("Notes/Sub/new.md"))).unwrap(), b"hi");
        // no temp files left behind
        assert!(!std::fs::read_dir(root.path().join("Notes")).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains("~monolith")));
        // outside, traversal, missing parent, ADS name
        assert!(write_file(&roots, &s(&outside.path().join("x.md")), b"x").is_err());
        assert!(write_file(&roots, &s(&root.path().join("Notes/../../x.md")), b"x").is_err());
        assert!(write_file(&roots, &s(&root.path().join("Missing/x.md")), b"x").is_err());
        assert!(write_file(&roots, &format!("{}:stream", s(&target)), b"x").is_err());
        assert!(write_file(&roots, &s(&root.path().join("Notes/Sub")), b"x").is_err(), "folder target");
        assert_eq!(std::fs::read_to_string(outside.path().join("secret.txt")).unwrap(), "nope");
    }

    #[test]
    fn stat_reports_missing_files() {
        let (root, _o, roots) = setup();
        let st = stat_file(&roots, &s(&root.path().join("Notes/gone.md"))).unwrap();
        assert!(!st.exists);
        assert!(stat_file(&roots, &s(&root.path().join("Notes/todo.md"))).unwrap().exists);
    }

    #[test]
    fn mac_cloud_storage_roots() {
        let home = tempfile::tempdir().unwrap();
        let storage = home.path().join("Library").join("CloudStorage");
        for d in ["OneDrive-Personal", "OneDrive-Contoso", "Dropbox", "GoogleDrive-ada@example.com"] {
            std::fs::create_dir_all(storage.join(d)).unwrap();
        }
        for library in ["Marketing - Documents", "Design - Assets"] {
            std::fs::create_dir_all(storage.join("OneDrive-SharedLibraries-Contoso").join(library)).unwrap();
        }
        std::fs::create_dir_all(home.path().join("OneDrive - Fabrikam")).unwrap();
        std::fs::write(storage.join("OneDrive-notes.txt"), "a file, not an account").unwrap();
        let mut found = Vec::new();
        mac_roots(&mut found, home.path());
        let got: Vec<(&str, &str, &str, Option<&str>)> = found.iter().map(|r| (r.id.as_str(), r.label.as_str(), r.kind, r.group.as_deref())).collect();
        assert_eq!(
            got,
            vec![
                ("business1", "Contoso", "business", None),
                ("personal", "Personal", "personal", None),
                ("sp:contoso:design - assets", "Design - Assets", "sharepoint", Some("Contoso")),
                ("sp:contoso:marketing - documents", "Marketing - Documents", "sharepoint", Some("Contoso")),
                ("business2", "Fabrikam", "business", None),
            ]
        );
        // Nothing but OneDrive is picked up, and an empty home finds nothing.
        let empty = tempfile::tempdir().unwrap();
        let mut none = Vec::new();
        mac_roots(&mut none, empty.path());
        assert!(none.is_empty());
    }

    #[test]
    fn roots_dedup_and_skip_nested() {
        let base = tempfile::tempdir().unwrap();
        let od = base.path().join("OneDrive - Example Co");
        let lib = base.path().join("Example Co").join("Team Site - Documents");
        let shortcut = od.join("Shared Library");
        for d in [&od, &lib, &shortcut] {
            std::fs::create_dir_all(d).unwrap();
        }
        let mut found = Vec::new();
        push_root(&mut found, "business1".into(), "Example Co".into(), "business", &s(&od), None);
        push_root(&mut found, "dup".into(), "x".into(), "business", &s(&od), None);
        push_root(&mut found, "nested".into(), folder_label(&s(&shortcut)), "sharepoint", &s(&shortcut), Some("Example Co".into()));
        push_root(&mut found, "sp".into(), folder_label(&s(&lib)), "sharepoint", &s(&lib), Some("Example Co".into()));
        push_root(&mut found, "missing".into(), "x".into(), "sharepoint", &s(&base.path().join("nope")), None);
        let ids: Vec<&str> = found.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, vec!["business1", "sp"]);
        assert_eq!(found[1].label, "Team Site - Documents");
        assert_eq!(found[1].group.as_deref(), Some("Example Co"));
        // the SharePoint library is an allowed root for containment
        std::fs::write(lib.join("plan.md"), "x").unwrap();
        let roots = canonical_roots(&found);
        assert!(resolve_existing(&roots, &s(&lib.join("plan.md"))).is_ok());
    }

    /// Manual check on a real machine: `cargo test --lib onedrive -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn detect_roots_on_this_machine() {
        for r in detect_roots() {
            println!("{} [{}] {:?} -> {}", r.label, r.kind, r.group, r.path);
        }
    }

    #[test]
    fn executables_never_open() {
        assert!(!open_allowed(Path::new(r"C:\x\setup.EXE")));
        assert!(!open_allowed(Path::new(r"C:\x\run.ps1")));
        assert!(!open_allowed(Path::new(r"C:\x\link.lnk")));
        assert!(open_allowed(Path::new(r"C:\x\photo.jpg")));
        assert!(open_allowed(Path::new(r"C:\x\report.pdf")));
    }

    #[test]
    fn display_path_strips_verbatim_prefix() {
        assert_eq!(display_path(Path::new(r"\\?\C:\Users\John\OneDrive")), r"C:\Users\John\OneDrive");
        assert_eq!(display_path(Path::new(r"\\?\UNC\server\share\x")), r"\\server\share\x");
    }
}
