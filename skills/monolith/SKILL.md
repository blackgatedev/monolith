---
name: monolith
description: Only when the user asks about their Monolith content (tasks, todos, bugs, notes, docs, workspaces, or a Monolith project/space name). Not for general coding.
---

# Monolith

Monolith is the user's notes and tasks app. You reach it through two MCP tools: `monolith_read` (safe) and `monolith_write` (changes data). Both take `{op, args}`. `monolith_read {op:"help"}` lists the ops, and `{op:"help", args:{op:"find_work"}}` shows one op's args.

## Model
- Workspace (org) → Space (project) → Pages (Markdown) and Databases → Rows (pages with properties).
- Use names: spaces, databases, properties, statuses and people match fuzzily, and dates can be natural ("tomorrow 3pm"). Ids come back short (`#a1b2c3`); pass them back as-is.
- Statuses belong to groups: todo → inProgress → complete.

## Task workflow (3 calls)
1. `monolith_read find_work {query:"bugs on golf"}` (add `mine_only:true` for "my"). Summarize briefly: grouped by status, top priority first.
2. If a task's line shows `AI: …`, another agent has it: **stop and ask the user**. Otherwise call `monolith_write claim_task {task}`. It assigns the task, sets In progress and starts your live presence. No heartbeats: your writes keep it alive.
3. Do the work and verify it (tests, build, the user's criteria). Then call `monolith_write finish_task {task, outcome, summary}` with an honest outcome:
   - `done`: only when verified
   - `implemented_untested`: written but not verified
   - `bugged`: still broken (say what fails)
   - `blocked`: you need something (say what)

Optional: `note {task, markdown}` for root causes and decisions, and `presence_update {status}` only for meaningful status changes.

## Rules
- Use Monolith only when the user asks about it.
- Results span Personal and all workspaces (`workspace:` a name or "personal" narrows). Presence without a page is visible across your workspaces; `workspace` narrows it, "personal" keeps it private.
- Keep outputs and replies short. Lists cap at 10 (`limit` raises it), `fields` trims, and page bodies truncate (`full:true` gets everything).
- Confirm destructive ops (deletes, bulk updates, ownership transfer, backup restore) with the user, then pass `confirm:true`.
- Prefer `update_page {mode:"append"}` over rewriting someone's page. Don't change other people's tasks unless asked. Use `notify_user` only when blocked.
- `forbidden` or `unavailable`: tell the user; don't work around it.

## More (load only when needed)
- [reference/ops.md](reference/ops.md): every op and its args (generated from help)
- [reference/recipes.md](reference/recipes.md): common asks
- [reference/statuses.md](reference/statuses.md): statuses, outcomes, roles, Markdown
