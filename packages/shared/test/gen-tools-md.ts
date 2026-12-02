// Regenerates skills/monolith/reference/ops.md from the op schemas (same text `help` returns).
// Run: npx tsx packages/shared/test/gen-tools-md.ts
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { MCP_OP_DEFS, MCP_OP_GROUPS, opHelp } from '../src/mcp-tools.ts';
import type { McpOpName } from '../src/protocol.ts';

const out = [
  '# Monolith ops',
  '',
  `${MCP_OP_DEFS.length} ops behind two tools: \`monolith_read\` and \`monolith_write\` (marked *), each called as \`{op, args}\`. The same text comes from \`monolith_read {op:"help", args:{op}}\`.`,
  'Names are fuzzy (spaces, databases, pages, properties, statuses, people), dates are natural, and ids are short (`#a1b2c3`). Any op also takes `limit` (default 10), `fields` and `full`.',
  '',
];
const seen = new Set<string>();
for (const [title, ops] of MCP_OP_GROUPS) {
  out.push(`## ${title}`, '');
  for (const op of ops) {
    seen.add(op);
    const [sig, ...rest] = opHelp(op as McpOpName).split('\n');
    const write = sig!.includes('monolith_write') ? '*' : '';
    out.push(`- \`${sig!.replace(/ · monolith_(read|write)/, '')}\`${write}  `, ...rest.map((l) => `  ${l.trim()}  `), '');
  }
}
const left = MCP_OP_DEFS.filter((d) => !seen.has(d.name));
if (left.length) throw new Error('ungrouped: ' + left.map((d) => d.name).join(', '));
out.push('Missing capabilities return `{"error":"unavailable"}`. Destructive ops refuse without `confirm: true`.', '');
const dir = new URL('../../../skills/monolith/reference/', import.meta.url);
writeFileSync(new URL('ops.md', dir), out.join('\n'));
const legacy = new URL('tools.md', dir);
if (existsSync(legacy)) rmSync(legacy); // replaced by ops.md (skill 2.0)
console.log('wrote ops.md with', MCP_OP_DEFS.length, 'ops');
