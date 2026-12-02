# Monolith MCP tools

99 tools. Arguments in `code` (required ones marked *). Properties, options, views and people are addressed by **name**.

## Start here

- **whoami**: Who you act for, their workspaces, the detected AI client, and endpoint capabilities. Call once at the start.
- **list_spaces** (`workspace`): List the spaces you can access (with workspace and visibility), plus which optional capabilities this endpoint supports. Start here.
- **find_work** (`query` `space` `workspace` `database` `kind` `mine_only` `status` `limit`): Smart entry point for "what's the todo", "do bugs on golf": fuzzy-matches spaces/workspaces/databases, returns open tasks grouped by status with priority, due, assignee and whether an AI is on each, sorted by priority then due.
- **search_pages** (`query*` `space_id` `limit`): Full-text search over titles and content. Empty query returns recently edited pages.
- **list_pages** (`space_id` `parent_id` `depth`): The page tree of a space (or below a parent), with ids, kinds and nesting. Database rows are summarized as counts.

## AI presence & task workflow

- **presence_start** (`task*` `status*` `page_id` `agent` `model*` `project` `branch`): Announce that you (an AI agent) are starting work, so the user and teammates see it live. REQUIRED before multi-step work. Returns session_id.
- **presence_update** (`session_id*` `status*` `phase` `progress` `page_id`): Update your live status (also the heartbeat). Call at each meaningful step and at least every ~60 s while working; sessions expire after 120 s of silence.
- **presence_end** (`session_id*` `outcome*` `summary*`): End your session. ALWAYS call it, including on failure or when abandoning.
- **list_ai_activity** (`workspace` `space` `page` `user` `history` `limit`): AI agents working now (yours and teammates') plus each person+agent's last activity ("Maya's Codex: last active 2h ago on …"). history: true adds past sessions (filter by page or user).
- **claim_task** (`task*` `space` `database` `session_id` `force`): Start working on a task: assigns it to the user you work for, sets status to In progress, adds a note, and links your presence session. Refuses if another AI is on it (unless force).
- **finish_task** (`task*` `outcome*` `summary*` `session_id` `space` `database`): Finish a task: picks the status matching the outcome (Done/Fixed ONLY when outcome is done; implemented_untested → "Implemented – untested"/In review; bugged → "Implemented – bugged"/"Reopened"; blocked → Blocked), appends a summary note, ends the presence session.
- **add_task_note** (`task*` `markdown*` `session_id` `space` `database`): Append a timestamped note to a task's body.
- **list_tasks** (`filter` `days` `space_id` `limit`): Tasks across all databases with due/done/status properties.
- **create_task** (`title*` `database_id` `due` `priority` `status` `assignee` `markdown` `properties`): Create a task in the Inbox database (Settings) or a given database.
- **complete_task** (`task_id*` `done`): Mark a task done (or undone).

## Pages

- **get_page** (`page_id*`): Read a page as Markdown with metadata, row properties (by name) and children. For a database: schema summary and row count.
- **create_page** (`title*` `markdown` `space_id` `parent_id` `database_id` `icon` `properties`): Create a page from Markdown. parent_id nests it; database_id (or a database parent) creates a row with properties by name.
- **update_page** (`page_id*` `title` `icon` `banner` `full_width` `font` `markdown` `mode` `heading`): Edit a page: title, icon, banner, width, font, and body Markdown with a mode (replace, append, prepend, insert_after_heading, replace_section).
- **move_page** (`page_id*` `parent_id` `space_id` `before_id` `after_id` `index`): Move a page: new parent and/or space, positioned before/after a sibling or at an index. Cross-space moves also move descendants (they get new ids).
- **duplicate_page** (`page_id*` `title`): Deep-copy a page with all sub-pages and database rows.
- **delete_page** (`page_id*`): Move a page (or row) to the trash. Restorable with restore_page.
- **restore_page** (`page_id*`): Restore a page from the trash.
- **list_trash** (`space_id` `limit`): Pages in the trash, newest first.
- **pin_page** (`page_id*`): Pin a page to Home.
- **unpin_page** (`page_id*`): Unpin a page.
- **list_recent** (`limit`): Recently visited pages and pinned pages.
- **export_page_markdown** (`page_id*` `recursive` `max_pages`): Export a page as one Markdown document, optionally including sub-pages and database rows.

## Databases: schema & views

- **create_database** (`title` `template` `space_id` `parent_id` `properties` `include_starter_rows` `icon`): Create a database from a template (todo, bugs, board, calendar, journal, blank) or a custom property list.
- **get_database_schema** (`database_id*`): Properties (types, roles, options with colors/groups), views (filters/sorts by name), row templates and row count.
- **add_property** (`database_id*` `name*` `type*` `role` `options` `number_format` `date_format` `include_time` `relation_database_id`): Add a property (column) to a database.
- **update_property** (`database_id*` `property*` `name` `type` `role` `icon` `number_format` `date_format` `include_time` `options`): Rename a property, change its type (values are converted), role, formats, or edit its options.
- **delete_property** (`database_id*` `property*`): Delete a property and remove it from views.
- **create_view** (`database_id*` `name*` `type*` `filters` `filter_mode` `sorts` `group_by` `date_property` `columns` `card_properties` `cover` `set_active`): Add a view (table, board, calendar, list, gallery, timeline) with filters/sorts/grouping by property name.
- **update_view** (`database_id*` `view*` `name` `type` `filters` `filter_mode` `sorts` `group_by` `date_property` `columns` `card_properties` `cover`): Change a view: rename, layout, filters, sorts, grouping, columns, card properties.
- **delete_view** (`database_id*` `view*`): Delete a view (a database keeps at least one).
- **set_active_view** (`database_id*` `view*`): Choose which view opens by default.
- **add_row_template** (`database_id*` `name*` `icon` `properties` `markdown`): Add a template for new rows ("New ▾" menu).
- **delete_row_template** (`database_id*` `template*`): Delete a row template.

## Templates

- **list_templates** (`category` `query`): Templates for new pages and databases: 45+ built-ins (todo, bug tracker, sprint board, internship tracker, course tracker, engineering plan with BOM, meeting notes, wiki…) plus the user's saved templates ("your") and workspace templates. Filter by category or words.
- **create_from_template** (`template*` `space_id` `parent_id` `title` `with_samples`): Create a page or database from a template (built-in id, saved template id, or a name like "Internship tracker"). Built-ins come with realistic example rows/content unless with_samples is false.
- **save_as_template** (`page_id*` `name` `description` `category` `scope`): Save a copy of a page or database (with sub-pages and rows) as a reusable template. It appears in the New gallery and list_templates, and is hidden from the sidebar and search.

## Databases: rows

- **query_database** (`database_id*` `view` `filters` `match` `sorts` `limit` `include_content`): Query rows. Filters/sorts by property name; optionally start from a saved view. Values are human-readable.
- **create_database_row** (`database_id*` `title*` `properties` `markdown` `template`): Add a row. Properties by name; options matched by name (created when missing); people by username/name.
- **update_database_row** (`row_id*` `title` `properties` `markdown` `mode`): Update a row: title, properties by name, body.
- **bulk_update_rows** (`database_id*` `filters` `match` `properties*` `limit`): Set properties on every row matching the filters (e.g. move all "Todo" items to "Doing").
- **delete_database_row** (`row_id*`): Move a row to the trash.

## Spaces & sharing

- **get_space** (`space_id*`): Details of a space: description, storage, invite code, page/database counts and (cloud) members.
- **create_space** (`name*` `storage` `description` `icon`): Create a space. storage "local" stays on this device; "cloud" syncs and can be shared (requires a cloud account).
- **update_space** (`space_id*` `name` `description` `icon` `banner` `require_approval`): Rename a space or change its description, icon, banner or whether joining needs approval.
- **delete_space** (`space_id*` `confirm*`): Delete a space and everything in it. Requires confirm: true.
- **join_space** (`invite_code*` `message`): Join a cloud space with an invite code (may need admin approval).
- **leave_space** (`space_id*`): Leave a shared space.
- **list_members** (`space_id*`): List members of a cloud space with their roles.
- **set_member_role** (`space_id*` `user*` `role*`): Change a member's role (admin+; only the owner can grant admin).
- **remove_member** (`space_id*` `user*`): Remove a member from a space.
- **list_join_requests** (`space_id*`): Pending join requests for a space (admin+).
- **approve_join_request** (`space_id*` `user*` `role`): Approve a join request.
- **deny_join_request** (`space_id*` `user*`): Deny a join request.
- **rotate_invite_code** (`space_id*`): Generate a new invite code (the old one stops working).

## Workspaces (organizations)

- **list_workspaces**: Workspaces (organizations like "Blackgate") you belong to, your role in each, and which one is active.
- **get_workspace** (`workspace*`): Workspace details: settings, member count, spaces you can see.
- **create_workspace** (`name*` `description` `icon` `require_approval` `default_role`): Create a workspace (organization). You become owner.
- **update_workspace** (`workspace*` `name` `description` `icon` `banner` `require_approval` `default_role` `open_space_role`): Change workspace name, description, logo, banner or join rules (admin+).
- **delete_workspace** (`workspace*` `confirm*`): Delete a workspace and all its spaces (owner). Requires confirm: true.
- **join_workspace** (`invite_code*` `message`): Join a workspace with an invite code.
- **leave_workspace** (`workspace*`): Leave a workspace.
- **list_workspace_members** (`workspace*`): Members of a workspace with roles.
- **set_workspace_role** (`workspace*` `user*` `role*`): Change a member's workspace role (admin+).
- **remove_workspace_member** (`workspace*` `user*`): Remove someone from a workspace (admin+).
- **list_workspace_requests** (`workspace*`): Pending requests to join a workspace (admin+).
- **approve_workspace_request** (`workspace*` `user*` `role`): Approve a workspace join request.
- **deny_workspace_request** (`workspace*` `user*`): Deny a workspace join request.
- **invite_to_workspace** (`workspace*` `login*` `role`): Invite a person (username or email) to a workspace.
- **list_invites**: Workspace invites waiting for you.
- **accept_invite** (`invite*`): Accept a workspace invite.
- **decline_invite** (`invite*`): Decline a workspace invite.
- **transfer_workspace** (`workspace*` `user*` `confirm*`): Transfer workspace ownership to another member. Requires confirm: true.
- **browse_workspace_spaces** (`workspace*`): Spaces in a workspace you can see or request (open/restricted), and which you are in.
- **request_space_access** (`space_id*` `message`): Join an open space or request access to a restricted one.
- **switch_workspace** (`workspace*`): Switch the app's active workspace (or "personal").

## Notifications

- **list_notifications** (`unread_only` `limit`): Your notifications (newest first).
- **mark_notifications_read** (`ids` `all`): Mark notifications read.
- **notify_user** (`user*` `title*` `body*` `page`): Notify a teammate (or the user) that you need input or are blocked. Use sparingly.

## Devices

- **list_devices**: The user's signed-in devices (laptop, desktop, web): name, platform, online, last seen.
- **get_last_activity** (`device`): What the user was working on, per device: the latest open page with title and how long ago. Answers "what was I working on (on my laptop)?".

## Assets, icons, banners

- **upload_asset** (`space_id` `url` `base64` `name` `mime`): Upload a file (base64 or http(s) URL) into a space; returns asset_id for images, icons, banners and avatars.
- **set_icon** (`target_id*` `icon` `color` `asset_id` `remove`): Set or clear the icon of a page or space.
- **set_banner** (`target_id*` `preset` `gradient` `asset_id` `image_url` `offset_y` `remove`): Set or clear the banner of a page, space, or Home (target_id "home").

## Settings & profile

- **get_settings**: Your settings: pinned/recent pages, theme, Home layout, inbox database.
- **update_home** (`banner` `eyebrow` `title` `quick_actions` `widgets`): Customize Home: banner, eyebrow, title, quick actions, widgets.
- **update_theme** (`accent` `density` `reduce_motion` `intro_enabled`): Change appearance settings.
- **set_inbox_database** (`database_id*`): Choose the database Quick Capture and create_task write to (null clears).
- **get_profile**: Your account profile.
- **update_profile** (`name` `email` `avatar_asset_id` `avatar_url`): Update your name, email or avatar.

## Desktop app only

- **list_backups**: Local backups on this device (desktop only).
- **create_backup**: Create a manual backup now (desktop only).
- **restore_backup** (`backup_id*` `confirm*`): Restore a backup, replacing local data (a pre-restore backup is made first). Requires confirm: true.
- **sync_now**: Sync with the cloud now (desktop only).
- **google_calendar_sync_now**: Run Google Calendar sync now (desktop only).

Missing capabilities return `{"error":"unavailable","reason":…}`. Destructive tools (`delete_space`, `delete_workspace`, `transfer_workspace`, `restore_backup`) refuse without `confirm: true`.
