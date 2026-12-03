//! Trim gateway dispatches to what the UI renders before they cross into the main webview (READY can be
//! several MB; most of it is experiments, sessions and settings the client doesn't need).

use serde_json::{json, Map, Value};

/// Events forwarded to the UI as `discord://event`.
pub const FORWARDED: &[&str] = &[
    "READY", "READY_SUPPLEMENTAL", "RESUMED", "MESSAGE_CREATE", "MESSAGE_UPDATE", "MESSAGE_DELETE", "MESSAGE_DELETE_BULK", "MESSAGE_REACTION_ADD",
    "MESSAGE_REACTION_REMOVE", "MESSAGE_REACTION_REMOVE_ALL", "MESSAGE_REACTION_REMOVE_EMOJI", "TYPING_START", "CHANNEL_CREATE", "CHANNEL_UPDATE",
    "CHANNEL_DELETE", "CHANNEL_PINS_UPDATE", "THREAD_CREATE", "THREAD_UPDATE", "THREAD_DELETE", "THREAD_LIST_SYNC", "GUILD_CREATE", "GUILD_UPDATE",
    "GUILD_DELETE", "GUILD_ROLE_CREATE", "GUILD_ROLE_UPDATE", "GUILD_ROLE_DELETE", "GUILD_EMOJIS_UPDATE", "GUILD_MEMBER_UPDATE",
    "GUILD_MEMBER_LIST_UPDATE", "PRESENCE_UPDATE", "MESSAGE_ACK", "CHANNEL_UNREAD_UPDATE", "USER_GUILD_SETTINGS_UPDATE", "VOICE_STATE_UPDATE",
    "USER_UPDATE", "CHANNEL_RECIPIENT_ADD", "CHANNEL_RECIPIENT_REMOVE", "USER_SETTINGS_PROTO_UPDATE",
];

fn pick(v: &Value, keys: &[&str]) -> Value {
    let mut m = Map::new();
    if let Some(o) = v.as_object() {
        for k in keys {
            if let Some(x) = o.get(*k) {
                if !x.is_null() {
                    m.insert((*k).to_string(), x.clone());
                }
            }
        }
    }
    Value::Object(m)
}

fn arr<'a>(v: &'a Value, k: &str) -> impl Iterator<Item = &'a Value> {
    v.get(k).and_then(|a| a.as_array()).into_iter().flatten()
}

const USER: &[&str] = &["id", "username", "global_name", "avatar", "discriminator", "bot", "system", "avatar_decoration_data", "public_flags"];
const CHANNEL: &[&str] = &[
    "id", "type", "guild_id", "name", "position", "parent_id", "topic", "last_message_id", "permission_overwrites", "nsfw", "icon", "recipient_ids",
    "owner_id", "thread_metadata", "member_count", "message_count", "flags", "rate_limit_per_user", "last_pin_timestamp", "bitrate", "user_limit",
];
const ROLE: &[&str] = &["id", "name", "color", "colors", "position", "permissions", "hoist", "icon", "unicode_emoji", "mentionable"];

pub fn user(v: &Value) -> Value {
    pick(v, USER)
}

pub fn channel(v: &Value) -> Value {
    let mut c = pick(v, CHANNEL);
    if let Some(r) = v.get("recipients").and_then(|r| r.as_array()) {
        c["recipients"] = Value::Array(r.iter().map(user).collect());
    }
    c
}

pub fn guild(g: &Value) -> Value {
    let p = g.get("properties").filter(|p| p.is_object()).unwrap_or(g);
    let mut out = pick(p, &["name", "icon", "owner_id", "banner", "features", "afk_channel_id", "system_channel_id", "rules_channel_id"]);
    out["id"] = g.get("id").cloned().unwrap_or(Value::Null);
    for k in ["member_count", "large", "unavailable", "joined_at"] {
        if let Some(v) = g.get(k) {
            out[k] = v.clone();
        }
    }
    out["channels"] = Value::Array(arr(g, "channels").map(channel).collect());
    out["threads"] = Value::Array(arr(g, "threads").map(channel).collect());
    out["roles"] = Value::Array(arr(g, "roles").map(|r| pick(r, ROLE)).collect());
    out["emojis"] = Value::Array(arr(g, "emojis").map(|e| pick(e, &["id", "name", "animated", "available"])).collect());
    out["stickers"] = Value::Array(arr(g, "stickers").map(|e| pick(e, &["id", "name", "format_type"])).collect());
    out["voice_states"] = Value::Array(arr(g, "voice_states").map(voice).collect());
    out
}

fn voice(v: &Value) -> Value {
    pick(v, &["user_id", "channel_id", "guild_id", "self_mute", "self_deaf", "mute", "deaf", "self_video", "self_stream", "suppress"])
}

fn member(m: &Value) -> Value {
    let mut o = pick(m, &["user_id", "nick", "roles", "avatar", "joined_at"]);
    if let Some(u) = m.get("user") {
        o["user"] = user(u);
    }
    if let Some(p) = m.get("presence") {
        o["presence"] = pick(p, &["status"]);
    }
    o
}

/// The READY payload, trimmed. `self_members[i]` = the user's own member object in `guilds[i]`.
pub fn ready(d: &Value) -> Value {
    let me = d.get("user").map(user).unwrap_or(Value::Null);
    let me_id = me.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let guilds: Vec<Value> = arr(d, "guilds").map(guild).collect();
    let self_members: Vec<Value> = arr(d, "merged_members")
        .map(|list| {
            list.as_array().and_then(|l| l.iter().find(|m| m.get("user_id").and_then(|u| u.as_str()) == Some(me_id.as_str()))).map(member).unwrap_or(Value::Null)
        })
        .collect();
    let read_state: Vec<Value> = match d.get("read_state") {
        Some(Value::Array(a)) => a.clone(),
        Some(o) => arr(o, "entries").cloned().collect(),
        None => vec![],
    }
    .iter()
    .map(|r| pick(r, &["id", "last_message_id", "mention_count", "read_state_type", "last_pin_timestamp"]))
    .collect();
    let ugs: Vec<Value> = match d.get("user_guild_settings") {
        Some(Value::Array(a)) => a.clone(),
        Some(o) => arr(o, "entries").cloned().collect(),
        None => vec![],
    }
    .iter()
    .map(guild_settings)
    .collect();
    let folders = d.get("user_settings_proto").and_then(|s| s.as_str()).map(folders_from_proto).unwrap_or(Value::Null);
    json!({
        "user": me,
        "users": arr(d, "users").map(user).collect::<Vec<_>>(),
        "guilds": guilds,
        "self_members": self_members,
        "private_channels": arr(d, "private_channels").map(channel).collect::<Vec<_>>(),
        "read_state": read_state,
        "user_guild_settings": ugs,
        "folders": folders,
    })
}

pub fn guild_settings(s: &Value) -> Value {
    let mut o = pick(s, &["guild_id", "muted", "message_notifications", "suppress_everyone", "suppress_roles", "mute_config"]);
    o["channel_overrides"] = Value::Array(arr(s, "channel_overrides").map(|c| pick(c, &["channel_id", "muted", "message_notifications", "mute_config"])).collect());
    o
}

pub fn ready_supplemental(d: &Value) -> Value {
    let guilds: Vec<Value> = arr(d, "guilds").map(|g| json!({ "id": g.get("id"), "voice_states": arr(g, "voice_states").map(voice).collect::<Vec<_>>() })).collect();
    let friends: Vec<Value> = d
        .pointer("/merged_presences/friends")
        .and_then(|f| f.as_array())
        .into_iter()
        .flatten()
        .map(|p| json!({ "user_id": p.get("user_id").or_else(|| p.pointer("/user/id")), "status": p.get("status") }))
        .collect();
    json!({ "guilds": guilds, "presences": friends })
}

/// Trim one dispatch. `None` = not forwarded.
pub fn event(t: &str, d: &Value) -> Option<Value> {
    if !FORWARDED.contains(&t) {
        return None;
    }
    Some(match t {
        "READY" => ready(d),
        "READY_SUPPLEMENTAL" => ready_supplemental(d),
        "GUILD_CREATE" | "GUILD_UPDATE" => guild(d),
        "CHANNEL_CREATE" | "CHANNEL_UPDATE" | "CHANNEL_DELETE" | "THREAD_CREATE" | "THREAD_UPDATE" | "THREAD_DELETE" => channel(d),
        "PRESENCE_UPDATE" => json!({ "user_id": d.pointer("/user/id"), "status": d.get("status"), "guild_id": d.get("guild_id") }),
        "VOICE_STATE_UPDATE" => voice(d),
        "TYPING_START" => {
            let mut o = pick(d, &["channel_id", "guild_id", "user_id", "timestamp"]);
            if let Some(m) = d.get("member") {
                o["member"] = member(m);
            }
            o
        }
        "GUILD_MEMBER_LIST_UPDATE" => {
            let mut o = pick(d, &["guild_id", "id", "member_count", "online_count", "groups"]);
            let item = |i: &Value| -> Value {
                if let Some(m) = i.get("member") {
                    json!({ "member": member(m) })
                } else {
                    json!({ "group": i.get("group") })
                }
            };
            o["ops"] = Value::Array(
                arr(d, "ops")
                    .map(|op| {
                        let mut x = pick(op, &["op", "range", "index"]);
                        if let Some(items) = op.get("items").and_then(|i| i.as_array()) {
                            x["items"] = Value::Array(items.iter().take(200).map(item).collect());
                        }
                        if let Some(i) = op.get("item") {
                            x["item"] = item(i);
                        }
                        x
                    })
                    .collect(),
            );
            o
        }
        "USER_GUILD_SETTINGS_UPDATE" => guild_settings(d),
        "USER_SETTINGS_PROTO_UPDATE" => {
            let proto = d.pointer("/settings/proto").and_then(|s| s.as_str());
            let ty = d.pointer("/settings/type").and_then(|t| t.as_u64());
            match (proto, ty) {
                (Some(p), Some(1)) => json!({ "folders": folders_from_proto(p) }),
                _ => return None,
            }
        }
        "USER_UPDATE" => user(d),
        "GUILD_MEMBER_UPDATE" => {
            let mut o = member(d);
            o["guild_id"] = d.get("guild_id").cloned().unwrap_or(Value::Null);
            o
        }
        _ => d.clone(),
    })
}

// ── PreferredUserSettings (protobuf) → guild folders ───────────────────────

struct Pb<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> Pb<'a> {
    fn varint(&mut self) -> Option<u64> {
        let mut v = 0u64;
        for s in 0..10 {
            let byte = *self.b.get(self.i)?;
            self.i += 1;
            v |= ((byte & 0x7f) as u64) << (7 * s);
            if byte & 0x80 == 0 {
                return Some(v);
            }
        }
        None
    }
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let s = self.b.get(self.i..self.i.checked_add(n)?)?;
        self.i += n;
        Some(s)
    }
    /// Next field: (number, wire type, payload for len-delimited, scalar otherwise).
    fn field(&mut self) -> Option<(u64, Field<'a>)> {
        if self.i >= self.b.len() {
            return None;
        }
        let key = self.varint()?;
        let f = match key & 7 {
            0 => Field::Int(self.varint()?),
            1 => Field::Int(u64::from_le_bytes(self.take(8)?.try_into().ok()?)),
            2 => {
                let n = self.varint()? as usize;
                Field::Bytes(self.take(n)?)
            }
            5 => Field::Int(u32::from_le_bytes(self.take(4)?.try_into().ok()?) as u64),
            _ => return None,
        };
        Some((key >> 3, f))
    }
}

enum Field<'a> {
    Int(u64),
    Bytes(&'a [u8]),
}

fn fixed64s(f: Field) -> Vec<u64> {
    match f {
        Field::Int(v) => vec![v],
        Field::Bytes(b) => b.chunks_exact(8).filter_map(|c| c.try_into().ok().map(u64::from_le_bytes)).collect(),
    }
}

fn wrapped_int(b: &[u8]) -> Option<u64> {
    let mut p = Pb { b, i: 0 };
    while let Some((n, f)) = p.field() {
        if let (1, Field::Int(v)) = (n, f) {
            return Some(v);
        }
    }
    None
}

fn wrapped_str(b: &[u8]) -> Option<String> {
    let mut p = Pb { b, i: 0 };
    while let Some((n, f)) = p.field() {
        if let (1, Field::Bytes(s)) = (n, f) {
            return std::str::from_utf8(s).ok().map(|s| s.to_string());
        }
    }
    None
}

/// `{ folders: [{ id, name, color, guild_ids }], positions: [guild ids] }` from base64 settings proto.
pub fn folders_from_proto(b64: &str) -> Value {
    let Some(bytes) = super::codec::b64_decode(b64) else { return Value::Null };
    let mut p = Pb { b: &bytes, i: 0 };
    let mut folders = Vec::new();
    let mut positions: Vec<String> = Vec::new();
    while let Some((n, f)) = p.field() {
        let (14, Field::Bytes(gf)) = (n, f) else { continue };
        let mut q = Pb { b: gf, i: 0 };
        while let Some((n2, f2)) = q.field() {
            match (n2, f2) {
                (1, Field::Bytes(folder)) => {
                    let mut r = Pb { b: folder, i: 0 };
                    let (mut ids, mut id, mut name, mut color) = (Vec::new(), None, None, None);
                    while let Some((n3, f3)) = r.field() {
                        match (n3, f3) {
                            (1, f) => ids.extend(fixed64s(f).into_iter().map(|g| g.to_string())),
                            (2, Field::Bytes(b)) => id = wrapped_int(b).map(|v| v as i64),
                            (3, Field::Bytes(b)) => name = wrapped_str(b),
                            (4, Field::Bytes(b)) => color = wrapped_int(b),
                            _ => {}
                        }
                    }
                    folders.push(json!({ "id": id, "name": name, "color": color, "guild_ids": ids }));
                }
                (2, f) => positions.extend(fixed64s(f).into_iter().map(|g| g.to_string())),
                _ => {}
            }
        }
    }
    json!({ "folders": folders, "positions": positions })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn varint(mut v: u64, out: &mut Vec<u8>) {
        loop {
            let b = (v & 0x7f) as u8;
            v >>= 7;
            if v == 0 {
                out.push(b);
                break;
            }
            out.push(b | 0x80);
        }
    }
    fn ld(field: u64, payload: &[u8], out: &mut Vec<u8>) {
        varint(field << 3 | 2, out);
        varint(payload.len() as u64, out);
        out.extend_from_slice(payload);
    }
    fn b64(bytes: &[u8]) -> String {
        const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut s = String::new();
        for c in bytes.chunks(3) {
            let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
            s.push(T[(n >> 18) as usize & 63] as char);
            s.push(T[(n >> 12) as usize & 63] as char);
            s.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
            s.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
        }
        s
    }

    #[test]
    fn proto_folders() {
        let mut ids = Vec::new();
        ids.extend_from_slice(&111u64.to_le_bytes());
        ids.extend_from_slice(&222u64.to_le_bytes());
        let mut folder = Vec::new();
        ld(1, &ids, &mut folder);
        let mut idw = Vec::new();
        varint(1 << 3, &mut idw);
        varint(42, &mut idw);
        ld(2, &idw, &mut folder);
        let mut name = Vec::new();
        ld(1, b"Work", &mut name);
        ld(3, &name, &mut folder);
        let mut gf = Vec::new();
        ld(1, &folder, &mut gf);
        ld(2, &333u64.to_le_bytes(), &mut gf);
        let mut root = Vec::new();
        // An unrelated field first (versions, field 1) to check skipping.
        ld(1, &[8, 1], &mut root);
        ld(14, &gf, &mut root);
        let v = folders_from_proto(&b64(&root));
        assert_eq!(v["folders"][0]["guild_ids"], json!(["111", "222"]));
        assert_eq!(v["folders"][0]["id"], 42);
        assert_eq!(v["folders"][0]["name"], "Work");
        assert_eq!(v["positions"], json!(["333"]));
        assert_eq!(folders_from_proto("!!"), Value::Null);
        // Truncated input doesn't panic.
        let _ = folders_from_proto(&b64(&root[..root.len() - 3]));
    }

    #[test]
    fn ready_trim() {
        let d = json!({
            "v": 9, "session_id": "s", "analytics_token": "drop-me", "experiments": [[1, 2]],
            "user": { "id": "1", "username": "john", "email": "john@example.com", "phone": "x", "avatar": null },
            "users": [{ "id": "2", "username": "jane", "global_name": "Jane" }],
            "guilds": [{ "id": "10", "properties": { "name": "Example", "icon": "abc", "owner_id": "2" }, "member_count": 5,
                "channels": [{ "id": "11", "type": 0, "name": "general", "position": 0, "last_message_id": "99", "secret": 1 }],
                "roles": [{ "id": "10", "permissions": "1024", "position": 0, "name": "@everyone", "tags": {} }] }],
            "merged_members": [[{ "user_id": "1", "roles": ["12"], "nick": "Johnny" }]],
            "private_channels": [{ "id": "20", "type": 1, "recipient_ids": ["2"], "last_message_id": "5" }],
            "read_state": { "version": 1, "partial": false, "entries": [{ "id": "11", "last_message_id": "98", "mention_count": 2, "flags": 0 }] },
            "user_guild_settings": { "entries": [{ "guild_id": "10", "muted": true, "channel_overrides": [{ "channel_id": "11", "muted": false }] }] }
        });
        let r = ready(&d);
        assert!(r.get("session_id").is_none() && r.get("experiments").is_none());
        assert!(r["user"].get("email").is_none(), "no PII beyond what the UI shows");
        assert_eq!(r["guilds"][0]["name"], "Example");
        assert!(r["guilds"][0]["channels"][0].get("secret").is_none());
        assert_eq!(r["self_members"][0]["nick"], "Johnny");
        assert_eq!(r["read_state"][0]["mention_count"], 2);
        assert_eq!(r["user_guild_settings"][0]["channel_overrides"][0]["channel_id"], "11");
    }

    #[test]
    fn event_filter() {
        assert!(event("SESSIONS_REPLACE", &json!({})).is_none());
        assert!(event("MESSAGE_CREATE", &json!({ "id": "1" })).is_some());
        let p = event("PRESENCE_UPDATE", &json!({ "user": { "id": "5" }, "status": "online", "activities": [{ "name": "x" }] })).unwrap();
        assert_eq!(p, json!({ "user_id": "5", "status": "online", "guild_id": null }));
    }
}
