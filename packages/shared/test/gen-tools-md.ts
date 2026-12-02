// Regenerates skills/monolith/reference/tools.md from MCP_TOOL_DEFS. Run: npx tsx packages/shared/test/gen-tools-md.ts
import { writeFileSync } from 'node:fs';
import { MCP_TOOL_DEFS } from '../src/mcp-tools.ts';
const groups: [string, string[]][] = [
  ['Start here', ['whoami', 'list_spaces', 'find_work', 'search_pages', 'list_pages']],
  ['AI presence & task workflow', ['presence_start', 'presence_update', 'presence_end', 'list_ai_activity', 'claim_task', 'finish_task', 'add_task_note', 'list_tasks', 'create_task', 'complete_task']],
  ['Pages', ['get_page', 'create_page', 'update_page', 'move_page', 'duplicate_page', 'delete_page', 'restore_page', 'list_trash', 'pin_page', 'unpin_page', 'list_recent', 'export_page_markdown']],
  ['Databases: schema & views', ['create_database', 'get_database_schema', 'add_property', 'update_property', 'delete_property', 'create_view', 'update_view', 'delete_view', 'set_active_view', 'add_row_template', 'delete_row_template']],
  ['Templates', ['list_templates', 'create_from_template', 'save_as_template']],
  ['Databases: rows', ['query_database', 'create_database_row', 'update_database_row', 'bulk_update_rows', 'delete_database_row']],
  ['Spaces & sharing', ['get_space', 'create_space', 'update_space', 'delete_space', 'join_space', 'leave_space', 'list_members', 'set_member_role', 'remove_member', 'list_join_requests', 'approve_join_request', 'deny_join_request', 'rotate_invite_code']],
  ['Workspaces (organizations)', ['list_workspaces', 'get_workspace', 'create_workspace', 'update_workspace', 'delete_workspace', 'join_workspace', 'leave_workspace', 'list_workspace_members', 'set_workspace_role', 'remove_workspace_member', 'list_workspace_requests', 'approve_workspace_request', 'deny_workspace_request', 'invite_to_workspace', 'list_invites', 'accept_invite', 'decline_invite', 'transfer_workspace', 'browse_workspace_spaces', 'request_space_access', 'switch_workspace']],
  ['Notifications', ['list_notifications', 'mark_notifications_read', 'notify_user']],
  ['Devices', ['list_devices', 'get_last_activity']],
  ['Assets, icons, banners', ['upload_asset', 'set_icon', 'set_banner']],
  ['Settings & profile', ['get_settings', 'update_home', 'update_theme', 'set_inbox_database', 'get_profile', 'update_profile']],
  ['Desktop app only', ['list_backups', 'create_backup', 'restore_backup', 'sync_now', 'google_calendar_sync_now']],
];
const byName = new Map(MCP_TOOL_DEFS.map((d) => [d.name, d]));
const seen = new Set<string>();
const out = ['# Monolith MCP tools', '', `${MCP_TOOL_DEFS.length} tools. Arguments in \`code\` (required ones marked *). Properties, options, views and people are addressed by **name**.`, ''];
for (const [title, names] of groups) {
  out.push(`## ${title}`, '');
  for (const n of names) {
    const d = byName.get(n as never);
    if (!d) throw new Error('missing def ' + n);
    seen.add(n);
    const props = Object.keys((d.inputSchema.properties ?? {}) as object);
    const req = new Set((d.inputSchema.required ?? []) as string[]);
    const args = props.map((p) => `\`${p}${req.has(p) ? '*' : ''}\``).join(' ');
    out.push(`- **${n}**${args ? ` (${args})` : ''}: ${d.description}`);
  }
  out.push('');
}
const left = MCP_TOOL_DEFS.filter((d) => !seen.has(d.name));
if (left.length) throw new Error('ungrouped: ' + left.map((d) => d.name).join(', '));
out.push('Missing capabilities return `{"error":"unavailable","reason":…}`. Destructive tools (`delete_space`, `delete_workspace`, `transfer_workspace`, `restore_backup`) refuse without `confirm: true`.', '');
writeFileSync(new URL('../../../skills/monolith/reference/tools.md', import.meta.url), out.join('\n'));
console.log('wrote tools.md with', MCP_TOOL_DEFS.length, 'tools');
