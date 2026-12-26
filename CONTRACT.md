# Monolith — build contract

Monolith is a local-first notes/workspace app: a Notion-class editor and databases with a monochrome, award-level UI.
Desktop is **Tauri 2** (Rust core plus a React webview). Cloud sync goes through a **Node server** hosted on an ARM64 Ubuntu VM.
The old name was "onyx": never use it in UI or code. The brand is **monolith**, with a four-point spark/star emblem (see `assets/brand-banner.png`).
The home screen follows a private design reference (calm, near-black, dune banner top-right). Keep that layout and feel, but **no AI features in the UI** (no "AI" sidebar item, no "AI note").

## Repo layout & ownership (stay in your lane; ask the lead before touching others' files)

| Path | Owner |
|---|---|
| `packages/shared/src/{types,protocol,bridge,util}.ts` | lead (read-only for you; propose changes in your final report) |
| `packages/shared/src/markdown.ts`, `mcp-tools.ts` | **editor** agent |
| `packages/shared/src/query.ts`, `templates.ts` | **database** agent |
| `server/**`, `deploy/**` | **server** agent |
| `desktop/src-tauri/**`, `desktop/src/lib/bridge.tauri.ts` | **core** (Rust) agent |
| `desktop/src/app/**`, `desktop/src/ui/**` (except IconView/Popover API), `desktop/src/lib/{api,sync,mcp-host}.ts`, `desktop/src/store/**` (extend, don't break) | **shell** agent |
| `desktop/src/editor/**` | **editor** agent |
| `desktop/src/database/**`, `desktop/src/integrations/google/**` | **database** agent |
| `desktop/src/intro/**`, `desktop/src/art/**` | **intro** agent |

Add your exports to `packages/shared/src/index.ts` (only uncomment or add your own lines).

## Tooling
- Node 26 and npm 11 (npm workspaces at the root). Install into your workspace with `npm i <pkg> -w desktop` or `-w server`. New packages with install scripts need `npm install-scripts approve <pkg>`.
- TypeScript 7 (`tsc`). Strict mode with `noUncheckedIndexedAccess`. Check with `cd desktop && npx tsc --noEmit -p tsconfig.json`; for the server, `cd server && npx tsc --noEmit`.
- Rust stable 1.100, at `~/.cargo/bin` (add it to PATH in bash: `export PATH="$HOME/.cargo/bin:$PATH"`). MSVC 2022 Build Tools and WebView2 are installed.
- Frontend dev: `cd desktop && npx vite` (port 1420). In a plain browser it uses `bridge.browser.ts` (IndexedDB), so all UI work can be done without Rust.
- Imports: `@monolith/shared` for shared code, `@/…` for `desktop/src/…`.
- Installed: react 19, motion 14 (`motion/react`), zustand, lucide-react, TipTap v3 (+ many extensions), katex, lowlight, date-fns, fflate, cmdk, @tauri-apps/api, and the fonts Geist, Inter, JetBrains Mono and Fraunces.

## Data model (see `packages/shared/src/types.ts`)
- Everything synced is a **record**: `space | page | asset | settings`. They share a common envelope (`id, type, spaceId, createdAt, updatedAt, createdBy, updatedBy, deleted, seq`).
- A **Space** is the unit of storage and sharing. `storage: 'local' | 'cloud'`. Cloud spaces sync to the server and still live fully in the local SQLite. Spaces are shared with roles (owner/admin/editor/viewer) and have an invite code. Join requests need admin approval when `requireApproval` is set.
- **Page** is a tree via `parentId`. `kind: 'page' | 'database'`. A database page holds `database: DatabaseSchema` (properties plus views). **Rows are pages whose parentId is the database page**, and their values live in `props[propertyId]`. A row's title is `PageRecord.title`, and its body is `content` (TipTap JSON). Board and calendar are just database **views**.
- **Settings** has one record per user (`id = settings:<uid>`, `spaceId = user:<uid>`). It holds home customization, pinned, recent, theme, inbox database and Google config.
- **Icons**: emoji, lucide name, or uploaded image. **Banners**: uploaded image (with focal offsetY), procedural preset (`BANNER_PRESET_NAMES` in types.ts: 24 animated + 8 classic; unknown names fall back to `dune`), or CSS gradient.
- Ordering uses fractional `sortKey` strings (`keyBetween(a, b)` in util.ts) compared with plain `<`.
- `PropertyDef.role` (`due`/`done`/`status`/`assignee`/`priority`/`labels`) lets cross-database features (the Today widget, Google Calendar, MCP `list_tasks`) find tasks in any database.

## Local store semantics (Rust core and mock MUST match)
- `db.mutate(mutations)`: for each mutation, `next = {...existing, ...patch, id, type, spaceId, updatedAt: ts}`. On create, the patch carries the full record. The record is persisted and a `db://changes` event emitted. If the record is **cloud**, the mutation is appended to the **outbox**. A record is cloud when its space record has `storage === 'cloud'`, or when `spaceId` starts with `user:` or `ws:` (workspace records and workspace icon/banner assets) and kv `session.mode === 'cloud'`.
- `db.applyRemote(records)`: write the server state verbatim, then **re-apply pending outbox patches for the same id** (rebase), then emit with source 'remote'. It never adds to the outbox.
- Deletes are tombstones (`deleted: true`), and queries exclude them by default.
- `kv` holds small JSON values (keys in use: `clientId`, `session`, `sync.cursor`, `google.*`). `secrets` maps to the OS keyring (refresh tokens, Google refresh token).
- Assets are content-addressed on disk (`assets/<sha256[0..2]>/<sha256>`). The record id maps to the hash. URL: `bridge.assets.url(id)` (Tauri custom protocol `monolith`, which on Windows is `http://monolith.localhost/asset/<id>`).

## Sync (JS engine in `desktop/src/lib/sync.ts`, shell agent)
- Field-level LWW on the server, protocol in `protocol.ts`: REST push/pull plus WebSocket `/sync/ws` for realtime.
- Loop: on boot and on reconnect, `pull since cursor`, `applyRemote`, then flush the outbox (`push`), `ack`/`fail`. The WebSocket streams changes. Exponential backoff when offline. Status goes to the UI (synced / syncing / offline / error) with the pending count.
- Asset bytes upload after their record push, and download lazily via `assets.missing()`.

## Real-time page bodies (Yjs) — `packages/shared/src/collab.ts`, `desktop/src/lib/collab.ts`, `server/src/ydocs.ts`
- Every page body is a per-page Y.Doc (XmlFragment `default`, y-prosemirror encoding) in all spaces; TipTap Collaboration binds the editor to it (per-user undo, awareness carets). Rows and all other fields keep field-level LWW.
- `PageRecord.content` is a derived snapshot (written ~1.2 s after local edits by the editing client with `yjs: true`, and by the server ~1 s after any Y change). Never write it directly for an existing page: `mutateMany`/`updatePage` and both MCP hosts route a new body through `applyPmToDoc` (3-way merge against the content the writer read). The server merges content patches without `yjs: true` (older clients, REST) the same way.
- Transport: `ysub/ysync/yupdate/yack/yerror/yaware/yunsub` on `/sync/ws` (see protocol.ts). Server: SQLite append log + compaction, viewer updates rejected. Desktop: `bridge.docs` (Rust `ydocs` table / mock IndexedDB), offline edits pushed on reconnect.
- Migration: a page without Y state is seeded from `content` with a deterministic seed (same bytes everywhere), so independent seeds never duplicate the body. Demo (tour) pages are memory-only.

## Backups (Rust core)
- Auto backup every 30 min (when something changed) and on quit: a **zstd-compressed** snapshot of every cloud and local space (records JSON), plus a **dedup asset manifest**. Asset bytes are stored once in the content-addressed store, and backups reference hashes.
- `exportFile` produces a **self-contained `.monolith`** (tar.zst with records plus the referenced asset bytes). Keep 20 auto backups (rotate) and unlimited manual ones.
- Restore is 1:1: it replaces local records (making a `pre-restore` backup first), restores asset bytes, and emits a 'restore' change event. If the server is unreachable, the user can still open everything locally.

## Design language (all UI agents)
- Use the tokens in `desktop/src/styles/tokens.css` and never hardcode colors. Near-black surfaces, hairline borders (`--line`), white text, light as the only accent. Font: Geist.
- Motion: `motion/react`. Ease `[0.22, 1, 0.36, 1]`. Durations of 120 ms (hover), 200 ms (menus), 320 ms (panels/pages) and 560 ms (hero). Press feedback is `scale(0.97)`. Use no linear easing, and no bounce unless it's deliberate. Animate only transform and opacity on hot paths. Respect `[data-reduce-motion]`.
- Performance: zero-latency typing. Memoize list rows, virtualize lists over ~200 items, never re-render the whole tree on keystroke, and debounce editor persistence (~300 ms) while keeping state optimistic.
- Every interactive element gets a hover state, a focus-visible state and a tooltip or shortcut hint where useful. Empty states are designed, not blank.
- Shared primitives: `@/ui/IconView` (`<IconView icon size fallback/>`, `useAssetUrl`), and `@/ui/Popover` (`<Popover>`, `<Menu items>`, `useMenu()`). The shell agent adds more to `@/ui/` (`IconPicker`, `BannerPicker`, `Tooltip`, `Modal`, `Button`, `Toast`). Other agents may import those once they exist. Until then, build minimal local versions inside your own folder.
- The intro agent exports `@/art/BannerArt` (`<BannerArt preset={...} />`), `@/art/MonolithMark` (the spark) and `@/art/Wordmark`.

## Component contracts between UI agents
- `@/editor` exports `<PageEditor page={PageRecord} readOnly? />` (it binds to the page's Y.Doc via `@/lib/collab`; `page.content` is refreshed from it). It also exports `editorToMarkdown(json)` and `markdownToEditor(md)` (re-exported from shared markdown.ts).
- `@/database` exports `<DatabaseView page={PageRecord /* kind=database */} inline? />`, `<RowProperties page={PageRecord /* row */} />` (the property panel shown above a row's body), and `createDatabaseFromTemplate(spaceId, template: 'blank'|'todo'|'bugs'|'board'|'calendar'|'journal', parentId?) → Promise<PageRecord>`. It also exports `getTodayTasks(records)` and `getUpcoming(records, days)` for home widgets.
- `@/integrations/google` exports `<GoogleCalendarPanel />` (for Settings) and `startGoogleSync()` (called by the shell after login).
- `@/intro` exports `<Intro onDone={() => void} />` (full window, plays in the default window size) and `<AuthScreen onDone={() => void} />` (create account / sign in / continue offline, using `@/lib/api`).
- `@/lib/api` (shell) exports `DEFAULT_SERVER_URL`, `register(serverUrl, RegisterReq): Promise<Session>`, `login(serverUrl, LoginReq): Promise<Session>`, `createLocalProfile({name, username, email}): Promise<Session>`, `logout()`, `authedFetch(path, init)` and `checkServer(url): Promise<boolean>`. All of these call `setSession` from the store.
- The shell's `PageView` renders the banner, the icon, the title and (for rows) `<RowProperties>`, then `<PageEditor>`, or `<DatabaseView>` for a database page.
