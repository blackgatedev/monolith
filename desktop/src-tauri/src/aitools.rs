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
        Ok(Self { home, app_config, path_var: std::env::var_os("PATH") })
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
    st
}

/// One endpoint per client: the cloud endpoint (`monolith`) when given, else the local one, always
/// written under the name `monolith`.
pub fn pick_endpoint(endpoints: &[Endpoint]) -> Option<Endpoint> {
    let pick = endpoints.iter().find(|e| e.name == "monolith").or_else(|| endpoints.iter().find(|e| e.name == "monolith-local"))?;
    Some(Endpoint { name: "monolith".into(), ..pick.clone() })
}

pub fn install(env: &Env, tool: &str, endpoints: &[Endpoint]) -> AppResult<()> {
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

#[tauri::command]
pub async fn ai_tools_install<R: tauri::Runtime>(app: tauri::AppHandle<R>, tools: Vec<String>, endpoints: Vec<Endpoint>) -> AppResult<Vec<ToolStatus>> {
    guard(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let env = Env::real()?;
        Ok(run_each(&env, &tools, |t| install(&env, t, &endpoints)))
    })
    .await
    .s()?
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
