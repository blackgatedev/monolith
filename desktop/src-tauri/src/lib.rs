//! Monolith desktop core (Tauri 2).

pub mod aitools;
pub mod assets;
pub mod backup;
pub mod db;
pub mod mcp;
pub mod notify;
pub mod oauth;
pub mod power;
pub mod search;
pub mod secrets;
pub mod store;
pub mod util;
pub mod window;

use std::sync::Arc;
use std::time::Duration;
use tauri::webview::PageLoadEvent;
use tauri::{Emitter, Manager, RunEvent};

const AUTO_BACKUP_EVERY: Duration = Duration::from_secs(30 * 60);

fn init_tracing() {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("monolith_lib=info,warn"));
    let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    init_tracing();

    let app = tauri::Builder::default()
        // Must be first: a second launch focuses the existing window instead.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .register_asynchronous_uri_scheme_protocol("monolith", assets::protocol)
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            tracing::info!("data dir: {}", data_dir.display());

            let store = Arc::new(store::Store::open(&data_dir.join("monolith.db"))?);
            let handle = app.handle().clone();
            store.set_emitter(Arc::new(move |e| {
                let _ = handle.emit("db://changes", e);
            }));
            let assets = Arc::new(assets::AssetStore::new(data_dir.join("assets"))?);
            let backups = Arc::new(backup::Backups::new(data_dir.join("backups"))?);

            app.manage(store.clone());
            app.manage(assets);
            app.manage(backups.clone());
            app.manage(Arc::new(mcp::Mcp::default()));
            app.manage(Arc::new(window::PickedFiles::default()));
            app.manage(Arc::new(notify::NotifyState::default()));

            // Auto backup every 30 min when the revision moved.
            tauri::async_runtime::spawn(async move {
                let mut tick = tokio::time::interval(AUTO_BACKUP_EVERY);
                tick.tick().await; // first tick fires immediately; skip it
                loop {
                    tick.tick().await;
                    let (b, s) = (backups.clone(), store.clone());
                    match tauri::async_runtime::spawn_blocking(move || b.auto_if_changed(&s)).await {
                        Ok(Ok(Some(info))) => tracing::info!("auto backup {}", info.id),
                        Ok(Err(e)) => tracing::error!("auto backup failed: {e}"),
                        _ => {}
                    }
                }
            });

            mcp::autostart(app.handle());

            if let Err(e) = notify::create(app.handle(), 0) {
                tracing::error!("notify window: {e}");
            }
            #[cfg(debug_assertions)]
            notify::demo(app.handle());
            if let Some(w) = app.get_webview_window("main") {
                power::install(app.handle(), &w);
                #[cfg(any(windows, target_os = "macos"))]
                let _ = w.set_shadow(true);
                // Safety net: never leave the window hidden if the page never reports in.
                let w2 = w.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(4)).await;
                    if !w2.is_visible().unwrap_or(true) {
                        let _ = w2.show();
                        let _ = w2.set_focus();
                    }
                });
            }
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Finished && webview.label() == "main" {
                window::show_main(webview.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            db::db_query,
            db::db_get,
            db::db_mutate,
            db::db_apply_remote,
            db::db_search,
            db::search_query,
            db::search_reindex,
            db::outbox_peek,
            db::outbox_ack,
            db::outbox_fail,
            db::outbox_count,
            db::kv_get,
            db::kv_set,
            secrets::secrets_get,
            secrets::secrets_set,
            secrets::secrets_delete,
            assets::assets_put,
            assets::assets_put_bytes,
            assets::assets_read,
            assets::assets_has,
            assets::assets_missing,
            backup::backup_list,
            backup::backup_create,
            backup::backup_restore,
            backup::backup_delete,
            backup::backup_dir,
            backup::backup_export_file,
            backup::backup_import_file,
            mcp::mcp_status,
            mcp::mcp_set_enabled,
            mcp::mcp_reply,
            mcp::mcp_register_tools,
            oauth::oauth_loopback_start,
            window::win_show,
            window::win_pick_file,
            window::win_take_file,
            window::app_platform,
            power::app_device_name,
            notify::notify_show,
            notify::notify_focus_state,
            notify::notify_dismiss_all,
            notify::notify_card_ready,
            notify::notify_card_drag,
            notify::notify_card_dismiss,
            notify::notify_card_layout,
            notify::notify_clicked,
            aitools::ai_tools_detect,
            aitools::ai_tools_install,
            aitools::ai_tools_uninstall,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Monolith");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            let store = handle.state::<Arc<store::Store>>();
            let backups = handle.state::<Arc<backup::Backups>>();
            match backups.auto_if_changed(&store) {
                Ok(Some(info)) => tracing::info!("exit backup {}", info.id),
                Ok(None) => {}
                Err(e) => tracing::error!("exit backup failed: {e}"),
            }
        }
    });
}
