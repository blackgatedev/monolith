//! Headless agent-hook mode: `Monolith.exe hook <event> --agent <id> [--app <identifier>]`.
//!
//! AI CLIs (Claude Code, Codex, Gemini CLI) run this on prompt submit / turn end / session end.
//! It reads the hook JSON from stdin, forwards a tiny presence event to the running app's local
//! MCP endpoint and exits. Rules: never print anything (Claude Code injects UserPromptSubmit
//! stdout into the model context), always exit 0, never start the GUI, finish fast (a hard
//! ~1.5 s network budget; typically a few ms when the app is not running).
//!
//! The endpoint (URL + bearer) comes from `hook-endpoint.json` in the app data dir, written by
//! the app while its local MCP server runs (see `write_endpoint`).

use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

pub const ENDPOINT_FILE: &str = "hook-endpoint.json";
pub const HOOK_TOOL: &str = "monolith_hook";
const CONNECT_TIMEOUT: Duration = Duration::from_millis(300);
const TOTAL_BUDGET: Duration = Duration::from_millis(1500);
const STDIN_WAIT: Duration = Duration::from_millis(400);
const STDIN_MAX: u64 = 1 << 20;
const SUMMARY_MAX: usize = 70;
const DETAIL_MAX: usize = 800;

/// What the app tells hooks (also the master toggle and the share mode).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct EndpointFile {
    pub url: String,
    pub token: String,
    /// Master toggle: false = hooks stay installed only until the next repair, and do nothing.
    #[serde(default = "yes")]
    pub hooks: bool,
    /// "summary" (redacted prompt summary) | "repo" (only "Working in <repo>").
    #[serde(default = "summary")]
    pub share: String,
}
fn yes() -> bool {
    true
}
fn summary() -> String {
    "summary".into()
}

/// `main()` calls this first. Returns true when this process was a hook invocation (then the
/// caller must return without starting Tauri).
pub fn run_from_args() -> bool {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) != Some("hook") {
        return false;
    }
    // Never let a panic print to stderr/stdout or return non-zero.
    std::panic::set_hook(Box::new(|_| {}));
    let _ = std::panic::catch_unwind(|| run(&args[1..]));
    true
}

#[derive(Debug, Default, PartialEq)]
pub struct HookArgs {
    pub event: String,
    pub agent: String,
    pub app: Option<String>,
    /// Trailing positional (Codex `notify` passes its JSON payload as the last argv).
    pub payload_arg: Option<String>,
}

pub fn parse_args(args: &[String]) -> HookArgs {
    let mut out = HookArgs { event: args.first().cloned().unwrap_or_default(), ..Default::default() };
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--agent" => {
                out.agent = args.get(i + 1).cloned().unwrap_or_default();
                i += 1;
            }
            "--app" => {
                out.app = args.get(i + 1).cloned();
                i += 1;
            }
            s => out.payload_arg = Some(s.to_string()),
        }
        i += 1;
    }
    if out.agent.is_empty() {
        out.agent = "other".into();
    }
    out
}

fn run(args: &[String]) {
    let started = Instant::now();
    let a = parse_args(args);
    let app_id = a.app.clone().unwrap_or_else(|| crate::aitools::PRODUCTION_IDENTIFIER.to_string());
    let Some(dir) = app_data_dir_for(&app_id) else { return };
    // Cheapest check first: no endpoint file = app not running (or MCP off) -> exit at once.
    let Some(ep) = read_endpoint(&dir) else { return };
    if !ep.hooks {
        return;
    }
    let payload = match a.payload_arg.as_deref().filter(|s| s.trim_start().starts_with('{')) {
        Some(p) => serde_json::from_str(p).unwrap_or(Value::Null),
        None => read_stdin_json(),
    };
    let Some(ev) = normalize_event(&a.event) else { return };
    let Some(session) = session_of(&payload) else { return };
    let ext = external_id(&a.agent, session);
    // Heartbeats (after every tool call) are throttled locally: no network unless the last call
    // for this agent session is older than BEAT_EVERY. A file mtime check: a few µs.
    if !note_activity(&dir.join(STATE_DIR), ev, &ext, SystemTime::now()) {
        return;
    }
    let Some(arguments) = build_call(&a.event, &a.agent, &payload, &ep.share) else { return };
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": HOOK_TOOL, "arguments": arguments } });
    let _ = post(&ep, &a.agent, &body.to_string(), started);
}

pub const STATE_DIR: &str = "hook-state";
pub const BEAT_EVERY: Duration = Duration::from_secs(60);

fn session_of(p: &Value) -> Option<&str> {
    s(p, &["session_id", "sessionId", "conversation_id", "thread-id", "thread_id"])
}

/// Per-session "last call" marker. Returns false when a heartbeat should be skipped. Every sent
/// event refreshes the marker; `end` removes it and prunes markers older than a day.
pub fn note_activity(state: &Path, ev: &str, ext: &str, now: SystemTime) -> bool {
    let marker = state.join(ext);
    if ev == "end" {
        let _ = std::fs::remove_file(&marker);
        if let Ok(rd) = std::fs::read_dir(state) {
            for e in rd.flatten() {
                let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| now.duration_since(t).ok()).map(|d| d > Duration::from_secs(86_400)).unwrap_or(false);
                if old {
                    let _ = std::fs::remove_file(e.path());
                }
            }
        }
        return true;
    }
    if ev == "beat" {
        let fresh = std::fs::metadata(&marker).and_then(|m| m.modified()).ok().and_then(|t| now.duration_since(t).ok()).map(|d| d < BEAT_EVERY).unwrap_or(false);
        if fresh {
            return false;
        }
    }
    if ev != "start" {
        let _ = std::fs::create_dir_all(state);
        if let Ok(f) = std::fs::OpenOptions::new().create(true).truncate(true).write(true).open(&marker) {
            let _ = f.set_modified(now);
        }
    }
    true
}

/// Tauri's `app_data_dir` without Tauri: `<data dir>/<identifier>`.
pub fn app_data_dir_for(identifier: &str) -> Option<PathBuf> {
    #[allow(deprecated)]
    let home = std::env::home_dir();
    let base = if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from).or_else(|| home.map(|h| h.join("AppData").join("Roaming")))
    } else if cfg!(target_os = "macos") {
        home.map(|h| h.join("Library").join("Application Support"))
    } else {
        std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).or_else(|| home.map(|h| h.join(".local").join("share")))
    }?;
    Some(base.join(identifier))
}

pub fn read_endpoint(dir: &Path) -> Option<EndpointFile> {
    let text = std::fs::read_to_string(dir.join(ENDPOINT_FILE)).ok()?;
    serde_json::from_str(&text).ok()
}

/// Written by the app when its local MCP starts (and on hook-setting changes); removed on stop.
pub fn write_endpoint(dir: &Path, ep: &EndpointFile) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let path = dir.join(ENDPOINT_FILE);
    let text = serde_json::to_string(ep).unwrap_or_default();
    if std::fs::read_to_string(&path).ok().as_deref() == Some(text.as_str()) {
        return Ok(());
    }
    let tmp = dir.join(format!(".{ENDPOINT_FILE}.tmp"));
    {
        let mut f = std::fs::File::create(&tmp)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            f.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        }
        f.write_all(text.as_bytes())?;
    }
    std::fs::rename(&tmp, &path)
}

pub fn remove_endpoint(dir: &Path) {
    let _ = std::fs::remove_file(dir.join(ENDPOINT_FILE));
}

/// Reads stdin on a helper thread so an inherited console (no pipe) can never block the hook.
fn read_stdin_json() -> Value {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = std::io::stdin().take(STDIN_MAX).read_to_end(&mut buf);
        let _ = tx.send(buf);
    });
    match rx.recv_timeout(STDIN_WAIT) {
        Ok(buf) => serde_json::from_slice(&buf).unwrap_or(Value::Null),
        Err(_) => Value::Null,
    }
}

fn s<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|k| v.get(*k).and_then(|x| x.as_str())).map(str::trim).filter(|x| !x.is_empty())
}

/// Map a CLI's hook event name (or our short alias) to prompt | stop | end | start | notify.
pub fn normalize_event(e: &str) -> Option<&'static str> {
    Some(match e.to_ascii_lowercase().as_str() {
        "prompt" | "userpromptsubmit" | "beforeagent" | "beforesubmitprompt" => "prompt",
        "stop" | "afteragent" => "stop",
        "end" | "sessionend" => "end",
        "start" | "sessionstart" => "start",
        "notify" => "notify",
        "attention" | "notification" => "attention",
        "beat" | "posttooluse" | "aftertool" => "beat",
        _ => return None,
    })
}

/// The `monolith_hook` arguments for one event, or None when there is nothing to send.
pub fn build_call(event: &str, agent: &str, p: &Value, share: &str) -> Option<Value> {
    let ev = normalize_event(event)?;
    // Codex notify: {"type":"agent-turn-complete","thread-id":…,"cwd":…,"input-messages":[…]}
    let session = session_of(p)?;
    let external_id = external_id(agent, session);
    let mut out = json!({ "event": ev, "external_id": external_id, "agent": agent });
    let o = out.as_object_mut().unwrap();
    // Claude Code only sends `model` on SessionStart (and not always): fall back to the newest
    // assistant entry in the session transcript, so every event carries it.
    let model = s(p, &["model"]).map(String::from).or_else(|| s(p, &["transcript_path"]).and_then(|t| model_from_transcript(Path::new(t))));
    if let Some(m) = model {
        o.insert("model".into(), json!(clip(&m, 60)));
    }
    let cwd = s(p, &["cwd"]).map(PathBuf::from).or_else(|| {
        p.get("workspace_roots").and_then(|r| r.as_array()).and_then(|r| r.first()).and_then(|x| x.as_str()).map(PathBuf::from)
    });
    let repo = cwd.as_deref().and_then(git_info);
    if let Some((name, branch)) = &repo {
        o.insert("project".into(), json!(clip(name, 60)));
        if let Some(b) = branch {
            o.insert("branch".into(), json!(clip(b, 80)));
        }
    }
    if ev == "prompt" || ev == "notify" {
        let prompt = s(p, &["prompt"]).map(String::from).or_else(|| {
            // Codex notify: the last user input message.
            p.get("input-messages").and_then(|m| m.as_array()).and_then(|m| m.last()).and_then(|x| x.as_str()).map(String::from)
        });
        // Prompts that are only harness-injected text (background task notifications, system
        // reminders, slash-command wrappers) aren't something the user asked: keep the current task.
        let cleaned = prompt.as_deref().and_then(user_text);
        let task = match (share, &repo) {
            ("repo", Some((name, _))) => Some(format!("Working in {name}")),
            ("repo", None) => Some("Working".to_string()),
            _ => match (&prompt, &cleaned) {
                (Some(_), None) => None,
                _ => Some(cleaned.as_deref().map(redact_summary).filter(|t| !t.is_empty()).unwrap_or_else(|| match &repo {
                    Some((name, _)) => format!("Working in {name}"),
                    None => "Working".to_string(),
                })),
            },
        };
        if let Some(task) = task {
            o.insert("task".into(), json!(task));
        }
        // The fuller (still redacted) message for the details view: summary mode only.
        if share != "repo" {
            if let Some(d) = cleaned.as_deref().map(redact_detail).filter(|d| !d.is_empty()) {
                o.insert("detail".into(), json!(d));
            }
        }
    }
    if ev == "attention" {
        // Claude Code Notification: permission prompts and question dialogs block on the user;
        // "idle_prompt" reminders and the like don't.
        let kind = s(p, &["notification_type"]).unwrap_or("");
        let msg = s(p, &["message"]).unwrap_or("").to_ascii_lowercase();
        let blocked = matches!(kind, "permission_prompt" | "elicitation_dialog") || (kind.is_empty() && msg.contains("permission"));
        o.insert("kind".into(), json!(if blocked { "permission" } else { "other" }));
    }
    if ev == "stop" {
        // Did the turn end by asking the user something? (question, or a request to act)
        let last = s(p, &["last_assistant_message", "last-assistant-message"])
            .map(String::from)
            .or_else(|| s(p, &["transcript_path"]).and_then(|t| last_assistant_text(Path::new(t))));
        if last.as_deref().is_some_and(asks_user) {
            o.insert("asks".into(), json!(true));
        }
    }
    Some(out)
}

/// True when the end of an assistant message asks the user a question or to do something.
/// Only the closing paragraphs count, so a question mid-explanation doesn't flag a finished turn.
pub fn asks_user(text: &str) -> bool {
    let paras: Vec<&str> = text.split("\n\n").map(str::trim).filter(|p| !p.is_empty() && !p.starts_with("```")).collect();
    let tail = paras.iter().rev().take(2).copied().collect::<Vec<_>>().join("\n").to_ascii_lowercase();
    if tail.is_empty() {
        return false;
    }
    let question = tail.lines().any(|l| {
        let l = l.trim().trim_end_matches(['*', '_', ')', '"', '`']);
        l.ends_with('?')
    });
    const ASKS: &[&str] = &[
        "let me know", "should i ", "do you want", "would you like", "want me to", "your ok", "your call", "your go-ahead",
        "please run", "can you run", "could you run", "run this", "i need you to", "need you to", "need your", "waiting on you",
        "please confirm", "confirm that", "which do you", "which one", "pick one", "choose ",
    ];
    question || ASKS.iter().any(|k| tail.contains(k))
}

/// Text of the newest assistant message in a Claude Code transcript (JSONL tail).
fn last_assistant_text(path: &Path) -> Option<String> {
    use std::io::{Seek, SeekFrom};
    let mut f = std::fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    f.seek(SeekFrom::Start(len.saturating_sub(512 * 1024))).ok()?;
    let mut buf = Vec::new();
    f.take(512 * 1024).read_to_end(&mut buf).ok()?;
    last_assistant_in(&String::from_utf8_lossy(&buf))
}

pub fn last_assistant_in(jsonl: &str) -> Option<String> {
    for line in jsonl.lines().rev() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if v.get("type").and_then(|t| t.as_str()) != Some("assistant") {
            continue;
        }
        let content = v.pointer("/message/content")?;
        let text: String = match content {
            Value::String(t) => t.clone(),
            Value::Array(parts) => parts.iter().filter_map(|c| (c.get("type")?.as_str()? == "text").then(|| c.get("text")?.as_str()).flatten()).collect::<Vec<_>>().join("\n\n"),
            _ => String::new(),
        };
        if !text.trim().is_empty() {
            return Some(text);
        }
    }
    None
}

/// The part of a prompt the user actually typed: `<tag …>…</tag>` blocks (task notifications,
/// system reminders, pasted content, command wrappers) are removed; a slash command keeps its name.
/// None when nothing user-written is left.
pub fn user_text(prompt: &str) -> Option<String> {
    let mut out = String::new();
    let mut rest = prompt;
    while let Some(i) = rest.find('<') {
        out.push_str(&rest[..i]);
        let after = &rest[i + 1..];
        let name: String = after.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
        let tag_end = after.find('>');
        if name.is_empty() || tag_end.is_none() {
            out.push('<');
            rest = after;
            continue;
        }
        if name == "command-name" {
            // "<command-name>/review</command-name>" → "/review"
            let body = &after[tag_end.unwrap() + 1..];
            if let Some(j) = body.find("</command-name>") {
                out.push_str(body[..j].trim());
                out.push(' ');
                rest = &body[j + "</command-name>".len()..];
                continue;
            }
        }
        let close = format!("</{name}>");
        rest = match after.find(&close) {
            Some(j) => &after[j + close.len()..],
            // unclosed: drop just the opening tag
            None => &after[tag_end.unwrap() + 1..],
        };
    }
    out.push_str(rest);
    let t = out.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("Caveat:")).collect::<Vec<_>>().join("\n");
    (!t.is_empty()).then_some(t)
}

/// Newest `"model":"…"` in the last 256 KB of a Claude Code transcript (JSONL).
fn model_from_transcript(path: &Path) -> Option<String> {
    use std::io::{Seek, SeekFrom};
    let mut f = std::fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    let start = len.saturating_sub(256 * 1024);
    f.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::new();
    f.take(256 * 1024).read_to_end(&mut buf).ok()?;
    model_in(&String::from_utf8_lossy(&buf))
}

pub fn model_in(text: &str) -> Option<String> {
    let key = "\"model\":\"";
    let mut end = text.len();
    while let Some(i) = text[..end].rfind(key) {
        let v = &text[i + key.len()..];
        if let Some(q) = v.find('"') {
            let m = &v[..q];
            if !m.is_empty() && !m.starts_with('<') && m.len() <= 80 && m.chars().all(|c| c.is_ascii_alphanumeric() || "-._:/[]".contains(c)) {
                return Some(m.to_string());
            }
        }
        end = i;
    }
    None
}

/// Stable, non-reversible id for (agent, agent session): the raw session id never leaves the machine.
pub fn external_id(agent: &str, session: &str) -> String {
    let h = crate::util::sha256_hex(format!("monolith-hook|{agent}|{session}").as_bytes());
    format!("hk_{}", &h[..20])
}

fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max.saturating_sub(1)).collect();
    out = out.trim_end().to_string();
    out.push('…');
    out
}

// ── Redaction ───────────────────────────────────────────────────────────────

const SECRET_PREFIXES: &[&str] = &[
    "sk-", "sk_", "pk_", "rk_", "ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_", "glpat-", "xox", "akia", "asia", "aiza", "eyj", "ya29.", "-----begin",
    "bearer",
];
const SECRET_KEYS: &[&str] = &["password", "passwd", "pwd", "pass", "secret", "token", "apikey", "api_key", "api-key", "key", "auth", "authorization", "credential", "credentials", "private_key", "access_key"];

/// First non-empty line, ~70 chars, with URLs, emails, paths, long hex/base64 strings and
/// anything secret-looking replaced by "…".
pub fn redact_summary(prompt: &str) -> String {
    let line = prompt.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    clip(&redact_line(line, &mut false), SUMMARY_MAX)
}

/// The whole message with the same word-by-word redaction as `redact_summary`, keeping line
/// breaks (blank-line runs collapsed), clipped to ~800 chars.
pub fn redact_detail(text: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut secret_next = false;
    for l in text.lines() {
        let r = redact_line(l.trim(), &mut secret_next);
        if r.is_empty() && lines.last().map(|x| x.is_empty()).unwrap_or(true) {
            continue;
        }
        lines.push(r);
    }
    while lines.last().map(|x| x.is_empty()).unwrap_or(false) {
        lines.pop();
    }
    clip(&lines.join("\n"), DETAIL_MAX)
}

/// One line, redacted word by word. `secret_next` carries a trailing "password:" key over to
/// the first word of the next line.
fn redact_line(line: &str, secret_next: &mut bool) -> String {
    let mut words: Vec<String> = Vec::new();
    for raw in line.split_whitespace() {
        if *secret_next {
            *secret_next = false;
            words.push("…".into());
            continue;
        }
        let lower = raw.to_ascii_lowercase();
        let lead = raw.len() - raw.trim_start_matches(|c: char| "\"'`([{<".contains(c)).len();
        let core_end = raw.trim_end_matches(|c: char| "\"'`)]}>.,;:!?".contains(c)).len().max(lead);
        let (pre, core, post) = (&raw[..lead], &raw[lead..core_end], &raw[core_end..]);
        // "password: hunter2" / "token hunter2" -> redact the following word.
        let bare = lower.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-');
        if SECRET_KEYS.contains(&bare) && (raw.ends_with(':') || raw.ends_with('=') || matches!(bare, "password" | "passwd" | "token" | "secret" | "apikey" | "api_key" | "bearer")) {
            words.push(raw.to_string());
            *secret_next = true;
            continue;
        }
        if let Some(eq) = core.find(['=', ':']).filter(|&i| i > 0 && !core.contains("://")) {
            let k = core[..eq].to_ascii_lowercase();
            let k = k.trim_start_matches("--");
            if SECRET_KEYS.iter().any(|s| k == *s || k.ends_with(&format!("_{s}")) || k.ends_with(&format!("-{s}"))) {
                words.push(format!("{pre}{}…{post}", &core[..=eq]));
                continue;
            }
        }
        let w = if is_sensitive(core) {
            "…".to_string()
        } else if let Some(base) = path_base(core) {
            base
        } else {
            core.to_string()
        };
        words.push(format!("{pre}{w}{post}"));
    }
    // Collapse runs of "…".
    let mut out: Vec<String> = Vec::new();
    for w in words {
        if w == "…" && out.last().map(|l| l == "…").unwrap_or(false) {
            continue;
        }
        out.push(w);
    }
    out.join(" ")
}

fn is_sensitive(w: &str) -> bool {
    if w.is_empty() {
        return false;
    }
    let lower = w.to_ascii_lowercase();
    if lower.contains("://") || lower.starts_with("www.") {
        return true;
    }
    if let Some(at) = w.find('@') {
        let (user, dom) = (&w[..at], &w[at + 1..]);
        if !user.is_empty() && dom.contains('.') && !dom.starts_with('.') {
            return true;
        }
    }
    if w.len() >= 12 && SECRET_PREFIXES.iter().any(|p| lower.starts_with(p)) {
        return true;
    }
    let hex = w.len() >= 16 && w.chars().all(|c| c.is_ascii_hexdigit()) && w.chars().any(|c| c.is_ascii_digit());
    if hex {
        return true;
    }
    // base64 / base64url / random tokens: long, no spaces, mixed letters+digits.
    if w.len() >= 20 && w.chars().all(|c| c.is_ascii_alphanumeric() || "+/=_-".contains(c)) {
        let digits = w.chars().filter(|c| c.is_ascii_digit()).count();
        let upper = w.chars().filter(|c| c.is_ascii_uppercase()).count();
        let lower_n = w.chars().filter(|c| c.is_ascii_lowercase()).count();
        if digits >= 2 && (upper + lower_n) >= 6 && (upper >= 2 || w.contains(['+', '/', '='])) {
            return true;
        }
        if digits >= 6 && upper + lower_n >= 6 {
            return true;
        }
    }
    false
}

/// `C:\Users\john\proj\file.rs` / `/home/john/x/y.ts` -> `file.rs` (never leak user paths).
fn path_base(w: &str) -> Option<String> {
    let win = w.len() > 3 && w.as_bytes()[1] == b':' && (w.as_bytes()[2] == b'\\' || w.as_bytes()[2] == b'/');
    let unc = w.starts_with("\\\\");
    let unix = w.starts_with('/') && w[1..].contains('/');
    let home = w.starts_with("~/") || w.starts_with("~\\");
    if !(win || unc || unix || home) {
        return None;
    }
    let base = w.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or("");
    Some(if base.is_empty() { "…".into() } else { base.to_string() })
}

// ── Git ─────────────────────────────────────────────────────────────────────

/// (repo name, branch) for the git repo containing `cwd`; falls back to the folder name.
pub fn git_info(cwd: &Path) -> Option<(String, Option<String>)> {
    let mut dir = Some(cwd);
    let mut depth = 0;
    while let Some(d) = dir {
        if depth > 40 {
            break;
        }
        let git = d.join(".git");
        if git.exists() {
            let name = d.file_name()?.to_string_lossy().to_string();
            return Some((name, branch_of(d, &git)));
        }
        dir = d.parent();
        depth += 1;
    }
    cwd.file_name().map(|n| (n.to_string_lossy().to_string(), None))
}

fn branch_of(root: &Path, git: &Path) -> Option<String> {
    let gitdir = if git.is_file() {
        let t = std::fs::read_to_string(git).ok()?;
        let p = PathBuf::from(t.trim().strip_prefix("gitdir:")?.trim());
        if p.is_absolute() { p } else { root.join(p) }
    } else {
        git.to_path_buf()
    };
    let head = std::fs::read_to_string(gitdir.join("HEAD")).ok()?;
    let head = head.trim();
    match head.strip_prefix("ref:") {
        Some(r) => Some(r.trim().trim_start_matches("refs/heads/").to_string()),
        None if head.len() >= 7 => Some(head[..7].to_string()),
        None => None,
    }
}

// ── HTTP ────────────────────────────────────────────────────────────────────

fn parse_http_url(url: &str) -> Option<(String, String)> {
    let rest = url.strip_prefix("http://")?;
    let (host, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    Some((host.to_string(), path.to_string()))
}

/// One JSON-RPC POST, bounded by `TOTAL_BUDGET` from process start. Loopback only.
pub fn post(ep: &EndpointFile, agent: &str, body: &str, started: Instant) -> std::io::Result<u16> {
    let err = |m: &str| std::io::Error::other(m.to_string());
    let (host, path) = parse_http_url(&ep.url).ok_or_else(|| err("bad url"))?;
    let addr: SocketAddr = host.to_socket_addrs()?.next().ok_or_else(|| err("no addr"))?;
    if !addr.ip().is_loopback() {
        return Err(err("not loopback"));
    }
    let left = || TOTAL_BUDGET.checked_sub(started.elapsed()).filter(|d| !d.is_zero());
    let mut sock = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT.min(left().ok_or_else(|| err("budget"))?))?;
    sock.set_nodelay(true).ok();
    sock.set_write_timeout(left())?;
    let ua: String = agent.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    let req = format!(
        "POST {path} HTTP/1.1\r\nHost: {host}\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\nAccept: application/json\r\nUser-Agent: {ua} (monolith-hook)\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        ep.token,
        body.len()
    );
    sock.write_all(req.as_bytes())?;
    // Wait for the status line so the app has received the call (it runs in the webview).
    sock.set_read_timeout(left())?;
    let mut buf = [0u8; 512];
    let n = sock.read(&mut buf)?;
    let head = std::str::from_utf8(&buf[..n]).unwrap_or("");
    Ok(head.get(9..12).and_then(|c| c.parse().ok()).unwrap_or(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn args() {
        let h = parse_args(&a(&["prompt", "--agent", "claude-code"]));
        assert_eq!((h.event.as_str(), h.agent.as_str(), h.app.as_deref()), ("prompt", "claude-code", None));
        let h = parse_args(&a(&["notify", "--agent", "codex", "--app", "app.test", "{\"type\":\"x\"}"]));
        assert_eq!(h.app.as_deref(), Some("app.test"));
        assert_eq!(h.payload_arg.as_deref(), Some("{\"type\":\"x\"}"));
        assert_eq!(parse_args(&a(&["stop"])).agent, "other");
    }

    #[test]
    fn redaction() {
        assert_eq!(redact_summary("\n\n  Fix the login loop on expired tokens\nmore details here"), "Fix the login loop on expired tokens");
        let r = redact_summary("check https://example.com/a?token=abc and mail john@example.com now");
        assert_eq!(r, "check … and mail … now");
        let r = redact_summary("use key sk-ant-REDACTEDexample000000000000 for the api");
        assert!(!r.contains("sk-ant"), "{r}");
        let r = redact_summary("set API_KEY=supersecretvalue123 and password: hunter2 please");
        assert!(!r.contains("supersecret") && !r.contains("hunter2"), "{r}");
        assert!(r.contains("API_KEY=…"), "{r}");
        let r = redact_summary("commit deadbeefdeadbeefdeadbeef0123 and token aGVsbG8gd29ybGQgdGhpcyBpcyBiYXNlNjQ=");
        assert!(!r.contains("deadbeef") && !r.contains("aGVsbG8"), "{r}");
        let r = redact_summary("open C:\\Users\\john\\proj\\src\\main.rs and /home/john/app/lib.ts");
        assert_eq!(r, "open main.rs and lib.ts");
        let long = redact_summary(&"word ".repeat(40));
        assert!(long.chars().count() <= SUMMARY_MAX && long.ends_with('…'), "{long}");
        // Ordinary code words survive.
        assert_eq!(redact_summary("rename useAiStore to useAgentStore in ui"), "rename useAiStore to useAgentStore in ui");
        assert_eq!(redact_summary("Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc"), "Bearer …");
        assert_eq!(redact_summary(""), "");
    }

    #[test]
    fn detail_redaction_is_multiline() {
        let text = "Fix the login loop\n\n\nsee https://example.com/x?token=1 and mail john@example.com\npassword:\nhunter2 is the old one\nset API_KEY=supersecretvalue123 now\nopen C:\\Users\\john\\proj\\main.rs\nkey sk-ant-REDACTEDexample000000000000 here\n\n";
        let d = redact_detail(text);
        assert_eq!(d, "Fix the login loop\n\nsee … and mail …\npassword:\n… is the old one\nset API_KEY=… now\nopen main.rs\nkey … here");
        for bad in ["example.com", "hunter2", "supersecret", "john", "sk-ant"] {
            assert!(!d.contains(bad), "{bad} leaked: {d}");
        }
        let long = redact_detail(&"word ".repeat(400));
        assert!(long.chars().count() <= DETAIL_MAX && long.ends_with('…'));
        assert_eq!(redact_detail("\n  \n"), "");
        // Sent only in summary mode, never in repo mode; harness tags are stripped first.
        let p = json!({"session_id": "s", "cwd": "/nonexistent/proj", "prompt": "<system-reminder>x</system-reminder>\nline one\nline two with john@example.com"});
        let c = build_call("prompt", "claude-code", &p, "summary").unwrap();
        assert_eq!(c["task"], "line one");
        assert_eq!(c["detail"], "line one\nline two with …");
        assert!(build_call("prompt", "claude-code", &p, "repo").unwrap().get("detail").is_none());
        assert!(build_call("stop", "claude-code", &p, "summary").unwrap().get("detail").is_none());
    }

    #[test]
    fn heartbeat_throttle() {
        let tmp = tempfile::tempdir().unwrap();
        let st = tmp.path().join(STATE_DIR);
        let t0 = SystemTime::now();
        // First beat of a session goes out (revives an expired session after a long tool run).
        assert!(note_activity(&st, "beat", "hk_a", t0));
        assert!(!note_activity(&st, "beat", "hk_a", t0 + Duration::from_secs(30)), "throttled under 60 s");
        assert!(note_activity(&st, "beat", "hk_b", t0 + Duration::from_secs(30)), "per session");
        assert!(note_activity(&st, "beat", "hk_a", t0 + Duration::from_secs(61)));
        // Prompts/stops always go out and refresh the marker.
        assert!(note_activity(&st, "prompt", "hk_a", t0 + Duration::from_secs(62)));
        assert!(!note_activity(&st, "beat", "hk_a", t0 + Duration::from_secs(70)));
        assert!(note_activity(&st, "end", "hk_a", t0 + Duration::from_secs(71)));
        assert!(!st.join("hk_a").exists());
        assert!(note_activity(&st, "beat", "hk_a", t0 + Duration::from_secs(72)));
        // Old markers are pruned on session end.
        assert!(note_activity(&st, "end", "hk_x", t0 + Duration::from_secs(3 * 86_400)));
        assert!(!st.join("hk_b").exists());
        let p = json!({"session_id": "s", "cwd": "/nonexistent/proj", "tool_name": "Bash"});
        let c = build_call("PostToolUse", "claude-code", &p, "summary").unwrap();
        assert_eq!(c["event"], "beat");
        assert!(c.get("task").is_none());
    }

    #[test]
    fn harness_text_is_not_a_task() {
        assert_eq!(user_text("<task-notification>\n<task-id>x</task-id>\n</task-notification>"), None);
        assert_eq!(user_text("<system-reminder>be nice</system-reminder>\n  "), None);
        assert_eq!(user_text("<system-reminder>r</system-reminder>\nfix the login bug").as_deref(), Some("fix the login bug"));
        assert_eq!(user_text("<command-name>/review</command-name>\n<command-args></command-args>").as_deref(), Some("/review"));
        assert_eq!(user_text("is 2 < 3 really").as_deref(), Some("is 2 < 3 really"));
        // a notification-only prompt keeps the current task (no "task" field)
        let p = json!({"session_id": "s1", "prompt": "<task-notification><status>completed</status></task-notification>"});
        assert!(build_call("prompt", "claude-code", &p, "summary").unwrap().get("task").is_none());
    }

    #[test]
    fn turn_end_asks_or_idles() {
        assert!(asks_user("Done.\n\nShould I also update the docs?"));
        assert!(asks_user("All set.\n\nRun this, then I'll terminate it:\n\n```\naws login\n```"));
        assert!(asks_user("Shipped.\n\nI still need your OK to kill those processes."));
        assert!(!asks_user("Why did it fail? The cache was stale.\n\nFixed and pushed. All tests pass."));
        assert!(!asks_user("v0.2.9 is live. The server is updated."));
        let t = "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"Want me to deploy?\"}]}}\n{\"type\":\"user\",\"message\":{\"content\":\"x\"}}\n";
        assert_eq!(last_assistant_in(t).as_deref(), Some("Want me to deploy?"));
        let stop = build_call("stop", "claude-code", &json!({"session_id": "s", "last_assistant_message": "Which one do you want?"}), "summary").unwrap();
        assert_eq!(stop["asks"], true);
        let idle = build_call("stop", "claude-code", &json!({"session_id": "s", "last_assistant_message": "Done."}), "summary").unwrap();
        assert!(idle.get("asks").is_none());
        let perm = build_call("Notification", "claude-code", &json!({"session_id": "s", "notification_type": "permission_prompt"}), "summary").unwrap();
        assert_eq!((perm["event"].as_str(), perm["kind"].as_str()), (Some("attention"), Some("permission")));
        let nag = build_call("Notification", "claude-code", &json!({"session_id": "s", "notification_type": "idle_prompt"}), "summary").unwrap();
        assert_eq!(nag["kind"], "other");
    }

    #[test]
    fn model_from_transcript_tail() {
        let t = "{\"message\":{\"model\":\"claude-opus-5-5\"}}\n{\"message\":{\"model\":\"<synthetic>\"}}\n{\"type\":\"user\"}\n";
        assert_eq!(model_in(t).as_deref(), Some("claude-opus-5-5"));
        assert_eq!(model_in("{\"type\":\"user\"}"), None);
    }

    #[test]
    fn calls() {
        let p = json!({"session_id": "abc-123", "cwd": "/nonexistent/dir/proj", "prompt": "Fix bug at https://x.example/y", "model": "claude-opus-5-5"});
        let c = build_call("UserPromptSubmit", "claude-code", &p, "summary").unwrap();
        assert_eq!(c["event"], "prompt");
        assert_eq!(c["task"], "Fix bug at …");
        assert_eq!(c["model"], "claude-opus-5-5");
        assert_eq!(c["project"], "proj");
        assert!(c["external_id"].as_str().unwrap().starts_with("hk_"));
        assert!(!c.to_string().contains("abc-123"), "raw session id never sent");
        let c = build_call("prompt", "claude-code", &p, "repo").unwrap();
        assert_eq!(c["task"], "Working in proj");
        let c = build_call("Stop", "claude-code", &p, "summary").unwrap();
        assert_eq!(c["event"], "stop");
        assert!(c.get("task").is_none());
        assert!(build_call("PreToolUse", "claude-code", &p, "summary").is_none());
        assert!(build_call("prompt", "claude-code", &json!({}), "summary").is_none(), "no session id");
        let n = json!({"type": "agent-turn-complete", "thread-id": "t1", "cwd": "/nonexistent/x", "input-messages": ["first", "do the thing"]});
        let c = build_call("notify", "codex", &n, "summary").unwrap();
        assert_eq!(c["task"], "do the thing");
        assert_ne!(external_id("codex", "t1"), external_id("claude-code", "t1"));
    }

    #[test]
    fn git_detection() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("my-repo");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(repo.join("src/deep")).unwrap();
        std::fs::write(repo.join(".git/HEAD"), "ref: refs/heads/feature/x\n").unwrap();
        assert_eq!(git_info(&repo.join("src/deep")), Some(("my-repo".into(), Some("feature/x".into()))));
        // Worktree: .git is a file pointing elsewhere.
        let wt = tmp.path().join("wt");
        let gd = tmp.path().join("gitdirs/wt");
        std::fs::create_dir_all(&wt).unwrap();
        std::fs::create_dir_all(&gd).unwrap();
        std::fs::write(gd.join("HEAD"), "0123456789abcdef\n").unwrap();
        std::fs::write(wt.join(".git"), format!("gitdir: {}\n", gd.display())).unwrap();
        assert_eq!(git_info(&wt), Some(("wt".into(), Some("0123456".into()))));
    }

    #[test]
    fn endpoint_roundtrip_and_dead_app_is_fast() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(read_endpoint(tmp.path()).is_none());
        // A port nobody listens on: connection refused, well under the budget.
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        drop(l);
        let ep = EndpointFile { url: format!("http://127.0.0.1:{port}/mcp"), token: "t".into(), hooks: true, share: "summary".into() };
        write_endpoint(tmp.path(), &ep).unwrap();
        assert_eq!(read_endpoint(tmp.path()), Some(ep.clone()));
        let t = Instant::now();
        assert!(post(&ep, "claude-code", "{}", t).is_err());
        assert!(t.elapsed() < Duration::from_millis(1000));
        // Non-loopback URLs are refused outright.
        let remote = EndpointFile { url: "http://192.0.2.1:80/mcp".into(), ..ep.clone() };
        assert!(post(&remote, "x", "{}", Instant::now()).is_err());
        remove_endpoint(tmp.path());
        assert!(read_endpoint(tmp.path()).is_none());
        // Old files without the newer fields still parse.
        std::fs::write(tmp.path().join(ENDPOINT_FILE), r#"{"url":"http://127.0.0.1:1/mcp","token":"x"}"#).unwrap();
        let e = read_endpoint(tmp.path()).unwrap();
        assert!(e.hooks && e.share == "summary");
    }
}
