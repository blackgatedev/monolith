# Monolith ops

105 ops behind two tools: `monolith_read` and `monolith_write` (marked *), each called as `{op, args}`. The same text comes from `monolith_read {op:"help", args:{op}}`.
Names are fuzzy (spaces, databases, pages, properties, statuses, people), dates are natural, and ids are short (`#a1b2c3`). Any op also takes `limit` (default 10), `fields` and `full`.

## Tasks

- `find_work(query?, space?, workspace?, database?, kind?: todo|bugs|any, mine_only?: bool, status?: open|inProgress|all, limit?: num, include_templates?: bool)`  
  Smart entry point for "what's the todo", "do bugs on golf": fuzzy-matches spaces/workspaces/databases across Personal and all workspaces, returns open tasks grouped by status with priority, due, assignee and whether an AI is on each, sorted by priority then due.  
  e.g. {"op":"find_work","args":{"query":"bugs on golf"}}  

- `list_tasks(filter?: overdue|today|upcoming|open|done|all, days?: num, space_id?, workspace?, limit?: num)`  
  Tasks across all databases (Personal and all workspaces) with due/done/status properties.  
  e.g. {"op":"list_tasks","args":{"filter":"today"}}  

- `claim_task(task, space?, database?, model?, session_id?, force?: bool)`*  
  Start working on a task: assigns it to the user you work for, sets status to In progress, adds a note, and links your presence session. Refuses if another AI is on it (unless force).  
  e.g. {"op":"claim_task","args":{"task":"scorecard crash"}}  

- `finish_task(task, outcome: done|implemented_untested|bugged|blocked, summary, session_id?, space?, database?)`*  
  Finish a task: picks the status matching the outcome (Done/Fixed ONLY when outcome is done; implemented_untested → "Implemented – untested"/In review; bugged → "Implemented – bugged"/"Reopened"; blocked → Blocked), appends a summary note, ends the presence session.  
  e.g. {"op":"finish_task","args":{"task":"#a1b2c3","outcome":"implemented_untested","summary":"Guarded null; needs device test"}}  

- `note(task, markdown, session_id?, space?, database?) (alias add_task_note)`*  
  Append a timestamped note to a task's body.  
  markdown: Markdown body. Supports GFM tables/task lists, $math$, $$blocks$$, > [!NOTE] callouts, <details><summary> toggles, [[Page Title]] links, ```code```.  
  e.g. {"op":"note","args":{"task":"#a1b2c3","markdown":"Root cause: null deref in save()"}}  

- `create_task(title, database_id?, due?, priority?, status?, assignee?, markdown?, properties?: obj)`*  
  Create a task in the Inbox database (Settings) or a given database.  
  markdown: Markdown body. Supports GFM tables/task lists, $math$, $$blocks$$, > [!NOTE] callouts, <details><summary> toggles, [[Page Title]] links, ```code```.  
  properties: Property values keyed by property NAME (case-insensitive). select/status: option name (created if missing; status also accepts a group like "complete"). multiSelect: arra  
  e.g. {"op":"create_task","args":{"title":"Fix login loop","due":"tomorrow","priority":"High"}}  

- `complete_task(task_id, done?: bool)`*  
  Mark a task done (or undone).  
  e.g. {"op":"complete_task","args":{"task_id":"#a1b2c3"}}  

## Pages

- `search(query, space_id?, workspace?, limit?: num, include_templates?: bool) (alias search_pages)`  
  Full-text search over titles and content in Personal and all workspaces. Empty query returns recently edited pages.  
  e.g. {"op":"search","args":{"query":"roadmap"}}  

- `get_page(page_id)`  
  Read a page as Markdown with metadata, row properties (by name) and children. For a database: schema summary and row count.  
  e.g. {"op":"get_page","args":{"page_id":"#a1b2c3"}}  

- `list_pages(space_id?, workspace?, parent_id?, depth?: num, include_templates?: bool)`  
  The page tree of a space (or below a parent), with ids, kinds and nesting; without one, every space (depth 1). Database rows are summarized as counts.  
  e.g. {"op":"list_pages","args":{"space_id":"Golf"}}  

- `export_md(page_id, recursive?: bool, max_pages?: num) (alias export_page_markdown)`  
  Export a page as one Markdown document, optionally including sub-pages and database rows.  
  e.g. {"op":"export_md","args":{"page_id":"#a1b2c3"}}  

- `list_recent(limit?: num)`  
  Recently visited pages and pinned pages.  
  e.g. {"op":"list_recent"}  

- `list_trash(space_id?, limit?: num, include_templates?: bool)`  
  Pages in the trash, newest first.  
  e.g. {"op":"list_trash"}  

- `create_page(title, markdown?, space_id?, parent_id?, database_id?, icon?, properties?: obj)`*  
  Create a page from Markdown. parent_id nests it; database_id (or a database parent) creates a row with properties by name.  
  markdown: Markdown body. Supports GFM tables/task lists, $math$, $$blocks$$, > [!NOTE] callouts, <details><summary> toggles, [[Page Title]] links, ```code```.  
  properties: Property values keyed by property NAME (case-insensitive). select/status: option name (created if missing; status also accepts a group like "complete"). multiSelect: arra  
  e.g. {"op":"create_page","args":{"space_id":"Golf","title":"Session notes","markdown":"## Summary\n…"}}  

- `update_page(page_id, title?, icon?, banner?, full_width?: bool, font?: sans|serif|mono, markdown?, mode?: replace|append|prepend|insert_after_heading|replace_section, heading?)`*  
  Edit a page: title, icon, banner, width, font, and body Markdown with a mode (replace, append, prepend, insert_after_heading, replace_section).  
  markdown: Markdown body. Supports GFM tables/task lists, $math$, $$blocks$$, > [!NOTE] callouts, <details><summary> toggles, [[Page Title]] links, ```code```.  
  mode: How markdown is applied  
  e.g. {"op":"update_page","args":{"page_id":"#a1b2c3","markdown":"- [ ] follow-up","mode":"append"}}  

- `move_page(page_id, parent_id?, space_id?, before_id?, after_id?, index?: num)`*  
  Move a page: new parent and/or space, positioned before/after a sibling or at an index. Cross-space moves take descendants along (ids kept between cloud spaces; new ids to/from a local space).  
  e.g. {"op":"move_page","args":{"page_id":"#a1b2c3"}}  

- `duplicate_page(page_id, title?)`*  
  Deep-copy a page with all sub-pages and database rows.  
  e.g. {"op":"duplicate_page","args":{"page_id":"#a1b2c3"}}  

- `delete_page(page_id)`*  
  Move a page (or row) to the trash. Restorable with restore_page.  
  e.g. {"op":"delete_page","args":{"page_id":"#a1b2c3"}}  

- `restore_page(page_id)`*  
  Restore a page from the trash.  
  e.g. {"op":"restore_page","args":{"page_id":"#a1b2c3"}}  

- `pin_page(page_id)`*  
  Pin a page to Home.  
  e.g. {"op":"pin_page","args":{"page_id":"#a1b2c3"}}  

- `unpin_page(page_id)`*  
  Unpin a page.  
  e.g. {"op":"unpin_page","args":{"page_id":"#a1b2c3"}}  

## Databases

- `query_db(database_id, workspace?, view?, filters?: [{…}], match?: all|any, sorts?: [{…}], limit?: num, include_content?: bool, include_templates?: bool) (alias query_database)`  
  Query rows. Filters/sorts by property name; optionally start from a saved view. Values are human-readable.  
  filters: Filters by property name  
  sorts: Sorts, first is primary  
  e.g. {"op":"query_db","args":{"database_id":"Golf bugs","filters":[{"property":"Status","op":"equals","value":"Open"}]}}  

- `schema(database_id) (alias get_database_schema)`  
  Properties (types, roles, options with colors/groups), views (filters/sorts by name), row templates and row count.  
  e.g. {"op":"schema","args":{"database_id":"#a1b2c3"}}  

- `add_row(database_id, title, properties?: obj, markdown?, template?) (alias create_database_row)`*  
  Add a row. Properties by name; options matched by name (created when missing); people by username/name.  
  properties: Property values keyed by property NAME (case-insensitive). select/status: option name (created if missing; status also accepts a group like "complete"). multiSelect: arra  
  markdown: Markdown body. Supports GFM tables/task lists, $math$, $$blocks$$, > [!NOTE] callouts, <details><summary> toggles, [[Page Title]] links, ```code```.  
  e.g. {"op":"add_row","args":{"database_id":"Golf bugs","title":"Crash on save","properties":{"Status":"Open","Severity":"S2"}}}  

- `update_row(row_id, title?, properties?: obj, markdown?, mode?: replace|append|prepend) (alias update_database_row)`*  
  Update a row: title, properties by name, body.  
  properties: Property values keyed by property NAME (case-insensitive). select/status: option name (created if missing; status also accepts a group like "complete"). multiSelect: arra  
  markdown: Markdown body. Supports GFM tables/task lists, $math$, $$blocks$$, > [!NOTE] callouts, <details><summary> toggles, [[Page Title]] links, ```code```.  
  mode: Body mode  
  e.g. {"op":"update_row","args":{"row_id":"#a1b2c3","properties":{"Status":"In progress"}}}  

- `bulk_update(database_id, filters?: [{…}], match?: all|any, properties: obj, limit?: num) (alias bulk_update_rows)`*  
  Set properties on every row matching the filters (e.g. move all "Todo" items to "Doing").  
  filters: Filters by property name  
  properties: Property values keyed by property NAME (case-insensitive). select/status: option name (created if missing; status also accepts a group like "complete"). multiSelect: arra  
  e.g. {"op":"bulk_update","args":{"database_id":"#a1b2c3","properties":{"Status":"In progress"}}}  

- `delete_row(row_id) (alias delete_database_row)`*  
  Move a row to the trash.  
  e.g. {"op":"delete_row","args":{"row_id":"#a1b2c3"}}  

- `create_database(title?, template?: blank|todo|bugs|board|calendar|journal, space_id?, parent_id?, properties?: [{…}], include_starter_rows?: bool, icon?)`*  
  Create a database from a template (todo, bugs, board, calendar, journal, blank) or a custom property list.  
  properties: Custom properties (instead of a template)  
  e.g. {"op":"create_database"}  

- `add_property(database_id, name, type: text|number|select|multiSelect|status|date|…, role?: due|done|status|assignee|priority|labels, options?: [str], number_format?: number|percent|dollar|euro, date_format?: relative|short|long|iso, include_time?: bool, relation_database_id?)`*  
  Add a property (column) to a database.  
  options: Options for select/multiSelect/status  
  e.g. {"op":"add_property","args":{"database_id":"#a1b2c3","name":"<name>","type":"text"}}  

- `update_property(database_id, property, name?, type?: text|number|select|multiSelect|status|date|…, role?, icon?, number_format?: number|percent|dollar|euro, date_format?: relative|short|long|iso, include_time?: bool, options?: obj)`*  
  Rename a property, change its type (values are converted), role, formats, or edit its options.  
  options: Option edits for select / multiSelect / status  
  e.g. {"op":"update_property","args":{"database_id":"#a1b2c3","property":"<property>"}}  

- `delete_property(database_id, property)`*  
  Delete a property and remove it from views.  
  e.g. {"op":"delete_property","args":{"database_id":"#a1b2c3","property":"<property>"}}  

- `create_view(database_id, name, type: table|board|calendar|list|gallery|timeline, filters?: [{…}], filter_mode?: and|or, sorts?: [{…}], group_by?, date_property?, columns?: [{…}], card_properties?: [str], cover?: banner|content|none, set_active?: bool)`*  
  Add a view (table, board, calendar, list, gallery, timeline) with filters/sorts/grouping by property name.  
  filters: Filters by property name  
  sorts: Sorts, first is primary  
  columns: Table columns in display order  
  card_properties: Properties shown on board/gallery/calendar cards  
  e.g. {"op":"create_view","args":{"database_id":"#a1b2c3","name":"<name>","type":"table"}}  

- `update_view(database_id, view, name?, type?: table|board|calendar|list|gallery|timeline, filters?: [{…}], filter_mode?: and|or, sorts?: [{…}], group_by?, date_property?, columns?: [{…}], card_properties?: [str], cover?: banner|content|none)`*  
  Change a view: rename, layout, filters, sorts, grouping, columns, card properties.  
  filters: Filters by property name  
  sorts: Sorts, first is primary  
  columns: Table columns in display order  
  card_properties: Properties shown on board/gallery/calendar cards  
  e.g. {"op":"update_view","args":{"database_id":"#a1b2c3","view":"<view>"}}  

- `delete_view(database_id, view)`*  
  Delete a view (a database keeps at least one).  
  e.g. {"op":"delete_view","args":{"database_id":"#a1b2c3","view":"<view>"}}  

- `set_active_view(database_id, view)`*  
  Choose which view opens by default.  
  e.g. {"op":"set_active_view","args":{"database_id":"#a1b2c3","view":"<view>"}}  

- `add_row_template(database_id, name, icon?, properties?: obj, markdown?)`*  
  Add a template for new rows ("New ▾" menu).  
  properties: Property values keyed by property NAME (case-insensitive). select/status: option name (created if missing; status also accepts a group like "complete"). multiSelect: arra  
  markdown: Markdown body. Supports GFM tables/task lists, $math$, $$blocks$$, > [!NOTE] callouts, <details><summary> toggles, [[Page Title]] links, ```code```.  
  e.g. {"op":"add_row_template","args":{"database_id":"#a1b2c3","name":"<name>"}}  

- `delete_row_template(database_id, template)`*  
  Delete a row template.  
  e.g. {"op":"delete_row_template","args":{"database_id":"#a1b2c3","template":"<template>"}}  

## Templates

- `list_templates(category?: tasks|school|career|projects|personal|knowledge|your|workspace, query?)`  
  Templates for new pages and databases: 45+ built-ins (todo, bug tracker, sprint board, internship tracker, course tracker, engineering plan with BOM, meeting notes, wiki…) plus the user's saved templates ("your") and workspace templates. Filter by category or words.  
  e.g. {"op":"list_templates"}  

- `create_from_template(template, space_id?, parent_id?, title?, with_samples?: bool)`*  
  Create a page or database from a template (built-in id, saved template id, or a name like "Internship tracker"). Built-ins come with realistic example rows/content unless with_samples is false.  
  e.g. {"op":"create_from_template","args":{"template":"<template>"}}  

- `save_as_template(page_id, name?, description?, category?: tasks|school|career|projects|personal|knowledge, scope?: personal|workspace)`*  
  Save a copy of a page or database (with sub-pages and rows) as a reusable template. It appears in the New gallery and list_templates, and is hidden from the sidebar and search.  
  e.g. {"op":"save_as_template","args":{"page_id":"#a1b2c3"}}  

## AI & people

- `whoami()`  
  Who you act for, their workspaces, the detected AI client, and endpoint capabilities. Call once at the start.  
  e.g. {"op":"whoami"}  

- `activity(workspace?, space?, page?, user?, history?: bool, limit?: num) (alias list_ai_activity)`  
  AI agents working now (yours and teammates') plus each person+agent's last activity ("Maya's Codex: last active 2h ago on …"). history: true adds past sessions (filter by page or user).  
  e.g. {"op":"activity","args":{"space":"golf"}}  

- `presence_start(task, detail?, status?, page_id?, agent?: claude-code|codex|cursor|gemini-cli|claude-desktop|other, model?, project?, branch?, workspace?)`*  
  Optional: show a live AI session without claiming a task (claim_task starts one itself). Returns session_id.  
  e.g. {"op":"presence_start","args":{"task":"#a1b2c3"}}  

- `presence_update(session_id?, status, detail?, phase?: starting|working|testing|waiting|finishing, progress?: num, page_id?, workspace?)`*  
  Optional: change your live status at a meaningful step. Any write keeps the session alive (10 min TTL).  
  e.g. {"op":"presence_update","args":{"status":"Running tests","phase":"testing"}}  

- `presence_end(session_id?, outcome: done|implemented_untested|bugged|blocked|abandoned, summary?)`*  
  End your session (finish_task does this for you).  
  e.g. {"op":"presence_end","args":{"outcome":"done"}}  

- `list_notifications(unread_only?: bool, limit?: num)`  
  Your notifications (newest first).  
  e.g. {"op":"list_notifications"}  

- `mark_notifications_read(ids?: [str], all?: bool)`*  
  Mark notifications read.  
  ids: Ids; omit with all=true  
  e.g. {"op":"mark_notifications_read"}  

- `notify_user(user, title, body, page?)`*  
  Notify a teammate (or the user) that you need input or are blocked. Use sparingly.  
  e.g. {"op":"notify_user","args":{"user":"sam","title":"<title>","body":"<body>"}}  

- `list_devices()`  
  The user's signed-in devices (laptop, desktop, web): name, platform, online, last seen.  
  e.g. {"op":"list_devices"}  

- `get_last_activity(device?)`  
  What the user was working on, per device: the latest open page with title and how long ago. Answers "what was I working on (on my laptop)?".  
  e.g. {"op":"get_last_activity","args":{"device":"laptop"}}  

## Spaces

- `list_spaces(workspace?)`  
  List the spaces you can access (with workspace and visibility), plus which optional capabilities this endpoint supports. Start here.  
  e.g. {"op":"list_spaces"}  

- `get_space(space_id)`  
  Details of a space: description, storage, invite code, page/database counts and (cloud) members.  
  e.g. {"op":"get_space","args":{"space_id":"#a1b2c3"}}  

- `list_members(space_id)`  
  Effective members of a cloud space with roles (incl. workspace access).  
  e.g. {"op":"list_members","args":{"space_id":"#a1b2c3"}}  

- `list_join_requests(space_id)`  
  Pending join requests for a space (admin+).  
  e.g. {"op":"list_join_requests","args":{"space_id":"#a1b2c3"}}  

- `create_space(name, storage?: local|cloud, description?, icon?)`*  
  Create a space. storage "local" stays on this device; "cloud" syncs and can be shared (requires a cloud account).  
  e.g. {"op":"create_space","args":{"name":"<name>"}}  

- `update_space(space_id, name?, description?, icon?, banner?, require_approval?: bool)`*  
  Rename a space or change its description, icon, banner or whether joining needs approval.  
  e.g. {"op":"update_space","args":{"space_id":"#a1b2c3"}}  

- `delete_space(space_id, confirm: bool)`*  
  Delete a space and everything in it. Requires confirm: true.  
  e.g. {"op":"delete_space","args":{"space_id":"#a1b2c3","confirm":true}}  

- `join_space(invite_code, message?)`*  
  Join a cloud space with an invite code (may need admin approval).  
  e.g. {"op":"join_space","args":{"invite_code":"<invite_code>"}}  

- `leave_space(space_id)`*  
  Leave a shared space.  
  e.g. {"op":"leave_space","args":{"space_id":"#a1b2c3"}}  

- `set_member_role(space_id, user, role: admin|editor|viewer)`*  
  Change a member's role (admin+; only the owner can grant admin).  
  e.g. {"op":"set_member_role","args":{"space_id":"#a1b2c3","user":"sam","role":"admin"}}  

- `remove_member(space_id, user)`*  
  Remove a member from a space.  
  e.g. {"op":"remove_member","args":{"space_id":"#a1b2c3","user":"sam"}}  

- `approve_join_request(space_id, user, role?: admin|editor|viewer)`*  
  Approve a join request.  
  e.g. {"op":"approve_join_request","args":{"space_id":"#a1b2c3","user":"sam"}}  

- `deny_join_request(space_id, user)`*  
  Deny a join request.  
  e.g. {"op":"deny_join_request","args":{"space_id":"#a1b2c3","user":"sam"}}  

- `rotate_invite_code(space_id)`*  
  Generate a new invite code (the old one stops working).  
  e.g. {"op":"rotate_invite_code","args":{"space_id":"#a1b2c3"}}  

## Workspaces

- `list_workspaces()`  
  Workspaces (organizations like "Blackgate") you belong to, your role in each, and which one is active.  
  e.g. {"op":"list_workspaces"}  

- `get_workspace(workspace)`  
  Workspace details: settings, member count, spaces you can see.  
  e.g. {"op":"get_workspace","args":{"workspace":"Golf"}}  

- `list_workspace_members(workspace)`  
  Members of a workspace with roles.  
  e.g. {"op":"list_workspace_members","args":{"workspace":"Golf"}}  

- `list_workspace_requests(workspace)`  
  Pending requests to join a workspace (admin+).  
  e.g. {"op":"list_workspace_requests","args":{"workspace":"Golf"}}  

- `list_invites()`  
  Workspace invites waiting for you.  
  e.g. {"op":"list_invites"}  

- `browse_workspace_spaces(workspace)`  
  Spaces in a workspace you can see or request (open/restricted), and which you are in.  
  e.g. {"op":"browse_workspace_spaces","args":{"workspace":"Golf"}}  

- `create_workspace(name, description?, icon?, require_approval?: bool, default_role?: member|guest)`*  
  Create a workspace (organization). You become owner.  
  e.g. {"op":"create_workspace","args":{"name":"<name>"}}  

- `update_workspace(workspace, name?, description?, icon?, banner?, require_approval?: bool, default_role?: member|guest, open_space_role?: admin|editor|viewer, features?: obj)`*  
  Change workspace name, description, logo, banner, join rules or feature toggles (admin+).  
  features: Feature toggles to change (see get_workspace)  
  e.g. {"op":"update_workspace","args":{"workspace":"Golf"}}  

- `delete_workspace(workspace, confirm: bool)`*  
  Delete a workspace and all its spaces (owner). Requires confirm: true.  
  e.g. {"op":"delete_workspace","args":{"workspace":"Golf","confirm":true}}  

- `join_workspace(invite_code, message?)`*  
  Join a workspace with an invite code.  
  e.g. {"op":"join_workspace","args":{"invite_code":"<invite_code>"}}  

- `leave_workspace(workspace)`*  
  Leave a workspace.  
  e.g. {"op":"leave_workspace","args":{"workspace":"Golf"}}  

- `set_workspace_role(workspace, user, role: admin|member|guest)`*  
  Change a member's workspace role (admin+).  
  e.g. {"op":"set_workspace_role","args":{"workspace":"Golf","user":"sam","role":"admin"}}  

- `remove_workspace_member(workspace, user)`*  
  Remove someone from a workspace (admin+).  
  e.g. {"op":"remove_workspace_member","args":{"workspace":"Golf","user":"sam"}}  

- `approve_workspace_request(workspace, user, role?: admin|member|guest)`*  
  Approve a workspace join request.  
  e.g. {"op":"approve_workspace_request","args":{"workspace":"Golf","user":"sam"}}  

- `deny_workspace_request(workspace, user)`*  
  Deny a workspace join request.  
  e.g. {"op":"deny_workspace_request","args":{"workspace":"Golf","user":"sam"}}  

- `invite_to_workspace(workspace, login, role?: admin|member|guest)`*  
  Invite a person (username or email) to a workspace.  
  e.g. {"op":"invite_to_workspace","args":{"workspace":"Blackgate","login":"sam@example.com"}}  

- `accept_invite(invite)`*  
  Accept a workspace invite.  
  e.g. {"op":"accept_invite","args":{"invite":"#a1b2c3"}}  

- `decline_invite(invite)`*  
  Decline a workspace invite.  
  e.g. {"op":"decline_invite","args":{"invite":"#a1b2c3"}}  

- `transfer_workspace(workspace, user, confirm: bool)`*  
  Transfer workspace ownership to another member. Requires confirm: true.  
  e.g. {"op":"transfer_workspace","args":{"workspace":"Golf","user":"sam","confirm":true}}  

- `request_space_access(space_id, message?)`*  
  Join an open space or request access to a restricted one.  
  e.g. {"op":"request_space_access","args":{"space_id":"#a1b2c3"}}  

- `switch_workspace(workspace)`*  
  Switch the app's active workspace (or "personal").  
  e.g. {"op":"switch_workspace","args":{"workspace":"Golf"}}  

## Settings & assets

- `get_settings()`  
  Your settings: pinned/recent pages, theme, Home layout, inbox database.  
  e.g. {"op":"get_settings"}  

- `get_profile()`  
  Your account profile.  
  e.g. {"op":"get_profile"}  

- `update_home(banner?, eyebrow?, title?, quick_actions?: [blank|database|calendar|board|todo|bugs|journal|import], widgets?: obj, workspace_order?: [str])`*  
  Customize Home: banner, eyebrow, title, quick actions, widgets; also your workspace switcher order.  
  quick_actions: Quick action buttons in order  
  widgets: Widget edits  
  workspace_order: Workspaces in switcher order (listed first)  
  e.g. {"op":"update_home"}  

- `update_theme(accent?, density?: compact|comfortable, reduce_motion?: bool, intro_enabled?: bool)`*  
  Change appearance settings.  
  e.g. {"op":"update_theme"}  

- `set_inbox_database(database_id)`*  
  Choose the database Quick Capture and create_task write to (null clears).  
  e.g. {"op":"set_inbox_database","args":{"database_id":"#a1b2c3"}}  

- `update_profile(name?, email?, avatar_asset_id?, avatar_url?)`*  
  Update your name, email or avatar.  
  e.g. {"op":"update_profile"}  

- `upload_asset(space_id?, url?, base64?, name?, mime?)`*  
  Upload a file (base64 or http(s) URL) into a space; returns asset_id for images, icons, banners and avatars.  
  e.g. {"op":"upload_asset"}  

- `set_icon(target_id, icon?, color?, asset_id?, remove?: bool)`*  
  Set or clear the icon of a page or space.  
  e.g. {"op":"set_icon","args":{"target_id":"#a1b2c3"}}  

- `set_banner(target_id, preset?: chrome|borealis|silk|synthwave|warp|ocean|…, gradient?, asset_id?, image_url?, offset_y?: num, remove?: bool)`*  
  Set or clear the banner of a page, space, or Home (target_id "home").  
  e.g. {"op":"set_banner","args":{"target_id":"#a1b2c3"}}  

## Desktop only

- `list_backups()`  
  Local backups on this device (desktop only).  
  e.g. {"op":"list_backups"}  

- `create_backup()`*  
  Create a manual backup now (desktop only).  
  e.g. {"op":"create_backup"}  

- `restore_backup(backup_id, confirm: bool)`*  
  Restore a backup, replacing local data (a pre-restore backup is made first). Requires confirm: true.  
  e.g. {"op":"restore_backup","args":{"backup_id":"#a1b2c3","confirm":true}}  

- `sync_now()`*  
  Sync with the cloud now (desktop only).  
  e.g. {"op":"sync_now"}  

- `google_calendar_sync_now()`*  
  Run Google Calendar sync now (desktop only).  
  e.g. {"op":"google_calendar_sync_now"}  

- `list_calendar_feeds()`  
  ICS/webcal calendar subscriptions (URLs redacted) with sync status.  
  e.g. {"op":"list_calendar_feeds"}  

- `subscribe_calendar_url(url, name?, mode?: events|tasks, database_id?, refresh_minutes?: num, once?: bool)`*  
  Subscribe to an ICS/iCal/webcal URL (e.g. a Canvas feed) and import it now. mode tasks = todo rows (Canvas suggested), events = calendar rows.  
  mode: Import as (default: auto)  
  e.g. {"op":"subscribe_calendar_url","args":{"url":"<url>"}}  

- `sync_calendar_feed(feed?)`*  
  Refresh a calendar subscription now (all when feed omitted).  
  e.g. {"op":"sync_calendar_feed"}  

- `remove_calendar_feed(feed, remove_items?: bool)`*  
  Unsubscribe from a calendar feed.  
  e.g. {"op":"remove_calendar_feed","args":{"feed":"<feed>"}}  

- `list_onedrive(path?, filter?)`  
  OneDrive/SharePoint folders (no path), or a folder listing.  
  e.g. {"op":"list_onedrive"}  

- `open_onedrive_file(path, space_id?, parent_id?)`*  
  Open a OneDrive file as a page: md/txt two-way synced, docx imported, others attached.  
  e.g. {"op":"open_onedrive_file","args":{"path":"<path>"}}  

Missing capabilities return `{"error":"unavailable"}`. Destructive ops refuse without `confirm: true`.
