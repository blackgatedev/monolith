# Monolith desktop core (Tauri 2)

The Rust side of Monolith. It owns everything native: the local SQLite store, OS keyring, the
content-addressed asset store and `monolith://` protocol, backups, the local MCP endpoint, the
OAuth loopback receiver and window helpers. The UI reaches all of it through
`desktop/src/lib/bridge.tauri.ts`, which implements `MonolithBridge` (`packages/shared/src/bridge.ts`)
with the same semantics as `bridge.mock.ts`.

## Run

```sh
cd desktop
npm run app:dev            # = tauri dev (starts Vite on :1420 via beforeDevCommand)
# Vite already running on :1420? Reuse it:
npx tauri dev --config '{"build":{"beforeDevCommand":""}}'
npx tauri build --debug    # debug installer/exe in src-tauri/target/debug
npm run app:build          # release in src-tauri/target/release/bundle (NSIS + MSI on Windows, .app + .dmg on macOS)
cd src-tauri && cargo test # store, backup round-trip, MCP and OAuth tests
```

Rust: `export PATH="$HOME/.cargo/bin:$PATH"` in Git Bash. Logs: `RUST_LOG=monolith_lib=debug`.

## Layout

| File | What |
|---|---|
| `src/lib.rs` | Builder: plugins (single-instance, opener, dialog), `monolith` protocol, state, auto-backup timer, exit backup, show-on-load |
| `src/store.rs` | SQLite store (no Tauri types; unit-tested) |
| `src/db.rs` | `db_*`, `outbox_*`, `kv_*` commands |
| `src/assets.rs` | Asset store, `assets_*` commands, `monolith://` handler |
| `src/backup.rs` | Snapshots, rotation, restore, `.monolith` export/import |
| `src/mcp.rs` | Local MCP Streamable-HTTP server (axum) |
| `src/oauth.rs` | One-shot loopback receiver |
| `src/secrets.rs` | `keyring` (service `app.monolith.desktop`) |
| `src/window.rs` | `win_show`, native file picker, `app_platform` |
| `src/search.rs` | Universal search index (trigram + unicode61 FTS5), `search_query` / `search_reindex` |
| `src/notify.rs` | Custom popup window `notify`, focus detection (Focus Assist / DND / fullscreen) |
| `src/aitools.rs` | Skill + MCP config install for Claude Code, Codex, Cursor, Gemini CLI, Claude Desktop |
| `src/power.rs` | `power://event` (suspend/resume/lock/unlock), `app_device_name` |
| `src/mac.rs` | macOS only: the native counterpart of the `win` modules (power and lock events, Focus / fullscreen state, popup window behaviour, PDF export, page-to-Rust messages) |
| `src/mobile.rs` | iOS only: what answers in place of `shell.rs`, `notify.rs` and `discord/`, which a phone does not have (same command names) |
| `src/qa.rs` | `qa` feature only: commands for the CI smoke run (never in release builds) |
| `icons/make_spark.py` | Draws the 1024 px spark; then `npx tauri icon icons/spark-1024.png` |
| `scripts/mcp-test.sh` | curl smoke test for the running MCP endpoint |

Data lives in `app_data_dir` (`%APPDATA%\app.monolith.desktop` on Windows,
`~/Library/Application Support/app.monolith.desktop` on macOS):
`monolith.db` (WAL), `assets/<sha[0..2]>/<sha256>`, `backups/`.

## Store

Tables: `records(rid, id UNIQUE, type, space_id, data JSON, updated_at, deleted, rev)`,
`outbox(mid, rec_id, data, attempts, queued_at)`, `kv`, `meta` (rev counter, last backup rev),
`asset_map(id, sha256)`, `ydocs(id, page_id, data, dirty)` (Yjs page bodies: an append log of opaque base64
updates per page that the UI compacts; `dirty` = local change the server hasn't acked; included in backups as
`ydocs`/`ydocs.json` and replaced 1:1 on restore) and FTS5 `fts(id, space_id, title, body)` keyed by `rid`. `body` is the
plain text from walking the ProseMirror JSON `text` nodes. Only non-deleted pages are indexed.

* `mutate`: `next = {...existing, ...patch, id, type, spaceId, updatedAt: ts}`, and on create it
  also fills `createdAt ??= ts`, `seq ??= 0`, `deleted ??= false`. One transaction per call. A record
  is **cloud** if its space record has `storage: 'cloud'`, or if `spaceId` starts with `user:` and kv
  `session.mode === 'cloud'`. Cloud mutations are appended to the outbox.
* `applyRemote`: writes server records verbatim, re-applies pending outbox patches for the same id
  (rebase), never touches the outbox.
* Each write call bumps a monotonic `rev` that is stored on every touched row (`DbQuery.sinceRev`)
  and emits `db://changes` `{records, source, rev}`.
* `db_query` returns the stored JSON concatenated straight from SQLite (10k records in about 3 ms).
* `db_search` does an FTS5 prefix match ranked by bm25 (title weighted ×8), then falls back to
  substring (`LIKE`) matching so that mid-word queries behave like the mock.

## Commands

| Command | Args | Returns |
|---|---|---|
| `db_query` | `q: DbQuery` | `AnyRecord[]` |
| `db_get` | `id` | record or `null` |
| `db_mutate` | `mutations, source?` | merged records |
| `db_apply_remote` | `records` | – |
| `db_search` | `text, limit?` | `{id,title,snippet,spaceId}[]` |
| `outbox_peek/ack/fail/count` | `limit` / `mids` | entries / – / number |
| `kv_get` / `kv_set` | `key` / `key, value` | JSON / – |
| `docs_load` | `pageId` | `{updates: base64[], upto, dirty}` or `null` |
| `docs_append` | `pageId, update (base64), dirty` | row id |
| `docs_compact` | `pageId, update, upto` | – (rows ≤ upto → one row; keeps dirty) |
| `docs_mark_clean` / `docs_dirty` / `docs_remove` | `pageId, upto` / – / `pageId` | – / page ids / – |
| `secrets_get/set/delete` | `key[, value]` | string or null |
| `assets_put` | **raw body** bytes; header `x-monolith-meta` = URI-encoded `{spaceId,name,mime,id?}` | `AssetRecord` |
| `assets_put_bytes` | raw body; header `x-monolith-meta` = `{id}` (hash verified against the record) | – |
| `assets_read` | `assetId` | raw bytes (error `not_found`) |
| `assets_has` / `assets_missing` | `assetId` / – | bool / ids |
| `backup_list/create/restore/delete/dir` | `kind?` / `id` | `BackupInfo` etc. |
| `backup_export_file` / `backup_import_file` | `path?` (native dialog when null) | path / counts, or null if cancelled |
| `mcp_status` / `mcp_set_enabled` | `enabled` | `McpStatus` |
| `mcp_reply` | `callId, result: {ok,value}\|{ok:false,error}` | – |
| `mcp_register_tools` | `defs: McpToolDef[]` | – (internal) |
| `oauth_loopback_start` | – | port |
| `win_show` | – | – |
| `win_pick_file` / `win_take_file` | `accept, multiple` / `token` | `{token,name,mime,size}[]` / raw bytes |
| `app_platform` | – | `'windows'\|'macos'\|'ios'\|'linux'` |
| `backup_auto` | – | `BackupInfo` or `null` (a backup now, if anything changed: the iOS app calls it when it goes to the background) |

Minimize, maximize, close, drag and resize use `@tauri-apps/api/window` directly; external URLs use
the opener plugin.

Events: `db://changes`, `mcp://call` `{callId, tool, args}`, `oauth://code` `{port, code, state, error}`.

## Assets

Bytes are stored once, under their sha256. The asset record (`sha256`, `mime`, `size`) goes through
`mutate`, so it reaches the outbox when it is in a cloud space. The URL is
`http://monolith.localhost/asset/<id>` on Windows and `monolith://localhost/asset/<id>` elsewhere.
Responses are served with the record's mime, `Cache-Control: public, max-age=31536000, immutable`,
an ETag and single-range support (for video seeking).

## Backups

* Snapshot: `backups/<kind>-<ms>.mbak` (zstd level 10 JSON `{records, manifest:[{id,sha256}]}`)
  plus `<id>.json` (`BackupInfo`). Asset bytes are not copied, because the manifest references the
  deduped store.
* Auto backup: every 30 min if `rev` moved, and on exit. Keeps 20 auto backups. Manual and
  pre-restore backups are never rotated.
* Restore: makes a `pre-restore` backup, replaces all records 1:1 in one transaction (FTS rebuilt),
  drops outbox entries whose record no longer exists, and emits `db://changes` with source `restore`
  and the full record set.
* `.monolith`: a tar.zst holding `manifest.json`, `records.json` and `assets/<sha256>`. Import
  verifies every asset hash before restoring. The round trip is covered by
  `backup::tests::export_wipe_import_is_one_to_one`.

## MCP (local)

`POST http://127.0.0.1:<port>/mcp` with `Authorization: Bearer <token>`. The port is persisted in
kv `mcp.port` (a random free port the first time), the token in the keyring (`mcp.token`), and
the enabled flag in kv `mcp.enabled` (autostarts on launch). JSON-RPC methods: `initialize`,
`notifications/initialized` (202), `ping`, `tools/list`, `tools/call` (plus empty
`resources/list` and `prompts/list`). Responses are plain JSON; there is no SSE. Requests with a
non-localhost `Origin` are rejected.

`tools/list` uses the definitions cached by `mcp_register_tools`. bridge.tauri.ts registers
`MCP_TOOL_DEFS` automatically on the first `mcp.onCall`. Without them, Rust asks the webview with
tool `__list__`. `tools/call` emits `mcp://call` and waits up to 30 s for `mcp_reply`. Plain values
are wrapped as text content, and a value that already has `content[]` passes through unchanged.

## OAuth loopback

`oauth_loopback_start` binds `127.0.0.1:0`, waits up to 5 min for `GET /?code=…` (or `error=`),
answers with a black "You can close this tab" page, then emits `oauth://code`.
`bridge.oauth.loopback(authUrl)` listens first, starts the receiver, opens
`authUrl("http://127.0.0.1:<port>")` in the system browser, and resolves `{code, redirectUri}`.

## Window

The window has label `main`, is 1440×900 (min 960×600), centered, undecorated with a shadow (giving
rounded corners on Windows 11), and has background `#070707`. It starts hidden and is shown on the
first page-load `Finished` event, when bridge init calls `win_show` after the first painted frame,
or after a 4 s fallback, whichever comes first. A single-instance plugin focuses the existing window.

## Universal search

`search_doc` holds one row per record (kind, space, workspace, parent, author, updatedAt,
hasImage). `search_seg` holds the segments: title, name, description, body (one per top-level
block, with its `block` index) and property (row values rendered as text: option names, people
from kv `search.people` `{userId: name}`, dates as `YYYY-MM-DD Mon D Month`, and the property name
when a checkbox is checked). Two external-content FTS5 tables sit over the segments: `fts_word`
(unicode61 with diacritic folding, ranked by bm25) and `fts_tri` (trigram for substrings).

A query runs these steps:
1. A word match, where the last token is treated as a prefix.
2. A trigram substring match, run only when fewer than `limit` docs were found.
3. A doc-level AND, for terms that are spread across segments.
4. If there are still no hits, a typo fallback that compares trigrams against titles.

Field weights are title/name ×4, property ×2 and body ×1. Each hit returns up to 3 matches with
UTF-16 ranges. The index is updated in the same transaction as every write. When a database schema
changes, its rows are re-rendered. kv `search.indexVersion` triggers an automatic rebuild. On 10k
pages a query takes about 1–11 ms (`cargo test --profile perf search -- --nocapture`).

## Desktop notifications

The `notify` window is transparent, always on top, skips the taskbar and has
`WS_EX_NOACTIVATE|WS_EX_TOOLWINDOW`. It loads `index.html?notify` (`desktop/src/notify/`). The
page reports its stack size through `notify_layout`. Rust then pins the window to the bottom-right
of the work area of the main window's monitor (DPI-aware, via `SetWindowPos` with `SWP_NOACTIVATE`).
When the stack is empty the window is hidden and ignores the cursor.

`notify_show` suppresses popups when the main window is focused (`appFocused`), when Focus Assist
is set to priority or alarms (WNF quiet-hours state, or `NOC_GLOBAL_SETTING_TOASTS_ENABLED=0`),
when `SHQueryUserNotificationState` reports busy or D3D fullscreen, or when it reports presentation
mode. It returns `disabled` when kv `notify.enabled === false`. Clicks go through `notify_clicked`,
which focuses the main window and emits `notify://click` to it. Every popup auto-dismisses after at
most 30 s, and nothing pauses that timer. Debug builds can show demo notices with
`MONOLITH_DEMO_NOTIFY=1 npx tauri dev`.

## AI tools

`ai_tools_detect`, `ai_tools_install({tools, endpoints})` and `ai_tools_uninstall({tools})`.
`skills/monolith/**` is embedded at build time by `build.rs`. Every file is backed up once to
`<file>.monolith-backup` before it is first modified, and writes are atomic. JSON files keep key
order and unknown keys, and unparsable files are never overwritten. TOML is edited with
`toml_edit`. Managed Markdown blocks sit between `<!-- monolith:begin -->` and
`<!-- monolith:end -->`. Unit tests run only against temp dirs.

| Tool | Writes |
|---|---|
| Claude Code | `~/.claude/skills/monolith/`, `~/.claude.json` `mcpServers` (`type: http`, url, headers) |
| Codex | `~/.codex/skills/monolith/`, block in `~/.codex/AGENTS.md`, `~/.codex/config.toml` `[mcp_servers.*]` `url` + `http_headers` |
| Cursor | `~/.cursor/mcp.json` (`url` + `headers`). Guidance comes from the MCP `instructions` |
| Gemini CLI | `~/.gemini/settings.json` (`httpUrl` + `headers`), block in `~/.gemini/GEMINI.md` |
| Claude Desktop | `%APPDATA%/Claude/claude_desktop_config.json`: `npx -y mcp-remote <url> --header Authorization:${MONOLITH_AUTH}`, with the token in `env` |

The local MCP server issues an `Mcp-Session-Id` on `initialize` and remembers the `clientInfo` for
that session. It adds `client` to every `mcp://call`, falling back to the User-Agent.

## Diagnosing UI-thread hangs

`trace.rs` runs a main-thread watchdog all the time. It pings the UI thread every 250 ms and logs
any stall over 200 ms. With `MONOLITH_TRACE=<file.log>` it also does the following, so release
builds can be profiled:
- writes all logs to that file,
- adds per-second rates of IPC commands, Rust→JS events and UI-thread window messages,
- adds a stack sample plus a Wait Chain Traversal report while the UI thread is blocked.

Builds with `--features qa` also inject `MONOLITH_QA_SCRIPT`, a JS file used for automated tour
runs. Release builds never enable that feature. A non-production identifier refuses `ai_tools_*`
writes, so test builds never touch real AI-client configs.

v0.2.1/0.2.2 hang root cause: `-webkit-app-region: drag/no-drag` CSS. wry enables WebView2
non-client region support, which turns every drag rectangle into a native child HWND on the UI
thread. Animating anything inside the region (the tour camera, titlebar pills) caused up to
12k `WM_WINDOWPOSCHANGING`/s. Don't use `app-region`; use `data-tauri-drag-region`.

## macOS

The Mac app is the same app as the Windows one. `tauri.macos.conf.json` is merged over
`tauri.conf.json` on macOS and holds everything that differs in configuration; the code that differs
sits behind `cfg(target_os = "macos")`, mostly in `src/mac.rs` and `src/discord/mac.rs`.

| Windows | macOS |
|---|---|
| Frameless window, caption buttons drawn by the page | Native window with the title bar overlaid (`titleBarStyle: Overlay`): macOS draws the traffic lights, and the page keeps its top-left corner clear of them (`lib/platform.ts`, `data-mac-window`) |
| WebView2 (Chromium) | WKWebView (WebKit), macOS 14+. The CSS build targets both engines (`vite.config.ts`) |
| Tray icon | Menu bar icon (`icons/tray-mac.png`, a template image). Left click toggles the window and right click opens the menu, as on Windows |
| A second launch reveals the window | So does the Dock icon (`RunEvent::Reopen`) |
| Tray > Quit flushes, then exits | So does ⌘Q: the app menu's Quit calls the same `shell::quit` |
| `WM_POWERBROADCAST`, `WM_WTSSESSION_CHANGE` | NSWorkspace sleep / wake, `com.apple.screenIsLocked` / `Unlocked` |
| Focus Assist (WNF state), `SHQueryUserNotificationState` | `mac::attention`: fullscreen and presenting are exact; Focus is best effort, because macOS has no public API for it (see `focus_on`) |
| Acrylic popup windows, `WS_EX_NOACTIVATE` | Transparent windows over a HUD material (needs `macOSPrivateApi`), `focusable(false)`, on every Space. A click does not activate Monolith (`mac::style_popup`). WebKit reports hover only to the key window, which a card never is, so the shell mirrors the pointer as `html.mn-hover` |
| `PrintToPdf` | `NSPrintOperation` of the webview, saved to the file with no panel |
| OneDrive roots from the registry, placeholder attributes | `~/Library/CloudStorage/OneDrive-*`, the dataless file flag |
| Discord through the DevTools protocol | The same calls and events, answered by `discord/mac.rs` with a hook inside the page (`discord/hook.js`) |
| NSIS installer, `latest.json` | Universal `.dmg` (`dmg/` holds the installer window artwork), `.app.tar.gz` entries in the same `latest.json` |

Not ported, on purpose: `stack.rs` (stack samples and wait chains of a blocked UI thread) and the
window-message counters in `trace.rs` are Win32 diagnostics. The watchdog itself runs everywhere.

Signing: `signingIdentity: "-"` signs ad hoc. The release workflow switches to a Developer ID
certificate and notarizes when the `APPLE_*` secrets exist (see `.github/workflows/release.yml`).
An ad-hoc signature changes with every build, so the Keychain may ask again for the stored secrets
after an update; a Developer ID signature does not have that problem.

### Checking a change without a Mac

`ci.yml` runs on every push to a `contributor/*` branch. Its `macos` jobs run `cargo test`, build a
debug `Monolith.app` with `--features qa` and a QA identifier, and run `scripts/mac-smoke.sh`: the
app is launched on the runner and `scripts/mac-smoke.js` walks a new profile through first run, a
page, search, settings, popups, a PDF export and the Discord sign-in page, exercising the Discord
backend as far as it goes without an account. Screenshots, the PDF and the trace log are uploaded as
the `macos-smoke-*` artifacts; `macos-dmg` uploads the unsigned universal installer and a picture of
its window, and `macos-dmg-launch` installs that `.dmg` on the other kind of Mac (Intel, macOS 15)
and starts it. The smoke script refuses the production identifier, because it starts from an empty
profile.

`release.yml` and `release-macos.yml` only run on a `v*` tag, and a run publishes to every user, so
they cannot be tried out. The `release-workflow` job has GitHub read `release-macos.yml` with
`check_only`, which builds nothing; a mistake in that file fails CI instead of the next release.

## iOS

The iPhone and iPad app is the same app again: the same Rust core, the same page. `tauri.ios.conf.json`
is merged over `tauri.conf.json` for iOS (identifier `app.monolith.mobile`, iOS 17 and later),
`Info.ios.plist` holds the iOS-only plist keys, and `gen/apple/` is the Xcode project that
`tauri ios init` generated (its icons and dark launch screen are ours; the rest is as generated).

What a phone does not have is not compiled in: `shell.rs`, `notify.rs` and `discord/` are desktop
modules, and `src/mobile.rs` answers the same commands in their place, so the page calls one command
list on every platform. On the page side `desktop/src/lib/platform.ts` decides what is offered (`CAN`)
and when the phone layout applies; `desktop/src/styles/mobile.css` holds that layout.

| Desktop | iOS |
|---|---|
| A window with a sidebar and a titlebar | The whole screen. On a phone-sized screen the sidebar is a drawer (Browse, or a swipe from the left edge), the titlebar a navigation bar, and a tab bar carries Home, Search, New, Inbox and Browse. An iPad in full width keeps the desktop layout |
| Menus, pickers and dialogs float beside what opened them | They rise as sheets from the bottom edge (`ui/Sheet.tsx`, used by every `Popover` and `Modal`) |
| Right click | Long press: WebKit on iOS sends no `contextmenu` event, `lib/touch.ts` dispatches one |
| Hover shows the block handle; a bubble appears over a selection | A formatting bar above the keyboard (`editor/menus/TouchBar.tsx`) |
| Drag to reorder pages, rows and cards | Not with a finger (a moving finger scrolls): "Move to", "Move up" and "Move down" in the menus |
| Tray, launch at sign-in, close-to-tray, Quit | None: iOS starts, suspends and ends the app |
| Exit backup | A backup when the app goes to the background (`backup_auto`, at most one per half hour) |
| Self-updater | The App Store or TestFlight |
| Desktop popups (`notify.rs`) | The in-app notice while the app is open. There are no push notifications yet: they need Apple's push service and a server part |
| Save dialogs write to a chosen path | The system sheet copies a file the app wrote first (`files.rs` `export_staged`) |
| PDF export, folder import | Not available yet (Word and Markdown export work; files are imported one by one) |
| Discord panel, OneDrive folders, local MCP endpoint and AI-tool setup, Google Calendar sign-in | Not on iOS: a second webview, a synced folder, tools on the same computer and a loopback redirect are things a phone does not have. GitHub and calendar URLs work |

### Building it

On a Mac with Xcode (the iOS commands of the Tauri CLI only exist on macOS):

```sh
cd desktop
npm run tauri -- ios dev                     # a simulator, or a connected iPhone, with hot reload
npm run tauri -- ios build --target aarch64-sim --debug   # Monolith.app for the simulator
npm run tauri -- ios build --no-sign         # gen/apple/build/arm64/Monolith.ipa, unsigned
```

A device will only run a signed app. With an Apple developer account, set the team once
(`bundle > iOS > developmentTeam` in `tauri.ios.conf.json`, or `APPLE_DEVELOPMENT_TEAM`) and build
`npm run tauri -- ios build --export-method app-store-connect` for TestFlight and the App Store. On a
build machine without Xcode's account, the CLI signs from `IOS_CERTIFICATE`,
`IOS_CERTIFICATE_PASSWORD` and `IOS_MOBILE_PROVISION`, or provisions through App Store Connect with
`APPLE_API_KEY`, `APPLE_API_ISSUER` and `APPLE_API_KEY_PATH`. Nothing in this repository publishes
the iOS app yet: `release.yml` builds Windows and macOS only.

The phone layout also runs in the browser dev build: `npm run dev`, then a narrow window, or
`http://localhost:1420/?ios&safe=59,34` for the iOS behaviour with a notch and a home indicator.

### An iPhone without signing: the web app

An iOS app has to be signed, and a signature made with a free Apple ID lasts seven days. The
browser client needs none. `npm run build:webapp` (in `desktop/`) builds it into
`desktop/dist-webapp`: the same interface on the browser store (`src/lib/bridge.mock.ts`,
IndexedDB), syncing with the server like every other client. Serve that folder over HTTPS from
any path of any static host, open it in Safari on the phone and choose Share > Add to Home Screen:
it then opens full screen with the phone layout, starts without a connection (a service worker
keeps the build's files, `webapp/sw.js`), and never expires.

What it is not is the native app: data lives in the browser's storage for that site (cloud spaces
also on the server), the session is kept in `localStorage` instead of the Keychain, and exports
are downloads. The desktop and iOS builds are untouched by this mode (no service worker, same
`dist`).

### Checking a change without a Mac

`ci.yml` has two iOS jobs. `ios` builds the app for the simulator with `--features qa`, boots an
iPhone simulator and runs `scripts/ios-smoke.sh`: `scripts/ios-smoke.js` walks a new profile through
first run, Home, the drawer, a page and its keyboard bar, search, New, settings, a database and the
inbox. A picture of the simulator is taken at every step, and the walk-through waits for each one
before it goes on (artifact `ios-smoke`: the stills, `shots.txt` with the time each took,
`runner.log` and the trace log). `ios-ipa` builds the unsigned device `.ipa` (artifact
`Monolith-iOS-unsigned`).

On a Mac of your own the same script does two things more, each behind a switch because GitHub's
three-core Macs without a GPU cannot afford them (with both on, two runs froze the runner):
`IOS_SMOKE_TAPS=1` opens the Simulator window and clicks the taps the walk-through asks for
(`TAP x y` in the log), so the app gets real touches and its real keyboard; `IOS_SMOKE_VIDEO=1`
records the run as `run.mp4`, which shows what moves or lasts only a moment. Without real taps
the walk-through dispatches the same pointer events itself and says so, and the on-screen keyboard
is not exercised: that is how CI runs, so the keyboard has not been seen by this job.

Some of GitHub's Macs are several times slower than others (same image; the simulator boots in
40 s on one and in two minutes or more on the next). On a slow one a capture takes a minute and the
walk-through cannot finish, so a run that fails after a slow boot ends with the warning "iOS
walk-through not judged" instead of failing the job: run it again. `runner.log` in the artifact
has the boot time and what the machine was busy with. A failure on a machine that booted normally
fails the job. `IOS_SMOKE_STRICT=1` turns the leniency off.

`ios-smoke.js` also runs against the browser dev build (set `window.__MN_SMOKE_LOCAL__` before it
loads): a quick way to try a change to the walk-through itself. It says nothing about WebKit.

From Windows the Rust side can at least be type-checked for iOS: `cargo check --target
aarch64-apple-ios` needs no Apple SDK when the C compiler and archiver are stand-ins that only
create their output files (checking never links).

## Background mode (tray, autostart, close-to-tray)

`shell.rs` handles background mode.
- **Autostart:** registers the Run key (or a LaunchAgent on macOS) with `--hidden`, through
  tauri-plugin-autostart. Only the production identifier is registered. The UI turns it on after
  the first sign-in unless the user already chose. Commands: `app_autostart_get/set`.
- **Hidden launch:** the window stays hidden and WebView2 `IsVisible=false`, so
  `document.hidden` is true, rAF stops and timers throttle. Sync, notifications, MCP and feeds keep
  running. There is no intro and no tour. Second launch, tray click or tray Open calls `reveal()`.
- **Tray:** left click toggles the window. The menu has Open, Sync now, Pause notifications for
  1 h / Resume, and Quit. Actions reach the UI as `tray://action`. The tooltip comes from
  `app_tray_tooltip`.
- **Close-to-tray:** closing hides the window (kv `app.tray`, default on). A notice is shown the
  first time.
- **Quit:** `app://quit-requested` → collab, sync and updater flush via
  `monolith:before-update {reason:'quit'}` → `app_quit_ready` (8 s cap) → `exit(0)`. The exit
  backup runs and all windows close.
