// Pure GitHub logic: routing, URL parsing, search queries, diff parsing.
// Run: npx tsx desktop/src/integrations/github/logic.test.ts
import { apiUrlToPath, ghPath, parseGhPath, parseGitHubUrl, type GhRoute } from './route';
import { buildQuery, parseFilters, routeQuery, scoped, toggleQualifier, tokenize, visibleQuery } from './query';
import {
  buildTree, commentedLines, contextLines, gapAfter, gapBefore, languageOf, parsePatch, splitFullDiff, splitRows, suggestions, treeOrder, unifiedRows,
} from './diff';
import { duration, groupLines, parseLogLines, splitBySteps } from './logs';

let failures = 0;
let passed = 0;
const check = (c: unknown, msg: string) => {
  if (!c) { failures++; console.log(`✗ ${msg}`); } else { passed++; console.log(`✓ ${msg}`); }
};
/** JSON with sorted keys, undefined dropped. */
const canon = (o: unknown): string => JSON.stringify(o, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => a.localeCompare(b))) : v));
const eq = (a: unknown, b: unknown, msg: string) => { const ok = canon(a) === canon(b); check(ok, ok ? msg : `${msg}\n    got  ${canon(a)}\n    want ${canon(b)}`); };

// ── route: parse ──
eq(parseGhPath(''), { v: 'home', tab: 'overview' }, 'empty path is home');
eq(parseGhPath('pulls'), { v: 'home', tab: 'pulls' }, 'pulls is the home PR tab');
eq(parseGhPath('notifications'), { v: 'home', tab: 'inbox' }, 'notifications is the inbox');
eq(parseGhPath('search?q=fix%20crash'), { v: 'search', q: 'fix crash' }, 'search query decoded');
eq(parseGhPath('blackgatedev'), { v: 'owner', owner: 'blackgatedev' }, 'single segment is an owner');
eq(parseGhPath('orgs/blackgatedev'), { v: 'owner', owner: 'blackgatedev' }, 'orgs/x is an owner');
eq(parseGhPath('/blackgatedev/monolith.git'), { v: 'code', owner: 'blackgatedev', repo: 'monolith' }, '.git suffix and leading slash stripped');
eq(parseGhPath('blackgatedev/monolith/pull/12/files'), { v: 'pull', owner: 'blackgatedev', repo: 'monolith', number: 12, tab: 'files' }, 'PR files tab');
eq(parseGhPath('blackgatedev/monolith/pull/12'), { v: 'pull', owner: 'blackgatedev', repo: 'monolith', number: 12, tab: 'conversation' }, 'PR conversation');
eq(parseGhPath('blackgatedev/monolith/pull/abc'), { v: 'pulls', owner: 'blackgatedev', repo: 'monolith' }, 'bad PR number falls back to list');
eq(parseGhPath('blackgatedev/monolith/issues/new'), { v: 'newIssue', owner: 'blackgatedev', repo: 'monolith' }, 'new issue');
eq(parseGhPath('blackgatedev/monolith/issues?q=is%3Aopen'), { v: 'issues', owner: 'blackgatedev', repo: 'monolith', q: 'is:open' }, 'issue list with query');
eq(parseGhPath('blackgatedev/monolith/tree/feat%2Fx/src/app'), { v: 'code', owner: 'blackgatedev', repo: 'monolith', ref: 'feat/x', path: 'src/app', blob: false }, 'encoded ref with slash stays one ref');
eq(parseGhPath('blackgatedev/monolith/blob/main/src/a.ts'), { v: 'code', owner: 'blackgatedev', repo: 'monolith', ref: 'main', path: 'src/a.ts', blob: true }, 'blob path');
eq(parseGhPath('blackgatedev/monolith/compare/main...feat/x'), { v: 'compare', owner: 'blackgatedev', repo: 'monolith', base: 'main', head: 'feat/x' }, 'compare spec with literal slash');
eq(parseGhPath('blackgatedev/monolith/compare/feat'), { v: 'compare', owner: 'blackgatedev', repo: 'monolith', head: 'feat' }, 'compare with head only');
eq(parseGhPath('blackgatedev/monolith/actions/runs/123/job/456'), { v: 'run', owner: 'blackgatedev', repo: 'monolith', runId: 123, jobId: 456 }, 'run with job');
eq(parseGhPath('blackgatedev/monolith/actions/workflows/ci.yml'), { v: 'actions', owner: 'blackgatedev', repo: 'monolith', workflow: 'ci.yml' }, 'workflow filter');
eq(parseGhPath('blackgatedev/monolith/wiki'), { v: 'code', owner: 'blackgatedev', repo: 'monolith' }, 'unknown section falls back to code');

// ── route: round trips ──
const o = 'blackgatedev', r = 'monolith';
const routes: GhRoute[] = [
  { v: 'home', tab: 'overview' }, { v: 'home', tab: 'pulls', q: 'is:open author:john' }, { v: 'home', tab: 'issues' }, { v: 'home', tab: 'inbox' }, { v: 'home', tab: 'repos' },
  { v: 'owner', owner: o }, { v: 'search', q: 'diff viewer' },
  { v: 'code', owner: o, repo: r }, { v: 'code', owner: o, repo: r, ref: 'main', blob: false }, { v: 'code', owner: o, repo: r, ref: 'feat/virtual-diff', path: 'desktop/src', blob: false },
  { v: 'code', owner: o, repo: r, ref: 'main', path: 'src/a b.ts', blob: true },
  { v: 'pulls', owner: o, repo: r }, { v: 'pulls', owner: o, repo: r, q: 'label:"good first"' },
  { v: 'pull', owner: o, repo: r, number: 42, tab: 'conversation' }, { v: 'pull', owner: o, repo: r, number: 42, tab: 'commits' },
  { v: 'pull', owner: o, repo: r, number: 42, tab: 'checks' }, { v: 'pull', owner: o, repo: r, number: 42, tab: 'files' },
  { v: 'issues', owner: o, repo: r }, { v: 'issue', owner: o, repo: r, number: 41 }, { v: 'newIssue', owner: o, repo: r },
  { v: 'commits', owner: o, repo: r }, { v: 'commits', owner: o, repo: r, ref: 'release/0.2' }, { v: 'commit', owner: o, repo: r, sha: 'abc123' },
  { v: 'compare', owner: o, repo: r }, { v: 'compare', owner: o, repo: r, base: 'main', head: 'feat/x' }, { v: 'compare', owner: o, repo: r, head: 'feat' },
  { v: 'actions', owner: o, repo: r }, { v: 'actions', owner: o, repo: r, workflow: 'ci.yml' },
  { v: 'run', owner: o, repo: r, runId: 9001 }, { v: 'run', owner: o, repo: r, runId: 9001, jobId: 77 },
  { v: 'releases', owner: o, repo: r }, { v: 'branches', owner: o, repo: r }, { v: 'tags', owner: o, repo: r },
];
for (const rt of routes) eq(parseGhPath(ghPath(rt)), rt, `round trip ${ghPath(rt) || '(home)'}`);
check(ghPath({ v: 'code', owner: o, repo: r, ref: 'feat/x', path: 'a/b' }) === 'blackgatedev/monolith/tree/feat%2Fx/a/b', 'ref slashes are encoded, path slashes kept');

// ── parseGitHubUrl ──
check(parseGitHubUrl('https://github.com/blackgatedev/monolith/pull/12') === 'blackgatedev/monolith/pull/12', 'full PR URL');
check(parseGitHubUrl('github.com/blackgatedev/monolith') === 'blackgatedev/monolith', 'scheme-less URL');
check(parseGitHubUrl('http://www.github.com/blackgatedev/monolith/issues?q=is%3Aopen') === 'blackgatedev/monolith/issues?q=is%3Aopen', 'http + www + query');
check(parseGitHubUrl('https://github.com/blackgatedev/monolith/') === 'blackgatedev/monolith', 'trailing slash trimmed');
check(parseGitHubUrl('blackgatedev/monolith#12') === 'blackgatedev/monolith/issues/12', 'owner/repo#N shorthand');
check(parseGitHubUrl('https://github.com/orgs/blackgatedev') === 'orgs/blackgatedev', 'orgs path allowed');
check(parseGitHubUrl('https://gitlab.com/x/y') === null, 'other host → null');
check(parseGitHubUrl('https://github.com.example.com/x/y') === null, 'lookalike host → null');
check(parseGitHubUrl('https://github.com/settings/tokens') === null, 'reserved owner → null');
check(parseGitHubUrl('ftp://github.com/x/y') === null, 'non-http scheme → null');
check(parseGitHubUrl('not a url at all') === null, 'garbage → null');

// ── apiUrlToPath ──
check(apiUrlToPath('https://api.github.com/repos/blackgatedev/monolith/pulls/42') === 'blackgatedev/monolith/pull/42', 'api pulls → pull');
check(apiUrlToPath('https://api.github.com/repos/blackgatedev/monolith/issues/41') === 'blackgatedev/monolith/issues/41', 'api issues');
check(apiUrlToPath('https://api.github.com/repos/blackgatedev/monolith/commits/abc') === 'blackgatedev/monolith/commit/abc', 'api commits');
check(apiUrlToPath('https://api.github.com/repos/blackgatedev/monolith/releases/7') === 'blackgatedev/monolith/releases', 'api release');
check(apiUrlToPath('https://api.github.com/repos/blackgatedev/monolith') === 'blackgatedev/monolith', 'api repo root');
check(apiUrlToPath(null) === null && apiUrlToPath('https://example.com/x') === null, 'null / foreign → null');

// ── query ──
eq(tokenize('is:open label:"good first issue" "exact phrase" foo'), ['is:open', 'label:"good first issue"', '"exact phrase"', 'foo'], 'tokenize keeps quoted values');
eq(parseFilters('is:pr is:open author:john label:bug label:"good first" review:approved fix crash sort:created-desc'),
  { kind: 'pr', state: 'open', author: 'john', labels: ['bug', 'good first'], review: 'approved', text: 'fix crash', sort: 'created' }, 'parseFilters reads qualifiers');
eq(parseFilters('review-requested:@me'), { kind: 'pr', state: 'all', labels: [], review: 'requested-me' }, 'review-requested:@me');
check(parseFilters('reviewed-by:@me').review === 'reviewed-by-me', 'reviewed-by:@me');
check(parseFilters('is:issue', 'pr').kind === 'issue', 'is:issue switches kind');
check(parseFilters('is:merged').state === 'merged', 'is:merged state');
check(buildQuery({ kind: 'pr', state: 'merged', labels: ['good first'] }, { repo: 'o/r' }) === 'is:pr repo:o/r is:merged label:"good first" archived:false sort:updated-desc', 'buildQuery PR merged with quoted label');
check(buildQuery({ kind: 'issue', state: 'merged' }) === 'is:issue archived:false sort:updated-desc', 'merged ignored for issues');
check(buildQuery({ kind: 'issue', state: 'closed', text: 'archived:true' }) === 'is:issue is:closed archived:true sort:updated-desc', 'explicit archived kept');
check(buildQuery({ kind: 'pr', state: 'open', review: 'requested-me' }, { scope: 'org:blackgatedev' }) === 'is:pr org:blackgatedev is:open review-requested:@me archived:false sort:updated-desc', 'scope + review');
for (const q of [buildQuery({ kind: 'pr', state: 'open', author: 'john', text: 'fix' }, {}), buildQuery({ kind: 'issue', state: 'closed', labels: ['a b'], sort: 'comments' })]) {
  check(buildQuery(parseFilters(q)) === q, `buildQuery∘parseFilters idempotent: ${q}`);
}
check(visibleQuery({ kind: 'pr', state: 'open', author: 'john' }) === 'is:open author:john', 'visibleQuery hides implied parts');
check(visibleQuery({ kind: 'issue', state: 'closed', sort: 'comments' }) === 'is:closed sort:comments-desc', 'visibleQuery keeps a non-default sort');
check(routeQuery({ kind: 'pr', state: 'open' }) === 'is:open', 'routeQuery open');
check(routeQuery({ kind: 'pr', state: 'all' }) === 'sort:updated-desc', 'routeQuery all is never empty');
check(routeQuery({ kind: 'pr', state: 'merged' }) === 'is:merged', 'routeQuery merged');
check(toggleQualifier('is:open', 'label', 'bug') === 'is:open label:bug', 'toggle adds');
check(toggleQualifier('is:open label:bug', 'label', 'bug') === 'is:open', 'toggle removes');
check(toggleQualifier('', 'label', 'good first') === 'label:"good first"', 'toggle quotes spaces');
check(toggleQualifier('label:"good first"', 'label', 'good first') === '', 'toggle removes quoted');
check(scoped('q', 'blackgatedev', true) === 'q org:blackgatedev' && scoped('q', 'john', false) === 'q user:john' && scoped('q', null, true) === 'q', 'scoped');

// ── diff: parsePatch ──
const p1 = parsePatch('@@ -1,3 +1,4 @@ section\n a\n-b\n+B\n+c\n d\n\\ No newline at end of file\n');
check(p1.length === 1 && p1[0]!.oldStart === 1 && p1[0]!.newLines === 4 && p1[0]!.section === 'section', 'hunk header parsed');
eq(p1[0]!.lines, [
  { type: 'ctx', text: 'a', old: 1, new: 1 }, { type: 'del', text: 'b', old: 2 }, { type: 'add', text: 'B', new: 2 }, { type: 'add', text: 'c', new: 3 },
  { type: 'ctx', text: 'd', old: 3, new: 4, noEol: true },
], 'line numbers and noEol');
const p2 = parsePatch('@@ -1 +1 @@\n-x\n+y');
check(p2[0]!.oldLines === 1 && p2[0]!.newLines === 1 && p2[0]!.lines.length === 2, 'hunk without counts');
check(parsePatch(null).length === 0 && parsePatch('').length === 0, 'empty patch');
check(parsePatch('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b').length === 1, 'file headers skipped');
check(parsePatch('@@ -1,2 +1,2 @@\r\n a\r\n-b\r\n+c\r\n')[0]!.lines[0]!.text === 'a', 'CRLF stripped');

// ── diff: splitRows ──
const sr = splitRows(unifiedRows(p1));
check(sr.length === 5 && sr[0]!.kind === 'hunk', 'split rows: hunk + 4 pairs');
const pairs = sr.slice(1) as Extract<(typeof sr)[number], { kind: 'pair' }>[];
check(pairs[0]!.left?.text === 'a' && pairs[0]!.right?.text === 'a', 'ctx on both sides');
check(pairs[1]!.left?.text === 'b' && pairs[1]!.right?.text === 'B', 'del paired with add');
check(!pairs[2]!.left && pairs[2]!.right?.text === 'c', 'extra add alone');
const sr2 = splitRows(unifiedRows(parsePatch('@@ -1,3 +1,1 @@\n-a\n-b\n+A\n-c')));
check(sr2.filter((x) => x.kind === 'pair').length === 3, 'del after add starts new run');

// ── diff: gaps + expansion ──
const fileLines = Array.from({ length: 20 }, (_, i) => `L${i + 1}`);
const hs = parsePatch('@@ -5,3 +5,3 @@\n L5\n-old6\n+L6\n L7\n@@ -12,2 +12,3 @@\n L12\n+L13\n L14');
eq(gapBefore(hs, 0), { fromNew: 1, toNew: 4, delta: 0 }, 'gap before first hunk');
eq(gapBefore(hs, 1), { fromNew: 8, toNew: 11, delta: 0 }, 'gap between hunks');
check(gapBefore(hs, 5) === null, 'no gap for missing hunk');
const ga = gapAfter(hs)!;
check(ga.fromNew === 15 && ga.toNew === Infinity && ga.delta === -1, 'gap after last hunk');
eq(contextLines(fileLines, ga, 15, 16).map((l) => [l.new, l.old, l.text]), [[15, 14, 'L15'], [16, 15, 'L16']], 'context old-number delta');
check(contextLines(fileLines, ga, 19, 99).length === 2, 'context clamped to file length');
const u0 = unifiedRows(hs, fileLines, {});
check(u0.length === 10 && u0[u0.length - 1]!.key === 'hend', 'rows without expansion: headers + lines + tail');
const uAll = unifiedRows(hs, fileLines, { 0: 'all' });
check(uAll.slice(0, 4).every((x, i) => x.kind === 'line' && x.line.new === i + 1 && x.line.old === i + 1 && x.line.expanded), 'expand all above first hunk');
const uPart = unifiedRows(hs, fileLines, { 1: { top: 2, bottom: 1 } });
const i8 = uPart.findIndex((x) => x.kind === 'line' && x.line.new === 8 && x.line.expanded);
const h1 = uPart.find((x) => x.kind === 'hunk' && x.hunk === 1);
check(i8 > 0 && uPart[i8 + 1]?.kind === 'line' && h1?.kind === 'hunk' && canon(h1.gap) === canon({ fromNew: 10, toNew: 10, delta: 0 }), 'partial expansion keeps a 1-line gap');
check(uPart.some((x) => x.kind === 'line' && x.line.new === 11 && x.line.expanded), 'bottom expansion revealed');
const uFull = unifiedRows(hs, fileLines, { 1: { top: 3, bottom: 1 } });
check(!uFull.some((x) => x.key === 'h1'), 'fully revealed gap drops its header');
const uTail = unifiedRows(hs, fileLines, { 2: 'all' });
check(!uTail.some((x) => x.key === 'hend') && uTail.filter((x) => x.kind === 'line' && x.line.expanded).length === 6, 'trailing gap expanded to EOF');

// ── diff: tree ──
const tree = buildTree(['src/app/a.ts', 'src/app/b.ts', 'src/ui/x.tsx', 'README.md', 'lib/deep/only/file.ts']);
check(tree.map((n) => n.name).join(',') === 'lib/deep/only,src,README.md', 'folders first, single-child chains collapsed');
check(tree[0]!.path === 'lib/deep/only' && tree[0]!.children[0]!.file === 'lib/deep/only/file.ts', 'collapsed node path');
eq(treeOrder(tree), ['lib/deep/only/file.ts', 'src/app/a.ts', 'src/app/b.ts', 'src/ui/x.tsx', 'README.md'], 'treeOrder depth-first');

// ── diff: splitFullDiff ──
const full = splitFullDiff([
  'diff --git a/src/a.ts b/src/a.ts', 'index 1..2 100644', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,2 +1,2 @@', '-x', '+y', ' z',
  'diff --git a/old.ts b/new.ts', 'similarity index 90%', 'rename from old.ts', 'rename to new.ts', '@@ -1 +1 @@', '-a', '+b',
  'diff --git a/img.png b/img.png', 'new file mode 100644', 'Binary files /dev/null and b/img.png differ', '',
].join('\n'));
check(full.length === 3, 'three files');
check(full[0]!.path === 'src/a.ts' && full[0]!.status === 'modified' && full[0]!.additions === 1 && full[0]!.deletions === 1, 'modified file counts');
check(full[1]!.status === 'renamed' && full[1]!.path === 'new.ts' && full[1]!.previousPath === 'old.ts', 'rename');
check(full[2]!.status === 'added' && full[2]!.binary && full[2]!.patch === '', 'binary added');

// ── suggestions / commentedLines / languageOf ──
eq(suggestions('Try:\n```suggestion\nconst a = 1;\n```\nand\n```suggestion\n```'), ['const a = 1;', ''], 'suggestion blocks');
eq(suggestions('```suggestion\r\nx\r\ny\r\n```'), ['x\r\ny'], 'CRLF suggestion');
eq(commentedLines('@@ -1,3 +1,3 @@\n a\n-b\n+B\n c', 2, 'RIGHT'), ['B', 'c'], 'commented lines right');
eq(commentedLines('@@ -1,3 +1,3 @@\n a\n-b\n+B\n c', 1, 'LEFT'), ['c'], 'commented lines left');
check(languageOf('src/a.tsx') === 'typescript' && languageOf('Dockerfile') === 'dockerfile' && languageOf('Makefile') === 'makefile' && languageOf('a.rs') === 'rust', 'languageOf known');
check(languageOf('x.unknown') === null && languageOf('LICENSE') === null, 'languageOf unknown');
check(languageOf('game/src/Sprint.server.luau') === 'luau' && languageOf('x.jsx') === 'javascript' && languageOf('tools/publish.ps1') === 'powershell' && languageOf('Dockerfile.dev') === 'dockerfile' && languageOf('.gitignore') === 'ini' && languageOf('a.jsonc') === 'json', 'languageOf extended');

// ── logs.ts ──
{
  const log = ['﻿2026-12-01T10:00:01.0000000Z ##[group]Run actions/checkout@v4', '2026-12-01T10:00:01.5000000Z with: x', '2026-12-01T10:00:02.0000000Z ##[endgroup]',
    '2026-12-01T10:00:03.0000000Z Syncing', '2026-12-01T10:00:10.0000000Z \u001b[31mfailed\u001b[0m', ''].join('\n');
  const lines = parseLogLines(log);
  check(lines.length === 5, 'log: lines parsed, BOM and trailing blank dropped');
  check(lines[0]!.kind === 'group' && lines[0]!.text === 'Run actions/checkout@v4', 'log: group marker');
  check(lines[4]!.text === 'failed', 'log: ANSI stripped');
  check(parseLogLines('2026-12-01T10:00:10Z ##[error]boom')[0]!.kind === 'error', 'log: error marker');
  const steps = splitBySteps(lines, [
    { name: 'Checkout', number: 1, started_at: '2026-12-01T10:00:01Z', completed_at: '2026-12-01T10:00:02Z' },
    { name: 'Test', number: 2, started_at: '2026-12-01T10:00:03Z', completed_at: '2026-12-01T10:00:10Z' },
  ]);
  check(steps[0]!.lines.length === 3 && steps[1]!.lines.length === 2, 'log: lines split by step time');
  const g = groupLines(steps[0]!.lines);
  check(g.length === 1 && g[0]!.title === 'Run actions/checkout@v4' && g[0]!.lines.length === 1, 'log: groups collapse');
  check(splitBySteps(lines, [])[0]!.lines.length === 5, 'log: no steps gives one section');
  check(duration('2026-12-01T10:00:00Z', '2026-12-01T10:01:05Z') === '1m 5s' && duration('2026-12-01T10:00:00Z', '2026-12-01T10:00:09Z') === '9s' && duration(null, null) === '', 'log: duration');
}

console.log(`\n${passed} passed, ${failures} failed`);
if (failures) process.exit(1);
