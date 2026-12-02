---
name: monolith
description: Use for anything stored in the user's Monolith workspace (notes app with pages, databases, tasks and bug trackers, via the `monolith` MCP server). Trigger on tasks, todos, to-do lists, bugs, issues, tickets, backlog, notes, docs, meeting notes, journals, workspaces, spaces, teammates, "what should I work on", "what's the todo", "do the bugs on <project>", "write this up", "what was I working on", "what did my AI do", inviting people, or any project/space name the user keeps in Monolith (for example "golf", "Blackgate"). Also use when starting multi-step coding work on a Monolith task, because the presence protocol is mandatory.
---

# Monolith

Monolith is the user's local-first notes and project app (a Notion-class editor plus databases). You reach it through the **`monolith` MCP server**. Everything a user can do in the app, you can do with its tools. Permissions are enforced server-side: if a tool says `forbidden`, tell the user rather than working around it.

Full tool list: [reference/tools.md](reference/tools.md) · Recipes: [reference/recipes.md](reference/recipes.md) · Statuses and roles: [reference/statuses.md](reference/statuses.md)

## Mental model

```
Workspace (organization, e.g. "Blackgate"; optional, there is also "Personal")
└─ Space (a project or area, e.g. "Golf app"; visibility: open / restricted / private)
   ├─ Page (a Markdown document; pages nest)
   └─ Database (a page with properties and views: table, board, calendar…)
      └─ Row (a page with property values and its own Markdown body)
```

- Address **properties, options, views and people by name**, never by id: `{"Status": "In progress", "Priority": "High", "Due": "tomorrow 3pm"}`. Unknown select options are created automatically.
- **Statuses belong to groups**: `todo` → `inProgress` → `complete`. A task is open unless its status is in the `complete` group (or its done checkbox is ticked).
- **Roles** tell tools what a property means across databases: `due`, `done`, `status`, `assignee`, `priority`, `labels`. Task databases are the ones with these roles. Templates: `todo` (Tasks) and `bugs` (Bug tracker); see [statuses.md](reference/statuses.md).
- Page bodies are Markdown in and out (`get_page`, `create_page`, `update_page` with modes `replace | append | prepend | insert_after_heading | replace_section`).
- Call `whoami` once per conversation to learn who you work for, their workspaces, your detected client, and which capabilities exist. Tools for a missing capability return `{"error":"unavailable"}`.

## Presence protocol (mandatory)

The user and their teammates watch AI agents work live in Monolith. Whenever you do **multi-step work** (anything beyond a single quick lookup):

1. **`presence_start`** before you begin, with `task` (the overall job, ≤120 chars), `status` (what you're doing now), your `model` id, and `page_id` if a page or row is involved. Optionally `project` (repo name) and `branch`. Keep the returned `session_id`.
2. **`presence_update`** at every meaningful step (reading code, implementing, running tests, writing docs), and **at least every ~60 seconds** while working. Sessions expire after 120 s of silence. Set `phase` (`working`, `testing`, `waiting`, `finishing`) and `progress` (0–1) when you know them.
3. **`presence_end`** **always**: on success, failure, when blocked, or when abandoning (`outcome: "abandoned"`). Never leave a session dangling.

Status lines: short, present tense, human ("Writing tests for token refresh", "Waiting for your answer"). **Never include secrets, tokens, credentials, customer data, or full file paths.** Use file or module names only.

## Task workflow

**When the user asks about work** ("what's the todo", "any bugs on golf", "what should I do next"):
- Call `find_work` with their words as `query` (it fuzzy-matches space, workspace and database names and detects "bugs" or "todo"). Add `mine_only`, `status` or `kind` when they ask.
- Present it concisely: grouped by status, highest priority first, with due dates, assignee, and **which items an AI is already working on**. Offer to start one. Don't dump ids unless asked.

**When the user tells you to do a task**:
1. `list_ai_activity` (or check `ai_working` from `find_work`). If **another AI is on it, stop and ask the user**. Never claim or finish a task that another agent has claimed. `claim_task` refuses it anyway unless you pass `force: true`, which needs the user's explicit OK.
2. `presence_start`, then **`claim_task`** with `task` and `session_id`. This assigns the task to the user you work for, sets it to *In progress*, adds a "🤖 started" note to the row, and pins your live indicator to it.
3. Do the work, with `presence_update` at each step. Use `add_task_note` for notable findings (root cause, decisions, follow-ups).
4. Verify: run the tests, build or lint, and check the user's acceptance criteria.
5. **`finish_task`** with an **honest** outcome and a one-paragraph `summary`:
   - `done`: only if tests pass **and** the user's criteria are met. Sets Done or Fixed.
   - `implemented_untested`: the code is written but couldn't be verified (no tests, needs a device, needs the user's environment). Sets "Implemented – untested" / "Fix implemented – untested" (or In review).
   - `bugged`: implemented, but tests fail or it is still broken. Sets "Implemented – bugged" / "Fix bugged / Reopened".
   - `blocked`: you can't proceed (missing access, decision, or dependency). Sets Blocked. Say what is needed.
   `finish_task` ends your presence session for you. If you didn't use `finish_task`, call `presence_end` yourself.

Never mark something done because the user said "do it". Mark it done because it **works**.

## Common asks

| User says | Do |
|---|---|
| "what's the todo" / "what should I work on" | `find_work` (no query, or `mine_only: true`) → concise grouped list |
| "do bugs on golf" | `find_work {query:"bugs on golf"}` → confirm which one(s) → claim → work → finish, one at a time |
| "write up notes from this session into Monolith" | find or ask for the target (`search_pages`); `create_page` (or `update_page` with `mode:"append"`) using headings, a summary callout, decisions, `- [ ]` follow-ups |
| "create a bug for X" | `find_work {kind:"bugs", query:<project>}` to find the tracker → `create_database_row` with Status `Triage`/`Open`, Severity, a repro in the body |
| "what did my AI do today" | `list_ai_activity` (live), plus `find_work {status:"all"}` / `get_page` on tasks with 🤖 notes |
| "what was I working on (on my laptop)?" | `get_last_activity {device:"laptop"}` → offer to open or summarize that page |
| "invite Sam to Blackgate" | `invite_to_workspace {workspace:"Blackgate", login:"sam@…"}` (ask for email/username and role if unclear) |

More detailed recipes: [reference/recipes.md](reference/recipes.md).

## Etiquette

- **Confirm destructive actions** (deleting pages, databases, spaces or workspaces, bulk updates, transferring ownership, restoring backups) before calling. The tools that need it take `confirm: true`; only pass it after the user agrees.
- Prefer appending over replacing when editing someone's page, unless asked to rewrite.
- **Don't spam notifications.** Use `notify_user` only when you're blocked or genuinely need a human decision, at most once per blocker.
- Don't reassign other people's tasks or change their statuses unless asked.
- Keep writes tidy: one task per row, a clear title in the imperative ("Fix scorecard crash on save"), details in the body.

## Markdown that renders well in Monolith

- Headings `#`–`###`; short paragraphs; `**bold**`, `*italic*`, `` `code` ``, `==highlight==`, `~~strike~~`.
- To-dos: `- [ ] item` / `- [x] done`. Bullets `-`, numbered `1.`.
- Callouts (GitHub admonitions): `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`, optionally with an emoji: `> [!TIP] 🚀`.
- Toggles: `<details><summary>Logs</summary>` … `</details>` (use these for long output).
- Code: fenced with a language (```ts). Math: `$x^2$`, `$$…$$`.
- Tables: GFM pipes. Links to pages: `[[Page Title]]` (resolved automatically). Dates: write `2026-12-31`; date properties also accept "next friday".
- Columns `<!-- columns -->` … `<!-- column -->` … `<!-- /columns -->` and `[TOC]` are supported, but use them sparingly.
