# Monolith recipes

`r` = `monolith_read`, `w` = `monolith_write`. Args are `{op, args}`.

- **"What's the todo?"**: `r find_work {}` (or `{mine_only:true}`) → ≤10 items grouped by status → offer to take the top one.
- **"Do the bugs on golf"**: `r find_work {query:"bugs on golf"}` → confirm the order → for each one: skip lines with `AI:` and tell the user; otherwise `w claim_task {task:"#id"}` → fix → test → `w finish_task {task, outcome, summary}`. End with a one-line report per bug.
- **"Write up this session"**: find the place (`r search {query}` / `r list_pages {space}`) → `w create_page {space, title:"Session notes – <topic>", markdown}`: a `> [!NOTE]` summary, Decisions, Changes, `- [ ] follow-ups`. To add to a page, use `w update_page {page_id, mode:"append", markdown}`.
- **"Create a bug for X"**: `w add_row {database:"<project> bugs", title:"<imperative>", properties:{Status:"Triage", Severity:"S2"}, markdown:"Steps / Expected / Actual"}`. If there's no tracker, use `w create_database {template:"bugs", space}`.
- **"Add a task"**: `w create_task {title, due:"friday", priority:"High"}` (goes to the Inbox database), or `w add_row {database, …}`.
- **"What did my AI do?"**: `r activity {}` (live and last active), plus `{history:true}`.
- **"What was I working on (on my laptop)?"**: `r get_last_activity {device:"laptop"}`.
- **"Invite Sam to Blackgate"**: `w invite_to_workspace {workspace:"Blackgate", login:"sam@…"}`.
- **Query a database**: `r query_db {database:"Golf bugs", filters:[{property:"Status", op:"equals", value:"Open"}], fields:"title,properties"}`.
- **Find anything**: `r search {query}` → `r get_page {page_id:"#id"}` (`full:true` for long pages).
