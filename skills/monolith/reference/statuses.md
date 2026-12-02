# Statuses, outcomes, roles

**Groups**: `todo` (not started) → `inProgress` (doing, review, untested, bugged, blocked) → `complete` (Done, Fixed, Won't do). A task is open unless it is in `complete` or its done box is ticked.

**What `finish_task` sets** (the Tasks / Bug tracker templates):

| outcome | Tasks | Bugs |
|---|---|---|
| (claim_task) | In progress | In progress |
| `done` (verified only) | Done | Fixed |
| `implemented_untested` | Implemented – untested (or In review) | Fix implemented – untested |
| `bugged` | Implemented – bugged | Fix bugged / Reopened |
| `blocked` | Blocked | Blocked |

Custom databases are matched by option name (untested, review, bugged, reopened, blocked, done/fixed). A complete status is never set unless the outcome is `done`.

**Roles** (let ops find tasks in any database): `status`, `done`, `due`, `priority` (last option = most urgent), `assignee`, `labels`. Set one with `update_property {property, role}`.

**Markdown that renders well**: `#`–`###`, `- [ ] todo`, `> [!NOTE]` / `[!TIP]` / `[!WARNING]` callouts, `<details><summary>Logs</summary>…</details>` for long output, fenced code with a language, GFM tables, `[[Page Title]]` links, `==highlight==`, `$math$`.
