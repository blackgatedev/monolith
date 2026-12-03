//! Which REST responses fetched BY THE OFFICIAL APP we read (`Network.responseReceived` →
//! `Network.loadingFinished` → `Network.getResponseBody`) and how each body is routed into state.
//! Only GET, only 2xx, only these paths; request headers are never read.

use serde_json::{json, Value};

#[derive(Debug, Clone, PartialEq)]
pub enum Observed {
    /// A page of channel history (`before`/`after`/`around` as the app requested it).
    Messages { channel_id: String, before: Option<String>, after: Option<String>, around: Option<String> },
    Pins { channel_id: String },
    Search { scope_id: String },
    Profile { user_id: String },
    Channel { channel_id: String },
    Me,
}

fn snowflake(s: &str) -> bool {
    !s.is_empty() && s.len() <= 20 && s.bytes().all(|b| b.is_ascii_digit())
}

/// Route an observed response URL (`https://discord.com/api/v9/...`).
pub fn route(method: &str, status: u16, url: &str) -> Option<Observed> {
    if !method.eq_ignore_ascii_case("GET") || !(200..300).contains(&status) {
        return None;
    }
    let u = url::Url::parse(url).ok()?;
    let host = u.host_str()?;
    if u.scheme() != "https" || !(host == "discord.com" || host == "ptb.discord.com" || host == "canary.discord.com") {
        return None;
    }
    let path = u.path();
    let rest = path.strip_prefix("/api/v")?;
    let (ver, rest) = rest.split_once('/')?;
    if ver.parse::<u8>().ok().filter(|v| (6..=10).contains(v)).is_none() {
        return None;
    }
    let seg: Vec<&str> = rest.trim_end_matches('/').split('/').collect();
    let q = |k: &str| u.query_pairs().find(|(a, _)| a == k).map(|(_, v)| v.to_string()).filter(|v| snowflake(v));
    match seg.as_slice() {
        ["channels", c, "messages"] if snowflake(c) => Some(Observed::Messages { channel_id: c.to_string(), before: q("before"), after: q("after"), around: q("around") }),
        ["channels", c, "pins"] | ["channels", c, "messages", "pins"] if snowflake(c) => Some(Observed::Pins { channel_id: c.to_string() }),
        ["channels", c, "messages", "search"] | ["guilds", c, "messages", "search"] if snowflake(c) => Some(Observed::Search { scope_id: c.to_string() }),
        ["users", u, "profile"] if snowflake(u) => Some(Observed::Profile { user_id: u.to_string() }),
        ["channels", c] if snowflake(c) => Some(Observed::Channel { channel_id: c.to_string() }),
        ["users", "@me"] => Some(Observed::Me),
        _ => None,
    }
}

const MSG_USER: &[&str] = &["id", "username", "global_name", "avatar", "discriminator", "bot", "system", "public_flags"];

fn pick(v: &Value, keys: &[&str]) -> Value {
    let mut m = serde_json::Map::new();
    if let Some(o) = v.as_object() {
        for k in keys {
            if let Some(x) = o.get(*k).filter(|x| !x.is_null()) {
                m.insert((*k).to_string(), x.clone());
            }
        }
    }
    Value::Object(m)
}

/// A message trimmed to what the UI renders.
pub fn message(m: &Value) -> Value {
    let mut o = pick(
        m,
        &[
            "id", "channel_id", "guild_id", "type", "content", "timestamp", "edited_timestamp", "mentions", "mention_roles", "mention_everyone",
            "attachments", "embeds", "reactions", "sticker_items", "flags", "nonce", "pinned", "message_reference", "thread", "poll", "webhook_id",
            "call", "position",
        ],
    );
    if let Some(a) = m.get("author") {
        o["author"] = pick(a, MSG_USER);
    }
    if let Some(mem) = m.get("member") {
        o["member"] = pick(mem, &["nick", "roles", "avatar"]);
    }
    if let Some(r) = m.get("referenced_message").filter(|r| r.is_object()) {
        let mut rm = pick(r, &["id", "channel_id", "content", "attachments", "embeds", "sticker_items", "type"]);
        if let Some(a) = r.get("author") {
            rm["author"] = pick(a, MSG_USER);
        }
        o["referenced_message"] = rm;
    }
    if let Some(list) = o.get_mut("mentions").and_then(|v| v.as_array_mut()) {
        for u in list.iter_mut() {
            *u = pick(u, MSG_USER);
        }
    }
    o
}

/// The event forwarded to the UI for an observed body (`None` when it doesn't parse as expected).
pub fn to_event(o: &Observed, body: &Value) -> Option<(String, Value)> {
    Some(match o {
        Observed::Messages { channel_id, before, after, around } => {
            let list: Vec<Value> = body.as_array()?.iter().map(message).collect();
            ("MESSAGES".into(), json!({ "channel_id": channel_id, "before": before, "after": after, "around": around, "messages": list }))
        }
        Observed::Pins { channel_id } => {
            // Legacy: array of messages. New: { items: [{ message, pinned_at }], has_more }.
            let list: Vec<Value> = match body {
                Value::Array(a) => a.iter().map(message).collect(),
                _ => body.get("items")?.as_array()?.iter().filter_map(|i| i.get("message")).map(message).collect(),
            };
            ("PINS".into(), json!({ "channel_id": channel_id, "messages": list }))
        }
        Observed::Search { scope_id } => {
            let hits: Vec<Value> = body
                .get("messages")?
                .as_array()?
                .iter()
                .filter_map(|group| group.as_array().and_then(|g| g.first()).or(Some(group)))
                .map(message)
                .collect();
            ("SEARCH".into(), json!({ "scope_id": scope_id, "total": body.get("total_results"), "messages": hits }))
        }
        Observed::Profile { user_id } => {
            let mut p = json!({ "user_id": user_id });
            if let Some(u) = body.get("user") {
                p["user"] = pick(u, &["id", "username", "global_name", "avatar", "banner", "bio", "accent_color", "pronouns"]);
            }
            if let Some(m) = body.get("guild_member") {
                p["guild_member"] = pick(m, &["nick", "roles", "joined_at"]);
            }
            if let Some(mg) = body.get("mutual_guilds") {
                p["mutual_guilds"] = mg.clone();
            }
            ("PROFILE".into(), p)
        }
        Observed::Channel { .. } => ("CHANNEL_UPDATE".into(), super::trim::channel(body)),
        Observed::Me => ("USER_UPDATE".into(), super::trim::user(body)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routing_table() {
        let api = "https://discord.com/api/v9";
        assert_eq!(
            route("GET", 200, &format!("{api}/channels/12/messages?limit=50&before=34")),
            Some(Observed::Messages { channel_id: "12".into(), before: Some("34".into()), after: None, around: None })
        );
        assert_eq!(route("GET", 200, &format!("{api}/channels/12/pins")), Some(Observed::Pins { channel_id: "12".into() }));
        assert_eq!(route("GET", 200, &format!("{api}/channels/12/messages/pins?limit=50")), Some(Observed::Pins { channel_id: "12".into() }));
        assert_eq!(route("GET", 200, &format!("{api}/guilds/9/messages/search?content=x")), Some(Observed::Search { scope_id: "9".into() }));
        assert_eq!(route("GET", 200, &format!("{api}/users/5/profile?with_mutual_guilds=true")), Some(Observed::Profile { user_id: "5".into() }));
        assert_eq!(route("GET", 200, &format!("{api}/users/@me")), Some(Observed::Me));
        for (m, s, u) in [
            ("POST", 200, format!("{api}/channels/12/messages")),
            ("GET", 403, format!("{api}/channels/12/messages")),
            ("GET", 200, format!("{api}/users/@me/billing/payment-sources")),
            ("GET", 200, format!("{api}/channels/abc/messages")),
            ("GET", 200, "https://evil.com/api/v9/channels/1/messages".to_string()),
            ("GET", 200, "http://discord.com/api/v9/channels/1/messages".to_string()),
            ("GET", 200, "https://discord.com/api/v99/channels/1/messages".to_string()),
            ("GET", 200, format!("{api}/science")),
        ] {
            assert!(route(m, s, &u).is_none(), "{m} {s} {u}");
        }
        // Non-snowflake query values are dropped.
        assert_eq!(
            route("GET", 200, &format!("{api}/channels/1/messages?before=x")),
            Some(Observed::Messages { channel_id: "1".into(), before: None, after: None, around: None })
        );
    }

    #[test]
    fn body_routing() {
        let msgs = json!([{ "id": "2", "channel_id": "1", "content": "hi", "author": { "id": "5", "username": "john", "email": "john@example.com" }, "tts": false, "components": [] }]);
        let (t, d) = to_event(&Observed::Messages { channel_id: "1".into(), before: None, after: None, around: None }, &msgs).unwrap();
        assert_eq!(t, "MESSAGES");
        assert_eq!(d["messages"][0]["content"], "hi");
        assert!(d["messages"][0]["author"].get("email").is_none());
        assert!(d["messages"][0].get("components").is_none());
        let pins = json!({ "items": [{ "pinned_at": "x", "message": { "id": "3" } }], "has_more": false });
        assert_eq!(to_event(&Observed::Pins { channel_id: "1".into() }, &pins).unwrap().1["messages"][0]["id"], "3");
        let search = json!({ "total_results": 1, "messages": [[{ "id": "4", "content": "found" }]] });
        assert_eq!(to_event(&Observed::Search { scope_id: "1".into() }, &search).unwrap().1["messages"][0]["id"], "4");
        assert!(to_event(&Observed::Messages { channel_id: "1".into(), before: None, after: None, around: None }, &json!({ "message": "nope" })).is_none());
    }
}
