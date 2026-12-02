# Statuses, groups and roles

## Status groups
Every status option belongs to a group. Tools reason about groups, not colors:

| Group | Meaning | Counts as open? |
|---|---|---|
| `todo` | not started | yes |
| `inProgress` | being worked on, in review, blocked, untested, bugged | yes |
| `complete` | finished (Done, Fixed, Won't do…) | no |

## Template statuses

**Tasks (`todo` template)**

| Status | Group | Set by |
|---|---|---|
| Not started | todo | default |
| Planned | todo | |
| In progress | inProgress | `claim_task` |
| Implemented – untested | inProgress | `finish_task` outcome `implemented_untested` |
| Implemented – bugged | inProgress | `finish_task` outcome `bugged` |
| In review | inProgress | fallback for `implemented_untested` |
| Blocked | inProgress | `finish_task` outcome `blocked` |
| Done | complete | `finish_task` outcome `done` **only** |
| Won't do | complete | humans |

**Bug tracker (`bugs` template)**

| Status | Group | Set by |
|---|---|---|
| Triage | todo | new bugs |
| Open | todo | |
| In progress | inProgress | `claim_task` |
| Fix implemented – untested | inProgress | `implemented_untested` |
| Fix bugged / Reopened | inProgress | `bugged` |
| In review | inProgress | fallback for `implemented_untested` |
| Fixed | complete | `done` **only** |
| Won't fix / Duplicate | complete | humans |

Board template: Backlog, Up next (todo) → Doing, Review (inProgress) → Done (complete).

Custom databases: `finish_task` matches option **names** case-insensitively (`untested`, `review`, `bugged`, `reopened`, `blocked`, `done`/`fixed`). If nothing matches, it leaves the status unchanged and still writes the note. It **never** picks a complete-group status unless the outcome is `done`.

## Roles
Roles let tools find meaning across any database:

| Role | Typical property | Used by |
|---|---|---|
| `status` | Status (status type) | find_work, claim/finish_task, list_tasks |
| `done` | Done (checkbox) | complete_task, finish_task |
| `due` | Due (date) | list_tasks (overdue/today/upcoming), find_work sorting, calendar |
| `priority` | Priority / Severity (select, ordered low → high) | find_work sorting (last option = most urgent) |
| `assignee` | Assignee / Owner (person) | claim_task (adds the user you work for), mine_only |
| `labels` | Labels / Tags (multi-select) | filtering |

Set or move a role with `update_property {property, role}` (one property per role per database).

## Note markers written by AI tools
| Marker | Meaning |
|---|---|
| 🤖 started | `claim_task` |
| 📝 | `add_task_note` |
| ✅ | finished: done |
| 🧪 | implemented, untested |
| 🐞 | implemented, bugged |
| ⛔ | blocked |
