//! Install the Monolith skill + MCP server entries into common AI clients' global config.
//! Every modified file is backed up once (`<file>.monolith-backup`) and written atomically.
//! Unknown keys/sections are preserved; uninstall removes only Monolith's entries.

use crate::util::{AppResult, S};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::ffi::OsString;
use std::path::{Path, PathBuf};

mod embedded {
    include!(concat!(env!("OUT_DIR"), "/skill_files.rs"));
}
pub use embedded::{SKILL_FILES, SKILL_PLACEHOLDER};

pub const TOOLS: &[&str] = &["claude-code", "codex", "cursor", "gemini-cli", "claude-desktop"];
pub const SERVER_NAMES: &[&str] = &["monolith", "monolith-local"];
const BLOCK_BEGIN: &str = "<!-- monolith:begin -->";
const BLOCK_END: &str = "<!-- monolith:end -->";

const FALLBACK_SNIPPET: &str = "## Monolith\n\nThe user keeps notes, docs, databases and tasks in Monolith. Use the `monolith` (cloud) or `monolith-local` (desktop) MCP server to search, read and update them. Page bodies are Markdown.";

pub fn skill_file(name: &str) -> Option<&'static str> {
    SKILL_FILES.iter().find(|(n, _)| *n == name).map(|(_, c)| *c)
}

pub fn skill_version() -> String {
    skill_file("VERSION").map(|v| v.trim().to_string()).unwrap_or_else(|| "0.0.0".into())
}

/// Guidance text for agents (AGENTS.md / GEMINI.md block, MCP `instructions`).
pub fn snippet() -> &'static str {
    skill_file("AGENTS.md.snippet").map(|s| s.trim()).filter(|s| !s.is_empty()).unwrap_or(FALLBACK_SNIPPET)
}

#[derive(Debug, Clone, Deserialize)]
pub struct Endpoint {
    pub name: String,
    pub url: String,
    pub token: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolStatus {
    pub tool: String,
    pub label: String,
    pub detected: bool,
    pub installed: bool,
    pub skill_version: Option<String>,
    pub config_paths: Vec<String>,
    /// Agent hooks: "on" | "off" | "unsupported" | "conflict".
    pub hooks: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hooks_note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Filesystem roots (injectable so tests never touch the real home directory).
#[derive(Debug, Clone)]
pub struct Env {
    pub home: PathBuf,
    /// Roaming app data (Windows `%APPDATA%`), used for Claude Desktop.
    pub app_config: PathBuf,
    pub path_var: Option<OsString>,
}

impl Env {
    pub fn real() -> AppResult<Self> {
        #[allow(deprecated)]
        let home = std::env::home_dir().ok_or("home directory not found")?;
        let app_config = if cfg!(windows) {
            std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(|| home.join("AppData").join("Roaming"))
        } else if cfg!(target_os = "macos") {
            home.join("Library").join("Application Support")
        } else {
            std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".config"))
        };
        let path_var = std::env::var_os("PATH");
        // An app opened from Finder or the Dock gets a bare PATH (/usr/bin:/bin:/usr/sbin:/sbin), not
        // the user's shell PATH, so the CLIs are looked for where they are usually installed too.
        #[cfg(target_os = "macos")]
        let path_var = {
            let mut dirs: Vec<PathBuf> = path_var.as_ref().map(|p| std::env::split_paths(p).collect()).unwrap_or_default();
            for dir in crate::mac::extra_path_dirs(&home) {
                if !dirs.contains(&dir) {
                    dirs.push(dir);
                }
            }
            std::env::join_paths(dirs).ok().or(path_var)
        };
        Ok(Self { home, app_config, path_var })
    }

    fn on_path(&self, exe: &str) -> bool {
        let Some(p) = &self.path_var else { return false };
        let exts: &[&str] = if cfg!(windows) { &["", ".exe", ".cmd", ".bat", ".ps1"] } else { &[""] };
        std::env::split_paths(p).any(|dir| exts.iter().any(|e| dir.join(format!("{exe}{e}")).is_file()))
    }
}

struct Paths {
    skill_dir: Option<PathBuf>,
    config: PathBuf,
    block_file: Option<PathBuf>,
    /// Managed block from older versions that install now removes (Codex AGENTS.md: the skill
    /// lives in ~/.codex/skills instead).
    legacy_block: Option<PathBuf>,
}

fn label(tool: &str) -> &'static str {
    match tool {
        "claude-code" => "Claude Code",
        "codex" => "Codex",
        "cursor" => "Cursor",
        "gemini-cli" => "Gemini CLI",
        "claude-desktop" => "Claude Desktop",
        _ => "Other",
    }
}

fn paths(env: &Env, tool: &str) -> Option<Paths> {
    let h = &env.home;
    Some(match tool {
        "claude-code" => Paths {
            skill_dir: Some(h.join(".claude").join("skills").join("monolith")),
            config: h.join(".claude.json"),
            block_file: None,
            legacy_block: None,
        },
        "codex" => Paths {
            skill_dir: Some(h.join(".codex").join("skills").join("monolith")),
            config: h.join(".codex").join("config.toml"),
            block_file: None,
            legacy_block: Some(h.join(".codex").join("AGENTS.md")),
        },
        "cursor" => Paths { skill_dir: None, config: h.join(".cursor").join("mcp.json"), block_file: None, legacy_block: None },
        "gemini-cli" => Paths {
            skill_dir: None,
            config: h.join(".gemini").join("settings.json"),
            block_file: Some(h.join(".gemini").join("GEMINI.md")),
            legacy_block: None,
        },
        "claude-desktop" => Paths {
            skill_dir: None,
            config: env.app_config.join("Claude").join("claude_desktop_config.json"),
            block_file: None,
            legacy_block: None,
        },
        _ => return None,
    })
}

// ── File primitives ────────────────────────────────────────────────────────

pub fn backup_path(path: &Path) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(".monolith-backup");
    PathBuf::from(s)
}

/// Copy the original once, before Monolith first modifies it.
fn backup_once(path: &Path) -> AppResult<()> {
    let bak = backup_path(path);
    if path.is_file() && !bak.exists() {
        std::fs::copy(path, &bak).s()?;
    }
    Ok(())
}

fn write_atomic(path: &Path, bytes: &[u8]) -> AppResult<()> {
    // Dotfile managers symlink these configs: write through to the target instead of replacing
    // the link with a regular file.
    let resolved = match std::fs::symlink_metadata(path) {
        Ok(m) if m.file_type().is_symlink() => std::fs::canonicalize(path).s()?,
        _ => path.to_path_buf(),
    };
    let path = resolved.as_path();
    let dir = path.parent().ok_or("bad path")?;
    std::fs::create_dir_all(dir).s()?;
    let tmp = dir.join(format!(".{}.{}.tmp", path.file_name().unwrap_or_default().to_string_lossy(), crate::util::new_id()));
    std::fs::write(&tmp, bytes).s()?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

/// Back up, then write only if the content actually changed.
fn write_if_changed(path: &Path, content: &str) -> AppResult<bool> {
    if std::fs::read_to_string(path).ok().as_deref() == Some(content) {
        return Ok(false);
    }
    backup_once(path)?;
    write_atomic(path, content.as_bytes())?;
    Ok(true)
}

fn read_text(path: &Path) -> AppResult<String> {
    match std::fs::read_to_string(path) {
        Ok(s) => Ok(s.strip_prefix('\u{feff}').map(String::from).unwrap_or(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(format!("{}: {e}", path.display())),
    }
}

fn read_json(path: &Path) -> AppResult<Map<String, Value>> {
    let text = read_text(path)?;
    if text.trim().is_empty() {
        return Ok(Map::new());
    }
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(m)) => Ok(m),
        Ok(_) => Err(format!("{} is not a JSON object", path.display())),
        Err(e) => Err(format!("{} is not valid JSON ({e}); not modifying it", path.display())),
    }
}

fn write_json(path: &Path, m: &Map<String, Value>) -> AppResult<bool> {
    let mut s = serde_json::to_string_pretty(m).s()?;
    s.push('\n');
    write_if_changed(path, &s)
}

// ── JSON mcpServers ────────────────────────────────────────────────────────

pub fn json_set_servers(m: &mut Map<String, Value>, entries: &[(String, Value)]) {
    let servers = m.entry("mcpServers").or_insert_with(|| json!({}));
    if !servers.is_object() {
        *servers = json!({});
    }
    let obj = servers.as_object_mut().unwrap();
    for (name, v) in entries {
        obj.insert(name.clone(), v.clone());
    }
}

pub fn json_remove_servers(m: &mut Map<String, Value>) -> bool {
    let mut removed = false;
    if let Some(Value::Object(obj)) = m.get_mut("mcpServers") {
        for n in SERVER_NAMES {
            removed |= obj.shift_remove(*n).is_some();
        }
    }
    removed
}

fn json_has_servers(m: &Map<String, Value>) -> bool {
    m.get("mcpServers").and_then(|s| s.as_object()).map(|o| SERVER_NAMES.iter().any(|n| o.contains_key(*n))).unwrap_or(false)
}

fn server_entry(tool: &str, ep: &Endpoint) -> Value {
    let auth = format!("Bearer {}", ep.token);
    match tool {
        "claude-code" => json!({ "type": "http", "url": ep.url, "headers": { "Authorization": auth } }),
        "gemini-cli" => json!({ "httpUrl": ep.url, "headers": { "Authorization": auth } }),
        // Claude Desktop only speaks stdio: bridge with mcp-remote. The header goes through an env
        // var because Windows mangles spaces inside args.
        "claude-desktop" => json!({
            "command": "npx",
            "args": ["-y", "mcp-remote", ep.url, "--header", "Authorization:${MONOLITH_AUTH}"],
            "env": { "MONOLITH_AUTH": auth }
        }),
        _ => json!({ "url": ep.url, "headers": { "Authorization": auth } }),
    }
}

// ── Managed markdown block ─────────────────────────────────────────────────

fn find_block(text: &str) -> Option<(usize, usize)> {
    let s = text.find(BLOCK_BEGIN)?;
    let e = text[s..].find(BLOCK_END)? + s + BLOCK_END.len();
    Some((s, e))
}

pub fn upsert_block(text: &str, body: &str) -> String {
    let block = format!("{BLOCK_BEGIN}\n{}\n{BLOCK_END}", body.trim());
    match find_block(text) {
        Some((s, e)) => format!("{}{}{}", &text[..s], block, &text[e..]),
        None if text.trim().is_empty() => format!("{block}\n"),
        None => {
            let sep = if text.ends_with("\n\n") { "" } else if text.ends_with('\n') { "\n" } else { "\n\n" };
            format!("{text}{sep}{block}\n")
        }
    }
}

pub fn remove_block(text: &str) -> String {
    match find_block(text) {
        Some((s, e)) => {
            let before = text[..s].trim_end_matches(['\n', '\r']);
            let after = text[e..].trim_start_matches(['\n', '\r']);
            match (before.is_empty(), after.is_empty()) {
                (true, true) => String::new(),
                (true, false) => after.to_string(),
                (false, true) => format!("{before}\n"),
                (false, false) => format!("{before}\n\n{after}"),
            }
        }
        None => text.to_string(),
    }
}

// ── Codex TOML ─────────────────────────────────────────────────────────────

pub fn toml_set_servers(text: &str, endpoints: &[Endpoint]) -> AppResult<String> {
    use toml_edit::{value, DocumentMut, InlineTable, Item, Table};
    let mut doc: DocumentMut = text.parse().map_err(|e| format!("config.toml is not valid TOML ({e}); not modifying it"))?;
    if !doc.contains_key("mcp_servers") {
        let mut t = Table::new();
        t.set_implicit(true);
        doc.insert("mcp_servers", Item::Table(t));
    }
    let servers = doc["mcp_servers"].as_table_mut().ok_or("mcp_servers is not a table")?;
    for ep in endpoints {
        let mut t = Table::new();
        t.insert("url", value(&ep.url));
        let mut h = InlineTable::new();
        h.insert("Authorization", format!("Bearer {}", ep.token).into());
        t.insert("http_headers", value(h));
        servers.insert(&ep.name, Item::Table(t));
    }
    Ok(doc.to_string())
}

pub fn toml_remove_servers(text: &str) -> AppResult<String> {
    let mut doc: toml_edit::DocumentMut = text.parse().map_err(|e| format!("config.toml is not valid TOML ({e})"))?;
    if let Some(t) = doc.get_mut("mcp_servers").and_then(|i| i.as_table_mut()) {
        for n in SERVER_NAMES {
            t.remove(n);
        }
        if t.is_empty() {
            doc.remove("mcp_servers");
        }
    }
    Ok(doc.to_string())
}

fn toml_has_servers(text: &str) -> bool {
    text.parse::<toml_edit::DocumentMut>()
        .ok()
        .and_then(|d| d.get("mcp_servers").and_then(|i| i.as_table()).map(|t| SERVER_NAMES.iter().any(|n| t.contains_key(n))))
        .unwrap_or(false)
}

// ── Agent hooks (zero-token presence) ──────────────────────────────────────
//
// Each supported CLI runs `Monolith.exe hook <event> --agent <tool>` on prompt submit, turn end
// and session end. Our entries are recognised by their command line (Monolith exe + `hook` +
// `--agent`), so they can be updated in place (exe path changes) and removed without touching
// the user's own hooks.

pub const KV_HOOKS: &str = "aiTools.hooks";
pub const KV_SHARE: &str = "aiTools.share";

/// (hooks master toggle, share mode) from kv. Defaults: on, "summary".
pub fn hook_settings(store: &crate::store::Store) -> (bool, String) {
    let enabled = store.kv_get(KV_HOOKS).ok().flatten().and_then(|v| v.as_bool()).unwrap_or(true);
    let share = store.kv_get(KV_SHARE).ok().flatten().and_then(|v| v.as_str().map(String::from)).filter(|s| s == "repo").unwrap_or_else(|| "summary".into());
    (enabled, share)
}

#[derive(Debug, Clone)]
pub struct HookCfg {
    /// Absolute path of the Monolith executable the hooks run.
    pub exe: PathBuf,
    /// Non-production identifier (passed as `--app`, so the hook finds that build's endpoint file).
    pub app_id: Option<String>,
    /// false = remove our hooks (master toggle off).
    pub enabled: bool,
}

impl HookCfg {
    fn args(&self, event: &str, tool: &str) -> Vec<String> {
        let mut a = vec!["hook".to_string(), event.to_string(), "--agent".to_string(), tool.to_string()];
        if let Some(id) = &self.app_id {
            a.push("--app".into());
            a.push(id.clone());
        }
        a
    }
    /// One shell-agnostic command string (Codex/Gemini run it through bash, cmd or PowerShell):
    /// no quotes, forward slashes, and on Windows the 8.3 short path when the path has spaces.
    fn command_line(&self, event: &str, tool: &str) -> String {
        format!("{} {}", shell_safe_exe(&self.exe), self.args(event, tool).join(" "))
    }
}

#[cfg(windows)]
fn short_path(p: &Path) -> PathBuf {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use windows_sys::Win32::Storage::FileSystem::GetShortPathNameW;
    let wide: Vec<u16> = p.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut buf = vec![0u16; 1024];
    // SAFETY: both buffers are valid and NUL-terminated / sized as passed.
    let n = unsafe { GetShortPathNameW(wide.as_ptr(), buf.as_mut_ptr(), buf.len() as u32) } as usize;
    if n == 0 || n >= buf.len() {
        return p.to_path_buf();
    }
    PathBuf::from(OsString::from_wide(&buf[..n]))
}

pub fn shell_safe_exe(exe: &Path) -> String {
    #[cfg(windows)]
    {
        let s = exe.to_string_lossy();
        let p = if s.contains(' ') { short_path(exe) } else { exe.to_path_buf() };
        let s = p.to_string_lossy().replace('\\', "/");
        if s.contains(' ') { format!("\"{s}\"") } else { s }
    }
    #[cfg(not(windows))]
    {
        let s = exe.to_string_lossy();
        if s.chars().all(|c| c.is_ascii_alphanumeric() || "/._-+".contains(c)) { s.into_owned() } else { format!("'{}'", s.replace('\'', "'\\''")) }
    }
}

/// Where each CLI keeps hooks, and its (event name, our event) pairs. None = no hook support.
fn hook_target(env: &Env, tool: &str) -> Option<(PathBuf, &'static [(&'static str, &'static str)])> {
    let h = &env.home;
    Some(match tool {
        "claude-code" => (h.join(".claude").join("settings.json"), &[("SessionStart", "start"), ("UserPromptSubmit", "prompt"), ("PostToolUse", "beat"), ("Stop", "stop"), ("Notification", "attention"), ("SessionEnd", "end")]),
        "codex" => (h.join(".codex").join("hooks.json"), &[("SessionStart", "start"), ("UserPromptSubmit", "prompt"), ("PostToolUse", "beat"), ("Stop", "stop"), ("SessionEnd", "end")]),
        "gemini-cli" => (h.join(".gemini").join("settings.json"), &[("SessionStart", "start"), ("BeforeAgent", "prompt"), ("AfterTool", "beat"), ("AfterAgent", "stop"), ("SessionEnd", "end")]),
        // Cursor's hook format could not be verified; Claude Desktop has no hooks.
        _ => return None,
    })
}

fn hook_handler(tool: &str, event: &str, cfg: &HookCfg) -> Value {
    match tool {
        // Exec form (command + args): no shell, so paths with spaces need no quoting. Async: the
        // CLI never waits on us (SessionEnd stays sync so it runs before the process exits).
        "claude-code" => {
            let mut h = json!({ "type": "command", "command": cfg.exe.to_string_lossy(), "args": cfg.args(event, tool), "timeout": 5 });
            if event != "end" {
                h["async"] = json!(true);
            }
            h
        }
        "gemini-cli" => json!({ "name": "monolith-presence", "type": "command", "command": cfg.command_line(event, tool), "timeout": 5000 }),
        _ => json!({ "type": "command", "command": cfg.command_line(event, tool), "timeout": 5 }),
    }
}

/// A hook handler (or Codex `notify` argv) written by Monolith.
pub fn is_managed_hook(h: &Value) -> bool {
    let mut parts: Vec<String> = vec![];
    match h {
        Value::Object(o) => {
            if let Some(c) = o.get("command").and_then(|c| c.as_str()) {
                parts.push(c.to_string());
            }
            if let Some(Value::Array(a)) = o.get("args") {
                parts.extend(a.iter().filter_map(|x| x.as_str().map(String::from)));
            }
        }
        Value::Array(a) => parts.extend(a.iter().filter_map(|x| x.as_str().map(String::from))),
        _ => {}
    }
    let text = format!(" {} ", parts.join(" ")).to_ascii_lowercase().replace('\\', "/");
    (text.contains("monolith") || text.contains("monoli~")) && text.contains(" hook ") && text.contains(" --agent ")
}

/// Removes our handlers from one event array; drops groups we emptied. Returns whether changed.
fn strip_managed(arr: &mut Vec<Value>) -> bool {
    let before = arr.len();
    let mut changed = false;
    arr.retain_mut(|g| {
        let Some(Value::Array(hs)) = g.get_mut("hooks") else { return true };
        let n = hs.len();
        hs.retain(|h| !is_managed_hook(h));
        if hs.len() != n {
            changed = true;
            return !hs.is_empty();
        }
        true
    });
    changed || arr.len() != before
}

/// Ensure exactly one managed handler per wanted event (updated in place), keep everything else.
pub fn hooks_merge(m: &mut Map<String, Value>, wanted: &[(String, Value)]) -> AppResult<()> {
    let hooks = m.entry("hooks").or_insert_with(|| json!({}));
    let Value::Object(obj) = hooks else { return Err("\"hooks\" is not an object; not modifying it".into()) };
    // Events we no longer use (older Monolith versions).
    let mut emptied = vec![];
    for (ev, arr) in obj.iter_mut() {
        if wanted.iter().any(|(w, _)| w == ev) {
            continue;
        }
        if let Value::Array(a) = arr {
            if strip_managed(a) && a.is_empty() {
                emptied.push(ev.clone());
            }
        }
    }
    for ev in emptied {
        obj.shift_remove(&ev);
    }
    for (ev, handler) in wanted {
        let arr = obj.entry(ev.clone()).or_insert_with(|| json!([]));
        let Value::Array(groups) = arr else { return Err(format!("hooks.{ev} is not an array; not modifying it")) };
        let mut placed = false;
        for g in groups.iter_mut() {
            if let Some(Value::Array(hs)) = g.get_mut("hooks") {
                let mut i = 0;
                while i < hs.len() {
                    if is_managed_hook(&hs[i]) {
                        if placed {
                            hs.remove(i);
                            continue;
                        }
                        hs[i] = handler.clone();
                        placed = true;
                    }
                    i += 1;
                }
            }
        }
        groups.retain(|g| !matches!(g.get("hooks"), Some(Value::Array(h)) if h.is_empty()));
        if !placed {
            groups.push(json!({ "hooks": [handler] }));
        }
    }
    Ok(())
}

/// Remove only our handlers. Returns whether anything changed.
pub fn hooks_remove(m: &mut Map<String, Value>) -> bool {
    let Some(Value::Object(obj)) = m.get_mut("hooks") else { return false };
    let mut changed = false;
    let mut emptied = vec![];
    for (ev, arr) in obj.iter_mut() {
        if let Value::Array(a) = arr {
            if strip_managed(a) {
                changed = true;
                if a.is_empty() {
                    emptied.push(ev.clone());
                }
            }
        }
    }
    for ev in emptied {
        obj.shift_remove(&ev);
    }
    if changed && obj.is_empty() {
        m.shift_remove("hooks");
    }
    changed
}

fn hooks_present(m: &Map<String, Value>) -> bool {
    m.get("hooks").and_then(|h| h.as_object()).map(|o| {
        o.values().filter_map(|a| a.as_array()).flatten().filter_map(|g| g.get("hooks").and_then(|h| h.as_array())).flatten().any(is_managed_hook)
    }).unwrap_or(false)
}

/// Codex hooks can be switched off with `[features] hooks = false`.
pub fn codex_hooks_enabled(config: &str) -> bool {
    let Ok(doc) = config.parse::<toml_edit::DocumentMut>() else { return true };
    doc.get("features").and_then(|f| f.get("hooks")).and_then(|v| v.as_bool()).unwrap_or(true)
}

#[derive(Debug, PartialEq)]
pub enum NotifyResult {
    /// Our notify is (now) configured.
    Set(String),
    /// The user has their own `notify`: left untouched.
    Conflict,
}

/// Codex fallback (hooks off): `notify = [exe, "hook", "notify", "--agent", "codex"]`, only when
/// the user has no notify of their own (or it is ours).
pub fn toml_set_notify(text: &str, argv: &[String]) -> AppResult<NotifyResult> {
    use toml_edit::{value, Array, DocumentMut};
    let mut doc: DocumentMut = text.parse().map_err(|e| format!("config.toml is not valid TOML ({e}); not modifying it"))?;
    if let Some(cur) = doc.get("notify") {
        let argv_cur: Vec<Value> = cur.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(|s| json!(s))).collect()).unwrap_or_default();
        if !is_managed_hook(&Value::Array(argv_cur)) {
            return Ok(NotifyResult::Conflict);
        }
    }
    let mut arr = Array::new();
    for a in argv {
        arr.push(a.as_str());
    }
    doc.insert("notify", value(arr));
    Ok(NotifyResult::Set(doc.to_string()))
}

pub fn toml_remove_notify(text: &str) -> AppResult<Option<String>> {
    let mut doc: toml_edit::DocumentMut = text.parse().map_err(|e| format!("config.toml is not valid TOML ({e})"))?;
    let ours = doc.get("notify").and_then(|n| n.as_array()).map(|a| is_managed_hook(&Value::Array(a.iter().filter_map(|x| x.as_str().map(|s| json!(s))).collect()))).unwrap_or(false);
    if !ours {
        return Ok(None);
    }
    doc.remove("notify");
    Ok(Some(doc.to_string()))
}

/// Install/update (enabled) or remove (disabled) our hooks for one tool. Returns a status note.
pub fn sync_hooks(env: &Env, tool: &str, cfg: &HookCfg) -> AppResult<HookState> {
    let Some((file, events)) = hook_target(env, tool) else { return Ok(HookState::Unsupported) };
    if tool == "codex" {
        let cfg_path = env.home.join(".codex").join("config.toml");
        let text = read_text(&cfg_path)?;
        if !codex_hooks_enabled(&text) {
            // Hooks switched off by the user: fall back to `notify` (turn-complete only).
            if !cfg.enabled {
                if let Some(t) = toml_remove_notify(&text)? {
                    write_if_changed(&cfg_path, &t)?;
                }
                return Ok(HookState::Off);
            }
            let mut argv = vec![cfg.exe.to_string_lossy().into_owned()];
            argv.extend(cfg.args("notify", tool));
            return match toml_set_notify(&text, &argv)? {
                NotifyResult::Set(t) => {
                    write_if_changed(&cfg_path, &t)?;
                    Ok(HookState::On)
                }
                NotifyResult::Conflict => Ok(HookState::Conflict("Codex hooks are off and config.toml has its own notify command; Monolith left it alone.".into())),
            };
        }
        // Hooks on: a notify fallback from an earlier run is no longer needed.
        if let Some(t) = toml_remove_notify(&text)? {
            write_if_changed(&cfg_path, &t)?;
        }
    }
    let mut m = read_json(&file)?;
    let before = m.clone();
    if cfg.enabled {
        let wanted: Vec<(String, Value)> = events.iter().map(|(ev, ours)| (ev.to_string(), hook_handler(tool, ours, cfg))).collect();
        hooks_merge(&mut m, &wanted)?;
    } else {
        hooks_remove(&mut m);
    }
    if m != before {
        write_json(&file, &m)?;
    }
    Ok(if cfg.enabled { HookState::On } else { HookState::Off })
}

fn remove_hooks(env: &Env, tool: &str) -> AppResult<()> {
    let Some((file, _)) = hook_target(env, tool) else { return Ok(()) };
    if tool == "codex" {
        let cfg_path = env.home.join(".codex").join("config.toml");
        if let Some(t) = toml_remove_notify(&read_text(&cfg_path)?)? {
            write_if_changed(&cfg_path, &t)?;
        }
    }
    if file.is_file() {
        let mut m = read_json(&file)?;
        if hooks_remove(&mut m) {
            write_json(&file, &m)?;
        }
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq)]
pub enum HookState {
    On,
    Off,
    Unsupported,
    Conflict(String),
}

fn detect_hooks(env: &Env, tool: &str) -> (String, Option<String>) {
    let Some((file, _)) = hook_target(env, tool) else { return ("unsupported".into(), None) };
    if tool == "codex" {
        let text = read_text(&env.home.join(".codex").join("config.toml")).unwrap_or_default();
        if !codex_hooks_enabled(&text) {
            let ours = toml_remove_notify(&text).ok().flatten().is_some();
            let has_notify = text.parse::<toml_edit::DocumentMut>().ok().map(|d| d.contains_key("notify")).unwrap_or(false);
            return match (ours, has_notify) {
                (true, _) => ("on".into(), Some("via notify (Codex hooks are off)".into())),
                (false, true) => ("conflict".into(), Some("Codex hooks are off and config.toml has its own notify".into())),
                _ => ("off".into(), None),
            };
        }
    }
    let on = read_json(&file).map(|m| hooks_present(&m)).unwrap_or(false);
    (if on { "on" } else { "off" }.into(), None)
}

// ── Skill directory ────────────────────────────────────────────────────────

fn install_skill(dir: &Path) -> AppResult<()> {
    if dir.exists() {
        std::fs::remove_dir_all(dir).s()?;
    }
    for (rel, content) in SKILL_FILES {
        let p = dir.join(rel);
        if let Some(parent) = p.parent() {
            std::fs::create_dir_all(parent).s()?;
        }
        write_atomic(&p, content.as_bytes())?;
    }
    Ok(())
}

fn installed_skill_version(dir: &Path) -> Option<String> {
    std::fs::read_to_string(dir.join("VERSION")).ok().map(|s| s.trim().to_string()).or_else(|| {
        dir.join("SKILL.md").is_file().then(|| "unknown".to_string())
    })
}

// ── Per-tool operations ────────────────────────────────────────────────────

pub fn detect(env: &Env, tool: &str) -> ToolStatus {
    let mut st = ToolStatus {
        tool: tool.into(),
        label: label(tool).into(),
        detected: false,
        installed: false,
        skill_version: None,
        config_paths: vec![],
        hooks: "unsupported".into(),
        hooks_note: None,
        error: None,
    };
    let Some(p) = paths(env, tool) else { return st };
    let h = &env.home;
    st.detected = match tool {
        "claude-code" => h.join(".claude").is_dir() || h.join(".claude.json").is_file() || env.on_path("claude"),
        "codex" => h.join(".codex").is_dir() || env.on_path("codex"),
        "cursor" => h.join(".cursor").is_dir() || env.on_path("cursor"),
        "gemini-cli" => h.join(".gemini").is_dir() || env.on_path("gemini"),
        "claude-desktop" => env.app_config.join("Claude").is_dir(),
        _ => false,
    };
    st.config_paths.push(p.config.to_string_lossy().into());
    if let Some(b) = &p.block_file {
        st.config_paths.push(b.to_string_lossy().into());
    }
    if let Some(d) = &p.skill_dir {
        st.config_paths.push(d.to_string_lossy().into());
        st.skill_version = installed_skill_version(d);
    }
    let has_server = if tool == "codex" {
        toml_has_servers(&read_text(&p.config).unwrap_or_default())
    } else {
        match read_json(&p.config) {
            Ok(m) => json_has_servers(&m),
            Err(e) => {
                st.error = Some(e);
                false
            }
        }
    };
    st.installed = has_server && (p.skill_dir.is_none() || st.skill_version.is_some());
    let (hooks, note) = detect_hooks(env, tool);
    st.hooks = hooks;
    st.hooks_note = note;
    if let Some((f, _)) = hook_target(env, tool) {
        let f = f.to_string_lossy().to_string();
        if !st.config_paths.contains(&f) {
            st.config_paths.push(f);
        }
    }
    st
}

/// One endpoint per client: the cloud endpoint (`monolith`) when given, else the local one, always
/// written under the name `monolith`.
pub fn pick_endpoint(endpoints: &[Endpoint]) -> Option<Endpoint> {
    let pick = endpoints.iter().find(|e| e.name == "monolith").or_else(|| endpoints.iter().find(|e| e.name == "monolith-local"))?;
    Some(Endpoint { name: "monolith".into(), ..pick.clone() })
}

pub fn install(env: &Env, tool: &str, endpoints: &[Endpoint]) -> AppResult<()> {
    install_with(env, tool, endpoints, None)
}

/// Install skill + MCP entry, and (when `hooks` is given) sync the agent hooks.
pub fn install_with(env: &Env, tool: &str, endpoints: &[Endpoint], hooks: Option<&HookCfg>) -> AppResult<()> {
    install_core(env, tool, endpoints)?;
    if let Some(cfg) = hooks {
        if let HookState::Conflict(note) = sync_hooks(env, tool, cfg)? {
            tracing::info!("{tool}: {note}");
        }
    }
    Ok(())
}

fn is_local_url(v: &Value) -> bool {
    let s = v.to_string();
    s.contains("://127.0.0.1") || s.contains("://localhost")
}

/// Launch-time repair for a tool the user previously connected (detected as installed): refresh
/// the skill when the bundled VERSION differs, point a local MCP entry at the current local
/// endpoint, drop legacy entries/blocks, and sync hooks to the current exe. Writes only on change.
/// Returns what it changed (for logs).
pub fn repair(env: &Env, tool: &str, local: Option<&Endpoint>, hooks: &HookCfg) -> AppResult<Vec<&'static str>> {
    let mut changed = vec![];
    if !detect(env, tool).installed {
        return Ok(changed);
    }
    let p = paths(env, tool).ok_or_else(|| format!("unsupported tool: {tool}"))?;
    let local = local.map(|l| Endpoint { name: "monolith".into(), ..l.clone() });
    if tool == "codex" {
        let text = read_text(&p.config)?;
        let mut doc: toml_edit::DocumentMut = text.parse().map_err(|e| format!("config.toml is not valid TOML ({e}); not modifying it"))?;
        let mut next = None;
        if let Some(t) = doc.get_mut("mcp_servers").and_then(|i| i.as_table_mut()) {
            let has_main = t.contains_key("monolith");
            if has_main && t.remove("monolith-local").is_some() {
                next = Some(doc.to_string());
            }
        }
        let cur = next.clone().unwrap_or(text.clone());
        if let Some(l) = &local {
            let d: toml_edit::DocumentMut = cur.parse().map_err(|e| format!("{e}"))?;
            let main = d.get("mcp_servers").and_then(|s| s.get("monolith"));
            let url = main.and_then(|m| m.get("url")).and_then(|u| u.as_str()).unwrap_or("");
            if url.contains("://127.0.0.1") || url.contains("://localhost") {
                let want = toml_set_servers(&cur, std::slice::from_ref(l))?;
                if want != cur {
                    next = Some(want);
                }
            }
        }
        if let Some(n) = next {
            if write_if_changed(&p.config, &n)? {
                changed.push("mcp");
            }
        }
    } else {
        let mut m = read_json(&p.config)?;
        let before = m.clone();
        if let Some(Value::Object(servers)) = m.get_mut("mcpServers") {
            // Legacy two-entry installs: keep one entry named `monolith`.
            if let Some(legacy) = servers.get("monolith-local").cloned() {
                servers.shift_remove("monolith-local");
                servers.entry("monolith").or_insert(legacy);
            }
            if let (Some(l), Some(cur)) = (&local, servers.get("monolith")) {
                if is_local_url(cur) {
                    let want = server_entry(tool, l);
                    if *cur != want {
                        servers.insert("monolith".into(), want);
                    }
                }
            }
        }
        if m != before {
            write_json(&p.config, &m)?;
            changed.push("mcp");
        }
    }
    if let Some(b) = &p.block_file {
        if write_if_changed(b, &upsert_block(&read_text(b)?, snippet()))? {
            changed.push("block");
        }
    }
    if let Some(b) = &p.legacy_block {
        let text = read_text(b)?;
        if find_block(&text).is_some() {
            write_if_changed(b, &remove_block(&text))?;
            changed.push("legacy-block");
        }
    }
    if let Some(d) = &p.skill_dir {
        if installed_skill_version(d).as_deref() != Some(skill_version().as_str()) {
            install_skill(d)?;
            changed.push("skill");
        }
    }
    let snap = || hook_target(env, tool).map(|(f, _)| (read_text(&f).unwrap_or_default(), read_text(&env.home.join(".codex/config.toml")).unwrap_or_default()));
    let before = snap();
    sync_hooks(env, tool, hooks)?;
    if snap() != before {
        changed.push("hooks");
    }
    Ok(changed)
}

fn install_core(env: &Env, tool: &str, endpoints: &[Endpoint]) -> AppResult<()> {
    let p = paths(env, tool).ok_or_else(|| format!("unsupported tool: {tool}"))?;
    let endpoints: Vec<Endpoint> = pick_endpoint(endpoints).into_iter().collect();
    if endpoints.is_empty() {
        return Err("no Monolith endpoints given".into());
    }
    // Config first: it is the step most likely to fail (unparsable user file).
    if tool == "codex" {
        let text = read_text(&p.config)?;
        let cleaned = if toml_has_servers(&text) { toml_remove_servers(&text)? } else { text };
        write_if_changed(&p.config, &toml_set_servers(&cleaned, &endpoints)?)?;
    } else {
        let mut m = read_json(&p.config)?;
        let before = m.clone();
        json_remove_servers(&mut m); // drops a stale `monolith-local` entry
        let entries: Vec<(String, Value)> = endpoints.iter().map(|e| (e.name.clone(), server_entry(tool, e))).collect();
        json_set_servers(&mut m, &entries);
        // Semantically unchanged: leave the user's file (formatting, number spelling) untouched.
        if m != before || !p.config.is_file() {
            write_json(&p.config, &m)?;
        }
    }
    if let Some(b) = &p.block_file {
        let text = read_text(b)?;
        write_if_changed(b, &upsert_block(&text, snippet()))?;
    }
    if let Some(b) = &p.legacy_block {
        let text = read_text(b)?;
        if find_block(&text).is_some() {
            write_if_changed(b, &remove_block(&text))?;
        }
    }
    if let Some(d) = &p.skill_dir {
        install_skill(d)?; // deletes the old skill dir first (no stale reference files)
    }
    Ok(())
}

pub fn uninstall(env: &Env, tool: &str) -> AppResult<()> {
    let p = paths(env, tool).ok_or_else(|| format!("unsupported tool: {tool}"))?;
    remove_hooks(env, tool)?;
    if p.config.is_file() {
        if tool == "codex" {
            let text = read_text(&p.config)?;
            if toml_has_servers(&text) {
                write_if_changed(&p.config, &toml_remove_servers(&text)?)?;
            }
        } else {
            let mut m = read_json(&p.config)?;
            if json_remove_servers(&mut m) {
                write_json(&p.config, &m)?;
            }
        }
    }
    for b in p.block_file.iter().chain(p.legacy_block.iter()) {
        let text = read_text(b)?;
        if find_block(&text).is_some() {
            write_if_changed(b, &remove_block(&text))?;
        }
    }
    if let Some(d) = &p.skill_dir {
        if d.exists() {
            std::fs::remove_dir_all(d).s()?;
        }
    }
    Ok(())
}

fn detect_all(env: &Env) -> Vec<ToolStatus> {
    TOOLS.iter().map(|t| detect(env, t)).collect()
}

fn run_each(env: &Env, tools: &[String], f: impl Fn(&str) -> AppResult<()>) -> Vec<ToolStatus> {
    let mut errors: std::collections::HashMap<String, String> = Default::default();
    for t in tools {
        if let Err(e) = f(t) {
            errors.insert(t.clone(), e);
        }
    }
    let mut out = detect_all(env);
    for s in &mut out {
        if let Some(e) = errors.remove(&s.tool) {
            s.error = Some(e);
        }
    }
    out
}

// ── Commands ───────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn ai_tools_detect() -> AppResult<Vec<ToolStatus>> {
    tauri::async_runtime::spawn_blocking(|| Env::real().map(|e| detect_all(&e))).await.s()?
}

pub const PRODUCTION_IDENTIFIER: &str = "app.monolith.desktop";

/// Writes to the user's global AI-client configs only from the production app: a test/QA build
/// (other identifier) must never repoint the user's real Claude/Codex/Cursor configs at itself.
fn guard<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> AppResult<()> {
    let id = &app.config().identifier;
    if id != PRODUCTION_IDENTIFIER && std::env::var_os("MONOLITH_ALLOW_AITOOLS").is_none() {
        return Err(format!("AI tool install is disabled for non-production builds ({id})"));
    }
    Ok(())
}

/// Hook settings for this process: the running exe, `--app` for non-production identifiers.
fn hook_cfg<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> AppResult<HookCfg> {
    use tauri::Manager;
    let store = app.state::<std::sync::Arc<crate::store::Store>>();
    let (enabled, _) = hook_settings(&store);
    let exe = std::env::current_exe().s()?;
    let id = app.config().identifier.clone();
    Ok(HookCfg { exe, app_id: (id != PRODUCTION_IDENTIFIER).then_some(id), enabled })
}

#[tauri::command]
pub async fn ai_tools_install<R: tauri::Runtime>(app: tauri::AppHandle<R>, tools: Vec<String>, endpoints: Vec<Endpoint>) -> AppResult<Vec<ToolStatus>> {
    guard(&app)?;
    let cfg = hook_cfg(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let env = Env::real()?;
        Ok(run_each(&env, &tools, |t| install_with(&env, t, &endpoints, Some(&cfg))))
    })
    .await
    .s()?
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HookSettings {
    pub enabled: bool,
    /// "summary" | "repo"
    pub share: String,
}

#[tauri::command]
pub async fn ai_hooks_get(store: tauri::State<'_, std::sync::Arc<crate::store::Store>>) -> AppResult<HookSettings> {
    let (enabled, share) = hook_settings(&store);
    Ok(HookSettings { enabled, share })
}

/// Saves the settings, refreshes the hook endpoint file, and (production only) installs or removes
/// the hooks of every connected tool.
#[tauri::command]
pub async fn ai_hooks_set<R: tauri::Runtime>(app: tauri::AppHandle<R>, settings: HookSettings) -> AppResult<Vec<ToolStatus>> {
    use tauri::Manager;
    let store = app.state::<std::sync::Arc<crate::store::Store>>().inner().clone();
    store.kv_set(KV_HOOKS, &json!(settings.enabled))?;
    store.kv_set(KV_SHARE, &json!(if settings.share == "repo" { "repo" } else { "summary" }))?;
    let mcp = app.state::<std::sync::Arc<crate::mcp::Mcp>>().inner().clone();
    crate::mcp::sync_hook_endpoint(&app, &mcp.status().await);
    let allowed = guard(&app).is_ok();
    let cfg = hook_cfg(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let env = Env::real()?;
        if allowed {
            for t in TOOLS {
                if detect(&env, t).installed {
                    if let Err(e) = sync_hooks(&env, t, &cfg) {
                        tracing::warn!("hooks {t}: {e}");
                    }
                }
            }
        }
        Ok(detect_all(&env))
    })
    .await
    .s()?
}

/// Every launch (real release builds only, off the main thread, never blocking startup): repair
/// every tool the user previously connected — skill files after an update, hooks pointing at the
/// current exe, local MCP entries, legacy leftovers. Idempotent; writes only on change.
pub fn launch_repair<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Manager;
    if guard(app).is_err() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(4)).await;
        let store = app.state::<std::sync::Arc<crate::store::Store>>().inner().clone();
        let mcp_on = store.kv_get("mcp.enabled").ok().flatten().and_then(|v| v.as_bool()).unwrap_or(false);
        // Idempotent with mcp::autostart (returns the running server).
        let local = if mcp_on {
            match crate::mcp::start_with_app(&app).await {
                Ok(st) => st.url.zip(st.token).map(|(url, token)| Endpoint { name: "monolith-local".into(), url, token }),
                Err(e) => {
                    tracing::warn!("ai tools repair: local MCP unavailable: {e}");
                    None
                }
            }
        } else {
            None
        };
        let Ok(cfg) = hook_cfg(&app) else { return };
        let res = tauri::async_runtime::spawn_blocking(move || {
            let env = Env::real()?;
            for t in TOOLS {
                match repair(&env, t, local.as_ref(), &cfg) {
                    Ok(c) if !c.is_empty() => tracing::info!("ai tools repair {t}: {}", c.join(", ")),
                    Ok(_) => {}
                    Err(e) => tracing::warn!("ai tools repair {t}: {e}"),
                }
            }
            AppResult::Ok(())
        })
        .await;
        if let Ok(Err(e)) = res {
            tracing::warn!("ai tools repair: {e}");
        }
    });
}

#[tauri::command]
pub async fn ai_tools_uninstall<R: tauri::Runtime>(app: tauri::AppHandle<R>, tools: Vec<String>) -> AppResult<Vec<ToolStatus>> {
    guard(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let env = Env::real()?;
        Ok(run_each(&env, &tools, |t| uninstall(&env, t)))
    })
    .await
    .s()?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(dir: &Path) -> Env {
        Env { home: dir.join("home"), app_config: dir.join("appdata"), path_var: None }
    }

    fn eps(token: &str) -> Vec<Endpoint> {
        vec![
            Endpoint { name: "monolith".into(), url: "https://cloud.example/mcp".into(), token: token.into() },
            Endpoint { name: "monolith-local".into(), url: "http://127.0.0.1:5000/mcp".into(), token: "loc".into() },
        ]
    }

    #[test]
    fn json_merge_preserves_and_backs_up() {
        let tmp = tempfile::tempdir().unwrap();
        let e = env(tmp.path());
        let cfg = e.home.join(".claude.json");
        std::fs::create_dir_all(&e.home).unwrap();
        let original = r#"{"numStartups": 7, "mcpServers": {"other": {"type": "stdio", "command": "x"}}, "zeta": [1, 2]}"#;
        std::fs::write(&cfg, original).unwrap();
        assert!(detect(&e, "claude-code").detected);
        assert!(!detect(&e, "claude-code").installed);

        install(&e, "claude-code", &eps("t1")).unwrap();
        let m = read_json(&cfg).unwrap();
        assert_eq!(m["numStartups"], 7);
        assert_eq!(m["zeta"], json!([1, 2]));
        assert_eq!(m["mcpServers"]["other"]["command"], "x");
        assert_eq!(m["mcpServers"]["monolith"]["headers"]["Authorization"], "Bearer t1");
        assert!(m["mcpServers"].get("monolith-local").is_none(), "one endpoint per client");
        assert_eq!(m["mcpServers"]["monolith"]["type"], "http");
        let keys: Vec<_> = m.keys().cloned().collect();
        assert_eq!(keys, ["numStartups", "mcpServers", "zeta"], "key order preserved");
        assert_eq!(std::fs::read_to_string(backup_path(&cfg)).unwrap(), original);
        let st = detect(&e, "claude-code");
        assert!(st.installed);
        assert_eq!(st.skill_version.as_deref(), Some(skill_version().as_str()));
        assert!(e.home.join(".claude/skills/monolith/SKILL.md").is_file());

        // Token change updates in place; backup stays the pristine original.
        install(&e, "claude-code", &eps("t2")).unwrap();
        assert_eq!(read_json(&cfg).unwrap()["mcpServers"]["monolith"]["headers"]["Authorization"], "Bearer t2");
        assert_eq!(std::fs::read_to_string(backup_path(&cfg)).unwrap(), original);
        // Idempotent: second identical install doesn't change bytes.
        let before = std::fs::read_to_string(&cfg).unwrap();
        install(&e, "claude-code", &eps("t2")).unwrap();
        assert_eq!(std::fs::read_to_string(&cfg).unwrap(), before);

        uninstall(&e, "claude-code").unwrap();
        let m = read_json(&cfg).unwrap();
        assert!(m["mcpServers"].get("monolith").is_none());
        assert_eq!(m["mcpServers"]["other"]["command"], "x");
        assert!(!e.home.join(".claude/skills/monolith").exists());
        assert!(!detect(&e, "claude-code").installed);
    }

    fn hcfg(exe: &str, enabled: bool) -> HookCfg {
        HookCfg { exe: PathBuf::from(exe), app_id: None, enabled }
    }

    fn handlers(m: &Map<String, Value>, ev: &str) -> Vec<Value> {
        m["hooks"][ev].as_array().unwrap().iter().flat_map(|g| g["hooks"].as_array().unwrap().clone()).collect()
    }

    #[test]
    fn claude_hooks_merge_preserve_update_remove() {
        let tmp = tempfile::tempdir().unwrap();
        let e = env(tmp.path());
        let settings = e.home.join(".claude/settings.json");
        std::fs::create_dir_all(settings.parent().unwrap()).unwrap();
        let user = r#"{"model":"opus","hooks":{"Stop":[{"hooks":[{"type":"command","command":"say done"}]}],"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"guard.sh"}]}]}}"#;
        std::fs::write(&settings, user).unwrap();
        let v1 = hcfg("C:\\Program Files\\Monolith\\Monolith.exe", true);
        assert_eq!(sync_hooks(&e, "claude-code", &v1).unwrap(), HookState::On);
        let m = read_json(&settings).unwrap();
        assert_eq!(m["model"], "opus");
        assert_eq!(m["hooks"]["PreToolUse"][0]["hooks"][0]["command"], "guard.sh");
        let stop = handlers(&m, "Stop");
        assert_eq!(stop.len(), 2, "user Stop hook kept, ours added");
        assert_eq!(stop[0]["command"], "say done");
        assert_eq!(stop[1]["command"], "C:\\Program Files\\Monolith\\Monolith.exe");
        assert_eq!(stop[1]["args"], json!(["hook", "stop", "--agent", "claude-code"]));
        assert_eq!(stop[1]["async"], true);
        let prompt = handlers(&m, "UserPromptSubmit");
        assert_eq!(prompt[0]["args"], json!(["hook", "prompt", "--agent", "claude-code"]));
        assert!(handlers(&m, "SessionEnd")[0].get("async").is_none(), "SessionEnd runs sync");
        assert_eq!(handlers(&m, "SessionStart").len(), 1);
        assert_eq!(handlers(&m, "PostToolUse")[0]["args"], json!(["hook", "beat", "--agent", "claude-code"]), "heartbeat");
        assert_eq!(detect(&e, "claude-code").hooks, "on");
        // Idempotent: same bytes.
        let bytes = std::fs::read_to_string(&settings).unwrap();
        sync_hooks(&e, "claude-code", &v1).unwrap();
        assert_eq!(std::fs::read_to_string(&settings).unwrap(), bytes);
        // Exe moved (update/reinstall): replaced in place, never duplicated.
        let v2 = hcfg("D:\\Apps\\Monolith\\Monolith.exe", true);
        sync_hooks(&e, "claude-code", &v2).unwrap();
        let m = read_json(&settings).unwrap();
        let stop = handlers(&m, "Stop");
        assert_eq!(stop.len(), 2);
        assert_eq!(stop[1]["command"], "D:\\Apps\\Monolith\\Monolith.exe");
        assert!(!std::fs::read_to_string(&settings).unwrap().contains("Program Files"));
        // A duplicate left by hand is collapsed.
        let mut m2 = m.clone();
        m2["hooks"]["Stop"].as_array_mut().unwrap().push(json!({"hooks":[stop[1].clone()]}));
        write_json(&settings, &m2).unwrap();
        sync_hooks(&e, "claude-code", &v2).unwrap();
        assert_eq!(handlers(&read_json(&settings).unwrap(), "Stop").len(), 2);
        // Master toggle off / uninstall: only ours removed, user file otherwise intact.
        sync_hooks(&e, "claude-code", &hcfg("D:\\Apps\\Monolith\\Monolith.exe", false)).unwrap();
        let m = read_json(&settings).unwrap();
        assert_eq!(m["hooks"]["Stop"], json!([{"hooks":[{"type":"command","command":"say done"}]}]));
        assert!(m["hooks"].get("UserPromptSubmit").is_none());
        assert_eq!(m["hooks"]["PreToolUse"][0]["matcher"], "Bash");
        assert_eq!(detect(&e, "claude-code").hooks, "off");
        // No user hooks at all: the whole "hooks" key goes away again.
        std::fs::write(&settings, r#"{"model":"opus"}"#).unwrap();
        sync_hooks(&e, "claude-code", &v1).unwrap();
        remove_hooks(&e, "claude-code").unwrap();
        assert_eq!(read_json(&settings).unwrap(), serde_json::from_str::<Map<String, Value>>(r#"{"model":"opus"}"#).unwrap());
    }

    #[test]
    fn managed_hook_detection() {
        assert!(is_managed_hook(&json!({"command": "C:/Users/John/AppData/Local/Monolith/Monolith.exe hook prompt --agent codex"})));
        assert!(is_managed_hook(&json!({"command": "C:/PROGRA~1/MONOLI~1/MONOLI~1.EXE hook stop --agent codex"})));
        assert!(is_managed_hook(&json!({"command": "/Applications/Monolith.app/Contents/MacOS/monolith", "args": ["hook", "end", "--agent", "claude-code"]})));
        assert!(!is_managed_hook(&json!({"command": "monolith-backup.sh"})));
        assert!(!is_managed_hook(&json!({"command": "git hook run --agent x"})));
    }

    #[test]
    fn codex_and_gemini_hooks() {
        let tmp = tempfile::tempdir().unwrap();
        let e = env(tmp.path());
        let hooks = e.home.join(".codex/hooks.json");
        std::fs::create_dir_all(hooks.parent().unwrap()).unwrap();
        let user = r#"{"hooks":{"SessionStart":[{"matcher":"startup","hooks":[{"type":"command","command":"other-tool --hook; exit 0","timeout":60}]}]}}"#;
        std::fs::write(&hooks, user).unwrap();
        let cfg = hcfg("/opt/Monolith/monolith", true);
        sync_hooks(&e, "codex", &cfg).unwrap();
        let m = read_json(&hooks).unwrap();
        let ss = &m["hooks"]["SessionStart"];
        assert_eq!(ss[0]["matcher"], "startup");
        assert_eq!(ss[0]["hooks"][0]["timeout"], 60);
        #[cfg(not(windows))]
        assert_eq!(ss[1]["hooks"][0]["command"], "/opt/Monolith/monolith hook start --agent codex");
        assert_eq!(handlers(&m, "UserPromptSubmit")[0]["timeout"], 5);
        remove_hooks(&e, "codex").unwrap();
        assert_eq!(read_json(&hooks).unwrap(), serde_json::from_str::<Map<String, Value>>(user).unwrap());

        // Gemini: BeforeAgent/AfterAgent, millisecond timeout, mcpServers untouched.
        let gs = e.home.join(".gemini/settings.json");
        std::fs::create_dir_all(gs.parent().unwrap()).unwrap();
        std::fs::write(&gs, r#"{"mcpServers":{"x":{"command":"y"}}}"#).unwrap();
        sync_hooks(&e, "gemini-cli", &cfg).unwrap();
        let m = read_json(&gs).unwrap();
        assert_eq!(handlers(&m, "BeforeAgent")[0]["timeout"], 5000);
        assert!(handlers(&m, "AfterAgent")[0]["command"].as_str().unwrap().contains("hook stop --agent gemini-cli"));
        assert_eq!(m["mcpServers"]["x"]["command"], "y");
        assert_eq!(sync_hooks(&e, "cursor", &cfg).unwrap(), HookState::Unsupported);
    }

    #[test]
    fn codex_notify_fallback_and_conflict() {
        let argv: Vec<String> = ["/opt/monolith", "hook", "notify", "--agent", "codex"].iter().map(|s| s.to_string()).collect();
        // No notify: ours is added (top level, before tables).
        let NotifyResult::Set(t) = toml_set_notify("model = \"x\"\n\n[features]\nhooks = false\n", &argv).unwrap() else { panic!() };
        let doc: toml_edit::DocumentMut = t.parse().unwrap();
        assert_eq!(doc["notify"].as_array().unwrap().len(), 5);
        assert!(t.find("notify").unwrap() < t.find("[features]").unwrap(), "{t}");
        // Ours again: updated (exe moved), not a conflict.
        let moved: Vec<String> = ["/new/monolith", "hook", "notify", "--agent", "codex"].iter().map(|s| s.to_string()).collect();
        let NotifyResult::Set(t2) = toml_set_notify(&t, &moved).unwrap() else { panic!() };
        assert!(t2.contains("/new/monolith") && !t2.contains("/opt/monolith"));
        // The user's own notify: left alone and reported.
        let own = "notify = [\"C:\\\\Tools\\\\notifier.exe\", \"turn-ended\"]\n";
        assert_eq!(toml_set_notify(own, &argv).unwrap(), NotifyResult::Conflict);
        assert_eq!(toml_remove_notify(own).unwrap(), None, "never remove a foreign notify");
        assert!(!toml_remove_notify(&t2).unwrap().unwrap().contains("notify"));

        // End to end through sync_hooks with hooks disabled in Codex.
        let tmp = tempfile::tempdir().unwrap();
        let e = env(tmp.path());
        let cfgp = e.home.join(".codex/config.toml");
        std::fs::create_dir_all(cfgp.parent().unwrap()).unwrap();
        std::fs::write(&cfgp, format!("{own}\n[features]\nhooks = false\n")).unwrap();
        let st = sync_hooks(&e, "codex", &hcfg("/opt/monolith", true)).unwrap();
        assert!(matches!(st, HookState::Conflict(_)));
        assert!(std::fs::read_to_string(&cfgp).unwrap().contains("notifier.exe"));
        assert_eq!(detect(&e, "codex").hooks, "conflict");
        assert!(!e.home.join(".codex/hooks.json").exists(), "hooks.json not written while hooks are off");
        // Without the user's notify the fallback is installed, and removed again by uninstall.
        std::fs::write(&cfgp, "[features]\nhooks = false\n").unwrap();
        assert_eq!(sync_hooks(&e, "codex", &hcfg("/opt/monolith", true)).unwrap(), HookState::On);
        assert_eq!(detect(&e, "codex").hooks, "on");
        remove_hooks(&e, "codex").unwrap();
        assert!(!std::fs::read_to_string(&cfgp).unwrap().contains("notify"));
    }

    #[test]
    fn launch_repair_resyncs_installed_tools() {
        let tmp = tempfile::tempdir().unwrap();
        let e = env(tmp.path());
        let local = |port: u16| Endpoint { name: "monolith-local".into(), url: format!("http://127.0.0.1:{port}/mcp"), token: "loc".into() };
        install(&e, "claude-code", &[local(5000)]).unwrap();
        // Simulate an old install: stale skill version, extra legacy entry, no hooks.
        let skill = e.home.join(".claude/skills/monolith");
        std::fs::write(skill.join("VERSION"), "1.0.0\n").unwrap();
        std::fs::write(skill.join("stale.md"), "old").unwrap();
        let cfg = e.home.join(".claude.json");
        let mut m = read_json(&cfg).unwrap();
        m["mcpServers"]["monolith-local"] = json!({"type": "http", "url": "http://127.0.0.1:1/mcp"});
        write_json(&cfg, &m).unwrap();
        // Tools never connected are left alone.
        std::fs::create_dir_all(e.home.join(".codex")).unwrap();

        let hooks = hcfg("/opt/monolith", true);
        let changed = repair(&e, "claude-code", Some(&local(6000)), &hooks).unwrap();
        assert!(changed.contains(&"skill") && changed.contains(&"mcp") && changed.contains(&"hooks"), "{changed:?}");
        assert_eq!(installed_skill_version(&skill).as_deref(), Some(skill_version().as_str()));
        assert!(!skill.join("stale.md").exists());
        let m = read_json(&cfg).unwrap();
        assert!(m["mcpServers"].get("monolith-local").is_none());
        assert_eq!(m["mcpServers"]["monolith"]["url"], "http://127.0.0.1:6000/mcp");
        assert_eq!(detect(&e, "claude-code").hooks, "on");
        assert!(repair(&e, "codex", Some(&local(6000)), &hooks).unwrap().is_empty());
        assert!(!e.home.join(".codex/hooks.json").exists());
        // Second launch: nothing to do, nothing written.
        let snap = std::fs::read_to_string(&cfg).unwrap();
        assert!(repair(&e, "claude-code", Some(&local(6000)), &hooks).unwrap().is_empty());
        assert_eq!(std::fs::read_to_string(&cfg).unwrap(), snap);
        // A cloud entry is never repointed at the local endpoint.
        install(&e, "claude-code", &eps("cloud")).unwrap();
        repair(&e, "claude-code", Some(&local(7000)), &hooks).unwrap();
        assert_eq!(read_json(&cfg).unwrap()["mcpServers"]["monolith"]["url"], "https://cloud.example/mcp");
    }

    #[test]
    fn unchanged_json_keeps_user_formatting() {
        let tmp = tempfile::tempdir().unwrap();
        let e = env(tmp.path());
        let cfg = e.home.join(".cursor/mcp.json");
        std::fs::create_dir_all(cfg.parent().unwrap()).unwrap();
        install(&e, "cursor", &eps("t")).unwrap();
        // The user (or another tool) reformats the file with 4-space indents and adds keys.
        let mut m = read_json(&cfg).unwrap();
        m.insert("big".into(), json!(1e3));
        let custom = serde_json::to_string(&Value::Object(m)).unwrap().replace("1000.0", "1e3");
        std::fs::write(&cfg, &custom).unwrap();
        let mtime = std::fs::metadata(&cfg).unwrap().modified().unwrap();
        install(&e, "cursor", &eps("t")).unwrap();
        assert_eq!(std::fs::read_to_string(&cfg).unwrap(), custom, "no-op install must not rewrite the file");
        assert_eq!(std::fs::metadata(&cfg).unwrap().modified().unwrap(), mtime);
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_config_stays_a_symlink() {
        let tmp = tempfile::tempdir().unwrap();
        let e = env(tmp.path());
        let real = tmp.path().join("dotfiles/claude.json");
        std::fs::create_dir_all(real.parent().unwrap()).unwrap();
        std::fs::create_dir_all(&e.home).unwrap();
        std::fs::write(&real, "{\"keep\": true}").unwrap();
        std::os::unix::fs::symlink(&real, e.home.join(".claude.json")).unwrap();
        install(&e, "claude-code", &eps("t")).unwrap();
        assert!(std::fs::symlink_metadata(e.home.join(".claude.json")).unwrap().file_type().is_symlink());
        assert_eq!(read_json(&real).unwrap()["keep"], true);
    }

    #[test]
    fn one_endpoint_per_client() {
        let local = vec![Endpoint { name: "monolith-local".into(), url: "http://127.0.0.1:1/mcp".into(), token: "l".into() }];
        let p = pick_endpoint(&local).unwrap();
        assert_eq!((p.name.as_str(), p.url.as_str()), ("monolith", "http://127.0.0.1:1/mcp"));
        let mut both = eps("c");
        both.reverse();
        assert_eq!(pick_endpoint(&both).unwrap().url, "https://cloud.example/mcp");
        assert!(pick_endpoint(&[]).is_none());
    }

    #[test]
    fn invalid_json_is_not_clobbered() {
        let tmp = tempfile::tempdir().unwrap();
        let e = env(tmp.path());
        let cfg = e.home.join(".cursor/mcp.json");
        std::fs::create_dir_all(cfg.parent().unwrap()).unwrap();
        std::fs::write(&cfg, "{ // comment\n }").unwrap();
        assert!(install(&e, "cursor", &eps("t")).is_err());
        assert_eq!(std::fs::read_to_string(&cfg).unwrap(), "{ // comment\n }");
    }

    #[test]
    fn toml_merge_and_remove() {
        let tmp = tempfile::tempdir().unwrap();
        let e = env(tmp.path());
        let cfg = e.home.join(".codex/config.toml");
        std::fs::create_dir_all(cfg.parent().unwrap()).unwrap();
        let original = "# my codex config\nmodel = \"gpt-5\"  # inline comment\n\n[mcp_servers.docs]\ncommand = \"docs-mcp\"\n";
        std::fs::write(&cfg, original).unwrap();
        install(&e, "codex", &eps("tok")).unwrap();
        let text = std::fs::read_to_string(&cfg).unwrap();
        assert!(text.starts_with("# my codex config\nmodel = \"gpt-5\"  # inline comment\n"), "{text}");
        assert!(text.contains("[mcp_servers.monolith]"));
        assert!(text.contains("url = \"https://cloud.example/mcp\""));
        assert!(text.contains("Authorization = \"Bearer tok\""));
        assert!(text.contains("[mcp_servers.docs]"));
        let doc: toml_edit::DocumentMut = text.parse().unwrap();
        assert!(doc["mcp_servers"].get("monolith-local").is_none());
        assert_eq!(std::fs::read_to_string(backup_path(&cfg)).unwrap(), original);
        assert!(detect(&e, "codex").installed);
        // Codex uses ~/.codex/skills now: a block left by an older install is removed, user text kept.
        std::fs::write(e.home.join(".codex/AGENTS.md"), format!("# Mine

{BLOCK_BEGIN}
old
{BLOCK_END}
")).unwrap();
        install(&e, "codex", &eps("tok")).unwrap();
        let agents = std::fs::read_to_string(e.home.join(".codex/AGENTS.md")).unwrap();
        assert_eq!(agents, "# Mine
");
        assert!(e.home.join(".codex/skills/monolith/SKILL.md").is_file());
        // Stale files from an older skill version don't linger.
        std::fs::write(e.home.join(".codex/skills/monolith/stale.md"), "x").unwrap();
        install(&e, "codex", &eps("tok")).unwrap();
        assert!(!e.home.join(".codex/skills/monolith/stale.md").exists());

        uninstall(&e, "codex").unwrap();
        let text = std::fs::read_to_string(&cfg).unwrap();
        assert!(!text.contains("monolith"));
        assert!(text.contains("[mcp_servers.docs]"));
        assert!(text.contains("model = \"gpt-5\"  # inline comment"));
        assert!(!e.home.join(".codex/skills/monolith").exists());
    }

    #[test]
    fn managed_block_insert_replace_remove() {
        let t = upsert_block("", "hello");
        assert_eq!(t, format!("{BLOCK_BEGIN}\nhello\n{BLOCK_END}\n"));
        let user = "# Mine\n\nKeep this.\n";
        let a = upsert_block(user, "v1");
        assert!(a.starts_with(user));
        let b = upsert_block(&a, "v2");
        assert!(b.contains("v2") && !b.contains("v1"));
        assert_eq!(b.matches(BLOCK_BEGIN).count(), 1);
        let mid = format!("top\n\n{BLOCK_BEGIN}\nold\n{BLOCK_END}\n\nbottom\n");
        assert_eq!(remove_block(&mid), "top\n\nbottom\n");
        assert_eq!(remove_block(&b), "# Mine\n\nKeep this.\n");
        assert_eq!(remove_block(&t), "");
    }

    #[test]
    fn gemini_and_desktop_entries() {
        let tmp = tempfile::tempdir().unwrap();
        let e = env(tmp.path());
        std::fs::create_dir_all(e.app_config.join("Claude")).unwrap();
        install(&e, "gemini-cli", &eps("g")).unwrap();
        let m = read_json(&e.home.join(".gemini/settings.json")).unwrap();
        assert_eq!(m["mcpServers"]["monolith"]["httpUrl"], "https://cloud.example/mcp");
        assert!(std::fs::read_to_string(e.home.join(".gemini/GEMINI.md")).unwrap().contains(BLOCK_END));
        // No pre-existing file: nothing to back up.
        assert!(!backup_path(&e.home.join(".gemini/settings.json")).exists());
        assert!(detect(&e, "claude-desktop").detected);
        install(&e, "claude-desktop", &eps("d")).unwrap();
        let m = read_json(&e.app_config.join("Claude/claude_desktop_config.json")).unwrap();
        assert_eq!(m["mcpServers"]["monolith"]["args"][1], "mcp-remote");
        assert_eq!(m["mcpServers"]["monolith"]["env"]["MONOLITH_AUTH"], "Bearer d");
        uninstall(&e, "gemini-cli").unwrap();
        assert!(!std::fs::read_to_string(e.home.join(".gemini/GEMINI.md")).unwrap().contains(BLOCK_BEGIN));
    }
}
