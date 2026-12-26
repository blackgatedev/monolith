//! Monolith desktop core (Tauri 2).

pub mod aitools;
pub mod assets;
pub mod backup;
pub mod db;
// The Discord panel is part of the Windows app only.
#[cfg(not(any(mobile, target_os = "macos")))]
pub mod discord;
#[cfg(any(mobile, target_os = "macos"))]
#[path = "discord_none.rs"]
pub mod discord;
pub mod files;
pub mod github;
pub mod gowild;
pub mod hook;
pub mod ics;
#[cfg(target_os = "macos")]
pub mod mac;
pub mod mcp;
// iOS: stand-ins for the desktop-only modules (shell, notify), same command names.
#[cfg(mobile)]
mod mobile;
#[cfg(mobile)]
pub use mobile::{notify, shell};
#[cfg(desktop)]
pub mod notify;
pub mod oauth;
pub mod onedrive;
pub mod perf;
pub mod power;
#[cfg(feature = "qa")]
pub mod qa;
pub mod search;
pub mod secrets;
#[cfg(desktop)]
pub mod shell;
pub mod stack;
pub mod store;
pub mod trace;
pub mod util;
pub mod window;

use std::sync::Arc;
use std::time::Duration;
use tauri::webview::PageLoadEvent;
use tauri::{Emitter, Manager, RunEvent};

// The same list is registered on every platform: on iOS the names below resolve to `mobile.rs`.

const AUTO_BACKUP_EVERY: Duration = Duration::from_secs(30 * 60);

fn init_tracing() {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("monolith_lib=info,warn"));
    // MONOLITH_TRACE=<file.log>: log to a file (release builds have no console).
    if let Some(path) = trace::log_file() {
        if let Ok(f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = tracing_subscriber::fmt().with_env_filter(filter).with_ansi(false).with_writer(std::sync::Mutex::new(f)).try_init();
            return;
        }
    }
    let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    init_tracing();
    // Before any webview exists: WebView2 reads its browser arguments once per process.
    #[cfg(windows)]
    perf::apply_at_startup();

    let builder = tauri::Builder::default();
    // Desktop only (iOS has one instance, no sign-in autostart, and updates through the App Store).
    #[cfg(all(feature = "qa", target_os = "macos"))]
    let builder = builder.activate_ignoring_other_apps(!qa::quiet());
    #[cfg(desktop)]
    let builder = builder
        // Must be first: a second launch focuses the existing window instead.
        // Also leaves background mode when the app was started hidden at sign-in.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| shell::reveal(app)))
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec![shell::HIDDEN_ARG])))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());
    let app = builder
        .plugin(trace::qa_plugin())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("monolith", assets::protocol)
        .setup(|app| {
            stack::register_main_thread();
            #[cfg(target_os = "macos")]
            {
                mac::mark_app_running();
                mac::stay_active_in_background();
            }
            #[cfg(windows)]
            if trace::enabled() {
                stack::msghook::install();
            }
            trace::start(app.handle().clone());
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            tracing::info!("data dir: {}", data_dir.display());

            let store = Arc::new(store::Store::open(&data_dir.join("monolith.db"))?);
            let handle = app.handle().clone();
            store.set_emitter(Arc::new(move |e| {
                if trace::enabled() {
                    trace::event("db://changes", serde_json::to_vec(e).map(|v| v.len()).unwrap_or(0));
                }
                let _ = handle.emit("db://changes", e);
            }));
            if store.index_stale() {
                // Deferred by Store::open so setup (main thread) isn't blocked for seconds.
                let s = store.clone();
                tauri::async_runtime::spawn_blocking(move || match s.reindex_if_stale() {
                    Ok(n) => tracing::info!("deferred search reindex done: {n:?}"),
                    Err(e) => tracing::error!("deferred search reindex failed: {e}"),
                });
            }
            let assets = Arc::new(assets::AssetStore::new(data_dir.join("assets"))?);
            let backups = Arc::new(backup::Backups::new(data_dir.join("backups"))?);

            app.manage(store.clone());
            app.manage(assets);
            app.manage(backups.clone());
            app.manage(Arc::new(mcp::Mcp::default()));
            app.manage(Arc::new(window::PickedFiles::default()));
            app.manage(Arc::new(notify::NotifyState::default()));
            app.manage(Arc::new(onedrive::OneDrive::default()));
            app.manage(Arc::new(discord::DiscordState::default()));
            // Tray, autostart refresh, `--hidden` background mode.
            #[cfg(desktop)]
            if let Err(e) = shell::setup(app.handle()) {
                tracing::error!("tray setup failed: {e}");
            }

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

            // The local MCP endpoint, the AI-tool setup and the popup windows serve tools and a desktop
            // that a phone does not have: nothing listens and nothing is written outside the app there.
            #[cfg(desktop)]
            {
                mcp::autostart(app.handle());
                // Re-sync connected AI tools (skill, hooks, MCP entries) after updates; release builds only.
                aitools::launch_repair(app.handle());

                // Popup windows are created off the critical path, once the app is idle.
                notify::precreate_pool(app.handle());
                #[cfg(debug_assertions)]
                notify::demo(app.handle());
            }
            if let Some(w) = app.get_webview_window("main") {
                power::install(app.handle(), &w);
                #[cfg(any(windows, target_os = "macos"))]
                let _ = w.set_shadow(true);
                // Safety net: never leave the window hidden if the page never reports in
                // (unless this is a background launch at sign-in).
                let w2 = w.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(4)).await;
                    if !shell::holding_hidden(w2.app_handle()) && !w2.is_visible().unwrap_or(true) {
                        let _ = w2.show();
                        let _ = w2.set_focus();
                    }
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Hidden popup windows (notify) keep the event loop alive after the main window is
            // closed: tauri only exits when *every* window is gone, so the process lingered
            // headless (no exit backup, and the single-instance relaunch found no "main").
            match event {
                // Close-to-tray: hide instead of exiting (tray Quit is the real exit).
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    if shell::on_close_requested(window) {
                        api.prevent_close();
                    }
                }
                tauri::WindowEvent::Destroyed if window.label() == "main" => window.app_handle().exit(0),
                _ => {}
            }
        })
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Finished && webview.label() == "main" {
                let _s = trace::Section::enter("page-load show");
                window::show_main(webview.app_handle());
            }
        })
        .invoke_handler({
            let handler: Box<dyn Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync> = Box::new(tauri::generate_handler![
            db::db_query,
            perf::perf_low_memory,
            perf::perf_set_low_memory,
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
            db::docs_load,
            db::docs_append,
            db::docs_compact,
            db::docs_mark_clean,
            db::docs_dirty,
            db::docs_remove,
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
            backup::backup_auto,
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
            files::win_pick_folder,
            files::win_save_file,
            files::win_print_pdf,
            window::app_platform,
            trace::trace_log,
            power::app_device_name,
            notify::notify_show,
            notify::notify_focus_state,
            notify::notify_dismiss_all,
            notify::notify_card_ready,
            notify::notify_card_dismiss,
            notify::notify_card_layout,
            notify::notify_clicked,
            aitools::ai_tools_detect,
            aitools::ai_tools_install,
            aitools::ai_tools_uninstall,
            aitools::ai_hooks_get,
            aitools::ai_hooks_set,
            ics::ics_fetch,
            gowild::gowild_booking_page,
            github::github_request,
            github::github_download,
            github::github_has_token,
            github::github_set_token,
            github::github_sign_out,
            github::github_set_workspace,
            github::github_import_gh,
            github::github_gh_available,
            github::github_device_start,
            github::github_device_poll,
            discord::discord_status,
            discord::discord_start,
            discord::discord_stop,
            discord::discord_set_workspace,
            discord::discord_show,
            discord::discord_hide,
            discord::discord_snapshot,
            discord::discord_messages,
            discord::discord_act,
            discord::discord_attach,
            discord::discord_logout,
            discord::discord_notification_clicked,
            discord::discord_devtools,
            onedrive::onedrive_roots,
            onedrive::onedrive_list,
            onedrive::onedrive_stat,
            onedrive::onedrive_read,
            onedrive::onedrive_write,
            onedrive::onedrive_watch,
            onedrive::onedrive_reveal,
            onedrive::onedrive_open,
            shell::app_launched_hidden,
            shell::app_autostart_get,
            shell::app_autostart_set,
            shell::app_tray_get,
            shell::app_tray_set,
            shell::app_tray_tooltip,
            shell::app_quit_ready,
            shell::app_quit,
        ]);
            // QA builds only (CI smoke run): see qa.rs.
            #[cfg(feature = "qa")]
            let qa_handler: Box<dyn Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync> =
                Box::new(tauri::generate_handler![qa::qa_print_pdf, qa::qa_file_head]);
            move |invoke: tauri::ipc::Invoke<tauri::Wry>| {
                // Defense in depth: the remote Discord app never reaches app commands (Tauri's ACL
                // already rejects remote origins; this also covers a future capability mistake).
                if invoke.message.webview_ref().label() == discord::LABEL {
                    invoke.resolver.reject("not allowed");
                    return true;
                }
                trace::ipc(invoke.message.command());
                #[cfg(feature = "qa")]
                if invoke.message.command().starts_with("qa_") {
                    return qa_handler(invoke);
                }
                handler(invoke)
            }
        })
        .build({
            #[allow(unused_mut)]
            let mut context = tauri::generate_context!();
            #[cfg(target_os = "macos")]
            mac::tune_window(context.config_mut());
            context
        })
        .expect("error while building Monolith");

    app.run(|handle, event| {
        // macOS: clicking the Dock icon (or opening the app again) brings back a window that was
        // closed to the menu bar, like a second launch does on Windows.
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = event {
            shell::reveal(handle);
            return;
        }
        // An exit with no such line before it was asked for by the system (Dock > Quit, log out).
        if let RunEvent::ExitRequested { code, .. } = &event {
            tracing::info!("exit requested (code {code:?})");
        }
        if let RunEvent::Exit = event {
            // Agent hooks must not find a dead endpoint (they would just time out faster, but still).
            if let Ok(dir) = handle.path().app_data_dir() {
                hook::remove_endpoint(&dir);
            }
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
