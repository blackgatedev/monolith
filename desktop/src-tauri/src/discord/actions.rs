//! Driving the official app. Monolith never calls Discord's API: every action is performed by the real
//! client's own code, triggered through its UI (CDP `Runtime.evaluate` to find/route, `Input.*` for genuine
//! keyboard/mouse input, `DOM.setFileInputFiles` for uploads). Each action is verified by watching for the
//! gateway event it should produce ([`Expect`]).
//!
//! This module is pure (validated parameters → page scripts, selector fallbacks, expectations) and unit-
//! tested; `mod.rs` executes the steps.

use serde::Deserialize;
use serde_json::{json, Value};

pub fn snowflake(s: &str) -> bool {
    !s.is_empty() && s.len() <= 20 && s.bytes().all(|b| b.is_ascii_digit())
}
fn guild_ok(s: &str) -> bool {
    s == "@me" || snowflake(s)
}

pub const MAX_TEXT: usize = 4000;

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Action {
    Navigate { guild_id: String, channel_id: Option<String>, message_id: Option<String> },
    /// Mirror the draft into the app's composer (the app sends typing itself).
    Draft { guild_id: String, channel_id: String, text: String },
    Send { guild_id: String, channel_id: String, text: String, reply_to: Option<String> },
    Edit { guild_id: String, channel_id: String, message_id: String, text: String },
    Delete { guild_id: String, channel_id: String, message_id: String },
    /// `emoji`: the unicode char or custom emoji name (matches an existing chip); `name`: the picker search term.
    React { guild_id: String, channel_id: String, message_id: String, emoji: String, name: Option<String> },
    LoadOlder { guild_id: String, channel_id: String },
    Pins { guild_id: String, channel_id: String },
    Search { guild_id: String, channel_id: String, query: String },
    VoiceJoin { guild_id: String, channel_id: String },
    VoiceMute,
    VoiceDeafen,
    VoiceLeave,
}

impl Action {
    pub fn validate(&self) -> Result<(), String> {
        let ids = |g: &str, c: &str| -> Result<(), String> {
            if !guild_ok(g) || !snowflake(c) {
                return Err("invalid id".into());
            }
            Ok(())
        };
        let text = |t: &str| -> Result<(), String> {
            if t.chars().count() > MAX_TEXT {
                return Err("message too long".into());
            }
            Ok(())
        };
        match self {
            Action::Navigate { guild_id, channel_id, message_id } => {
                if !guild_ok(guild_id) || channel_id.as_deref().is_some_and(|c| !snowflake(c)) || message_id.as_deref().is_some_and(|m| !snowflake(m)) {
                    return Err("invalid id".into());
                }
                if message_id.is_some() && channel_id.is_none() {
                    return Err("message without channel".into());
                }
                Ok(())
            }
            Action::Draft { guild_id, channel_id, text: t } => ids(guild_id, channel_id).and_then(|_| text(t)),
            Action::Send { guild_id, channel_id, text: t, reply_to } => {
                ids(guild_id, channel_id)?;
                text(t)?;
                if reply_to.as_deref().is_some_and(|r| !snowflake(r)) {
                    return Err("invalid id".into());
                }
                Ok(())
            }
            Action::Edit { guild_id, channel_id, message_id, text: t } => {
                ids(guild_id, channel_id)?;
                if !snowflake(message_id) || t.trim().is_empty() {
                    return Err("invalid edit".into());
                }
                text(t)
            }
            Action::Delete { guild_id, channel_id, message_id } => ids(guild_id, channel_id).and_then(|_| if snowflake(message_id) { Ok(()) } else { Err("invalid id".into()) }),
            Action::React { guild_id, channel_id, message_id, emoji, name } => {
                ids(guild_id, channel_id)?;
                let bad = |e: &str| e.is_empty() || e.chars().count() > 64 || e.contains(['<', '>', '\n']);
                if !snowflake(message_id) || bad(emoji) || name.as_deref().is_some_and(bad) {
                    return Err("invalid reaction".into());
                }
                Ok(())
            }
            Action::LoadOlder { guild_id, channel_id } | Action::Pins { guild_id, channel_id } | Action::VoiceJoin { guild_id, channel_id } => ids(guild_id, channel_id),
            Action::Search { guild_id, channel_id, query } => {
                ids(guild_id, channel_id)?;
                if query.trim().is_empty() || query.chars().count() > 200 || query.contains('\n') {
                    return Err("invalid search".into());
                }
                Ok(())
            }
            Action::VoiceMute | Action::VoiceDeafen | Action::VoiceLeave => Ok(()),
        }
    }
}

pub fn channel_path(guild: &str, channel: Option<&str>, message: Option<&str>) -> String {
    match (channel, message) {
        (Some(c), Some(m)) => format!("/channels/{guild}/{c}/{m}"),
        (Some(c), None) => format!("/channels/{guild}/{c}"),
        _ => format!("/channels/{guild}"),
    }
}

// ── Selector fallbacks (stable hooks first) ────────────────────────────────

/// Static selectors, most stable first (roles, aria-labels, ids, data-list-ids, then class fragments).
pub const SELECTORS: &[(&str, &[&str])] = &[
    ("composer", &[r#"main form [role="textbox"][data-slate-editor="true"]"#, r#"form [role="textbox"][contenteditable="true"]"#, r#"[role="textbox"][data-slate-editor="true"]"#]),
    ("scroller", &[r#"[data-list-id="chat-messages"]"#, r#"main ol[role="list"]"#, r#"main [class*="scroller"]"#]),
    ("fileInput", &[r#"main form input[type="file"]"#, "input.file-input", r#"input[type="file"]"#]),
    ("replyButton", &[r#"[role="button"][aria-label="Reply"]"#, r#"[aria-label="Reply"]"#]),
    ("addReaction", &[r#"[role="button"][aria-label="Add Reaction"]"#, r#"[aria-label="Add Reaction"]"#, r#"[aria-label="Add reaction"]"#]),
    ("menuEdit", &["#message-edit", r#"[role="menuitem"][id$="-edit"]"#]),
    ("menuDelete", &["#message-delete", r#"[role="menuitem"][id$="-delete"]"#]),
    ("menuReply", &["#message-reply", r#"[role="menuitem"][id$="-reply"]"#]),
    ("confirm", &[r#"[role="dialog"] button[type="submit"]"#, r#"[role="alertdialog"] button[type="submit"]"#]),
    ("emojiSearch", &[r#"[id^="emoji-picker"] input"#, r#"[role="dialog"] input[type="text"]"#, r#"[class*="emojiPicker"] input"#]),
    ("pinsButton", &[r#"[role="button"][aria-label="Pinned Messages"]"#, r#"[aria-label="Pinned Messages"]"#, r#"[aria-label="Pins"]"#]),
    ("searchBox", &[r#"[role="combobox"][aria-label="Search"]"#, r#"[aria-label="Search"] [contenteditable="true"]"#, r#"[class*="search"] [role="combobox"]"#]),
    ("mute", &[r#"button[aria-label="Mute"]"#, r#"button[aria-label="Unmute"]"#, r#"[role="switch"][aria-label="Mute"]"#]),
    ("deafen", &[r#"button[aria-label="Deafen"]"#, r#"button[aria-label="Undeafen"]"#, r#"[role="switch"][aria-label="Deafen"]"#]),
    ("disconnect", &[r#"button[aria-label="Disconnect"]"#, r#"[aria-label="Disconnect"]"#]),
    ("editBox", &[r#"[id^="chat-messages-"] form [role="textbox"]"#, r#"li [role="textbox"][contenteditable="true"]"#]),
];

pub fn selectors(name: &str) -> &'static [&'static str] {
    SELECTORS.iter().find(|(n, _)| *n == name).map(|(_, s)| *s).unwrap_or(&[])
}

/// A message row (ids validated by the caller).
pub fn message_selectors(c: &str, m: &str) -> Vec<String> {
    vec![format!("#chat-messages-{c}-{m}"), format!(r#"[data-list-item-id="chat-messages___chat-messages-{c}-{m}"]"#), format!(r#"li[id$="-{m}"]"#)]
}

/// A channel in the app's own sidebar.
pub fn channel_selectors(g: &str, c: &str) -> Vec<String> {
    vec![format!(r#"a[href="/channels/{g}/{c}"]"#), format!(r#"[data-list-item-id="channels___{c}"]"#)]
}

fn js(v: impl serde::Serialize) -> String {
    serde_json::to_string(&v).unwrap_or_else(|_| "null".into())
}

/// Shared prelude: `Q(list)` → first match; `C(el)` → its center after scrolling it into view.
const PRELUDE: &str = r#"const Q=(l,root)=>{for(const s of l){try{const e=(root||document).querySelector(s);if(e)return e}catch(_){}}return null};const C=(e)=>{if(!e)return null;e.scrollIntoView({block:'center',inline:'nearest'});const r=e.getBoundingClientRect();if(r.width<1||r.height<1)return null;return{x:Math.round(r.left+r.width/2),y:Math.round(r.top+Math.min(r.height/2,24))}};"#;

fn wrap(body: &str) -> String {
    format!("(()=>{{{PRELUDE}{body}}})()")
}

/// Route the app: click its own link when rendered, else `history.pushState` + `popstate` (its router).
pub fn nav_script(guild: &str, channel: Option<&str>, message: Option<&str>) -> String {
    let path = channel_path(guild, channel, message);
    let links = match (channel, message) {
        (Some(c), None) => channel_selectors(guild, c),
        _ => vec![],
    };
    wrap(&format!(
        "const p={p};if(location.pathname===p)return{{ok:true,via:'already'}};const a=Q({l});if(a&&a.tagName==='A'){{a.click();return{{ok:true,via:'link'}}}}history.pushState(history.state,'',p);dispatchEvent(new PopStateEvent('popstate',{{state:history.state}}));return{{ok:true,via:'history'}};",
        p = js(&path),
        l = js(&links)
    ))
}

/// True once the app shows `path` (and, for text channels, its composer).
pub fn at_script(path: &str, need_composer: bool) -> String {
    wrap(&format!("return location.pathname==={p}&&({n}||!!Q({c}));", p = js(path), n = !need_composer, c = js(selectors("composer"))))
}

pub fn path_script() -> String {
    "location.pathname".into()
}

/// Center of the first element matching `list` (scrolled into view), or null.
pub fn center_script(list: &[String]) -> String {
    wrap(&format!("return C(Q({}));", js(list)))
}

pub fn center_named(name: &str) -> String {
    wrap(&format!("return C(Q({}));", js(selectors(name))))
}

/// Focus the composer (or the inline edit box) and place the caret at the end.
pub fn focus_script(name: &str) -> String {
    wrap(&format!(
        "const e=Q({});if(!e)return false;e.focus();const s=getSelection();if(s){{s.selectAllChildren(e);s.collapseToEnd()}}return true;",
        js(selectors(name))
    ))
}

/// Current composer text (Slate keeps a zero-width placeholder char when empty).
pub fn composer_text_script() -> String {
    wrap(&format!("const e=Q({});return e?e.innerText.replace(/[\\u200B\\uFEFF]/g,'').replace(/\\n$/,''):null;", js(selectors("composer"))))
}

/// Scroll the app's message list to the top: it fetches the previous page (50) itself.
pub fn scroll_up_script() -> String {
    wrap(&format!(
        "const l=Q({});if(!l)return false;let s=l;while(s&&s!==document.body){{const o=getComputedStyle(s).overflowY;if((o==='auto'||o==='scroll')&&s.scrollHeight>s.clientHeight)break;s=s.parentElement}}if(!s||s===document.body)return false;s.scrollTop=0;s.dispatchEvent(new Event('scroll'));return true;",
        js(selectors("scroller"))
    ))
}

/// Scroll the app's list to the bottom (so the app acks the channel as the official client does).
pub fn scroll_bottom_script() -> String {
    wrap(&format!(
        "const l=Q({});if(!l)return false;let s=l;while(s&&s!==document.body){{const o=getComputedStyle(s).overflowY;if((o==='auto'||o==='scroll')&&s.scrollHeight>s.clientHeight)break;s=s.parentElement}}if(!s||s===document.body)return false;s.scrollTop=s.scrollHeight;s.dispatchEvent(new Event('scroll'));return true;",
        js(selectors("scroller"))
    ))
}

/// Center of an existing reaction chip on a message matching `emoji` (unicode or name), or null.
pub fn reaction_script(c: &str, m: &str, emoji: &str) -> String {
    wrap(&format!(
        "const msg=Q({ms});if(!msg)return null;const want={e};const bs=[...msg.querySelectorAll('[role=\"button\"]')].filter(b=>{{const lbl=(b.getAttribute('aria-label')||'');const img=b.querySelector('img');const alt=img?(img.getAttribute('alt')||'').replace(/:/g,''):'';return /reaction/i.test(lbl)&&(lbl.includes(want)||alt===want||alt===want.replace(/:/g,''))}});return C(bs[0]||null);",
        ms = js(message_selectors(c, m)),
        e = js(emoji)
    ))
}

/// Find a selector by name and click it via `el.click()` (for menu items that are already open).
pub fn click_named_script(name: &str) -> String {
    wrap(&format!("const e=Q({});if(!e)return false;e.click();return true;", js(selectors(name))))
}

/// Text of the app's dialog-free state check: is a modal/menu open (we then press Escape first).
pub fn overlay_open_script() -> String {
    wrap(r#"return !!document.querySelector('[role="dialog"],[role="menu"]');"#)
}

/// Object expression for the composer's file input (resolved to a RemoteObject for DOM.setFileInputFiles).
pub fn file_input_expr() -> String {
    wrap(&format!("return Q({});", js(selectors("fileInput"))))
}

/// Visible document title / location for status (no content).
pub fn location_script() -> String {
    "({path:location.pathname,visibility:document.visibilityState})".into()
}

// ── Verification ───────────────────────────────────────────────────────────

/// The gateway (or observed REST) event an action must produce to count as done.
#[derive(Debug, Clone, PartialEq)]
pub enum Expect {
    /// Our own MESSAGE_CREATE in the channel.
    Created { channel_id: String },
    Updated { message_id: String },
    Deleted { message_id: String },
    /// Our own reaction add/remove on the message.
    Reacted { message_id: String },
    /// A history page for the channel (older messages).
    Page { channel_id: String },
    Pins { channel_id: String },
    Search,
    /// Our voice state changed (join / mute / deafen / leave).
    Voice,
}

impl Expect {
    pub fn matches(&self, t: &str, d: &Value, me: Option<&str>) -> bool {
        let s = |k: &str| d.get(k).and_then(|v| v.as_str());
        let mine = |id: Option<&str>| me.is_some() && id == me;
        match self {
            Expect::Created { channel_id } => t == "MESSAGE_CREATE" && s("channel_id") == Some(channel_id) && mine(d.pointer("/author/id").and_then(|a| a.as_str())),
            Expect::Updated { message_id } => t == "MESSAGE_UPDATE" && s("id") == Some(message_id),
            Expect::Deleted { message_id } => t == "MESSAGE_DELETE" && s("id") == Some(message_id),
            Expect::Reacted { message_id } => (t == "MESSAGE_REACTION_ADD" || t == "MESSAGE_REACTION_REMOVE") && s("message_id") == Some(message_id) && mine(s("user_id")),
            Expect::Page { channel_id } => t == "MESSAGES" && s("channel_id") == Some(channel_id) && d.get("before").is_some_and(|b| !b.is_null()),
            Expect::Pins { channel_id } => t == "PINS" && s("channel_id") == Some(channel_id),
            Expect::Search => t == "SEARCH",
            Expect::Voice => t == "VOICE_STATE_UPDATE" && mine(s("user_id")),
        }
    }
}

/// What each action waits for (None: verified by page state instead, e.g. navigation).
pub fn expect_for(a: &Action) -> Option<Expect> {
    Some(match a {
        Action::Send { channel_id, .. } => Expect::Created { channel_id: channel_id.clone() },
        Action::Edit { message_id, .. } => Expect::Updated { message_id: message_id.clone() },
        Action::Delete { message_id, .. } => Expect::Deleted { message_id: message_id.clone() },
        Action::React { message_id, .. } => Expect::Reacted { message_id: message_id.clone() },
        Action::LoadOlder { channel_id, .. } => Expect::Page { channel_id: channel_id.clone() },
        Action::Pins { channel_id, .. } => Expect::Pins { channel_id: channel_id.clone() },
        Action::Search { .. } => Expect::Search,
        Action::VoiceJoin { .. } | Action::VoiceMute | Action::VoiceDeafen | Action::VoiceLeave => Expect::Voice,
        Action::Navigate { .. } | Action::Draft { .. } => return None,
    })
}

/// Lines of a message → keystroke plan: insert each line, Shift+Enter between lines, Enter to send.
#[derive(Debug, Clone, PartialEq)]
pub enum Keys {
    Text(String),
    ShiftEnter,
    Enter,
    SelectAll,
    Backspace,
    Escape,
}

pub fn type_plan(text: &str, send: bool) -> Vec<Keys> {
    let mut out = vec![Keys::SelectAll, Keys::Backspace];
    for (i, line) in text.split('\n').enumerate() {
        if i > 0 {
            out.push(Keys::ShiftEnter);
        }
        if !line.is_empty() {
            out.push(Keys::Text(line.to_string()));
        }
    }
    if send {
        out.push(Keys::Enter);
    }
    out
}

/// CDP `Input.dispatchKeyEvent` params for a key (down + up).
pub fn key_events(k: &Keys) -> Vec<Value> {
    let ev = |key: &str, code: &str, vk: u32, mods: u32, text: Option<&str>, commands: &[&str]| -> Vec<Value> {
        let mut down = json!({ "type": if text.is_some() { "keyDown" } else { "rawKeyDown" }, "key": key, "code": code, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk, "modifiers": mods });
        if let Some(t) = text {
            down["text"] = json!(t);
            down["unmodifiedText"] = json!(t);
        }
        if !commands.is_empty() {
            down["commands"] = json!(commands);
        }
        vec![down, json!({ "type": "keyUp", "key": key, "code": code, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk, "modifiers": mods })]
    };
    match k {
        Keys::Enter => ev("Enter", "Enter", 13, 0, Some("\r"), &[]),
        Keys::ShiftEnter => ev("Enter", "Enter", 13, 8, Some("\r"), &[]),
        Keys::SelectAll => ev("a", "KeyA", 65, 2, None, &["selectAll"]),
        Keys::Backspace => ev("Backspace", "Backspace", 8, 0, None, &["deleteBackward"]),
        Keys::Escape => ev("Escape", "Escape", 27, 0, None, &[]),
        Keys::Text(_) => vec![],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(v: Value) -> Result<Action, serde_json::Error> {
        serde_json::from_value(v)
    }

    #[test]
    fn action_validation() {
        let a = parse(json!({ "kind": "send", "guildId": "@me", "channelId": "5", "text": "hi", "replyTo": "7" })).unwrap();
        assert!(a.validate().is_ok());
        assert!(parse(json!({ "kind": "send", "guildId": "1", "channelId": "5", "text": "hi", "extra": 1 })).is_err());
        assert!(parse(json!({ "kind": "rm -rf" })).is_err());
        for bad in [
            json!({ "kind": "send", "guildId": "1\"]", "channelId": "5", "text": "x" }),
            json!({ "kind": "send", "guildId": "1", "channelId": "5", "text": "x".repeat(4001) }),
            json!({ "kind": "navigate", "guildId": "1", "messageId": "3" }),
            json!({ "kind": "react", "guildId": "1", "channelId": "2", "messageId": "3", "emoji": "<img>" }),
            json!({ "kind": "edit", "guildId": "1", "channelId": "2", "messageId": "3", "text": "  " }),
            json!({ "kind": "search", "guildId": "1", "channelId": "2", "query": "a\nb" }),
        ] {
            let a = parse(bad.clone()).unwrap();
            assert!(a.validate().is_err(), "{bad}");
        }
        assert!(parse(json!({ "kind": "voiceMute" })).unwrap().validate().is_ok());
    }

    #[test]
    fn selector_table() {
        for (name, list) in SELECTORS {
            assert!(!list.is_empty(), "{name} has fallbacks");
            for s in *list {
                assert!(!s.contains('\n') && !s.is_empty(), "{name}: {s}");
            }
        }
        // Stable hooks first: role/aria/id/data attributes before class fragments.
        for name in ["composer", "replyButton", "pinsButton", "mute", "fileInput"] {
            assert!(!selectors(name)[0].contains("class*="), "{name}");
        }
        assert!(selectors("nope").is_empty());
        assert_eq!(message_selectors("1", "2")[0], "#chat-messages-1-2");
        assert_eq!(channel_selectors("1", "2")[0], r#"a[href="/channels/1/2"]"#);
    }

    #[test]
    fn scripts_embed_json() {
        let s = nav_script("1", Some("2"), None);
        assert!(s.contains(r#"const p="/channels/1/2""#));
        assert!(s.contains("PopStateEvent"));
        assert!(nav_script("@me", Some("2"), Some("3")).contains("/channels/@me/2/3"));
        // User text never enters a script: reactions embed the emoji as a JSON string literal.
        let r = reaction_script("1", "2", "\"};alert(1)//");
        assert!(r.contains(r#"const want="\"};alert(1)//""#));
        assert!(at_script("/channels/1/2", true).contains("location.pathname===\"/channels/1/2\""));
    }

    #[test]
    fn verification() {
        let me = Some("9");
        let e = Expect::Created { channel_id: "5".into() };
        assert!(e.matches("MESSAGE_CREATE", &json!({ "channel_id": "5", "author": { "id": "9" } }), me));
        assert!(!e.matches("MESSAGE_CREATE", &json!({ "channel_id": "5", "author": { "id": "8" } }), me), "someone else's message");
        assert!(!e.matches("MESSAGE_CREATE", &json!({ "channel_id": "6", "author": { "id": "9" } }), me));
        assert!(!e.matches("MESSAGE_CREATE", &json!({ "channel_id": "5", "author": { "id": "9" } }), None));
        let r = Expect::Reacted { message_id: "3".into() };
        assert!(r.matches("MESSAGE_REACTION_REMOVE", &json!({ "message_id": "3", "user_id": "9" }), me));
        assert!(!r.matches("MESSAGE_REACTION_ADD", &json!({ "message_id": "3", "user_id": "1" }), me));
        let p = Expect::Page { channel_id: "5".into() };
        assert!(p.matches("MESSAGES", &json!({ "channel_id": "5", "before": "10" }), me));
        assert!(!p.matches("MESSAGES", &json!({ "channel_id": "5", "before": null }), me), "initial page isn't an older page");
        assert!(Expect::Voice.matches("VOICE_STATE_UPDATE", &json!({ "user_id": "9", "channel_id": null }), me));
        let send = parse(json!({ "kind": "send", "guildId": "1", "channelId": "5", "text": "x" })).unwrap();
        assert_eq!(expect_for(&send), Some(Expect::Created { channel_id: "5".into() }));
        assert_eq!(expect_for(&parse(json!({ "kind": "navigate", "guildId": "1" })).unwrap()), None);
    }

    #[test]
    fn typing_plan() {
        assert_eq!(type_plan("a\n\nb", true), vec![Keys::SelectAll, Keys::Backspace, Keys::Text("a".into()), Keys::ShiftEnter, Keys::ShiftEnter, Keys::Text("b".into()), Keys::Enter]);
        assert_eq!(type_plan("", false), vec![Keys::SelectAll, Keys::Backspace]);
        let enter = key_events(&Keys::Enter);
        assert_eq!(enter[0]["text"], "\r");
        assert_eq!(enter[1]["type"], "keyUp");
        assert_eq!(key_events(&Keys::ShiftEnter)[0]["modifiers"], 8);
        assert_eq!(key_events(&Keys::SelectAll)[0]["commands"], json!(["selectAll"]));
    }
}
