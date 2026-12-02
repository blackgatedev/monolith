// Fails when the always-loaded MCP/skill surface grows past its token budget (tokens ≈ chars / 3.7).
// Run: npx tsx packages/shared/test/token-budget.test.ts
import { readFileSync } from 'node:fs';
import { MCP_TOOL_DEFS, mcpInstructions } from '../src/mcp-tools.ts';

const tok = (s: string) => Math.ceil(s.length / 3.7);
const skillDir = new URL('../../../skills/monolith/', import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, skillDir), 'utf8').replace(/\r\n/g, '\n');

const skill = read('SKILL.md');
const fm = /^---\n([\s\S]*?)\n---\n/.exec(skill);
if (!fm) throw new Error('SKILL.md has no frontmatter');
const description = /^description:\s*(.+)$/m.exec(fm[1]!)?.[1]?.trim() ?? '';
const body = skill.slice(fm[0].length);
// What a client loads per prompt from tools/list: name + description + inputSchema of every tool.
const schemas = JSON.stringify(MCP_TOOL_DEFS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })));

const budgets: [string, string, number][] = [
  ['tool schemas (tools/list)', schemas, 400],
  ['initialize instructions', mcpInstructions(), 40],
  ['AGENTS.md.snippet', read('AGENTS.md.snippet').trim(), 60],
  ['skill description', description, 45],
  ['SKILL.md body', body, 700],
];
let failed = 0;
for (const [name, text, max] of budgets) {
  const t = tok(text);
  const ok = t <= max;
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${name.padEnd(26)} ${String(t).padStart(4)} / ${max} tokens (${text.length} chars)`);
}
if (MCP_TOOL_DEFS.length !== 2) { failed++; console.log(`✗ expected 2 tools, got ${MCP_TOOL_DEFS.length}`); }
if (failed) throw new Error(`${failed} token budget(s) exceeded`);
console.log('token budgets ok');
