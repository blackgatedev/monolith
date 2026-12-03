---
name: monolith
description: Use when the user mentions Monolith with anything task-like (tasks, bugs, todos, ideas, notes, "what's next"). Not for general coding.
---

# Monolith

The user's notes/tasks app, via MCP tools `monolith_read` and `monolith_write` (`{op, args}`).

When the user mentions Monolith and a task, bug, todo or idea:
1. `monolith_read find_work {query}`. Reply briefly.
2. Before working on one: `monolith_write claim_task {task}`. This links you to it, so the user sees you on that row. If it shows `AI: …`, ask first.
3. When done: `monolith_write finish_task {task, outcome: done|implemented_untested|bugged|blocked, summary}`. Use `done` only if verified.

To add one: `monolith_write create_task {title}`. For other ops: `monolith_read {op:"help"}`. Confirm deletes with the user.
