# Monolith recipes

Concrete tool sequences for common requests. `→` means "then". Always wrap multi-step work in the presence protocol (`presence_start` → `presence_update`… → `presence_end` / `finish_task`).

## "What's the todo?" / "What should I work on?"
1. `find_work {}` (or `{mine_only: true}` when they say "my").
2. Reply with at most ~10 items, grouped by status, highest priority first: `• Fix scorecard crash, High, due tomorrow (Claude Code is on it)`.
3. Offer: "Want me to take the top one?"

## "Do the bugs on golf"
1. `find_work {query: "bugs on golf"}`, which resolves the space or database named like "golf" and keeps bug trackers only.
2. If several open bugs: list them and confirm the order (or take the highest priority if the user said "all").
3. For each bug, one at a time:
   - Skip it if `ai_working` is set (another agent has it) and tell the user.
   - `presence_start {task: "Fix: <title>", status: "Reading the bug report", model, page_id: <row id>, project}`
   - `claim_task {task: <row id>, session_id}`
   - Investigate and fix, with `presence_update` at each step (≥ every 60 s); `add_task_note` for the root cause.
   - Run the tests → `finish_task {task, outcome, summary, session_id}` with an honest outcome.
4. Finish with a short report: which bugs are done, untested, bugged or blocked.

## "Write up notes from this session into Monolith"
1. Ask where if it's unclear; otherwise `search_pages {query: <project>}` / `list_pages` to find the project space, or a "Notes" page.
2. `create_page {space_id or parent_id, title: "Session notes – <topic> (<date>)", markdown}`. A good shape:
   ```markdown
   > [!NOTE]
   > One-paragraph summary of what happened.

   ## Decisions
   - …
   ## Changes
   - `module.ts`: what changed and why
   ## Follow-ups
   - [ ] …
   <details><summary>Logs / details</summary>

   …
   </details>
   ```
3. To add to an existing page: `update_page {page_id, mode: "append", markdown}` (or `insert_after_heading` with `heading`).

## "Create a bug for X"
1. `find_work {kind: "bugs", query: <project>}`. Its `databases` field names the tracker. If there's none, offer `create_database {template: "bugs", space_id}`.
2. `create_database_row {database_id, title: "<imperative summary>", properties: {Status: "Triage", Severity: "S2 · Major", Labels: ["UI"]}, markdown}` with **Steps to reproduce / Expected / Actual / Environment** in the body.
3. Reply with the title and where it went.

## "Add a task: …" / quick capture
`create_task {title, due?: "friday", priority?: "High"}` goes to the user's inbox database (or the first task database). Pass `database_id` to target a specific list.

## "What did my AI do today?"
1. `list_ai_activity {}` for what's running now.
2. `find_work {status: "all", mine_only: true}` → open the rows with recent 🤖 notes via `get_page` and summarize the notes (✅ done, 🧪 untested, 🐞 bugged, ⛔ blocked).

## "What did everyone's AI do today?"
1. `list_ai_activity {workspace?: <name>}`. `active` is what is running right now; `lastActive` has one ready-made `line` per person + agent, e.g. "Maya's Codex: last active 2h ago on 'Migrate billing webhooks' → implemented_untested".
2. For detail, `list_ai_activity {history: true, limit: 50}` (add `user: "maya"` or `page: <id>` to narrow). Keep sessions whose `when` is today.
3. Reply grouped by person: what each agent worked on, the outcome (done / untested / bugged / blocked) and the `summary`. Call out anything `implemented_untested` or `bugged` that needs a human test.
4. In `find_work` results, a `last_ai` field (`who`, `agent`, `when`, `outcome`) shows the last AI to touch a task when no agent is on it now.

## "Start a new project from a template"
1. `list_templates {query: "<kind of project>"}` (or `{category: "projects" | "tasks" | "school" | "career" | "personal" | "knowledge"}`). Saved ones show `source: "personal"` (Your templates) or `"workspace"`.
2. Pick the closest match. Examples: an engineering/hardware build → `engineering-plan` (milestones + BOM + budget); a software feature → `prd` or `rfc` plus `sprint-board`; a class → `semester-hub`; a job search → `job-tracker` + `interview-prep`.
3. `create_from_template {template: <id>, space_id or parent_id, title: "<project name>", with_samples: false}`. Use `with_samples: true` (the default) only when the user wants to see an example first.
4. Fill it in: `update_page` for the brief sections (`mode: "replace_section", heading: "Goal"`), `create_database_row` on the returned `databases[].id` for milestones and parts.
5. If they will reuse the setup: `save_as_template {page_id, name, description, category, scope: "workspace"}` shares it with the team (`"personal"` keeps it in Your templates).

## "What was I working on (on my laptop)?"
1. `get_last_activity {device: "laptop"}`. `latest.page` is the page open there, with `when`.
2. Offer to `get_page` it and summarize, or continue the work.

## "Invite Sam to Blackgate"
1. `invite_to_workspace {workspace: "Blackgate", login: "sam@example.com", role: "member"}`. Ask for the email/username if unknown, and for the role if they want admin or guest.
2. To give access to one space only: `get_space` → `list_members`/`set_member_role` (cloud spaces) or set the space `visibility` via the app.

## "Move all Todo items to Doing"
`bulk_update_rows {database_id, filters: [{property: "Status", op: "equals", value: "Todo"}], properties: {Status: "Doing"}}`. Confirm first if it touches more than a handful of rows.

## "Set up a board for X"
`create_database {template: "board", title, space_id}` → optionally `add_property`, `create_view {type: "board", group_by: "Status"}`.

## When you're blocked
`finish_task {outcome: "blocked", summary: "Need <thing> from <who>"}` → only if a human must act soon: `notify_user {user, title: "Blocked on <task>", body, page}`.
