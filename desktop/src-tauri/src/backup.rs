//! Backups: zstd JSON snapshots in `app_data_dir/backups/` (asset bytes stay deduped in the
//! content-addressed store; snapshots carry a hash manifest), plus portable `.monolith` files
//! (tar + zstd with `records.json`, `manifest.json`, `assets/<sha256>`).

use crate::assets::AssetStore;
use crate::store::{DbQuery, DocRow, Store};
use crate::util::{now_ms, AppResult, S};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Runtime, State};

pub const KEEP_AUTO: usize = 20;
/// Safety snapshots taken right before installing an app update.
pub const KEEP_PRE_UPDATE: usize = 5;
const ZSTD_LEVEL: i32 = 10;
const SNAP_EXT: &str = "mbak";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub id: String,
    pub created_at: i64,
    pub bytes: u64,
    pub space_ids: Vec<String>,
    pub records: usize,
    pub assets: usize,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
pub struct ManifestEntry {
    pub id: String,
    pub sha256: String,
}

#[derive(Deserialize)]
struct Snapshot {
    records: Vec<Value>,
    #[serde(default)]
    manifest: Vec<ManifestEntry>,
    /// Yjs page state rows (page id, base64 update, dirty). Absent in backups made before Yjs.
    #[serde(default)]
    ydocs: Vec<DocRow>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
pub struct RestoreResult {
    pub records: usize,
    pub assets: usize,
}

pub struct Backups {
    dir: PathBuf,
    lock: parking_lot::Mutex<()>,
}

fn valid_id(id: &str) -> AppResult<()> {
    if id.is_empty() || id.len() > 128 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err(format!("invalid backup id: {id}"));
    }
    Ok(())
}

fn manifest_of(store: &Store) -> AppResult<Vec<ManifestEntry>> {
    let mut m: Vec<ManifestEntry> = store
        .asset_records(true)?
        .into_iter()
        .filter(|(_, sha)| !sha.is_empty())
        .map(|(id, sha256)| ManifestEntry { id, sha256 })
        .collect();
    m.sort();
    Ok(m)
}

impl Backups {
    pub fn new(dir: PathBuf) -> AppResult<Self> {
        std::fs::create_dir_all(&dir).s()?;
        Ok(Self { dir, lock: parking_lot::Mutex::new(()) })
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn snap_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.{SNAP_EXT}"))
    }

    fn meta_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.json"))
    }

    pub fn create(&self, store: &Store, kind: &str) -> AppResult<BackupInfo> {
        let _g = self.lock.lock();
        let kind = match kind {
            "auto" | "manual" | "pre-restore" | "pre-update" => kind,
            _ => "manual",
        };
        let rev = store.current_rev();
        let records_json = store.query_json(&DbQuery { include_deleted: true, ..Default::default() })?;
        let manifest = manifest_of(store)?;
        let space_ids = store.space_ids()?;
        let records = store.record_count()? as usize;
        let created_at = now_ms();
        let mut id = format!("{kind}-{created_at}");
        let mut n = 1;
        while self.snap_path(&id).exists() {
            id = format!("{kind}-{created_at}-{n}");
            n += 1;
        }
        let body = format!(
            "{{\"version\":1,\"createdAt\":{created_at},\"kind\":\"{kind}\",\"records\":{records_json},\"manifest\":{},\"ydocs\":{}}}",
            serde_json::to_string(&manifest).s()?,
            serde_json::to_string(&store.docs_all()?).s()?
        );
        let compressed = zstd::encode_all(body.as_bytes(), ZSTD_LEVEL).s()?;
        let tmp = self.dir.join(format!(".{id}.tmp"));
        std::fs::write(&tmp, &compressed).s()?;
        std::fs::rename(&tmp, self.snap_path(&id)).s()?;
        let info = BackupInfo {
            id: id.clone(),
            created_at,
            bytes: compressed.len() as u64,
            space_ids,
            records,
            assets: manifest.len(),
            kind: kind.to_string(),
        };
        std::fs::write(self.meta_path(&id), serde_json::to_vec_pretty(&info).s()?).s()?;
        store.meta_set("backup.lastRev", &rev.to_string())?;
        drop(_g);
        if kind == "auto" || kind == "pre-update" {
            self.rotate()?;
        }
        Ok(info)
    }

    /// Auto backup only if something changed since the last backup.
    pub fn auto_if_changed(&self, store: &Store) -> AppResult<Option<BackupInfo>> {
        let last: i64 = store.meta_get("backup.lastRev")?.and_then(|s| s.parse().ok()).unwrap_or(-1);
        if store.current_rev() == last || store.record_count()? == 0 {
            return Ok(None);
        }
        self.create(store, "auto").map(Some)
    }

    pub fn list(&self) -> AppResult<Vec<BackupInfo>> {
        let mut out = Vec::new();
        for e in std::fs::read_dir(&self.dir).s()?.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) != Some("json") {
                continue;
            }
            let Ok(bytes) = std::fs::read(&p) else { continue };
            let Ok(info) = serde_json::from_slice::<BackupInfo>(&bytes) else { continue };
            if self.snap_path(&info.id).is_file() {
                out.push(info);
            }
        }
        out.sort_by(|a, b| b.created_at.cmp(&a.created_at).then(b.id.cmp(&a.id)));
        Ok(out)
    }

    pub fn delete(&self, id: &str) -> AppResult<()> {
        valid_id(id)?;
        for p in [self.snap_path(id), self.meta_path(id)] {
            match std::fs::remove_file(&p) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.to_string()),
            }
        }
        Ok(())
    }

    /// Keep the newest 20 auto and 5 pre-update backups; manual and pre-restore are never rotated.
    fn rotate(&self) -> AppResult<()> {
        let all = self.list()?;
        for (kind, keep) in [("auto", KEEP_AUTO), ("pre-update", KEEP_PRE_UPDATE)] {
            for b in all.iter().filter(|b| b.kind == kind).skip(keep) {
                self.delete(&b.id)?;
            }
        }
        Ok(())
    }

    fn load(&self, id: &str) -> AppResult<Snapshot> {
        valid_id(id)?;
        let compressed = std::fs::read(self.snap_path(id)).map_err(|_| format!("backup not found: {id}"))?;
        let raw = zstd::decode_all(&compressed[..]).s()?;
        serde_json::from_slice(&raw).s()
    }

    /// Restore 1:1: pre-restore backup, then replace every record in one transaction.
    pub fn restore(&self, store: &Store, assets: &AssetStore, id: &str) -> AppResult<RestoreResult> {
        let snap = self.load(id)?;
        self.create(store, "pre-restore")?;
        apply_snapshot(store, assets, snap.records, &snap.manifest, &snap.ydocs)
    }

    // ── Portable .monolith files ───────────────────────────────────────────

    pub fn export_file(&self, store: &Store, assets: &AssetStore, path: &Path) -> AppResult<()> {
        let records_json = store.query_json(&DbQuery { include_deleted: true, ..Default::default() })?;
        let manifest = manifest_of(store)?;
        let manifest_doc = serde_json::json!({
            "format": "monolith-backup", "version": 1, "createdAt": now_ms(),
            "records": store.record_count()?, "assets": manifest,
        });
        let tmp = path.with_extension("monolith.partial");
        {
            let file = std::fs::File::create(&tmp).s()?;
            let mut enc = zstd::Encoder::new(std::io::BufWriter::new(file), ZSTD_LEVEL).s()?;
            {
                let mut tar = tar::Builder::new(&mut enc);
                let mut add = |name: &str, data: &[u8]| -> AppResult<()> {
                    let mut h = tar::Header::new_gnu();
                    h.set_size(data.len() as u64);
                    h.set_mode(0o644);
                    h.set_mtime((now_ms() / 1000) as u64);
                    h.set_cksum();
                    tar.append_data(&mut h, name, data).s()
                };
                add("manifest.json", &serde_json::to_vec_pretty(&manifest_doc).s()?)?;
                add("records.json", records_json.as_bytes())?;
                add("ydocs.json", &serde_json::to_vec(&store.docs_all()?).s()?)?;
                let mut seen = std::collections::HashSet::new();
                for m in &manifest {
                    if !seen.insert(m.sha256.clone()) {
                        continue;
                    }
                    if let Some(bytes) = assets.read(&m.sha256)? {
                        add(&format!("assets/{}", m.sha256), &bytes)?;
                    }
                }
                tar.finish().s()?;
            }
            let mut w = enc.finish().s()?;
            w.flush().s()?;
        }
        std::fs::rename(&tmp, path).s()?;
        Ok(())
    }

    pub fn import_file(&self, store: &Store, assets: &AssetStore, path: &Path) -> AppResult<RestoreResult> {
        let file = std::fs::File::open(path).s()?;
        let dec = zstd::Decoder::new(std::io::BufReader::new(file)).s()?;
        let mut archive = tar::Archive::new(dec);
        let mut records: Option<Vec<Value>> = None;
        let mut manifest: Vec<ManifestEntry> = Vec::new();
        let mut ydocs: Vec<DocRow> = Vec::new();
        for entry in archive.entries().s()? {
            let mut entry = entry.s()?;
            let name = entry.path().s()?.to_string_lossy().replace('\\', "/");
            let mut buf = Vec::with_capacity(entry.size() as usize);
            entry.read_to_end(&mut buf).s()?;
            if name == "records.json" {
                records = Some(serde_json::from_slice(&buf).s()?);
            } else if name == "ydocs.json" {
                ydocs = serde_json::from_slice(&buf).s()?;
            } else if name == "manifest.json" {
                let doc: Value = serde_json::from_slice(&buf).s()?;
                if let Some(a) = doc.get("assets") {
                    manifest = serde_json::from_value(a.clone()).s()?;
                }
            } else if let Some(sha) = name.strip_prefix("assets/") {
                assets.write_verified(sha, &buf)?;
            }
        }
        let records = records.ok_or("not a Monolith backup (records.json missing)")?;
        self.create(store, "pre-restore")?;
        apply_snapshot(store, assets, records, &manifest, &ydocs)
    }
}

fn apply_snapshot(store: &Store, assets: &AssetStore, records: Vec<Value>, manifest: &[ManifestEntry], ydocs: &[DocRow]) -> AppResult<RestoreResult> {
    let map: Vec<(String, String)> = manifest.iter().map(|m| (m.id.clone(), m.sha256.clone())).collect();
    let n = store.replace_all_with_docs(records, &map, ydocs, "restore")?;
    let unique: BTreeMap<&str, ()> = manifest.iter().filter(|m| assets.exists(&m.sha256)).map(|m| (m.id.as_str(), ())).collect();
    Ok(RestoreResult { records: n, assets: unique.len() })
}

fn default_export_name() -> String {
    format!("Monolith {}.monolith", chrono::Local::now().format("%Y-%m-%d %H%M"))
}

// ── Commands ───────────────────────────────────────────────────────────────

type St<'a, T> = State<'a, Arc<T>>;

#[tauri::command]
pub async fn backup_list(backups: St<'_, Backups>) -> AppResult<Vec<BackupInfo>> {
    backups.list()
}

#[tauri::command]
pub async fn backup_create(kind: Option<String>, backups: St<'_, Backups>, store: St<'_, Store>) -> AppResult<BackupInfo> {
    let (b, s) = (backups.inner().clone(), store.inner().clone());
    tauri::async_runtime::spawn_blocking(move || b.create(&s, kind.as_deref().unwrap_or("manual"))).await.s()?
}

/// An automatic backup now, if anything changed since the last one: what the 30-minute timer and the
/// exit hook do. The iOS app asks for it when it goes to the background, because iOS ends apps
/// without telling them, so there is no exit to hang a backup on.
#[tauri::command]
pub async fn backup_auto(backups: St<'_, Backups>, store: St<'_, Store>) -> AppResult<Option<BackupInfo>> {
    let (b, s) = (backups.inner().clone(), store.inner().clone());
    tauri::async_runtime::spawn_blocking(move || b.auto_if_changed(&s)).await.s()?
}

#[tauri::command]
pub async fn backup_restore(id: String, backups: St<'_, Backups>, store: St<'_, Store>, assets: St<'_, AssetStore>) -> AppResult<RestoreResult> {
    let (b, s, a) = (backups.inner().clone(), store.inner().clone(), assets.inner().clone());
    tauri::async_runtime::spawn_blocking(move || b.restore(&s, &a, &id)).await.s()?
}

#[tauri::command]
pub async fn backup_delete(id: String, backups: St<'_, Backups>) -> AppResult<()> {
    backups.delete(&id)
}

#[tauri::command]
pub async fn backup_dir(backups: St<'_, Backups>) -> AppResult<String> {
    Ok(backups.dir().to_string_lossy().to_string())
}

#[tauri::command]
pub async fn backup_export_file<R: Runtime>(
    app: AppHandle<R>,
    path: Option<String>,
    backups: St<'_, Backups>,
    store: St<'_, Store>,
    assets: St<'_, AssetStore>,
) -> AppResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let (b, s, a) = (backups.inner().clone(), store.inner().clone(), assets.inner().clone());
    tauri::async_runtime::spawn_blocking(move || {
        // iOS: the archive is written first, then the system sheet copies it where the user wants it.
        #[cfg(target_os = "ios")]
        if path.is_none() {
            return crate::files::export_staged(&app, &default_export_name(), |staged| b.export_file(&s, &a, staged));
        }
        let path = match path {
            Some(p) => PathBuf::from(p),
            None => {
                let picked = app
                    .dialog()
                    .file()
                    .set_title("Export Monolith backup")
                    .add_filter("Monolith backup", &["monolith"])
                    .set_file_name(default_export_name())
                    .blocking_save_file();
                match picked.and_then(|p| p.into_path().ok()) {
                    Some(p) => p,
                    None => return Ok(None),
                }
            }
        };
        b.export_file(&s, &a, &path)?;
        Ok(Some(path.to_string_lossy().to_string()))
    })
    .await
    .s()?
}

#[tauri::command]
pub async fn backup_import_file<R: Runtime>(
    app: AppHandle<R>,
    path: Option<String>,
    backups: St<'_, Backups>,
    store: St<'_, Store>,
    assets: St<'_, AssetStore>,
) -> AppResult<Option<RestoreResult>> {
    use tauri_plugin_dialog::DialogExt;
    let (b, s, a) = (backups.inner().clone(), store.inner().clone(), assets.inner().clone());
    tauri::async_runtime::spawn_blocking(move || {
        let path = match path {
            Some(p) => PathBuf::from(p),
            None => {
                let dialog = app.dialog().file().set_title("Import Monolith backup");
                // iOS greys out files whose type it does not know, and it knows nothing about
                // ".monolith": any file can be picked there, and the import checks what it was given.
                #[cfg(not(target_os = "ios"))]
                let dialog = dialog.add_filter("Monolith backup", &["monolith"]);
                let picked = dialog.blocking_pick_file();
                match picked.and_then(|p| p.into_path().ok()) {
                    Some(p) => p,
                    None => return Ok(None),
                }
            }
        };
        b.import_file(&s, &a, &path).map(Some)
    })
    .await
    .s()?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assets::{put_asset, PutMeta};
    use serde_json::json;

    fn sorted(store: &Store) -> Vec<Value> {
        let mut v = store.query(&DbQuery { include_deleted: true, ..Default::default() }).unwrap();
        v.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        v
    }

    fn seed(store: &Store, assets: &AssetStore) -> Vec<u8> {
        let mu = |id: &str, space: &str, kind: &str, patch: Value| {
            json!({"mid": format!("m-{id}"), "type": kind, "id": id, "spaceId": space, "patch": patch, "ts": 100, "clientId": "c"})
        };
        store.mutate(vec![
            mu("sp", "sp", "space", json!({"name":"Space","storage":"local","icon":{"type":"emoji","value":"🪨"}})),
            mu("p1", "sp", "page", json!({"title":"Ünïcode ✨","content":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"hello world"}]}]},"props":{"a":1.5,"b":[1,2]}})),
            mu("p2", "sp", "page", json!({"title":"Trash","deleted":true})),
        ], "local").unwrap();
        let bytes: Vec<u8> = (0..50_000u32).map(|i| (i % 251) as u8).collect();
        put_asset(store, assets, PutMeta { space_id: "sp".into(), name: "img.png".into(), mime: "image/png".into(), id: Some("a1".into()) }, &bytes).unwrap();
        store.docs_append("p1", "AQLm2Q==", false).unwrap();
        store.docs_append("p1", "AgPn2Q==", true).unwrap();
        bytes
    }

    #[test]
    fn export_wipe_import_is_one_to_one() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::open(&tmp.path().join("a.db")).unwrap();
        let assets = AssetStore::new(tmp.path().join("assets")).unwrap();
        let backups = Backups::new(tmp.path().join("backups")).unwrap();
        let bytes = seed(&store, &assets);
        let before = sorted(&store);
        let file = tmp.path().join("out.monolith");
        backups.export_file(&store, &assets, &file).unwrap();

        // Wipe everything: a fresh database and an empty asset directory.
        let tmp2 = tempfile::tempdir().unwrap();
        let store2 = Store::open(&tmp2.path().join("b.db")).unwrap();
        let assets2 = AssetStore::new(tmp2.path().join("assets")).unwrap();
        let backups2 = Backups::new(tmp2.path().join("backups")).unwrap();
        store2.mutate(vec![json!({"mid":"x","type":"page","id":"stray","spaceId":"sp","patch":{"title":"stray"},"ts":1,"clientId":"c"})], "local").unwrap();

        let res = backups2.import_file(&store2, &assets2, &file).unwrap();
        assert_eq!(res, RestoreResult { records: 4, assets: 1 });
        assert_eq!(sorted(&store2), before, "records must round-trip exactly");
        assert_eq!(store2.docs_all().unwrap(), store.docs_all().unwrap(), "Yjs state must round-trip exactly");
        let (sha, mime) = store2.asset_lookup("a1").unwrap().unwrap();
        assert_eq!(mime.as_deref(), Some("image/png"));
        assert_eq!(assets2.read(&sha).unwrap().unwrap(), bytes);
        assert_eq!(store2.search("hello", 5).unwrap().len(), 1);
        // A pre-restore backup of the stray state was made.
        let list = backups2.list().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].kind, "pre-restore");
        assert_eq!(list[0].records, 1);
    }

    #[test]
    fn snapshot_restore_is_one_to_one_and_rotates() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::open(&tmp.path().join("a.db")).unwrap();
        let assets = AssetStore::new(tmp.path().join("assets")).unwrap();
        let backups = Backups::new(tmp.path().join("backups")).unwrap();
        seed(&store, &assets);
        let before = sorted(&store);
        let info = backups.create(&store, "manual").unwrap();
        assert_eq!(info.records, 4);
        assert_eq!(info.assets, 1);
        assert!(backups.auto_if_changed(&store).unwrap().is_none());
        // Change things after the backup, then restore.
        store.mutate(vec![json!({"mid":"y","type":"page","id":"p1","spaceId":"sp","patch":{"title":"changed"},"ts":200,"clientId":"c"})], "local").unwrap();
        store.mutate(vec![json!({"mid":"z","type":"page","id":"p9","spaceId":"sp","patch":{"title":"new"},"ts":200,"clientId":"c"})], "local").unwrap();
        let ydocs_before = store.docs_all().unwrap();
        store.docs_append("p1", "AAAA", true).unwrap();
        store.docs_append("p9", "BBBB", false).unwrap();
        let r = backups.restore(&store, &assets, &info.id).unwrap();
        assert_eq!(r.records, 4);
        assert_eq!(sorted(&store), before);
        assert_eq!(store.docs_all().unwrap(), ydocs_before, "restore replaces Yjs state 1:1");
        for _ in 0..(KEEP_AUTO + 3) {
            store.mutate(vec![json!({"mid":"q","type":"page","id":"p1","spaceId":"sp","patch":{"n":1},"ts":300,"clientId":"c"})], "local").unwrap();
            backups.auto_if_changed(&store).unwrap().unwrap();
        }
        let autos = backups.list().unwrap().into_iter().filter(|b| b.kind == "auto").count();
        assert_eq!(autos, KEEP_AUTO);
        for _ in 0..(KEEP_PRE_UPDATE + 2) {
            backups.create(&store, "pre-update").unwrap();
        }
        let list = backups.list().unwrap();
        assert_eq!(list.iter().filter(|b| b.kind == "pre-update").count(), KEEP_PRE_UPDATE);
        assert_eq!(list.iter().filter(|b| b.kind == "auto").count(), KEEP_AUTO, "pre-update must not evict auto");
        assert!(backups.list().unwrap().iter().any(|b| b.id == info.id));
    }

    /// Writers, searchers, auto-backups, a reindex and a restore all at once: must finish (no
    /// deadlock between the store / backup locks) and leave the FTS index consistent.
    #[test]
    fn concurrent_mutate_search_backup_no_deadlock() {
        use crate::search::SearchRequest;
        use std::sync::atomic::{AtomicBool, Ordering};
        let tmp = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::open(&tmp.path().join("a.db")).unwrap());
        let assets = Arc::new(AssetStore::new(tmp.path().join("assets")).unwrap());
        let backups = Arc::new(Backups::new(tmp.path().join("backups")).unwrap());
        seed(&store, &assets);
        let first = backups.create(&store, "manual").unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let (done_tx, done_rx) = std::sync::mpsc::channel::<&'static str>();
        let mut handles = Vec::new();
        for w in 0..3 {
            let (s, tx) = (store.clone(), done_tx.clone());
            handles.push(std::thread::spawn(move || {
                for i in 0..150 {
                    let m = json!({"mid": format!("w{w}-{i}"), "type":"page", "id": format!("w{w}-{}", i % 20), "spaceId":"sp",
                        "patch": {"title": format!("stress {w} {i}"), "content": {"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text": format!("hammer body {i}")}]}]}},
                        "ts": 1000 + i, "clientId": "c"});
                    s.mutate(vec![m], "local").unwrap();
                }
                tx.send("writer").unwrap();
            }));
        }
        for _ in 0..2 {
            let (s, stop, tx) = (store.clone(), stop.clone(), done_tx.clone());
            handles.push(std::thread::spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    s.search_query(&SearchRequest { text: "stress hammer".into(), ..Default::default() }).unwrap();
                    s.search("hello", 5).unwrap();
                    s.query_json(&DbQuery::default()).unwrap();
                }
                tx.send("reader").unwrap();
            }));
        }
        {
            let (s, b, a, stop, tx) = (store.clone(), backups.clone(), assets.clone(), stop.clone(), done_tx.clone());
            let id = first.id.clone();
            handles.push(std::thread::spawn(move || {
                let mut n = 0;
                while !stop.load(Ordering::SeqCst) {
                    b.auto_if_changed(&s).unwrap();
                    if n == 3 {
                        s.reindex().unwrap();
                    }
                    if n == 5 {
                        b.restore(&s, &a, &id).unwrap();
                    }
                    n += 1;
                }
                tx.send("backup").unwrap();
            }));
        }
        drop(done_tx);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
        let mut writers = 0;
        while writers < 3 {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            match done_rx.recv_timeout(left) {
                Ok("writer") => writers += 1,
                Ok(_) => {}
                Err(_) => panic!("deadlock: writers did not finish in time"),
            }
        }
        stop.store(true, Ordering::SeqCst);
        for _ in 0..3 {
            done_rx.recv_timeout(std::time::Duration::from_secs(60)).expect("reader/backup thread stuck");
        }
        for h in handles {
            h.join().unwrap();
        }
        // FTS consistency: incremental index == full rebuild.
        let req = SearchRequest { text: "stress".into(), limit: Some(500), ..Default::default() };
        let mut before: Vec<String> = store.search_query(&req).unwrap().into_iter().map(|h| h.id).collect();
        store.reindex().unwrap();
        let mut after: Vec<String> = store.search_query(&req).unwrap().into_iter().map(|h| h.id).collect();
        before.sort();
        after.sort();
        assert_eq!(before, after);
        assert!(!after.is_empty());
    }
}
