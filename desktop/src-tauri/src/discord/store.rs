//! In-memory Discord state built from what the official app receives (gateway dispatches, trimmed) and the
//! REST message pages it fetches. The UI asks for a [`DcStore::snapshot`] when it (re)mounts, then applies
//! the same events incrementally. Bounded: message cache per channel and number of cached channels.

use serde_json::{json, Map, Value};
use std::collections::{HashMap, VecDeque};

pub const MAX_MESSAGES_PER_CHANNEL: usize = 250;
pub const MAX_CACHED_CHANNELS: usize = 40;
const MAX_PRESENCES: usize = 5000;

#[derive(Default)]
pub struct DcStore {
    pub ready: bool,
    me: Value,
    users: HashMap<String, Value>,
    guild_order: Vec<String>,
    guilds: HashMap<String, Value>,
    self_members: HashMap<String, Value>,
    private: HashMap<String, Value>,
    read_state: HashMap<String, Value>,
    guild_settings: HashMap<String, Value>,
    folders: Value,
    voice: HashMap<(String, String), Value>,
    presences: HashMap<String, Value>,
    messages: HashMap<String, VecDeque<Value>>,
    lru: VecDeque<String>,
}

fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(|x| x.as_str()).map(|x| x.to_string())
}

/// Snowflake order: shorter is smaller, then lexicographic.
pub fn sf_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.len().cmp(&b.len()).then_with(|| a.cmp(b))
}

fn upsert_by_id(list: &mut Value, item: Value) {
    let Some(id) = s(&item, "id") else { return };
    if !list.is_array() {
        *list = json!([]);
    }
    let a = list.as_array_mut().expect("array");
    match a.iter_mut().find(|x| s(x, "id").as_deref() == Some(id.as_str())) {
        Some(x) => merge(x, &item),
        None => a.push(item),
    }
}

fn remove_by_id(list: &mut Value, id: &str) {
    if let Some(a) = list.as_array_mut() {
        a.retain(|x| s(x, "id").as_deref() != Some(id));
    }
}

fn merge(dst: &mut Value, src: &Value) {
    if let (Some(d), Some(s)) = (dst.as_object_mut(), src.as_object()) {
        for (k, v) in s {
            d.insert(k.clone(), v.clone());
        }
    } else {
        *dst = src.clone();
    }
}

impl DcStore {
    pub fn me_id(&self) -> Option<String> {
        s(&self.me, "id")
    }

    pub fn clear(&mut self) {
        *self = DcStore::default();
    }

    /// Apply one trimmed event (gateway dispatch or observed REST body).
    pub fn apply(&mut self, t: &str, d: &Value) {
        match t {
            "READY" => self.on_ready(d),
            "READY_SUPPLEMENTAL" => {
                for g in d.get("guilds").and_then(|g| g.as_array()).into_iter().flatten() {
                    for v in g.get("voice_states").and_then(|v| v.as_array()).into_iter().flatten() {
                        let mut v = v.clone();
                        if v.get("guild_id").is_none() {
                            v["guild_id"] = g.get("id").cloned().unwrap_or(Value::Null);
                        }
                        self.voice_state(&v);
                    }
                }
                for p in d.get("presences").and_then(|p| p.as_array()).into_iter().flatten() {
                    self.presence(p);
                }
            }
            "GUILD_CREATE" => {
                if let Some(id) = s(d, "id") {
                    if !self.guild_order.contains(&id) {
                        self.guild_order.push(id.clone());
                    }
                    for v in d.get("voice_states").and_then(|v| v.as_array()).into_iter().flatten() {
                        let mut v = v.clone();
                        v["guild_id"] = json!(id);
                        self.voice_state(&v);
                    }
                    self.guilds.insert(id, d.clone());
                }
            }
            "GUILD_UPDATE" => {
                if let Some(g) = s(d, "id").and_then(|id| self.guilds.get_mut(&id)) {
                    for k in ["name", "icon", "owner_id", "banner", "features", "system_channel_id", "rules_channel_id"] {
                        if let Some(v) = d.get(k) {
                            g[k] = v.clone();
                        }
                    }
                }
            }
            "GUILD_DELETE" => {
                if let Some(id) = s(d, "id") {
                    if d.get("unavailable").and_then(|u| u.as_bool()).unwrap_or(false) {
                        if let Some(g) = self.guilds.get_mut(&id) {
                            g["unavailable"] = json!(true);
                        }
                    } else {
                        self.guilds.remove(&id);
                        self.guild_order.retain(|g| g != &id);
                    }
                }
            }
            "GUILD_ROLE_CREATE" | "GUILD_ROLE_UPDATE" => {
                if let (Some(g), Some(role)) = (s(d, "guild_id").and_then(|id| self.guilds.get_mut(&id)), d.get("role")) {
                    upsert_by_id(&mut g["roles"], role.clone());
                }
            }
            "GUILD_ROLE_DELETE" => {
                if let (Some(g), Some(r)) = (s(d, "guild_id").and_then(|id| self.guilds.get_mut(&id)), s(d, "role_id")) {
                    remove_by_id(&mut g["roles"], &r);
                }
            }
            "GUILD_EMOJIS_UPDATE" => {
                if let Some(g) = s(d, "guild_id").and_then(|id| self.guilds.get_mut(&id)) {
                    g["emojis"] = d.get("emojis").cloned().unwrap_or(json!([]));
                }
            }
            "GUILD_MEMBER_UPDATE" => {
                let uid = d.pointer("/user/id").and_then(|u| u.as_str()).map(|u| u.to_string());
                if uid.is_some() && uid == self.me_id() {
                    if let Some(gid) = s(d, "guild_id") {
                        let m = self.self_members.entry(gid).or_insert_with(|| json!({}));
                        for k in ["nick", "roles", "avatar"] {
                            if let Some(v) = d.get(k) {
                                m[k] = v.clone();
                            }
                        }
                    }
                }
            }
            "CHANNEL_CREATE" | "CHANNEL_UPDATE" | "THREAD_CREATE" | "THREAD_UPDATE" => self.channel_upsert(d, t.starts_with("THREAD")),
            "CHANNEL_DELETE" | "THREAD_DELETE" => {
                if let Some(id) = s(d, "id") {
                    match s(d, "guild_id").and_then(|g| self.guilds.get_mut(&g)) {
                        Some(g) => {
                            remove_by_id(&mut g["channels"], &id);
                            remove_by_id(&mut g["threads"], &id);
                        }
                        None => {
                            self.private.remove(&id);
                        }
                    }
                    self.messages.remove(&id);
                }
            }
            "THREAD_LIST_SYNC" => {
                if let Some(gid) = s(d, "guild_id") {
                    for th in d.get("threads").and_then(|t| t.as_array()).into_iter().flatten() {
                        let mut th = super::trim::channel(th);
                        th["guild_id"] = json!(gid);
                        self.channel_upsert(&th, true);
                    }
                }
            }
            "CHANNEL_RECIPIENT_ADD" | "CHANNEL_RECIPIENT_REMOVE" => {
                if let (Some(c), Some(u)) = (s(d, "channel_id").and_then(|c| self.private.get_mut(&c)), d.pointer("/user/id").and_then(|u| u.as_str())) {
                    let ids = c.get_mut("recipient_ids").and_then(|r| r.as_array_mut());
                    if let Some(ids) = ids {
                        ids.retain(|x| x.as_str() != Some(u));
                        if t == "CHANNEL_RECIPIENT_ADD" {
                            ids.push(json!(u));
                        }
                    }
                }
                if let Some(u) = d.get("user") {
                    self.user(u);
                }
            }
            "MESSAGE_CREATE" => self.message_create(d),
            "MESSAGE_UPDATE" => {
                if let (Some(c), Some(id)) = (s(d, "channel_id"), s(d, "id")) {
                    if let Some(m) = self.messages.get_mut(&c).and_then(|l| l.iter_mut().find(|m| s(m, "id").as_deref() == Some(id.as_str()))) {
                        merge(m, d);
                    }
                }
            }
            "MESSAGE_DELETE" => {
                if let (Some(c), Some(id)) = (s(d, "channel_id"), s(d, "id")) {
                    if let Some(l) = self.messages.get_mut(&c) {
                        l.retain(|m| s(m, "id").as_deref() != Some(id.as_str()));
                    }
                }
            }
            "MESSAGE_DELETE_BULK" => {
                if let (Some(c), Some(ids)) = (s(d, "channel_id"), d.get("ids").and_then(|i| i.as_array())) {
                    if let Some(l) = self.messages.get_mut(&c) {
                        l.retain(|m| !ids.iter().any(|i| i.as_str() == m.get("id").and_then(|x| x.as_str())));
                    }
                }
            }
            "MESSAGE_REACTION_ADD" | "MESSAGE_REACTION_REMOVE" | "MESSAGE_REACTION_REMOVE_ALL" | "MESSAGE_REACTION_REMOVE_EMOJI" => self.reaction(t, d),
            "MESSAGES" => self.messages_page(d),
            "MESSAGE_ACK" => {
                if let (Some(c), Some(m)) = (s(d, "channel_id"), s(d, "message_id")) {
                    let rs = self.read_state.entry(c.clone()).or_insert_with(|| json!({ "id": c }));
                    rs["last_message_id"] = json!(m);
                    rs["mention_count"] = d.get("mention_count").cloned().unwrap_or(json!(0));
                }
            }
            "USER_GUILD_SETTINGS_UPDATE" => {
                let key = s(d, "guild_id").unwrap_or_else(|| "@me".into());
                self.guild_settings.insert(key, d.clone());
            }
            "USER_SETTINGS_PROTO_UPDATE" => {
                if let Some(f) = d.get("folders").filter(|f| !f.is_null()) {
                    self.folders = f.clone();
                }
            }
            "VOICE_STATE_UPDATE" => self.voice_state(d),
            "PRESENCE_UPDATE" => self.presence(d),
            "USER_UPDATE" => {
                if s(d, "id") == self.me_id() {
                    merge(&mut self.me, d);
                }
                self.user(d);
            }
            _ => {}
        }
    }

    fn on_ready(&mut self, d: &Value) {
        self.clear();
        self.ready = true;
        self.me = d.get("user").cloned().unwrap_or(Value::Null);
        for u in d.get("users").and_then(|u| u.as_array()).into_iter().flatten() {
            self.user(u);
        }
        let selfm: Vec<Value> = d.get("self_members").and_then(|s| s.as_array()).cloned().unwrap_or_default();
        for (i, g) in d.get("guilds").and_then(|g| g.as_array()).into_iter().flatten().enumerate() {
            if let Some(id) = s(g, "id") {
                self.guild_order.push(id.clone());
                if let Some(m) = selfm.get(i).filter(|m| !m.is_null()) {
                    self.self_members.insert(id.clone(), m.clone());
                }
                for v in g.get("voice_states").and_then(|v| v.as_array()).into_iter().flatten() {
                    let mut v = v.clone();
                    v["guild_id"] = json!(id);
                    self.voice_state(&v);
                }
                self.guilds.insert(id, g.clone());
            }
        }
        for c in d.get("private_channels").and_then(|c| c.as_array()).into_iter().flatten() {
            self.channel_upsert(c, false);
        }
        for r in d.get("read_state").and_then(|r| r.as_array()).into_iter().flatten() {
            if let Some(id) = s(r, "id") {
                self.read_state.insert(id, r.clone());
            }
        }
        for g in d.get("user_guild_settings").and_then(|r| r.as_array()).into_iter().flatten() {
            self.guild_settings.insert(s(g, "guild_id").unwrap_or_else(|| "@me".into()), g.clone());
        }
        self.folders = d.get("folders").cloned().unwrap_or(Value::Null);
    }

    fn user(&mut self, u: &Value) {
        if let Some(id) = s(u, "id") {
            let e = self.users.entry(id).or_insert_with(|| json!({}));
            merge(e, u);
        }
    }

    fn presence(&mut self, p: &Value) {
        let Some(uid) = s(p, "user_id") else { return };
        if self.presences.len() >= MAX_PRESENCES && !self.presences.contains_key(&uid) {
            return;
        }
        self.presences.insert(uid, p.get("status").cloned().unwrap_or(Value::Null));
    }

    fn voice_state(&mut self, v: &Value) {
        let (Some(g), Some(u)) = (s(v, "guild_id"), s(v, "user_id")) else { return };
        if v.get("channel_id").map(|c| c.is_null()).unwrap_or(true) {
            self.voice.remove(&(g, u));
        } else {
            self.voice.insert((g, u), v.clone());
        }
    }

    fn channel_upsert(&mut self, c: &Value, thread: bool) {
        let Some(id) = s(c, "id") else { return };
        for r in c.get("recipients").and_then(|r| r.as_array()).cloned().unwrap_or_default() {
            self.user(&r);
        }
        match s(c, "guild_id").and_then(|g| self.guilds.get_mut(&g)) {
            Some(g) => upsert_by_id(&mut g[if thread { "threads" } else { "channels" }], c.clone()),
            None => {
                let ty = c.get("type").and_then(|t| t.as_u64()).unwrap_or(0);
                if ty == 1 || ty == 3 {
                    let mut c = c.clone();
                    if c.get("recipient_ids").is_none() {
                        if let Some(r) = c.get("recipients").and_then(|r| r.as_array()) {
                            c["recipient_ids"] = Value::Array(r.iter().filter_map(|u| u.get("id").cloned()).collect());
                        }
                    }
                    if let Some(o) = c.as_object_mut() {
                        o.remove("recipients");
                    }
                    let e = self.private.entry(id).or_insert_with(|| json!({}));
                    merge(e, &c);
                }
            }
        }
    }

    fn find_channel_mut(&mut self, id: &str, guild: Option<&str>) -> Option<&mut Value> {
        if let Some(c) = self.private.get_mut(id) {
            return Some(c);
        }
        let g = self.guilds.get_mut(guild?)?;
        let in_channels = g["channels"].as_array().is_some_and(|a| a.iter().any(|c| s(c, "id").as_deref() == Some(id)));
        let list = if in_channels { &mut g["channels"] } else { &mut g["threads"] };
        list.as_array_mut()?.iter_mut().find(|c| s(c, "id").as_deref() == Some(id))
    }

    fn message_create(&mut self, d: &Value) {
        let (Some(c), Some(id)) = (s(d, "channel_id"), s(d, "id")) else { return };
        let guild = s(d, "guild_id");
        if let Some(ch) = self.find_channel_mut(&c, guild.as_deref()) {
            ch["last_message_id"] = json!(id);
        }
        if let Some(a) = d.get("author") {
            self.user(a);
        }
        // Our own message: the official client treats the channel as read.
        if d.pointer("/author/id").and_then(|a| a.as_str()).map(|a| a.to_string()) == self.me_id() && self.me_id().is_some() {
            let rs = self.read_state.entry(c.clone()).or_insert_with(|| json!({ "id": c }));
            rs["last_message_id"] = json!(id);
            rs["mention_count"] = json!(0);
        }
        if let Some(list) = self.messages.get_mut(&c) {
            if !list.iter().any(|m| s(m, "id").as_deref() == Some(id.as_str())) {
                list.push_back(d.clone());
                while list.len() > MAX_MESSAGES_PER_CHANNEL {
                    list.pop_front();
                }
            }
        }
    }

    fn reaction(&mut self, t: &str, d: &Value) {
        let (Some(c), Some(mid)) = (s(d, "channel_id"), s(d, "message_id")) else { return };
        let me = self.me_id();
        let Some(m) = self.messages.get_mut(&c).and_then(|l| l.iter_mut().find(|m| s(m, "id").as_deref() == Some(mid.as_str()))) else { return };
        let key = |e: &Value| match s(e, "id") {
            Some(id) => id,
            None => s(e, "name").unwrap_or_default(),
        };
        if t == "MESSAGE_REACTION_REMOVE_ALL" {
            m["reactions"] = json!([]);
            return;
        }
        let ek = key(d.get("emoji").unwrap_or(&Value::Null));
        if !m["reactions"].is_array() {
            m["reactions"] = json!([]);
        }
        let list = m["reactions"].as_array_mut().expect("array");
        if t == "MESSAGE_REACTION_REMOVE_EMOJI" {
            list.retain(|r| key(&r["emoji"]) != ek);
            return;
        }
        let mine = me.is_some() && s(d, "user_id") == me;
        let idx = list.iter().position(|r| key(&r["emoji"]) == ek);
        if t == "MESSAGE_REACTION_ADD" {
            match idx {
                Some(i) => {
                    let r = &mut list[i];
                    r["count"] = json!(r["count"].as_u64().unwrap_or(0) + 1);
                    if mine {
                        r["me"] = json!(true);
                    }
                }
                None => list.push(json!({ "emoji": d.get("emoji"), "count": 1, "me": mine })),
            }
        } else if let Some(i) = idx {
            let n = list[i]["count"].as_u64().unwrap_or(1).saturating_sub(1);
            if n == 0 {
                list.remove(i);
            } else {
                list[i]["count"] = json!(n);
                if mine {
                    list[i]["me"] = json!(false);
                }
            }
        }
    }

    fn touch(&mut self, c: &str) {
        self.lru.retain(|x| x != c);
        self.lru.push_back(c.to_string());
        while self.lru.len() > MAX_CACHED_CHANNELS {
            if let Some(old) = self.lru.pop_front() {
                self.messages.remove(&old);
            }
        }
    }

    fn messages_page(&mut self, d: &Value) {
        let Some(c) = s(d, "channel_id") else { return };
        let page: Vec<Value> = d.get("messages").and_then(|m| m.as_array()).cloned().unwrap_or_default();
        for m in &page {
            if let Some(a) = m.get("author") {
                self.user(a);
            }
        }
        self.touch(&c);
        let list = self.messages.entry(c).or_default();
        let mut all: Vec<Value> = list.drain(..).collect();
        for m in page {
            let id = s(&m, "id");
            match all.iter_mut().find(|x| s(x, "id") == id) {
                Some(x) => *x = m,
                None => all.push(m),
            }
        }
        all.sort_by(|a, b| sf_cmp(&s(a, "id").unwrap_or_default(), &s(b, "id").unwrap_or_default()));
        let skip = all.len().saturating_sub(MAX_MESSAGES_PER_CHANNEL);
        list.extend(all.into_iter().skip(skip));
    }

    /// Cached messages of a channel, oldest first.
    pub fn messages(&mut self, c: &str) -> Vec<Value> {
        if self.messages.contains_key(c) {
            self.touch(c);
        }
        self.messages.get(c).map(|l| l.iter().cloned().collect()).unwrap_or_default()
    }

    /// Everything the UI needs to render the sidebar and headers.
    pub fn snapshot(&self) -> Value {
        let guilds: Vec<&Value> = self.guild_order.iter().filter_map(|g| self.guilds.get(g)).collect();
        let self_members: Map<String, Value> = self.self_members.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        json!({
            "ready": self.ready,
            "user": self.me,
            "users": self.users.values().collect::<Vec<_>>(),
            "guilds": guilds,
            "self_members": self_members,
            "private_channels": self.private.values().collect::<Vec<_>>(),
            "read_state": self.read_state.values().collect::<Vec<_>>(),
            "user_guild_settings": self.guild_settings.values().collect::<Vec<_>>(),
            "folders": self.folders,
            "voice_states": self.voice.values().collect::<Vec<_>>(),
            "presences": self.presences.iter().map(|(k, v)| json!({ "user_id": k, "status": v })).collect::<Vec<_>>(),
        })
    }

    /// The user's own voice state (for the call bar).
    pub fn my_voice(&self) -> Option<&Value> {
        let me = self.me_id()?;
        self.voice.iter().find(|((_, u), _)| *u == me).map(|(_, v)| v)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ready() -> Value {
        super::super::trim::ready(&json!({
            "user": { "id": "1", "username": "john" },
            "users": [{ "id": "2", "username": "jane" }],
            "guilds": [{ "id": "10", "properties": { "name": "Example" }, "channels": [{ "id": "11", "type": 0, "name": "general", "last_message_id": "100" }],
                "roles": [{ "id": "10", "permissions": "1024" }], "voice_states": [{ "user_id": "2", "channel_id": "12" }] }],
            "merged_members": [[{ "user_id": "1", "roles": [] }]],
            "private_channels": [{ "id": "20", "type": 1, "recipient_ids": ["2"], "last_message_id": "5" }],
            "read_state": { "entries": [{ "id": "11", "last_message_id": "90", "mention_count": 1 }] }
        }))
    }

    #[test]
    fn ready_then_events() {
        let mut st = DcStore::default();
        st.apply("READY", &ready());
        let snap = st.snapshot();
        assert_eq!(snap["guilds"][0]["name"], "Example");
        assert_eq!(snap["voice_states"][0]["guild_id"], "10");
        assert_eq!(snap["private_channels"][0]["id"], "20");

        // REST page → cache; MESSAGE_CREATE extends it and bumps last_message_id.
        st.apply("MESSAGES", &json!({ "channel_id": "11", "messages": [{ "id": "100", "channel_id": "11" }, { "id": "99", "channel_id": "11" }] }));
        st.apply("MESSAGE_CREATE", &json!({ "id": "101", "channel_id": "11", "guild_id": "10", "author": { "id": "2" }, "content": "x" }));
        let ids: Vec<String> = st.messages("11").iter().map(|m| m["id"].as_str().unwrap().to_string()).collect();
        assert_eq!(ids, ["99", "100", "101"]);
        assert_eq!(st.snapshot()["guilds"][0]["channels"][0]["last_message_id"], "101");

        // Own message marks read.
        st.apply("MESSAGE_CREATE", &json!({ "id": "102", "channel_id": "11", "guild_id": "10", "author": { "id": "1" } }));
        let rs = st.snapshot()["read_state"].as_array().unwrap().iter().find(|r| r["id"] == "11").cloned().unwrap();
        assert_eq!(rs["last_message_id"], "102");
        assert_eq!(rs["mention_count"], 0);

        // Reactions toggle counts and `me`.
        st.apply("MESSAGE_REACTION_ADD", &json!({ "channel_id": "11", "message_id": "101", "user_id": "1", "emoji": { "name": "👍" } }));
        st.apply("MESSAGE_REACTION_ADD", &json!({ "channel_id": "11", "message_id": "101", "user_id": "2", "emoji": { "name": "👍" } }));
        let m = st.messages("11").into_iter().find(|m| m["id"] == "101").unwrap();
        assert_eq!((m["reactions"][0]["count"].as_u64(), m["reactions"][0]["me"].as_bool()), (Some(2), Some(true)));
        st.apply("MESSAGE_REACTION_REMOVE", &json!({ "channel_id": "11", "message_id": "101", "user_id": "1", "emoji": { "name": "👍" } }));
        let m = st.messages("11").into_iter().find(|m| m["id"] == "101").unwrap();
        assert_eq!((m["reactions"][0]["count"].as_u64(), m["reactions"][0]["me"].as_bool()), (Some(1), Some(false)));

        st.apply("MESSAGE_UPDATE", &json!({ "id": "101", "channel_id": "11", "content": "edited" }));
        st.apply("MESSAGE_DELETE", &json!({ "id": "99", "channel_id": "11" }));
        let list = st.messages("11");
        assert_eq!(list[0]["id"], "100");
        assert_eq!(list.iter().find(|m| m["id"] == "101").unwrap()["content"], "edited");

        st.apply("VOICE_STATE_UPDATE", &json!({ "guild_id": "10", "user_id": "2", "channel_id": null }));
        assert!(st.snapshot()["voice_states"].as_array().unwrap().is_empty());
        st.apply("CHANNEL_CREATE", &json!({ "id": "13", "type": 0, "guild_id": "10", "name": "new" }));
        assert_eq!(st.snapshot()["guilds"][0]["channels"].as_array().unwrap().len(), 2);
        st.apply("GUILD_DELETE", &json!({ "id": "10" }));
        assert!(st.snapshot()["guilds"].as_array().unwrap().is_empty());
    }

    #[test]
    fn caps() {
        let mut st = DcStore::default();
        st.apply("READY", &ready());
        let page: Vec<Value> = (1..=400).map(|i| json!({ "id": format!("{i}"), "channel_id": "11" })).collect();
        st.apply("MESSAGES", &json!({ "channel_id": "11", "messages": page }));
        let list = st.messages("11");
        assert_eq!(list.len(), MAX_MESSAGES_PER_CHANNEL);
        assert_eq!(list.last().unwrap()["id"], "400", "keeps the newest");
        for c in 0..(MAX_CACHED_CHANNELS + 5) {
            st.apply("MESSAGES", &json!({ "channel_id": format!("c{c}"), "messages": [{ "id": "1" }] }));
        }
        assert!(st.messages("11").is_empty(), "least recently used channel evicted");
        assert_eq!(sf_cmp("99", "100"), std::cmp::Ordering::Less);
    }
}
