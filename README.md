<p align="center">
  <img src="assets/brand-banner.png" alt="Monolith" width="100%" />
</p>

<p align="center">
  <b>Notes, docs, tasks and your whole team's work, in one calm, fast, local-first app.</b><br/>
  <sub>A Notion-class editor and databases, real-time collaboration, AI agents that show their work, and GitHub, Discord and OneDrive built in.</sub>
</p>

<p align="center">
  <a href="https://github.com/blackgatedev/monolith/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/blackgatedev/monolith?style=flat-square&color=111111&labelColor=000000&label=release"></a>
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-111111?style=flat-square&labelColor=000000">
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-111111?style=flat-square&labelColor=000000">
  <img alt="Rust" src="https://img.shields.io/badge/core-Rust-111111?style=flat-square&labelColor=000000">
  <img alt="Local-first" src="https://img.shields.io/badge/local--first-yes-111111?style=flat-square&labelColor=000000">
</p>

<p align="center">
  <a href="https://github.com/blackgatedev/monolith/releases/latest"><b>Download for Windows or macOS</b></a>
  &nbsp;·&nbsp;
  <a href="#-features">Features</a>
  &nbsp;·&nbsp;
  <a href="#-self-host-the-sync-server">Self-host</a>
  &nbsp;·&nbsp;
  <a href="#-development">Development</a>
</p>

---

## ✦ Why Monolith

- **Yours first.** Everything lives in a local SQLite database on your machine. The cloud is optional, and you choose per space.
- **Fast.** A Rust core, a single shared GPU context for the art, virtualized lists and lazy-loaded everything. Typing never waits.
- **Calm.** Near-black, hairline borders, light as the only accent, and motion tuned until it feels like butter.
- **Built for teams that ship.** Task databases, bug trackers, workspaces, AI agents with live presence, and the tools you already live in (GitHub, Discord, OneDrive).

---

## ✦ Features

### ✍️ Editor
| | |
|---|---|
| **Heavy Markdown** | Headings, lists, to-dos, toggles, callouts, quotes, columns, tables, math (KaTeX), code blocks, embeds, mentions and more. Type Markdown and it just becomes formatting. |
| **Syntax highlighting** | A GitHub Dark-style palette for 30+ languages, including a dedicated **Luau** grammar with Roblox-aware tokens. |
| **Real-time collaboration** | Google Docs-style co-editing on every page (Yjs), with live cursors, per-user undo and offline edits that merge cleanly. |
| **Templates** | A big gallery of page and database templates, plus your own "save as template". |
| **Icons & banners** | Emoji, Lucide icons or your own images, everywhere. **32 procedural banners** (24 animated: liquid chrome, northern lights, synthwave, warp, rain on glass, galaxy, neon tunnel…), or upload a photo or **animated GIF**. |

### 🗂️ Databases & tasks
| | |
|---|---|
| **Notion-style databases** | Table, board, list, gallery and calendar views, with filters, sorts, groups and row templates. |
| **Task & bug tracking** | Status (including *Implemented – untested* and *Implemented – bugged*), assignee, priority, labels, due dates, created date and more. |
| **Today & upcoming** | A customizable home with widgets that pull tasks from every database you own. |

### 👥 Workspaces & sharing
| | |
|---|---|
| **Workspaces** | Organizations with spaces inside. Owner, admin, editor and viewer roles. |
| **Shared spaces** | Invite codes with optional admin approval. Each space is **local or cloud**. |
| **Workspace Features** | Owners and admins can turn integrations, AI access, invites, exports and more on or off for everyone. The server enforces them. |
| **Accounts & profiles** | Username, name, email, profile picture, and device handoff ("continue where you left off"). |

### 🤖 AI agents, done right
| | |
|---|---|
| **MCP server** | Full user parity through two tiny tools (`monolith_read` / `monolith_write`) with 100+ ops and help on demand. Built to be **extremely token-efficient**. |
| **Live AI presence** | See whose Claude Code, Codex or Gemini CLI is working on what, with model, elapsed time and status, right on the task row. Powered by agent hooks, so it costs **zero tokens**. |
| **Auto-install** | Monolith sets up the MCP server, a lean skill and the presence hooks for your AI tools, and repairs them after every update. |
| **No AI clutter** | No "AI" buttons in the UI. Your agents work through MCP. The app stays yours. |

### 🔌 Integrations
| | |
|---|---|
| **GitHub** | A native client: dashboard, PRs with a split/unified diff viewer, inline review comments, approve/request changes, merge/squash/rebase, issues, code browsing, commits & compare, Actions logs with re-run, releases and notifications. |
| **Discord** | Your own Discord account inside Monolith. The sidebar becomes your servers, DMs and channels (with a Back button to your notes), Monolith-themed, with Monolith notifications, an unread badge and **Create task** on any message. Voice and video work. Windows app only. |
| **OneDrive & SharePoint** | Browse your OneDrive and synced SharePoint libraries. Markdown files stay **in sync both ways**, and Word files import. |
| **Google Calendar** | Two-way sync for dated tasks. |
| **Calendar URLs** | Subscribe to any ICS/webcal feed (school, work, team calendars). |
| **GoWild** | A fare finder for Frontier's GoWild! pass. Split-flap airport boards, search one route or **anywhere, any time** (filtered by region), and results on a zoomable US map. Hover a route for departure and arrival times, click to pick a flight, then **Book on Frontier**. Results are shared for an hour across Monolith users, and scans split their work between your connection and the sync server. |

### 🎮 Roblox analytics
Paste one read-only Open Cloud **User API Key** and Monolith finds every game it can read, yours and your groups', with icons. Tick the ones you want, optionally share them with a workspace, and Monolith reads their official analytics, learns what normal looks like for each game, and tells you what changed, why, and what to do about it.

**The key needs** (Creator Dashboard → Open Cloud → API Keys → *Create User API Key*): `universe-analytics` → read (required), `universe` → `universe.place` → read (release markers), `game-passes` → read and `developer-products` → read (product names and prices). Nothing with write or publish. Group API keys can't read analytics, but a user key covers your groups' games. Restrict it to your server's IP.
| | |
|---|---|
| **One-glance health** | A 0–100 health score built from growth, retention, monetization, stability and acquisition, each against your game's own history, with a one-sentence reason. Vital signs, a main chart with your normal range shaded, and Roblox and GitHub releases on every timeline. |
| **Top priority** | The single most important thing, told as a story: *v142 shipped → Phone crashes 3× → Phone day-1 retention −6 pts → −R$ 25–37K a week*. Everything else waits in a quiet, ranked list (by players affected, Robux at stake, urgency and confidence). |
| **Explains why** | Revenue changes are split into more players vs. more buyers vs. bigger spenders. Root-cause search finds which platform, country, age group or traffic source explains a change. |
| **Correlation ≠ causation** | Findings are tested against a comparison group that got the same week but not the problem (difference-in-differences), re-run on random past dates, checked for a mechanism and for timing, and screened for overlapping events. Each one is labelled **Likely caused**, **Plausibly linked** or **Coincided with**, with a 90% range. |
| **What's working** | Wins get the same rigour: breakout products, releases that helped, your best traffic source, records, and problems that are getting better, each with the reason. |
| **Live and ahead** | Today's pacing vs. a normal day of the same weekday, a month-end revenue forecast, a release watch that flags a new version tracking like a past bad one within hours, and leading indicators of next week's player count. |
| **Price experiments** | Every pass or product price change is read like an A/B test: units and revenue before vs. after, price sensitivity, keep or revert, and a cautious next price to try. |
| **Into your work** | One click turns an insight into a task with its evidence and a checklist. A daily digest, alerts only for what's urgent, sales pings, a Home widget, and MCP tools so your AI agents can query your games. |
| **Workspace-wide** | Tick *Share with workspace* when connecting and everyone in it sees the games, insights and alerts. The key stays encrypted on the server; nobody else needs it. |
| **Honest data** | Unreported, projected and small-sample numbers are shown as such. A missing value is never drawn as zero. |
| **Showcase** | A short cinematic walkthrough plays after you connect a game, while your history imports. |

### 📦 Import, export & backups
| | |
|---|---|
| **Import** | Markdown files or whole folders and Obsidian vaults, with wikilinks, images and hierarchy. Drag and drop works. |
| **Export** | Markdown, **Word (.docx)** and **PDF**. |
| **Backups** | Automatic zstd-compressed snapshots with deduplicated assets, plus self-contained `.monolith` exports that restore **1:1**. |

### 🖥️ The app
| | |
|---|---|
| **Universal search** | <kbd>Ctrl</kbd> + <kbd>Space</kbd> (<kbd>⌃</kbd> <kbd>Space</kbd> on a Mac) finds pages, text, rows, people, files, GitHub and Discord in one place. |
| **Custom notifications** | Frosted-glass desktop notifications that respect Focus Assist (Focus on macOS) and fade after 30 s. |
| **Auto-update** | Signed updates from GitHub Releases, checked on launch and every 10 minutes. Your data is never touched. |
| **Starts with your computer** | Optionally launches hidden in the tray (the menu bar on macOS). |
| **The intro** | A jaw-dropping opening scene, plus a guided tour on first run. |

---

## ✦ Web app

Monolith Web uses the same sync server as the desktop app. Use a cloud space to open it on both devices, or create a local space stored in this browser.

- Open [Monolith Web on GitHub Pages](https://blackgatedev.github.io/monolith/). Choose Offline or enter the HTTPS URL of your Monolith sync server. On a fork, set the optional `MONOLITH_SYNC_URL` repository variable to prefill that URL, and allow the Pages origin in the sync server's CORS settings.
- Run `npm run dev:server` and `npm run dev:web` in separate terminals, then open `http://localhost:1420`.
- For hosting, run `npm run build:web` and `npm run build:server`. Set `WEB_DIR` to the absolute path of `desktop/dist-web` and start the sync server as usual. Serve it over HTTPS. The frontend connects to the same origin by default. Set `VITE_SERVER_URL` before building if you use a separate API origin, and allow the web origin in the server's `CORS_ORIGINS`.
- Use one Monolith tab per browser profile and site. The app caches its UI for offline use after the first visit, and browser backups include attachments. Download a backup before clearing site data. Browser backups use `.monolith-web.zip`.
- Google Calendar accepts a Google OAuth web client ID with the site's origin authorized. Reconnect after reloading or when access expires. Calendar feed servers must allow browser requests. GoWild live searches use the sync server's GoWild worker.
- OneDrive is available in the desktop app, and Discord in the Windows app. Use server access tokens for cloud MCP connections from the web app.

## ✦ Install

1. Grab the latest installer from **[Releases](https://github.com/blackgatedev/monolith/releases/latest)**: the `.exe` for Windows, the `.dmg` for macOS (one file for Apple silicon and Intel).
2. **Windows:** run it. **macOS:** open the `.dmg` and drag Monolith into Applications.
3. Create an account (or continue offline) and you're in.

Updates arrive automatically on both. Monolith checks GitHub as soon as it launches, then every 10 minutes.

> **Requirements:** Windows 10/11 (x64); WebView2 ships with Windows 11 and installs automatically on Windows 10. macOS 14 Sonoma or later.

> **First launch on macOS:** until releases are signed with an Apple Developer ID, macOS says it cannot verify the app. Open it once from **System Settings › Privacy & Security › Open Anyway** (on macOS 14 you can also right-click the app and choose **Open**). After that it opens normally, and updates install themselves. The Mac and Windows apps are the same app: the only differences are the ones macOS expects (its own window buttons at the top left, ⌘ where Windows uses Ctrl, the menu bar instead of the tray).

---

## ✦ Self-host the sync server

Cloud spaces, shared workspaces, real-time collaboration and AI presence run through a small Node server that you host yourself.

- **Runtime:** Node 24, Fastify and the built-in `node:sqlite`. No native modules, no external database.
- **Footprint:** comfortably runs on a free **Oracle Cloud Ampere A1** (ARM64) VM.
- **Includes:** Caddy for automatic HTTPS, systemd units, nightly backups and optional off-site Object Storage.
- **Roblox analytics:** the server stores each game's Open Cloud key encrypted (AES-256-GCM), syncs analytics in the background (~every 30 minutes) and runs the insight engine after each sync. Keys never leave the server. Back up `DATA_DIR/roblox-secret` with the database (or set `ROBLOX_SECRET`).
- **GoWild:** the server keeps a shared 1-hour fare cache and checks Frontier itself on its own paced queue. Set `GOWILD_SERVER_FETCH=off` to turn the server-side checks off; the cache keeps working.

```bash
# on the VM, after uploading the server build to /opt/monolith
sudo DOMAIN=notes.example.com ACME_EMAIL=you@example.com bash /opt/monolith/deploy/install.sh
```

The full guide is in **[deploy/README.md](deploy/README.md)**.

---

## ✦ Architecture

```
┌──────────────────────────── Desktop (Tauri 2) ────────────────────────────┐
│  React 19 · TipTap v3 · zustand · motion          Rust core               │
│  editor · databases · GitHub · Discord · search   SQLite + FTS5 · assets  │
│                                                   backups · MCP host      │
│                                                   notifications · hooks   │
└───────────────┬──────────────────────────────────────────┬────────────────┘
                │  WebSocket sync (field-level LWW +       │  local MCP (HTTP)
                │  3-way merge) · Yjs page docs            │  ← Claude Code / Codex / Gemini
┌───────────────▼──────────────── Server (Node 24) ─────────────────────────┐
│  Fastify · node:sqlite · JWT + rotating refresh · workspaces & roles      │
│  realtime sync · Yjs append log · AI presence · notifications · MCP       │
└───────────────────────────────────────────────────────────────────────────┘
```

| Package | What's inside |
|---|---|
| [`desktop/`](desktop) | The Tauri 2 app for Windows, macOS and iOS: React webview in `src/`, Rust core in `src-tauri/` |
| [`server/`](server) | The sync server |
| [`packages/shared/`](packages/shared) | Types, protocol, Markdown, queries, merge, MCP tool definitions |
| [`deploy/`](deploy) | Server install script, Caddy, systemd, backups |
| [`skills/monolith/`](skills/monolith) | The lean agent skill that Monolith installs for AI tools |

---

## ✦ Development

```bash
npm install

# UI in the browser (mock bridge, no Rust needed)
npm run dev:desktop          # http://localhost:1420

# the full desktop app
cd desktop && npm run app:dev

# the iPhone / iPad app (on a Mac with Xcode), in a simulator or on a connected device
cd desktop && npm run tauri -- ios dev

# the sync server
npm run dev:server

# typecheck everything
npm run typecheck
```

**Toolchain:** Node 24+, npm 11, Rust stable, and on Windows the MSVC Build Tools plus WebView2, on macOS the Xcode command line tools (Xcode itself for the iOS app).

**iOS:** the same app with a phone layout, built from the same sources (`desktop/src-tauri/gen/apple` is its Xcode project). It is not released yet: shipping it needs an Apple developer account for signing. What differs on a phone, how to build it and how CI runs it in a simulator are in [`desktop/src-tauri/README.md`](desktop/src-tauri/README.md#ios).

Releases are cut by pushing a `v*` tag. GitHub Actions builds, signs and publishes the Windows installer, the universal macOS `.dmg` and one updater manifest for both. Every push to a `contributor/*` branch and every pull request runs `ci.yml`: tests on both desktop platforms, a Mac build that is launched on the runner and photographed, and the iOS app built, started in an iPhone simulator and photographed step by step (see `desktop/src-tauri/README.md`).

---

<p align="center">
  <img src="assets/monolith-star.png" alt="" width="36" /><br/>
  <sub>Made with spite and care by <a href="https://github.com/blackgatedev">Blackgate</a>.</sub>
</p>
