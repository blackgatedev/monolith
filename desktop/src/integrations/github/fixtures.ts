// Sample data for the browser preview (transport mode 'fixtures'): answers the same REST paths and GraphQL
// operations the real client sends, with a little mutable state so mutations stick across refetches.
// Everything here is fictional (generic first names, the public example org `blackgatedev`). No network.
import type { GhRawRequest, GhRawResponse } from './transport';
import { parsePatch } from './diff';
import { POLY_BODY_HTML, POLY_FILES } from './fixtures-polyglot';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

const ORG = 'blackgatedev';
const MAIN = `${ORG}/monolith`;
const NOW = Date.now();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const nowIso = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── People ──────────────────────────────────────────────────────────────────
const NAMES: Record<string, string> = { john: 'John', 'ada-dev': 'Ada', mika: 'Mika', noor: 'Noor', 'dependabot[bot]': 'dependabot', 'github-actions[bot]': 'github-actions' };
function avatar(login: string): string {
  const base = login.replace(/\[bot\]$/, '');
  const ini = (NAMES[login] ?? base).slice(0, 2).toUpperCase();
  let h = 0;
  for (const c of login) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const g = 0x26 + (h % 0x1a);
  const fill = `#${g.toString(16).repeat(3)}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="${fill}"/><text x="32" y="33" font-family="system-ui,sans-serif" font-size="24" font-weight="600" fill="#cfcfcf" text-anchor="middle" dominant-baseline="middle">${ini}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
const actor = (login: string): J => ({ __typename: login.endsWith('[bot]') ? 'Bot' : 'User', login, avatarUrl: avatar(login) });
const restUser = (login: string): J => ({ login, avatar_url: avatar(login), name: NAMES[login] ?? null });
const ME = 'john';

// ── Labels / milestones ─────────────────────────────────────────────────────
const LABELS: Record<string, J> = Object.fromEntries([
  ['bug', 'd73a4a', 'Something isn’t working'], ['editor', '1d76db', 'Page editor'], ['enhancement', 'a2eeef', 'New feature or request'],
  ['performance', 'fbca04', 'Speed and memory'], ['dependencies', '0366d6', 'Dependency updates'], ['docs', '0075ca', 'Documentation'],
  ['good first issue', '7057ff', 'Good for newcomers'], ['sync', '0e8a16', 'Cloud sync'],
].map(([name, color, description], i) => [name, { id: `LA_${i}`, name, color, description }]));
const label = (n: string) => LABELS[n] ?? (LABELS[n] = { id: `LA_${n}`, name: n, color: 'cccccc', description: null });
const MILESTONES: J[] = [
  { id: 'MI_1', number: 1, title: 'v0.3', dueOn: ago(-60 * 24 * 14) },
  { id: 'MI_2', number: 2, title: 'Backlog', dueOn: null },
];

// ── Repos ───────────────────────────────────────────────────────────────────
interface RepoDef { owner: string; name: string; description: string; lang: [string, string]; stars: number; priv: boolean; pushed: number; starred?: boolean }
const REPOS: RepoDef[] = [
  { owner: ORG, name: 'monolith', description: 'Local-first notes and workspace. Tauri 2 + React.', lang: ['TypeScript', '#3178c6'], stars: 1284, priv: false, pushed: 12, starred: true },
  { owner: ORG, name: 'monolith-server', description: 'Sync server for Monolith cloud spaces.', lang: ['TypeScript', '#3178c6'], stars: 211, priv: false, pushed: 95 },
  { owner: ORG, name: 'design', description: 'Design tokens, icons and brand assets.', lang: ['CSS', '#663399'], stars: 48, priv: true, pushed: 60 * 30 },
  { owner: ME, name: 'dotfiles', description: 'Shell, editor and terminal config.', lang: ['Shell', '#89e051'], stars: 7, priv: false, pushed: 60 * 24 * 9 },
  { owner: 'mika', name: 'tiny-diff', description: 'A very small diff library.', lang: ['Rust', '#dea584'], stars: 530, priv: false, pushed: 60 * 24 * 40, starred: true },
];
const repoNode = (d: RepoDef): J => ({
  id: `R_${d.owner}_${d.name}`, nameWithOwner: `${d.owner}/${d.name}`, name: d.name, owner: actor(d.owner), description: d.description,
  isPrivate: d.priv, isFork: false, stargazerCount: d.stars, primaryLanguage: { name: d.lang[0], color: d.lang[1] }, pushedAt: ago(d.pushed),
  viewerHasStarred: !!d.starred,
});
const findRepo = (o: string, r: string) => REPOS.find((x) => x.owner.toLowerCase() === o.toLowerCase() && x.name.toLowerCase() === r.toLowerCase());
const repoMeta = (nwo: string): J => ({
  id: `R_${nwo.replace('/', '_')}`, nameWithOwner: nwo, viewerPermission: 'ADMIN', mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, deleteBranchOnMerge: false,
});

// ── Reactions ───────────────────────────────────────────────────────────────
const CONTENTS = ['THUMBS_UP', 'THUMBS_DOWN', 'LAUGH', 'HOORAY', 'CONFUSED', 'HEART', 'ROCKET', 'EYES'];
const reactions = new Map<string, Record<string, { n: number; me: boolean }>>();
function seedReactions(id: string, r: Record<string, number>, mine: string[] = []) {
  reactions.set(id, Object.fromEntries(Object.entries(r).map(([k, n]) => [k, { n, me: mine.includes(k) }])));
}
const reactionGroups = (id: string): J[] => {
  const m = reactions.get(id) ?? {};
  return CONTENTS.map((c) => ({ content: c, viewerHasReacted: !!m[c]?.me, reactors: { totalCount: m[c]?.n ?? 0 } }));
};
function react(id: string, content: string, on: boolean) {
  const m = reactions.get(id) ?? {};
  const cur = m[content] ?? { n: 0, me: false };
  if (on && !cur.me) m[content] = { n: cur.n + 1, me: true };
  if (!on && cur.me) m[content] = { n: Math.max(0, cur.n - 1), me: false };
  reactions.set(id, m);
}

// ── HTML bodies ─────────────────────────────────────────────────────────────
const mention = (l: string) => `<a class="user-mention" href="https://github.com/${l}">@${l}</a>`;
const issueLink = (n: number) => `<a href="https://github.com/${MAIN}/issues/${n}">#${n}</a>`;
const BODY_42 = `<p>Large pull requests froze the Files tab: every line was a DOM node, mounted at once. This splits each file into chunks that mount when they scroll near the viewport.</p>
<h3>What changed</h3>
<ul class="contains-task-list">
<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled checked> Chunked, lazily mounted diff rows</li>
<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled checked> Split / unified toggle remembers your choice</li>
<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled> Expand context between hunks</li>
</ul>
<p>Closes ${issueLink(41)}. Before/after on a 4,000-line diff: <strong>2.8 s → 140 ms</strong> to first paint.</p>
<pre><code class="language-ts">const CHUNK = 100; // rows per lazily mounted block</code></pre>
<p>cc ${mention('ada-dev')}</p>`;
const md = (s: string) => s; // bodies are stored as markdown + html pairs

// ── Items (PRs + issues) ────────────────────────────────────────────────────
interface Thing {
  kind: 'pr' | 'issue'; repo: string; number: number; title: string; body: string; bodyHTML: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED'; stateReason?: string | null; isDraft?: boolean; author: string;
  labels: string[]; assignees: string[]; milestone: J | null; createdAt: string; updatedAt: string; closedAt?: string | null;
  comments: number; timeline: J[];
  // PR only
  head?: string; base?: string; additions?: number; deletions?: number; changedFiles?: number; reviewers?: string[];
  reviews?: { author: string; state: string }[]; checks?: 'ok' | 'pending' | 'fail' | null; mergedAt?: string | null; mergedBy?: string | null;
  pendingReview?: string | null; closes?: number[];
}
const things: Thing[] = [];
const key = (repo: string, n: number) => `${repo.toLowerCase()}#${n}`;
const byKey = new Map<string, Thing>();
const add = (t: Thing) => { things.push(t); byKey.set(key(t.repo, t.number), t); seedReactions(nodeId(t), t.number === 42 ? { THUMBS_UP: 4, ROCKET: 2, HEART: 1 } : t.number === 41 ? { THUMBS_UP: 3, EYES: 1 } : {}, t.number === 42 ? ['ROCKET'] : []); return t; };
const nodeId = (t: Thing) => `${t.kind === 'pr' ? 'PR' : 'I'}_${t.repo.replace('/', '_')}_${t.number}`;
const find = (repo: string, n: number) => byKey.get(key(repo, n));
const findById = (id: string) => things.find((t) => nodeId(t) === id);

let seq = 100;
const nid = (p: string) => `${p}_${++seq}`;
const sha = (s: string) => { let h = 0x811c9dc5; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0; let out = ''; for (let i = 0; i < 5; i++) { h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0; out += h.toString(16).padStart(8, '0'); } return out; };

const comment = (author: string, html: string, body: string, min: number, extra: J = {}): J => {
  const id = nid('IC');
  return { __typename: 'IssueComment', id, databaseId: seq, author: actor(author), authorAssociation: author === ME ? 'OWNER' : 'MEMBER', body, bodyHTML: html, createdAt: ago(min), lastEditedAt: null, viewerCanUpdate: author === ME, viewerCanDelete: author === ME, url: `https://github.com/${MAIN}#issuecomment-${seq}`, ...extra };
};
const event = (type: string, who: string, min: number, extra: J = {}): J => ({ __typename: type, id: nid('EV'), createdAt: ago(min), actor: actor(who), ...extra });
const commitItem = (msg: string, who: string, min: number, state: string | null = 'SUCCESS'): J => {
  const oid = sha(msg + min);
  return { __typename: 'PullRequestCommit', id: nid('PRC'), commit: { oid, abbreviatedOid: oid.slice(0, 7), messageHeadline: msg, committedDate: ago(min), author: { name: NAMES[who] ?? who, user: actor(who) }, statusCheckRollup: state ? { state } : null } };
};
const review = (who: string, state: string, html: string, body: string, min: number, comments = 0): J => {
  const id = nid('PRR');
  return { __typename: 'PullRequestReview', id, databaseId: seq, author: actor(who), authorAssociation: 'MEMBER', state, body, bodyHTML: html, submittedAt: ago(min), createdAt: ago(min), viewerCanUpdate: who === ME, url: `https://github.com/${MAIN}/pull/42#pullrequestreview-${seq}`, comments: { totalCount: comments } };
};

add({
  kind: 'pr', repo: MAIN, number: 42, title: 'Virtualize the diff viewer', body: md('Large pull requests froze the Files tab…\n\nCloses #41.'), bodyHTML: BODY_42,
  state: 'OPEN', isDraft: false, author: ME, labels: ['performance', 'enhancement'], assignees: [ME], milestone: MILESTONES[0], createdAt: ago(60 * 26), updatedAt: ago(14),
  comments: 3, head: 'feat/virtual-diff', base: 'main', additions: 612, deletions: 148, changedFiles: 8, reviewers: ['noor'],
  reviews: [{ author: 'mika', state: 'CHANGES_REQUESTED' }, { author: 'ada-dev', state: 'APPROVED' }], checks: 'pending', pendingReview: 'PRR_pending_42', closes: [41],
  timeline: [
    commitItem('Chunk diff rows and mount them lazily', ME, 60 * 26),
    commitItem('Remember split/unified preference', ME, 60 * 25),
    event('LabeledEvent', ME, 60 * 25, { label: label('performance') }),
    event('ReviewRequestedEvent', ME, 60 * 25, { requestedReviewer: { ...actor('ada-dev') } }),
    event('ReviewRequestedEvent', ME, 60 * 25, { requestedReviewer: { ...actor('mika') } }),
    event('CrossReferencedEvent', 'ada-dev', 60 * 24, { willCloseTarget: false, source: { __typename: 'Issue', number: 44, title: 'Scrolling stutters on long pages', url: `https://github.com/${MAIN}/issues/44`, state: 'OPEN', repository: { nameWithOwner: MAIN } } }),
    comment('ada-dev', `<p>Tried it on the 4k-line refactor branch. Scrolling is buttery now. Two notes:</p>
<ol><li>The chunk placeholder height is off by a few pixels when a comment thread is open.</li><li>Can we keep the file tree in sync with scroll? See ${issueLink(41)}.</li></ol>
<blockquote><p>Before/after on a 4,000-line diff: 2.8 s → 140 ms</p></blockquote>
<p>Confirmed on my machine too 🚀</p>`, 'Tried it on the 4k-line refactor branch…', 60 * 22),
    review('mika', 'CHANGES_REQUESTED', `<p>Nice approach. Please measure placeholders instead of estimating them; otherwise anchors jump. Left a suggestion inline.</p>`, 'Nice approach…', 60 * 20, 1),
    event('HeadRefForcePushedEvent', ME, 60 * 8, { beforeCommit: { abbreviatedOid: 'a1b2c3d' }, afterCommit: { abbreviatedOid: '9f8e7d6' } }),
    commitItem('Measure chunk heights after mount', ME, 60 * 8, 'PENDING'),
    comment(ME, `<p>Thanks both! ${mention('mika')} heights are measured once a chunk mounts now. ${mention('noor')} could you take a look at the CSS?</p>
<pre><code class="language-ts">const h = el.getBoundingClientRect().height;
heights.set(chunk, h);</code></pre>`, 'Thanks both!…', 60 * 7),
    review('ada-dev', 'APPROVED', `<p>LGTM 👍</p>`, 'LGTM 👍', 60 * 2),
  ],
});
add({
  kind: 'pr', repo: MAIN, number: 45, title: 'Sync: resume uploads after the laptop wakes', body: 'WIP. Retries the outbox when the network comes back.', bodyHTML: '<p>WIP. Retries the outbox when the network comes back after sleep.</p><ul><li>Listens for <code>resume</code></li><li>Backs off when the server is still unreachable</li></ul>',
  state: 'OPEN', isDraft: true, author: 'ada-dev', labels: ['sync'], assignees: ['ada-dev'], milestone: MILESTONES[0], createdAt: ago(60 * 5), updatedAt: ago(40),
  comments: 0, head: 'fix/resume-upload', base: 'main', additions: 88, deletions: 12, changedFiles: 3, reviewers: [ME], reviews: [], checks: null,
  timeline: [commitItem('Retry outbox on resume', 'ada-dev', 60 * 5, null), event('ReviewRequestedEvent', 'ada-dev', 60 * 4, { requestedReviewer: actor(ME) })],
});
add({
  kind: 'pr', repo: MAIN, number: 47, title: 'build(deps): bump vite from 8.4.1 to 8.4.2', body: 'Bumps vite from 8.4.1 to 8.4.2.', bodyHTML: '<p>Bumps <a href="https://github.com/vitejs/vite">vite</a> from 8.4.1 to 8.4.2.</p><details><summary>Release notes</summary><p>Bug fixes.</p></details>',
  state: 'OPEN', isDraft: false, author: 'dependabot[bot]', labels: ['dependencies'], assignees: [], milestone: null, createdAt: ago(60 * 30), updatedAt: ago(60 * 3),
  comments: 0, head: 'dependabot/npm_and_yarn/vite-8.4.2', base: 'main', additions: 6, deletions: 6, changedFiles: 2, reviewers: [ME], reviews: [], checks: 'fail',
  timeline: [commitItem('build(deps): bump vite from 8.4.1 to 8.4.2', 'dependabot[bot]', 60 * 30, 'FAILURE'), event('LabeledEvent', 'dependabot[bot]', 60 * 30, { label: label('dependencies') })],
});
add({
  kind: 'pr', repo: MAIN, number: 38, title: 'Ctrl+Space opens universal search', body: 'Moves search from Ctrl+K.', bodyHTML: '<p>Moves search from <kbd>Ctrl</kbd>+<kbd>K</kbd> to <kbd>Ctrl</kbd>+<kbd>Space</kbd>.</p>',
  state: 'MERGED', author: 'mika', labels: ['enhancement'], assignees: ['mika'], milestone: null, createdAt: ago(60 * 24 * 6), updatedAt: ago(60 * 24 * 4),
  comments: 1, head: 'feat/search-shortcut', base: 'main', additions: 24, deletions: 9, changedFiles: 4, reviewers: [], reviews: [{ author: ME, state: 'APPROVED' }], checks: 'ok',
  mergedAt: ago(60 * 24 * 4), mergedBy: ME,
  timeline: [
    commitItem('Rebind search to Ctrl+Space', 'mika', 60 * 24 * 6),
    review(ME, 'APPROVED', '<p>Ship it.</p>', 'Ship it.', 60 * 24 * 5),
    event('MergedEvent', ME, 60 * 24 * 4, { commit: { oid: sha('m38'), abbreviatedOid: sha('m38').slice(0, 7) }, mergeRefName: 'main' }),
    event('HeadRefDeletedEvent', ME, 60 * 24 * 4, { headRefName: 'feat/search-shortcut' }),
  ],
});
add({
  kind: 'pr', repo: MAIN, number: 36, title: 'Experiment: WebGL page tree', body: 'Probably not worth it.', bodyHTML: '<p>Probably not worth it, but here’s the prototype.</p>',
  state: 'CLOSED', author: 'noor', labels: [], assignees: [], milestone: null, createdAt: ago(60 * 24 * 20), updatedAt: ago(60 * 24 * 18), closedAt: ago(60 * 24 * 18),
  comments: 1, head: 'exp/webgl-tree', base: 'main', additions: 940, deletions: 2, changedFiles: 6, reviewers: [], reviews: [], checks: 'ok',
  timeline: [
    commitItem('WebGL tree prototype', 'noor', 60 * 24 * 20),
    comment(ME, '<p>Fun, but the DOM version is already at 60 fps. Closing for now.</p>', 'Fun, but…', 60 * 24 * 18),
    event('ClosedEvent', ME, 60 * 24 * 18, { stateReason: null }),
  ],
});
add({
  kind: 'pr', repo: `${ORG}/monolith-server`, number: 12, title: 'Compact the Yjs update log nightly', body: 'Adds a nightly compaction job.', bodyHTML: '<p>Adds a nightly compaction job for the Yjs append log.</p>',
  state: 'OPEN', isDraft: false, author: 'mika', labels: ['sync', 'performance'], assignees: ['mika'], milestone: null, createdAt: ago(60 * 9), updatedAt: ago(60 * 2),
  comments: 0, head: 'feat/compaction', base: 'main', additions: 130, deletions: 20, changedFiles: 3, reviewers: [ME], reviews: [], checks: 'ok',
  timeline: [commitItem('Nightly compaction job', 'mika', 60 * 9)],
});
add({
  kind: 'pr', repo: MAIN, number: 49, title: 'Lobby: sprint + dash (Luau) and Rojo tooling', body: 'Adds sprint + dash for the lobby.', bodyHTML: POLY_BODY_HTML,
  state: 'OPEN', isDraft: false, author: 'noor', labels: ['enhancement'], assignees: ['noor'], milestone: null, createdAt: ago(60 * 3), updatedAt: ago(30),
  comments: 0, head: 'feat/lobby-dash', base: 'main', additions: 240, deletions: 6, changedFiles: 11, reviewers: [ME], reviews: [], checks: 'ok',
  timeline: [commitItem('Sprint + dash with server stamina', 'noor', 60 * 3), commitItem('Rojo build + publish script', 'noor', 60 * 2)],
});
add({
  kind: 'issue', repo: MAIN, number: 41, title: 'Files tab freezes on large pull requests', body: 'Opening a PR with ~4k changed lines freezes the app for seconds.',
  bodyHTML: `<p>Opening a PR with ~4k changed lines freezes the app for a few seconds.</p><h3>Steps</h3><ol><li>Open any big PR</li><li>Click <strong>Files changed</strong></li></ol><p>Expected: instant. Actual: ~3 s of jank.</p>`,
  state: 'OPEN', author: 'noor', labels: ['bug', 'editor', 'performance'], assignees: [ME], milestone: MILESTONES[0], createdAt: ago(60 * 24 * 3), updatedAt: ago(60 * 20), comments: 2,
  timeline: [
    event('LabeledEvent', 'noor', 60 * 24 * 3, { label: label('bug') }),
    event('AssignedEvent', 'ada-dev', 60 * 24 * 3 - 10, { assignee: actor(ME) }),
    comment('ada-dev', `<p>Reproduced. Profiling shows 90% of the time in layout. ${mention(ME)} want to take this?</p>`, 'Reproduced…', 60 * 24 * 2),
    comment(ME, '<p>On it, see the linked PR.</p>', 'On it', 60 * 24 * 1),
    event('CrossReferencedEvent', ME, 60 * 26, { willCloseTarget: true, source: { __typename: 'PullRequest', number: 42, title: 'Virtualize the diff viewer', url: `https://github.com/${MAIN}/pull/42`, state: 'OPEN', repository: { nameWithOwner: MAIN } } }),
  ],
});
add({
  kind: 'issue', repo: MAIN, number: 44, title: 'Scrolling stutters on long pages', body: `@${ME} seeing this on long pages with many images.`,
  bodyHTML: `<p>${mention(ME)} seeing this on long pages with many images. Might be related to ${issueLink(41)}.</p>`,
  state: 'OPEN', author: 'mika', labels: ['performance'], assignees: [], milestone: null, createdAt: ago(60 * 24), updatedAt: ago(60 * 5), comments: 0,
  timeline: [],
});
add({
  kind: 'issue', repo: MAIN, number: 30, title: 'Dark mode banner contrast', body: 'Banner text is hard to read.', bodyHTML: '<p>Banner text is hard to read on the <code>ember</code> preset.</p>',
  state: 'CLOSED', stateReason: 'COMPLETED', author: 'ada-dev', labels: ['good first issue'], assignees: ['noor'], milestone: null, createdAt: ago(60 * 24 * 30), updatedAt: ago(60 * 24 * 25), closedAt: ago(60 * 24 * 25), comments: 1,
  timeline: [
    comment('noor', '<p>Fixed by darkening the overlay.</p>', 'Fixed', 60 * 24 * 25),
    event('ClosedEvent', 'noor', 60 * 24 * 25, { stateReason: 'COMPLETED' }),
  ],
});
for (const t of things) for (const n of t.timeline) if (n.__typename === 'IssueComment' || n.__typename === 'PullRequestReview') if (/LGTM|Confirmed/.test(n.bodyHTML)) seedReactions(n.id, { THUMBS_UP: 2, HOORAY: 1 }, ['THUMBS_UP']);

// ── Checks ──────────────────────────────────────────────────────────────────
const run = (name: string, status: string, conclusion: string | null, runId: number, min: number): J => ({
  __typename: 'CheckRun', name, status, conclusion, detailsUrl: `https://github.com/${MAIN}/actions/runs/${runId}`, startedAt: ago(min), completedAt: status === 'COMPLETED' ? ago(min - 3) : null,
  checkSuite: { app: { name: 'GitHub Actions' }, workflowRun: { databaseId: runId, workflow: { name: 'CI' } } },
});
function checksFor(t: Thing): J {
  if (!t.checks) return null;
  if (t.checks === 'pending') return { state: 'PENDING', contexts: { nodes: [run('build', 'COMPLETED', 'SUCCESS', 9001, 10), run('test', 'IN_PROGRESS', null, 9001, 9), run('lint', 'COMPLETED', 'SUCCESS', 9001, 10), { __typename: 'StatusContext', context: 'preview/deploy', state: 'SUCCESS', targetUrl: 'https://example.com/preview/42', description: 'Preview ready' }] } };
  if (t.checks === 'fail') return { state: 'FAILURE', contexts: { nodes: [run('build', 'COMPLETED', 'SUCCESS', 9003, 170), run('test', 'COMPLETED', 'FAILURE', 9003, 170), run('lint', 'COMPLETED', 'SKIPPED', 9003, 170)] } };
  return { state: 'SUCCESS', contexts: { nodes: [run('build', 'COMPLETED', 'SUCCESS', 9002, 60 * 24 * 5), run('test', 'COMPLETED', 'SUCCESS', 9002, 60 * 24 * 5)] } };
}

// ── Review threads ──────────────────────────────────────────────────────────
const DIFF_TS_PATCH = `@@ -1,8 +1,10 @@
 // Unified diff parsing for the "Files changed" viewer.
-import { escape } from './escape';
+import { escape, unescape } from './escape';
+import { lines } from './lines';

 export type LineType = 'ctx' | 'add' | 'del';
 export interface DiffLine {
   type: LineType;
   text: string;
+  expanded?: boolean;
 }
@@ -40,7 +42,9 @@ export function parsePatch(patch: string) {
   const hunks: Hunk[] = [];
   let cur: Hunk | null = null;
-  for (const raw of patch.split('\\n')) {
+  const rows = patch.split('\\n');
+  if (rows[rows.length - 1] === '') rows.pop();
+  for (const raw of rows) {
     const m = HUNK_RE.exec(raw);
     if (m) {
       cur = startHunk(m);
     }`;
const DIFF_TS = 'desktop/src/integrations/github/diff.ts';
const hunkUpTo = (patch: string, newLine: number) => {
  const out: string[] = [];
  let n = 0;
  for (const l of patch.split('\n')) {
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l);
    if (m) { if (out.length && n > newLine) break; out.length = 0; out.push(l); n = Number(m[1]); continue; }
    out.push(l);
    if (l[0] !== '-') { if (n === newLine) break; n++; }
  }
  return out.join('\n');
};
const tc = (who: string, body: string, html: string, min: number, reviewState: string, hunk: string): J => {
  const id = nid('PRRC');
  return { id, databaseId: seq, author: actor(who), body, bodyHTML: html, createdAt: ago(min), lastEditedAt: null, viewerCanUpdate: who === ME, viewerCanDelete: who === ME, diffHunk: hunk, replyTo: null, pullRequestReview: { id: reviewState === 'PENDING' ? 'PRR_pending_42' : nid('PRR'), state: reviewState }, url: '' };
};
const thread = (path: string, line: number, side: 'LEFT' | 'RIGHT', resolved: boolean, comments: J[], startLine: number | null = null): J => ({
  id: nid('PRRT'), isResolved: resolved, isOutdated: false, isCollapsed: resolved, path, line, originalLine: line, startLine, diffSide: side, startDiffSide: startLine ? side : null,
  subjectType: 'LINE', viewerCanResolve: !resolved, viewerCanUnresolve: resolved, resolvedBy: resolved ? actor(ME) : null, comments: { nodes: comments },
});
const threads = new Map<string, J[]>();
threads.set(key(MAIN, 42), [
  thread(DIFF_TS, 3, 'RIGHT', false, [
    tc('mika', "Only `lines` is used here, and the name shadows the local below.\n\n```suggestion\nimport { splitLines } from './lines';\n```",
      `<p>Only <code>lines</code> is used here, and the name shadows the local below.</p><pre lang="suggestion"><code>import { splitLines } from './lines';</code></pre>`, 60 * 20, 'CHANGES_REQUESTED', hunkUpTo(DIFF_TS_PATCH, 3)),
    tc(ME, 'Good catch, will rename.', '<p>Good catch, will rename.</p>', 60 * 7, 'COMMENTED', hunkUpTo(DIFF_TS_PATCH, 3)),
  ]),
  thread(DIFF_TS, 9, 'RIGHT', true, [
    tc('ada-dev', 'Should `expanded` live on the row instead of the line?', '<p>Should <code>expanded</code> live on the row instead of the line?</p>', 60 * 21, 'COMMENTED', hunkUpTo(DIFF_TS_PATCH, 9)),
    tc(ME, 'Kept it on the line: the split view pairs lines, not rows.', '<p>Kept it on the line: the split view pairs lines, not rows.</p>', 60 * 19, 'COMMENTED', hunkUpTo(DIFF_TS_PATCH, 9)),
  ]),
  thread(DIFF_TS, 44, 'RIGHT', false, [
    tc(ME, 'Note to self: benchmark this against a single regex split.', '<p>Note to self: benchmark this against a single regex split.</p>', 30, 'PENDING', hunkUpTo(DIFF_TS_PATCH, 44)),
  ]),
]);
const threadsFor = (t: Thing) => { const k = key(t.repo, t.number); if (!threads.has(k)) threads.set(k, []); return threads.get(k)!; };
const findThread = (id: string): { t: Thing; th: J } | null => {
  for (const [k, list] of threads) { const th = list.find((x) => x.id === id); if (th) return { t: byKey.get(k)!, th }; }
  return null;
};
const viewed = new Map<string, Set<string>>([[key(MAIN, 42), new Set(['package.json'])]]);

// ── Files ───────────────────────────────────────────────────────────────────
function bigPatch(): { patch: string; additions: number; deletions: number } {
  const old: string[] = [], neu: string[] = [], body: string[] = [];
  let additions = 0, deletions = 0;
  for (let i = 1; i <= 400; i++) {
    const name = `icon${String(i).padStart(3, '0')}`;
    const line = `export const ${name} = 'M${i} ${i * 2}L${i + 4} ${i * 3}Z';`;
    if (i % 7 === 0) {
      body.push(`-${line}`); old.push(line); deletions++;
      const nl = `export const ${name} = 'M${i} ${i * 2}L${i + 4} ${i * 3}L${i} ${i}Z';`;
      body.push(`+${nl}`); neu.push(nl); additions++;
    } else body.push(` ${line}`), old.push(line), neu.push(line);
    if (i % 50 === 0) { const extra = `export const ${name}Filled = '${name}-filled';`; body.push(`+${extra}`); neu.push(extra); additions++; }
  }
  return { patch: `@@ -1,${old.length} +1,${neu.length} @@ // generated by scripts/icons.ts\n${body.join('\n')}`, additions, deletions };
}
const BIG = bigPatch();
const PR_FILES: J[] = [
  { filename: DIFF_TS, status: 'modified', patch: DIFF_TS_PATCH, additions: 6, deletions: 2 },
  {
    filename: 'desktop/src/integrations/github/Files.tsx', status: 'added', additions: 18, deletions: 0,
    patch: `@@ -0,0 +1,18 @@
+import { memo, useEffect, useRef, useState } from 'react';
+import { parsePatch, unifiedRows } from './diff';
+
+const CHUNK = 100;
+
+export const FileDiff = memo(function FileDiff({ patch }: { patch: string }) {
+  const rows = unifiedRows(parsePatch(patch));
+  const [shown, setShown] = useState(1);
+  const sentinel = useRef<HTMLDivElement>(null);
+  useEffect(() => {
+    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) setShown((n) => n + 1); }, { rootMargin: '1200px' });
+    if (sentinel.current) io.observe(sentinel.current);
+    return () => io.disconnect();
+  }, []);
+  const visible = rows.slice(0, shown * CHUNK);
+  return <div className="gh-diff">{visible.map((r) => <Row key={r.key} row={r} />)}<div ref={sentinel} /></div>;
+});
+`,
  },
  {
    filename: 'desktop/src/app/OldDiff.tsx', status: 'removed', additions: 0, deletions: 7,
    patch: `@@ -1,7 +0,0 @@
-// Legacy diff renderer: renders every line at once.
-export function OldDiff({ text }: { text: string }) {
-  return (
-    <pre className="old-diff">{text}</pre>
-  );
-}
-`,
  },
  {
    filename: 'desktop/src/ui/VirtualList.tsx', previous_filename: 'desktop/src/ui/VirtualGrid.tsx', status: 'renamed', additions: 2, deletions: 2,
    patch: `@@ -1,6 +1,6 @@
 import { useState } from 'react';

-export function VirtualGrid<T>({ rows }: { rows: T[] }) {
+export function VirtualList<T>({ rows }: { rows: T[] }) {
   const [top, setTop] = useState(0);
-  return rows.slice(top, top + 50);
+  return rows.slice(top, top + 80);
 }`,
  },
  { filename: 'packages/shared/src/generated/icons.ts', status: 'modified', patch: BIG.patch, additions: BIG.additions, deletions: BIG.deletions },
  { filename: 'desktop/src/styles/tokens.css', status: 'modified', additions: 2, deletions: 1, patch: `@@ -60,6 +60,7 @@
   --fs-xs: 11px;
   --fs-sm: 13px;
-  --fs-md: 14px;
+  --fs-md: 14px;
+  --fs-code: 12.5px;
   --fs-lg: 16px;
   --fs-xl: 20px;
   --fs-2xl: 28px;` },
  { filename: 'assets/diff-preview.png', status: 'added', additions: 0, deletions: 0 },
  { filename: 'package.json', status: 'modified', additions: 1, deletions: 1, patch: `@@ -1,5 +1,5 @@
 {
   "name": "monolith",
-  "version": "0.2.6",
+  "version": "0.2.7",
   "private": true,
   "type": "module",` },
].map((f) => ({ sha: sha(f.filename), changes: f.additions + f.deletions, ...f }));
const POLY: J[] = POLY_FILES.map((f) => ({ sha: sha(f.filename), changes: f.additions + f.deletions, ...f }));
const filesFor = (t: Thing) => (t.number === 42 && t.repo === MAIN ? PR_FILES : t.number === 49 && t.repo === MAIN ? POLY : PR_FILES.filter((f) => !f.filename.includes('generated')).slice(0, Math.max(1, Math.min(3, t.changedFiles ?? 2))));

// ── Builders ────────────────────────────────────────────────────────────────
const withReactions = (n: J): J => (n.__typename === 'IssueComment' || n.__typename === 'PullRequestReview' ? { ...n, reactionGroups: reactionGroups(n.id) } : n);
function base(t: Thing): J {
  const participants = [...new Set([t.author, ...t.assignees, ...t.timeline.map((n) => n.author?.login ?? n.actor?.login).filter(Boolean)])];
  const id = nodeId(t);
  return {
    id, number: t.number, title: t.title, body: t.body, bodyHTML: t.bodyHTML, url: `https://github.com/${t.repo}/${t.kind === 'pr' ? 'pull' : 'issues'}/${t.number}`,
    state: t.state, createdAt: t.createdAt, updatedAt: t.updatedAt, author: actor(t.author), authorAssociation: t.author === ME ? 'OWNER' : 'MEMBER',
    labels: { nodes: t.labels.map(label) }, assignees: { nodes: t.assignees.map(actor) }, milestone: t.milestone,
    reactionGroups: reactionGroups(id), viewerCanUpdate: true, viewerDidAuthor: t.author === ME, locked: false,
    participants: { totalCount: participants.length, nodes: participants.map(actor) },
    timelineItems: { totalCount: t.timeline.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes: t.timeline.map(withReactions) },
    repository: repoMeta(t.repo),
  };
}
function pullNode(t: Thing): J {
  const k = key(t.repo, t.number);
  const pendingThreads = threadsFor(t).filter((th) => th.comments.nodes.some((c: J) => c.pullRequestReview?.state === 'PENDING'));
  const headOid = sha(`${t.head}${t.timeline.length}`);
  const reviews = t.reviews ?? [];
  const decision = reviews.some((r) => r.state === 'CHANGES_REQUESTED') ? 'CHANGES_REQUESTED' : reviews.some((r) => r.state === 'APPROVED') ? 'APPROVED' : 'REVIEW_REQUIRED';
  void k;
  return {
    ...base(t),
    isDraft: !!t.isDraft, merged: t.state === 'MERGED', mergedAt: t.mergedAt ?? null, mergedBy: t.mergedBy ? actor(t.mergedBy) : null, closed: t.state !== 'OPEN',
    mergeable: t.number === 47 ? 'CONFLICTING' : 'MERGEABLE', mergeStateStatus: t.number === 47 ? 'DIRTY' : t.checks === 'pending' ? 'BLOCKED' : t.isDraft ? 'DRAFT' : 'CLEAN',
    reviewDecision: t.state === 'OPEN' ? decision : null, viewerCanMergeAsAdmin: true,
    additions: t.additions ?? 0, deletions: t.deletions ?? 0, changedFiles: t.changedFiles ?? 0, headRefName: t.head, baseRefName: t.base,
    headRefOid: headOid, baseRefOid: sha(`${t.base}`), headRepository: { nameWithOwner: t.repo }, isCrossRepository: false, maintainerCanModify: true,
    commits: { totalCount: t.timeline.filter((n) => n.__typename === 'PullRequestCommit').length, nodes: [{ commit: { oid: headOid, statusCheckRollup: checksFor(t) } }] },
    reviewRequests: { nodes: (t.reviewers ?? []).map((r) => ({ requestedReviewer: { ...actor(r), __typename: 'User' } })) },
    latestOpinionatedReviews: { nodes: reviews.map((r) => ({ author: actor(r.author), state: r.state })) },
    closingIssuesReferences: { nodes: (t.closes ?? []).map((n) => { const i = find(t.repo, n); return { number: n, title: i?.title ?? `Issue ${n}`, url: `https://github.com/${t.repo}/issues/${n}`, state: i?.state ?? 'OPEN', repository: { nameWithOwner: t.repo } }; }) },
    pending: { nodes: t.pendingReview ? [{ id: t.pendingReview, databaseId: 777, body: '', comments: { totalCount: pendingThreads.reduce((s, th) => s + th.comments.nodes.filter((c: J) => c.pullRequestReview?.state === 'PENDING').length, 0) } }] : [] },
  };
}
function issueNode(t: Thing): J {
  return { __typename: 'Issue', ...base(t), stateReason: t.stateReason ?? null, closedAt: t.closedAt ?? null };
}
function searchItem(t: Thing): J {
  const common = {
    __typename: t.kind === 'pr' ? 'PullRequest' : 'Issue', id: nodeId(t), number: t.number, title: t.title, url: `https://github.com/${t.repo}/${t.kind === 'pr' ? 'pull' : 'issues'}/${t.number}`,
    state: t.state, createdAt: t.createdAt, updatedAt: t.updatedAt, author: actor(t.author), repository: { nameWithOwner: t.repo },
    labels: { nodes: t.labels.slice(0, 6).map((l) => ({ name: label(l).name, color: label(l).color })) }, comments: { totalCount: t.timeline.filter((n) => n.__typename === 'IssueComment').length },
    assignees: { nodes: t.assignees.slice(0, 4).map(actor) },
  };
  if (t.kind === 'issue') return { ...common, stateReason: t.stateReason ?? null };
  const p = pullNode(t);
  return { ...common, isDraft: !!t.isDraft, reviewDecision: p.reviewDecision, additions: t.additions, deletions: t.deletions, commits: { nodes: [{ commit: { statusCheckRollup: t.checks ? { state: p.commits.nodes[0].commit.statusCheckRollup.state } : null } }] } };
}

function searchThings(q: string): Thing[] {
  const toks = q.match(/(-?[\w-]+:"[^"]*")|("[^"]*")|(\S+)/g) ?? [];
  let list = [...things];
  const text: string[] = [];
  for (const raw of toks) {
    const i = raw.indexOf(':');
    const k = i > 0 ? raw.slice(0, i).toLowerCase() : '';
    const v = i > 0 ? raw.slice(i + 1).replace(/^"|"$/g, '') : raw.replace(/^"|"$/g, '');
    const me = (x: string) => (x === '@me' ? ME : x);
    if (k === 'is' || k === 'type' || k === 'state') {
      if (v === 'pr') list = list.filter((t) => t.kind === 'pr');
      else if (v === 'issue') list = list.filter((t) => t.kind === 'issue');
      else if (v === 'open') list = list.filter((t) => t.state === 'OPEN');
      else if (v === 'closed') list = list.filter((t) => t.state !== 'OPEN');
      else if (v === 'merged') list = list.filter((t) => t.state === 'MERGED');
      else if (v === 'draft') list = list.filter((t) => t.isDraft);
    } else if (k === 'repo') list = list.filter((t) => t.repo.toLowerCase() === v.toLowerCase());
    else if (k === 'org' || k === 'user') list = list.filter((t) => t.repo.toLowerCase().startsWith(`${v.toLowerCase()}/`));
    else if (k === 'author') list = list.filter((t) => t.author === me(v));
    else if (k === 'assignee') list = list.filter((t) => t.assignees.includes(me(v)));
    else if (k === 'review-requested') list = list.filter((t) => (t.reviewers ?? []).includes(me(v)));
    else if (k === 'reviewed-by') list = list.filter((t) => (t.reviews ?? []).some((r) => r.author === me(v)));
    else if (k === 'mentions') list = list.filter((t) => t.bodyHTML.includes(`@${me(v)}<`) || t.body.includes(`@${me(v)}`));
    else if (k === 'label') list = list.filter((t) => t.labels.some((l) => l.toLowerCase() === v.toLowerCase()));
    else if (k === 'review') list = list.filter((t) => t.kind === 'pr' && (v === 'none' ? !(t.reviews ?? []).length : v === 'approved' ? (t.reviews ?? []).some((r) => r.state === 'APPROVED') : v === 'changes_requested' ? (t.reviews ?? []).some((r) => r.state === 'CHANGES_REQUESTED') : true));
    else if (k === 'sort' || k === 'archived' || k === 'in') continue;
    else if (!k) text.push(v.toLowerCase());
  }
  if (text.length) list = list.filter((t) => text.every((w) => `${t.title} ${t.repo} #${t.number}`.toLowerCase().includes(w)));
  return list.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}
const searchResult = (q: string, first = 20): J => { const l = searchThings(q); return { issueCount: l.length, pageInfo: { hasNextPage: l.length > first, endCursor: l.length > first ? 'c1' : null }, nodes: l.slice(0, first).map(searchItem) }; };

// ── REST data ───────────────────────────────────────────────────────────────
function repoInfo(d: RepoDef): J {
  return {
    id: 1000 + REPOS.indexOf(d), node_id: `R_${d.owner}_${d.name}`, full_name: `${d.owner}/${d.name}`, name: d.name, owner: restUser(d.owner), description: d.description,
    private: d.priv, fork: false, archived: false, default_branch: 'main', stargazers_count: d.stars, forks_count: Math.round(d.stars / 9), open_issues_count: things.filter((t) => t.repo === `${d.owner}/${d.name}` && t.state === 'OPEN').length,
    watchers_count: d.stars, subscribers_count: Math.round(d.stars / 20), language: d.lang[0], topics: d.name === 'monolith' ? ['notes', 'local-first', 'tauri', 'react'] : [],
    homepage: d.name === 'monolith' ? 'https://example.com/monolith' : null, html_url: `https://github.com/${d.owner}/${d.name}`, pushed_at: ago(d.pushed),
    license: { spdx_id: 'MIT', name: 'MIT License' }, permissions: { admin: true, maintain: true, push: true, triage: true, pull: true }, has_issues: true,
  };
}
const README_HTML = `<div id="readme" class="markdown-body"><h1>Monolith</h1>
<p><img src="assets/brand-banner.png" alt="Monolith banner"></p>
<p>A local-first notes and workspace app with a calm, monochrome UI. Pages, databases, boards and calendars, synced when you want them to be.</p>
<h2>Getting started</h2>
<pre><code class="language-bash">npm install
cd desktop &amp;&amp; npx vite</code></pre>
<h2>Features</h2>
<table><thead><tr><th>Feature</th><th>Status</th></tr></thead><tbody>
<tr><td>Editor</td><td>Stable</td></tr><tr><td>Databases</td><td>Stable</td></tr><tr><td>GitHub viewer</td><td>Preview</td></tr></tbody></table>
<h2>Roadmap</h2>
<ul class="contains-task-list">
<li class="task-list-item"><input type="checkbox" disabled checked> Real-time collaboration</li>
<li class="task-list-item"><input type="checkbox" disabled> Plugin API</li></ul>
<p>See <a href="docs/CONTRIBUTING.md">CONTRIBUTING</a> and the <a href="https://github.com/${MAIN}/issues">issue tracker</a>.</p></div>`;

const isFile = (p: string) => { const last = p.split('/').pop() ?? ''; return last.includes('.') || last === 'LICENSE' || last === 'Dockerfile'; };
function listDir(path: string, o: string, r: string): J[] {
  const e = (type: 'dir' | 'file', name: string, size = 0): J => {
    const p = path ? `${path}/${name}` : name;
    return { type, name, path: p, sha: sha(p), size, download_url: type === 'file' ? `https://raw.githubusercontent.com/${o}/${r}/main/${p}` : null };
  };
  if (!path) return [e('dir', '.github'), e('dir', 'desktop'), e('dir', 'packages'), e('dir', 'src'), e('file', '.gitignore', 120), e('file', 'LICENSE', 1068), e('file', 'README.md', 2140), e('file', 'package.json', 812), e('file', 'tsconfig.json', 410)];
  if (path === '.github') return [e('dir', 'workflows')];
  if (path === '.github/workflows') return [e('file', 'ci.yml', 980), e('file', 'release.yml', 1430)];
  const depth = path.split('/').length;
  const dirs = depth >= 4 ? [] : depth === 1 ? ['app', 'lib', 'ui'] : ['components', 'utils'];
  return [...dirs.map((d) => e('dir', d)), e('file', 'index.ts', 640), e('file', 'store.ts', 3120), e('file', 'View.tsx', 5480), e('file', 'README.md', 410)];
}
function tsFile(path: string): string {
  const name = (path.split('/').pop() ?? 'file').replace(/\.\w+$/, '');
  const head = `// ${path}
// Part of Monolith. Sample content for the GitHub viewer preview.
import { create } from 'zustand';
import type { ID } from '@monolith/shared';

export interface ${name[0]?.toUpperCase() ?? 'X'}${name.slice(1).replace(/\W/g, '')}State {
  items: Map<ID, Item>;
  selected: ID | null;
  loading: boolean;
}

export interface Item {
  id: ID;
  title: string;
  updatedAt: number;
  tags: string[];
}

const EASE = [0.22, 1, 0.36, 1] as const;

export const useItems = create<{ items: Item[]; selected: ID | null }>(() => ({ items: [], selected: null }));

/** Sorts items newest first, then by title. */
export function sortItems(items: Item[]): Item[] {
  return [...items].sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title));
}

export function select(id: ID | null) {
  useItems.setState({ selected: id });
}
`;
  const fns: string[] = [];
  for (let i = 1; i <= 9; i++) {
    fns.push(`/** Helper ${i}: filters items by tag "${['bug', 'ui', 'sync', 'perf', 'docs', 'core', 'api', 'test', 'misc'][i - 1]}". */
export function byTag${i}(items: Item[]): Item[] {
  const out: Item[] = [];
  for (const it of items) {
    if (it.tags.includes('${['bug', 'ui', 'sync', 'perf', 'docs', 'core', 'api', 'test', 'misc'][i - 1]}')) out.push(it);
  }
  return out;
}
`);
  }
  return `${head}\n${fns.join('\n')}\nexport default { sortItems, select, EASE };\n`;
}
/** New-side file text consistent with the PR patch (so "expand context" lines up). */
function fileFromPatch(path: string): string | null {
  const f = [...PR_FILES, ...POLY].find((x) => x.filename === path && x.patch);
  if (!f) return null;
  const hunks = parsePatch(f.patch);
  const known = new Map<number, string>();
  let max = 0;
  for (const h of hunks) for (const l of h.lines) if (l.new) { known.set(l.new, l.text); max = Math.max(max, l.new); }
  const total = max + 24;
  const out: string[] = [];
  for (let n = 1; n <= total; n++) out.push(known.get(n) ?? `  // ${path.split('/').pop()} line ${n}`);
  return out.join('\n');
}
function rawText(path: string): string {
  const p = fileFromPatch(path);
  if (p) return p;
  const last = path.split('/').pop() ?? '';
  if (/\.(tsx?|jsx?|mts)$/.test(last)) return tsFile(path);
  if (last === 'README.md') return '# Monolith\n\nA local-first notes and workspace app.\n\n```bash\nnpm install\n```\n';
  if (last === 'package.json') return JSON.stringify({ name: 'monolith', version: '0.2.6', private: true, workspaces: ['desktop', 'server', 'packages/*'], scripts: { dev: 'npm -w desktop run dev', build: 'npm -w desktop run build' } }, null, 2);
  if (last === 'LICENSE') return 'MIT License\n\nCopyright (c) 2026 blackgatedev\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the "Software"), to deal\nin the Software without restriction.\n';
  if (last.endsWith('.yml')) return 'name: CI\non:\n  push:\n    branches: [main]\n  pull_request:\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 26\n      - run: npm ci\n      - run: npm test\n';
  if (last.endsWith('.css')) return ':root {\n  --bg: #070707;\n  --text: #f2f2f2;\n}\n\nbody {\n  background: var(--bg);\n  color: var(--text);\n}\n';
  return `Sample content of ${path}\n`;
}

const BRANCHES = ['main', 'feat/virtual-diff', 'fix/resume-upload', 'dependabot/npm_and_yarn/vite-8.4.2', 'release/0.2', 'exp/webgl-tree'];
const TAGS = ['v0.2.6', 'v0.2.5', 'v0.2.4', 'v0.2.3', 'v0.2.0', 'v0.1.0'];
const COMMIT_MSGS: [string, string][] = [
  ['Release v0.2.6', ME], ['Sync audit: 3-way merge for database props', 'ada-dev'], ['Generic MCP presence', ME], ['Search shortcut: Ctrl+Space (was Ctrl+K)', 'mika'],
  ['Release v0.2.5', ME], ['Fix banner contrast on ember preset', 'noor'], ['Editor: faster paste of large markdown', ME], ['Tray: pause notifications', 'ada-dev'],
  ['Backups: rotate 20 auto snapshots', ME], ['Database: board drag ghost', 'mika'], ['Intro: reduce-motion support', 'noor'], ['Initial commit', ME],
];
function restCommit(i: number, withFiles = false): J {
  const [msg, who] = COMMIT_MSGS[i % COMMIT_MSGS.length]!;
  const s = sha(`c${i}`);
  const date = ago(60 * 7 * (i + 1));
  const files = withFiles ? PR_FILES.filter((f) => f.patch && !f.filename.includes('generated')).slice(0, 3) : undefined;
  return {
    sha: s, html_url: `https://github.com/${MAIN}/commit/${s}`,
    commit: { message: i === 1 ? `${msg}\n\nNo more lost cells or views when two people edit a database at once.\n\nCo-authored-by: John <john@example.com>` : msg, author: { name: NAMES[who] ?? who, date }, committer: { name: NAMES[who] ?? who, date }, comment_count: 0 },
    author: restUser(who), committer: restUser(who), parents: [{ sha: sha(`c${i + 1}`) }],
    ...(files ? { files, stats: { additions: files.reduce((s2, f) => s2 + f.additions, 0), deletions: files.reduce((s2, f) => s2 + f.deletions, 0), total: files.reduce((s2, f) => s2 + f.changes, 0) } } : {}),
  };
}
const RELEASES: J[] = TAGS.slice(0, 4).map((tag, i) => ({
  id: 500 + i, tag_name: tag, name: `Monolith ${tag}`, draft: false, prerelease: i === 0 && false, created_at: ago(60 * 24 * (3 + i * 9)), published_at: ago(60 * 24 * (3 + i * 9)),
  author: restUser(ME), html_url: `https://github.com/${MAIN}/releases/tag/${tag}`, target_commitish: 'main',
  body_html: `<h3>Highlights</h3><ul><li>${['Sync audit and 3-way merges', 'Ctrl+Space universal search', 'OneDrive browser', 'Calendar feeds'][i]}</li><li>Faster startup</li></ul><h3>Fixes</h3><ul><li>Banner contrast ${issueLink(30)}</li></ul>`,
  body: 'Highlights…',
  assets: [
    { id: 900 + i * 2, name: `Monolith_${tag.slice(1)}_x64-setup.exe`, size: 9_812_331, download_count: 1400 - i * 300, browser_download_url: `https://github.com/${MAIN}/releases/download/${tag}/Monolith_${tag.slice(1)}_x64-setup.exe` },
    { id: 901 + i * 2, name: 'latest.json', size: 1210, download_count: 9000 - i * 1000, browser_download_url: `https://github.com/${MAIN}/releases/download/${tag}/latest.json` },
  ],
}));
const WORKFLOWS = [
  { id: 1, name: 'CI', path: '.github/workflows/ci.yml', state: 'active' },
  { id: 2, name: 'Release', path: '.github/workflows/release.yml', state: 'active' },
];
interface RunDef { id: number; wf: number; title: string; branch: string; event: string; status: string; conclusion: string | null; min: number; who: string }
const RUNS: RunDef[] = [
  { id: 9001, wf: 1, title: 'Virtualize the diff viewer', branch: 'feat/virtual-diff', event: 'pull_request', status: 'in_progress', conclusion: null, min: 10, who: ME },
  { id: 9003, wf: 1, title: 'build(deps): bump vite from 8.4.1 to 8.4.2', branch: 'dependabot/npm_and_yarn/vite-8.4.2', event: 'pull_request', status: 'completed', conclusion: 'failure', min: 170, who: 'dependabot[bot]' },
  { id: 9004, wf: 1, title: 'Release v0.2.6', branch: 'main', event: 'push', status: 'completed', conclusion: 'success', min: 60 * 26, who: ME },
  { id: 9005, wf: 2, title: 'Release v0.2.6', branch: 'v0.2.6', event: 'push', status: 'completed', conclusion: 'success', min: 60 * 26 - 2, who: ME },
  { id: 9006, wf: 1, title: 'Sync audit: 3-way merge for database props', branch: 'main', event: 'push', status: 'completed', conclusion: 'success', min: 60 * 30, who: 'ada-dev' },
  { id: 9007, wf: 1, title: 'Retry outbox on resume', branch: 'fix/resume-upload', event: 'pull_request', status: 'completed', conclusion: 'cancelled', min: 60 * 5, who: 'ada-dev' },
  { id: 9002, wf: 1, title: 'Ctrl+Space opens universal search', branch: 'feat/search-shortcut', event: 'pull_request', status: 'completed', conclusion: 'success', min: 60 * 24 * 5, who: 'mika' },
  { id: 9008, wf: 1, title: 'WebGL tree prototype', branch: 'exp/webgl-tree', event: 'pull_request', status: 'completed', conclusion: 'skipped', min: 60 * 24 * 20, who: 'noor' },
];
const runState = new Map<number, { status: string; conclusion: string | null; attempt: number }>();
function restRun(d: RunDef): J {
  const st = runState.get(d.id) ?? { status: d.status, conclusion: d.conclusion, attempt: 1 };
  const wf = WORKFLOWS.find((w) => w.id === d.wf)!;
  return {
    id: d.id, name: wf.name, display_title: d.title, run_number: d.id - 8900, event: d.event, status: st.status, conclusion: st.conclusion, head_branch: d.branch, head_sha: sha(`run${d.id}`),
    created_at: ago(d.min), updated_at: ago(Math.max(0, d.min - 4)), run_started_at: ago(d.min), html_url: `https://github.com/${MAIN}/actions/runs/${d.id}`,
    actor: restUser(d.who), workflow_id: d.wf, run_attempt: st.attempt, path: wf.path,
  };
}
const step = (n: number, name: string, conclusion: string | null, min: number, status = 'completed'): J => ({ name, status, conclusion, number: n, started_at: ago(min), completed_at: status === 'completed' ? ago(min - 0.5) : null });
function jobsFor(d: RunDef): J[] {
  const st = runState.get(d.id) ?? { status: d.status, conclusion: d.conclusion };
  const done = st.status === 'completed';
  const failed = st.conclusion === 'failure';
  const mk = (id: number, name: string, ok: boolean | null, steps: J[]): J => ({
    id, name, status: ok === null ? 'in_progress' : 'completed', conclusion: ok === null ? null : ok ? 'success' : 'failure', started_at: ago(d.min), completed_at: ok === null ? null : ago(d.min - 3),
    steps, html_url: `https://github.com/${MAIN}/actions/runs/${d.id}/job/${id}`, runner_name: 'GitHub Actions 12',
  });
  const base0 = [step(1, 'Set up job', 'success', d.min), step(2, 'Run actions/checkout@v4', 'success', d.min - 0.5), step(3, 'Run actions/setup-node@v4', 'success', d.min - 1), step(4, 'Run npm ci', 'success', d.min - 1.5)];
  return [
    mk(d.id * 10 + 1, 'build', true, [...base0, step(5, 'Run npm run build', 'success', d.min - 2), step(6, 'Complete job', 'success', d.min - 3)]),
    mk(d.id * 10 + 2, 'test', done ? !failed : null, [...base0, done ? step(5, 'Run npm test', failed ? 'failure' : 'success', d.min - 2) : step(5, 'Run npm test', null, d.min - 2, 'in_progress'), step(6, 'Complete job', done ? (failed ? 'skipped' : 'success') : null, d.min - 3, done ? 'completed' : 'queued')]),
    mk(d.id * 10 + 3, 'lint', true, [...base0, step(5, 'Run npm run lint', 'success', d.min - 2), step(6, 'Complete job', 'success', d.min - 3)]),
  ];
}
function jobLog(jobId: number): string {
  const failed = jobId % 10 === 2 && RUNS.find((r) => r.id === Math.floor(jobId / 10))?.conclusion === 'failure';
  let t = NOW - 600_000;
  const ts = () => { t += 137 + ((t / 7) % 900); return new Date(t).toISOString().replace('Z', '0000Z'); };
  const L: string[] = [];
  const g = (title: string, lines: string[]) => { L.push(`${ts()} ##[group]${title}`); for (const l of lines) L.push(`${ts()} ${l}`); L.push(`${ts()} ##[endgroup]`); };
  g('Runner Image', ['Image: ubuntu-24.04', 'Version: 20261124.1', 'Included Software: https://example.com/runner-images']);
  L.push(`${ts()} Job is about to start running on the hosted runner: GitHub Actions 12`);
  g('Run actions/checkout@v4', ['with:', `  repository: ${MAIN}`, '  fetch-depth: 1', 'Syncing repository: blackgatedev/monolith', '[command]/usr/bin/git init /home/runner/work/monolith/monolith', 'Initialized empty Git repository', '[command]/usr/bin/git checkout --progress --force -B feat/virtual-diff', "Switched to a new branch 'feat/virtual-diff'"]);
  g('Run actions/setup-node@v4', ['with:', '  node-version: 26', 'Found in cache @ /opt/hostedtoolcache/node/26.1.0/x64', 'Environment details', '  node: v26.1.0', '  npm: 11.4.0']);
  g('Run npm ci', ['npm ci', 'added 1214 packages, and audited 1215 packages in 21s', '182 packages are looking for funding', 'found 0 vulnerabilities']);
  const tests = ['route.ts round trips (33)', 'query builder (14)', 'diff parsing (28)', 'search ranking (51)', 'merge 3-way (19)'];
  g('Run npm test', [
    'npm test', '> monolith@0.2.6 test', '> tsx scripts/test.ts', '',
    ...tests.map((x, i) => (failed && i === 3 ? `✗ ${x}` : `✓ ${x}`)),
    ...(failed ? ['', '  AssertionError: expected rank 1, got 3', '    at rankAll (packages/shared/src/search.ts:212:11)', '    at scripts/test.ts:88:5', '##[error]Process completed with exit code 1.'] : ['', 'All tests passed']),
  ]);
  if (!failed) g('Post Run actions/checkout@v4', ['Post job cleanup.', '[command]/usr/bin/git version', 'git version 2.47.1']);
  L.push(`${ts()} Cleaning up orphan processes`);
  return L.join('\n');
}

interface Notif { id: string; unread: boolean; reason: string; min: number; title: string; type: string; repo: string; url: string | null }
let notifs: Notif[] = [
  { id: '1001', unread: true, reason: 'review_requested', min: 40, title: 'Sync: resume uploads after the laptop wakes', type: 'PullRequest', repo: MAIN, url: `https://api.github.com/repos/${MAIN}/pulls/45` },
  { id: '1002', unread: true, reason: 'comment', min: 120, title: 'Virtualize the diff viewer', type: 'PullRequest', repo: MAIN, url: `https://api.github.com/repos/${MAIN}/pulls/42` },
  { id: '1003', unread: true, reason: 'mention', min: 300, title: 'Scrolling stutters on long pages', type: 'Issue', repo: MAIN, url: `https://api.github.com/repos/${MAIN}/issues/44` },
  { id: '1004', unread: false, reason: 'review_requested', min: 180, title: 'build(deps): bump vite from 8.4.1 to 8.4.2', type: 'PullRequest', repo: MAIN, url: `https://api.github.com/repos/${MAIN}/pulls/47` },
  { id: '1005', unread: true, reason: 'ci_activity', min: 170, title: 'CI workflow run failed for dependabot/npm_and_yarn/vite-8.4.2', type: 'CheckSuite', repo: MAIN, url: null },
  { id: '1006', unread: false, reason: 'subscribed', min: 60 * 26, title: 'Monolith v0.2.6', type: 'Release', repo: MAIN, url: `https://api.github.com/repos/${MAIN}/releases/500` },
  { id: '1007', unread: true, reason: 'review_requested', min: 60 * 2, title: 'Compact the Yjs update log nightly', type: 'PullRequest', repo: `${ORG}/monolith-server`, url: `https://api.github.com/repos/${ORG}/monolith-server/pulls/12` },
];
const restNotif = (n: Notif): J => ({
  id: n.id, unread: n.unread, reason: n.reason, updated_at: ago(n.min), last_read_at: n.unread ? null : ago(n.min - 5),
  subject: { title: n.title, url: n.url, latest_comment_url: n.url, type: n.type },
  repository: { full_name: n.repo, owner: restUser(n.repo.split('/')[0]!), private: false },
});

// ── Markdown (tiny) ─────────────────────────────────────────────────────────
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export function renderMd(text: string): string {
  const out: string[] = [];
  const parts = text.split(/```(\w*)\n?([\s\S]*?)```/g);
  for (let i = 0; i < parts.length; i += 3) {
    const prose = parts[i] ?? '';
    for (const para of prose.split(/\n{2,}/)) {
      const p = para.trim();
      if (!p) continue;
      const inline = (s: string) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
        .replace(/@([A-Za-z0-9-]+)/g, '<a class="user-mention" href="https://github.com/$1">@$1</a>').replace(/(^|\s)#(\d+)/g, `$1<a href="https://github.com/${MAIN}/issues/$2">#$2</a>`);
      if (/^#{1,6} /.test(p)) { const lvl = /^#+/.exec(p)![0].length; out.push(`<h${lvl}>${inline(p.slice(lvl + 1))}</h${lvl}>`); continue; }
      if (p.split('\n').every((l) => /^[-*] /.test(l))) {
        out.push(`<ul>${p.split('\n').map((l) => { const m = /^[-*] \[( |x)\] (.*)$/.exec(l); return m ? `<li class="task-list-item"><input type="checkbox" disabled${m[1] === 'x' ? ' checked' : ''}> ${inline(m[2]!)}</li>` : `<li>${inline(l.slice(2))}</li>`; }).join('')}</ul>`);
        continue;
      }
      if (p.startsWith('> ')) { out.push(`<blockquote><p>${inline(p.replace(/^> ?/gm, ''))}</p></blockquote>`); continue; }
      out.push(`<p>${inline(p).replace(/\n/g, '<br>')}</p>`);
    }
    if (i + 2 < parts.length) {
      const lang = parts[i + 1] ?? '', code = parts[i + 2] ?? '';
      out.push(lang === 'suggestion' ? `<pre lang="suggestion"><code>${esc(code.replace(/\n$/, ''))}</code></pre>` : `<pre><code${lang ? ` class="language-${lang}"` : ''}>${esc(code.replace(/\n$/, ''))}</code></pre>`);
    }
  }
  return out.join('\n');
}

// ── Response plumbing ───────────────────────────────────────────────────────
let remaining = { core: 4987, graphql: 4962 };
const etagOf = (s: string) => `W/"${sha(s).slice(0, 16)}"`;
function reply(req: GhRawRequest, status: number, body: unknown, extra: Record<string, string> = {}): GhRawResponse {
  const gqlReq = req.path === '/graphql';
  const res = gqlReq ? 'graphql' : 'core';
  remaining[res] = Math.max(0, remaining[res] - 1);
  const text = body === undefined || body === null ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  const headers: Record<string, string> = {
    'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': String(remaining[res]), 'x-ratelimit-reset': String(Math.floor(NOW / 1000) + 3600),
    'x-ratelimit-used': String(5000 - remaining[res]), 'x-ratelimit-resource': res, 'content-type': typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8', ...extra,
  };
  if (req.method.toUpperCase() === 'GET' && status === 200) {
    const etag = etagOf(text);
    headers.etag = etag;
    const inm = Object.entries(req.headers ?? {}).find(([k]) => k.toLowerCase() === 'if-none-match')?.[1];
    if (inm === etag) return { status: 304, headers, body: '' };
  }
  return { status, headers, body: text };
}
const notFound = (req: GhRawRequest) => reply(req, 404, { message: 'Not Found', documentation_url: 'https://docs.github.com/rest' });
const touch = (t: Thing) => { t.updatedAt = nowIso(); };
const pushEvent = (t: Thing, type: string, extra: J = {}) => { t.timeline.push({ __typename: type, id: nid('EV'), createdAt: nowIso(), actor: actor(ME), ...extra }); touch(t); };
const newComment = (t: Thing, body: string): J => {
  const c = { __typename: 'IssueComment', id: nid('IC'), databaseId: seq, author: actor(ME), authorAssociation: 'OWNER', body, bodyHTML: renderMd(body), createdAt: nowIso(), lastEditedAt: null, viewerCanUpdate: true, viewerCanDelete: true, url: `https://github.com/${t.repo}/issues/${t.number}#issuecomment-${seq}` };
  t.timeline.push(c); touch(t);
  return c;
};
const findComment = (db: number): { t: Thing; c: J } | null => {
  for (const t of things) { const c = t.timeline.find((n) => n.__typename === 'IssueComment' && n.databaseId === db); if (c) return { t, c }; }
  return null;
};
const findReviewComment = (db: number): { th: J; c: J } | null => {
  for (const list of threads.values()) for (const th of list) { const c = th.comments.nodes.find((x: J) => x.databaseId === db); if (c) return { th, c }; }
  return null;
};
const reviewComment = (body: string, hunk: string, state: string, reviewId: string): J => ({
  id: nid('PRRC'), databaseId: seq, author: actor(ME), body, bodyHTML: renderMd(body), createdAt: nowIso(), lastEditedAt: null, viewerCanUpdate: true, viewerCanDelete: true,
  diffHunk: hunk, replyTo: null, pullRequestReview: { id: reviewId, state }, url: '',
});
const hunkFor = (t: Thing, path: string, line: number) => { const f = filesFor(t).find((x) => x.filename === path); return f?.patch ? hunkUpTo(f.patch, line) : ''; };
function setLabels(t: Thing, names: string[]) {
  const before = new Set(t.labels);
  for (const n of names) if (!before.has(n)) pushEvent(t, 'LabeledEvent', { label: label(n) });
  for (const n of t.labels) if (!names.includes(n)) pushEvent(t, 'UnlabeledEvent', { label: label(n) });
  t.labels = [...names];
}
function setState(t: Thing, state: 'open' | 'closed', reason?: string) {
  if (state === 'closed' && t.state === 'OPEN') { t.state = 'CLOSED'; t.stateReason = t.kind === 'issue' ? (reason ?? 'completed').toUpperCase() : null; t.closedAt = nowIso(); pushEvent(t, 'ClosedEvent', { stateReason: t.stateReason }); }
  else if (state === 'open' && t.state === 'CLOSED') { t.state = 'OPEN'; t.stateReason = null; t.closedAt = null; pushEvent(t, 'ReopenedEvent'); }
}
function submitPending(t: Thing, event: string, body?: string) {
  const state = event === 'APPROVE' ? 'APPROVED' : event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : 'COMMENTED';
  let n = 0;
  for (const th of threadsFor(t)) for (const c of th.comments.nodes) if (c.pullRequestReview?.state === 'PENDING') { c.pullRequestReview = { id: c.pullRequestReview.id, state }; n++; }
  const r = { __typename: 'PullRequestReview', id: nid('PRR'), databaseId: seq, author: actor(ME), authorAssociation: 'OWNER', state, body: body ?? '', bodyHTML: body ? renderMd(body) : '', submittedAt: nowIso(), createdAt: nowIso(), viewerCanUpdate: true, url: '', comments: { totalCount: n } };
  t.timeline.push(r);
  t.pendingReview = null;
  if (state !== 'COMMENTED') { t.reviews = [...(t.reviews ?? []).filter((x) => x.author !== ME), { author: ME, state }]; t.reviewers = (t.reviewers ?? []).filter((x) => x !== ME); }
  touch(t);
}

// ── GraphQL ─────────────────────────────────────────────────────────────────
function graphql(req: GhRawRequest): GhRawResponse {
  let parsed: { query?: string; variables?: J } = {};
  try { parsed = JSON.parse(req.body ?? '{}'); } catch { /* bad body */ }
  const op = /(query|mutation)\s+(\w+)/.exec(parsed.query ?? '')?.[2] ?? '';
  const v: J = parsed.variables ?? {};
  const i: J = v.i ?? {};
  const ok = (data: J) => reply(req, 200, { data });
  const err = (message: string) => reply(req, 200, { data: null, errors: [{ message, type: 'NOT_FOUND' }] });
  const repoOf = (o: string, r: string) => `${o}/${r}`;
  switch (op) {
    case 'Dashboard': {
      const viewerRepos = REPOS.filter((r) => r.owner === ORG || r.owner === ME).sort((a, b) => a.pushed - b.pushed);
      return ok({
        viewer: {
          login: ME, name: NAMES[ME], avatarUrl: avatar(ME), organizations: { nodes: [{ login: ORG, avatarUrl: avatar(ORG), name: 'Blackgate' }] },
          repositories: { nodes: viewerRepos.map(repoNode) }, starredRepositories: { nodes: REPOS.filter((r) => r.starred).map(repoNode) },
        },
        authored: searchResult(v.a), reviewRequested: searchResult(v.r), assignedPrs: searchResult(v.ap), assignedIssues: searchResult(v.ai), mentions: searchResult(v.m),
      });
    }
    case 'Search': return ok({ search: searchResult(v.q ?? '', v.first ?? 30) });
    case 'Quick': {
      const words = String(v.rq ?? '').split(/\s+/).filter((w) => w && !w.includes(':')).map((w) => w.toLowerCase());
      return ok({ items: searchResult(v.q ?? '', 6), repos: { nodes: REPOS.filter((r) => words.every((w) => `${r.owner}/${r.name} ${r.description}`.toLowerCase().includes(w))).slice(0, 5).map(repoNode) } });
    }
    case 'OwnerRepos': {
      const owner = String(v.owner ?? '');
      const list = REPOS.filter((r) => r.owner.toLowerCase() === owner.toLowerCase());
      if (!list.length && owner.toLowerCase() !== 'ada-dev') return ok({ repositoryOwner: null });
      const isOrg = owner.toLowerCase() === ORG;
      return ok({ repositoryOwner: { __typename: isOrg ? 'Organization' : 'User', login: owner, avatarUrl: avatar(owner), name: isOrg ? 'Blackgate' : NAMES[owner] ?? owner, description: isOrg ? 'Tools for calm, local-first work.' : null, bio: isOrg ? null : 'Building things.', repositories: { totalCount: list.length, nodes: list.map(repoNode) } } });
    }
    case 'PullDetail': {
      const t = find(repoOf(v.owner, v.repo), v.number);
      if (!findRepo(v.owner, v.repo)) return err(`Could not resolve to a Repository with the name '${v.owner}/${v.repo}'.`);
      if (!t || t.kind !== 'pr') return ok({ repository: { ...repoMeta(repoOf(v.owner, v.repo)), pullRequest: null } });
      return ok({ repository: { ...repoMeta(t.repo), pullRequest: pullNode(t) } });
    }
    case 'IssueDetail': {
      if (!findRepo(v.owner, v.repo)) return err(`Could not resolve to a Repository with the name '${v.owner}/${v.repo}'.`);
      const t = find(repoOf(v.owner, v.repo), v.number);
      return ok({ repository: { ...repoMeta(repoOf(v.owner, v.repo)), issueOrPullRequest: !t ? null : t.kind === 'pr' ? { __typename: 'PullRequest' } : issueNode(t) } });
    }
    case 'PullThreads': {
      const t = find(repoOf(v.owner, v.repo), v.number);
      if (!t) return err('Not found');
      const seen = viewed.get(key(t.repo, t.number)) ?? new Set<string>();
      return ok({ repository: { pullRequest: {
        id: nodeId(t),
        reviewThreads: { nodes: threadsFor(t).map((th) => ({ ...th, comments: { nodes: th.comments.nodes.map((c: J) => ({ ...c, reactionGroups: reactionGroups(c.id) })) } })) },
        files: { nodes: filesFor(t).map((f) => ({ path: f.filename, viewerViewedState: seen.has(f.filename) ? 'VIEWED' : 'UNVIEWED' })) },
      } } });
    }
    case 'RepoPickers': return ok({ repository: {
      labels: { nodes: Object.values(LABELS).sort((a, b) => a.name.localeCompare(b.name)) }, milestones: { nodes: MILESTONES },
      assignableUsers: { nodes: [ME, 'ada-dev', 'mika', 'noor'].map((l) => ({ ...actor(l), name: NAMES[l] })) },
    } });
    // ── mutations ──
    case 'Merge': {
      const t = findById(i.pullRequestId);
      if (!t) return err('Pull request not found');
      if (t.number === 47) return reply(req, 200, { data: { mergePullRequest: null }, errors: [{ message: 'Pull Request is not mergeable', type: 'UNPROCESSABLE' }] });
      t.state = 'MERGED'; t.mergedAt = nowIso(); t.mergedBy = ME;
      const oid = sha(`merge${t.number}${Date.now()}`);
      pushEvent(t, 'MergedEvent', { commit: { oid, abbreviatedOid: oid.slice(0, 7) }, mergeRefName: t.base });
      return ok({ mergePullRequest: { pullRequest: { id: i.pullRequestId, merged: true } } });
    }
    case 'Ready': case 'Draft': {
      const t = findById(i.pullRequestId);
      if (!t) return err('Pull request not found');
      t.isDraft = op === 'Draft';
      pushEvent(t, op === 'Draft' ? 'ConvertToDraftEvent' : 'ReadyForReviewEvent');
      return ok({ [op === 'Draft' ? 'convertPullRequestToDraft' : 'markPullRequestReadyForReview']: { pullRequest: { id: i.pullRequestId, isDraft: t.isDraft } } });
    }
    case 'React': case 'Unreact':
      react(i.subjectId, i.content, op === 'React');
      return ok({ [op === 'React' ? 'addReaction' : 'removeReaction']: { reaction: { content: i.content } } });
    case 'StartReview': case 'Review': {
      const t = findById(i.pullRequestId);
      if (!t) return err('Pull request not found');
      if (i.event) { submitPending(t, i.event, i.body); return ok({ addPullRequestReview: { pullRequestReview: { id: nid('PRR'), state: i.event } } }); }
      if (!t.pendingReview) t.pendingReview = `PRR_pending_${t.number}_${++seq}`;
      return ok({ addPullRequestReview: { pullRequestReview: { id: t.pendingReview } } });
    }
    case 'AddThread': {
      const t = i.pullRequestReviewId ? things.find((x) => x.pendingReview === i.pullRequestReviewId) : findById(i.pullRequestId);
      if (!t) return err('Review not found');
      const pending = !!i.pullRequestReviewId;
      const line = i.line ?? 1;
      const th = thread(i.path, line, i.side ?? 'RIGHT', false, [reviewComment(i.body, hunkFor(t, i.path, line), pending ? 'PENDING' : 'COMMENTED', pending ? i.pullRequestReviewId : nid('PRR'))], i.startLine ?? null);
      if (i.subjectType === 'FILE') { th.subjectType = 'FILE'; th.line = null; th.originalLine = null; }
      threadsFor(t).push(th);
      touch(t);
      return ok({ addPullRequestReviewThread: { thread: { id: th.id } } });
    }
    case 'Reply': {
      const f = findThread(i.pullRequestReviewThreadId);
      if (!f) return err('Thread not found');
      const first = f.th.comments.nodes[0];
      const pending = !!(i.pullRequestReviewId ?? f.t.pendingReview);
      const c = reviewComment(i.body, first?.diffHunk ?? '', pending ? 'PENDING' : 'COMMENTED', pending ? (i.pullRequestReviewId ?? f.t.pendingReview) : nid('PRR'));
      c.replyTo = first ? { id: first.id } : null;
      f.th.comments.nodes.push(c);
      touch(f.t);
      return ok({ addPullRequestReviewThreadReply: { comment: { id: c.id } } });
    }
    case 'Submit': {
      const t = things.find((x) => x.pendingReview === i.pullRequestReviewId);
      if (!t) return err('Review not found');
      submitPending(t, i.event, i.body);
      return ok({ submitPullRequestReview: { pullRequestReview: { id: i.pullRequestReviewId, state: i.event } } });
    }
    case 'Discard': {
      const t = things.find((x) => x.pendingReview === i.pullRequestReviewId);
      if (!t) return err('Review not found');
      const list = threadsFor(t);
      for (const th of list) th.comments.nodes = th.comments.nodes.filter((c: J) => c.pullRequestReview?.state !== 'PENDING');
      threads.set(key(t.repo, t.number), list.filter((th) => th.comments.nodes.length));
      t.pendingReview = null;
      return ok({ deletePullRequestReview: { pullRequestReview: { id: i.pullRequestReviewId } } });
    }
    case 'Resolve': case 'Unresolve': {
      const f = findThread(i.threadId);
      if (!f) return err('Thread not found');
      const on = op === 'Resolve';
      Object.assign(f.th, { isResolved: on, isCollapsed: on, viewerCanResolve: !on, viewerCanUnresolve: on, resolvedBy: on ? actor(ME) : null });
      return ok({ [on ? 'resolveReviewThread' : 'unresolveReviewThread']: { thread: { id: i.threadId, isResolved: on } } });
    }
    case 'Viewed': case 'Unviewed': {
      const t = findById(i.pullRequestId);
      if (!t) return err('Pull request not found');
      const k = key(t.repo, t.number);
      const s = viewed.get(k) ?? new Set<string>();
      if (op === 'Viewed') s.add(i.path); else s.delete(i.path);
      viewed.set(k, s);
      return ok({ [op === 'Viewed' ? 'markFileAsViewed' : 'unmarkFileAsViewed']: { clientMutationId: null } });
    }
    default:
      return reply(req, 200, { data: null, errors: [{ message: `Fixture has no operation "${op}"` }] });
  }
}

// ── REST ────────────────────────────────────────────────────────────────────
function restRoute(req: GhRawRequest): GhRawResponse {
  const method = req.method.toUpperCase();
  const [pathOnly = '', qs = ''] = req.path.replace(/^https:\/\/api\.github\.com/, '').split('?', 2) as [string?, string?];
  const params = new URLSearchParams(qs);
  const accept = Object.entries(req.headers ?? {}).find(([k]) => k.toLowerCase() === 'accept')?.[1] ?? '';
  let body: J = {};
  try { body = req.body ? JSON.parse(req.body) : {}; } catch { body = {}; }
  const seg = pathOnly.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  const ok = (b: unknown, status = 200, extra: Record<string, string> = {}) => reply(req, status, b, extra);

  if (pathOnly === '/user') return ok(restUser(ME), 200, { 'x-oauth-scopes': 'repo, read:org, notifications, workflow' });
  if (pathOnly === '/markdown' && method === 'POST') return ok(renderMd(String(body.text ?? '')));
  if (seg[0] === 'notifications') {
    if (method === 'GET' && seg.length === 1) {
      const all = params.get('all') === 'true';
      return ok(notifs.filter((n) => all || n.unread).sort((a, b) => a.min - b.min).map(restNotif));
    }
    if (method === 'PUT') { notifs = notifs.map((n) => ({ ...n, unread: false })); return ok({ message: 'Reset' }, 205); }
    if (seg[1] === 'threads' && seg[2]) {
      if (method === 'PATCH') { notifs = notifs.map((n) => (n.id === seg[2] ? { ...n, unread: false } : n)); return ok('', 205); }
      if (method === 'DELETE') { notifs = notifs.filter((n) => n.id !== seg[2]); return ok('', 204); }
    }
    return notFound(req);
  }
  if (seg[0] === 'user' && seg[1] === 'starred' && seg[2] && seg[3]) {
    const d = findRepo(seg[2], seg[3]);
    if (d) d.starred = method === 'PUT';
    return ok('', 204);
  }
  if (seg[0] !== 'repos' || !seg[1] || !seg[2]) return notFound(req);
  const d = findRepo(seg[1], seg[2]);
  if (!d) return notFound(req);
  const o = d.owner, r = d.name, nwo = `${o}/${r}`;
  const rest = seg.slice(3);
  const [a, b, c, e] = rest;

  if (!a) return method === 'GET' ? ok(repoInfo(d)) : ok(repoInfo(d));
  switch (a) {
    case 'readme': return ok(README_HTML);
    case 'contents': {
      const path = rest.slice(1).join('/');
      if (accept.includes('raw')) return ok(rawText(path), 200, { 'content-type': 'text/plain; charset=utf-8' });
      if (path && isFile(path)) {
        const text = rawText(path);
        return ok({ type: 'file', name: path.split('/').pop(), path, sha: sha(path), size: text.length, download_url: `https://raw.githubusercontent.com/${nwo}/main/${path}`, encoding: 'base64', content: btoa(unescape(encodeURIComponent(text))) });
      }
      return ok(listDir(path, o, r));
    }
    case 'branches': return ok(BRANCHES.map((n) => ({ name: n, commit: { sha: sha(`b${n}`) }, protected: n === 'main' })));
    case 'tags': return ok(TAGS.map((n) => ({ name: n, commit: { sha: sha(`t${n}`) }, zipball_url: `https://api.github.com/repos/${nwo}/zipball/${n}`, tarball_url: `https://api.github.com/repos/${nwo}/tarball/${n}` })));
    case 'releases': return ok(RELEASES);
    case 'commits': {
      if (b) { const idx = COMMIT_MSGS.findIndex((_, k) => sha(`c${k}`) === b || sha(`c${k}`).startsWith(b)); const cm = restCommit(idx >= 0 ? idx : 0, true); if (idx < 0) cm.sha = b; return ok(cm); }
      const page = Number(params.get('page') ?? '1');
      return ok(page > 1 ? [] : COMMIT_MSGS.map((_, k) => restCommit(k)));
    }
    case 'compare': {
      const spec = rest.slice(1).join('/');
      const [baseRef = 'main', headRef = 'main'] = spec.split('...');
      if (baseRef === headRef) return ok({ status: 'identical', ahead_by: 0, behind_by: 0, total_commits: 0, commits: [], files: [], html_url: `https://github.com/${nwo}/compare/${spec}` });
      const commits = [0, 1, 2].map((k) => restCommit(k + 3));
      return ok({ status: 'ahead', ahead_by: 3, behind_by: 1, total_commits: 3, commits, files: PR_FILES.filter((f) => f.patch && !f.filename.includes('generated')).slice(0, 4), html_url: `https://github.com/${nwo}/compare/${spec}` });
    }
    case 'git':
      if (b === 'refs' && method === 'DELETE') return ok('', 204);
      return notFound(req);
    case 'actions': {
      if (b === 'workflows' && !c) return ok({ total_count: WORKFLOWS.length, workflows: WORKFLOWS.map((w) => ({ ...w, html_url: `https://github.com/${nwo}/blob/main/${w.path}` })) });
      if (b === 'workflows' && c && e === 'runs') {
        const wf = WORKFLOWS.find((w) => String(w.id) === c || w.path.endsWith(`/${c}`));
        const list = RUNS.filter((x) => x.wf === wf?.id);
        return ok({ total_count: list.length, workflow_runs: list.map(restRun) });
      }
      if (b === 'runs' && !c) {
        const br = params.get('branch');
        const list = RUNS.filter((x) => !br || x.branch === br).sort((x, y) => x.min - y.min);
        return ok({ total_count: list.length, workflow_runs: list.map(restRun) });
      }
      if (b === 'runs' && c) {
        const def = RUNS.find((x) => String(x.id) === c);
        if (!def) return notFound(req);
        if (!e && method === 'GET') return ok(restRun(def));
        if (e === 'jobs') return ok({ total_count: 3, jobs: jobsFor(def) });
        if (method === 'POST' && (e === 'rerun' || e === 'rerun-failed-jobs')) { const cur = runState.get(def.id); runState.set(def.id, { status: 'queued', conclusion: null, attempt: (cur?.attempt ?? 1) + 1 }); return ok('', 201); }
        if (method === 'POST' && e === 'cancel') { runState.set(def.id, { status: 'completed', conclusion: 'cancelled', attempt: runState.get(def.id)?.attempt ?? 1 }); return ok('', 202); }
      }
      if (b === 'jobs' && c && e === 'logs') return ok(jobLog(Number(c)), 200, { 'content-type': 'text/plain' });
      return notFound(req);
    }
    case 'pulls': {
      if (!b) {
        if (method === 'POST') {
          const n = Math.max(...things.filter((t) => t.repo === nwo).map((t) => t.number), 0) + 1;
          add({ kind: 'pr', repo: nwo, number: n, title: String(body.title ?? 'Untitled'), body: String(body.body ?? ''), bodyHTML: renderMd(String(body.body ?? '')), state: 'OPEN', isDraft: !!body.draft, author: ME, labels: [], assignees: [], milestone: null, createdAt: nowIso(), updatedAt: nowIso(), comments: 0, head: body.head, base: body.base, additions: 42, deletions: 7, changedFiles: 3, reviewers: [], reviews: [], checks: 'pending', timeline: [commitItem(String(body.title ?? 'Work'), ME, 1, 'PENDING')] });
          return ok({ number: n, html_url: `https://github.com/${nwo}/pull/${n}` }, 201);
        }
        return ok(things.filter((t) => t.repo === nwo && t.kind === 'pr').map((t) => ({ number: t.number, title: t.title })));
      }
      if (b === 'comments' && c) {
        const f = findReviewComment(Number(c));
        if (!f) return notFound(req);
        if (method === 'PATCH') { f.c.body = String(body.body ?? ''); f.c.bodyHTML = renderMd(f.c.body); f.c.lastEditedAt = nowIso(); return ok({ id: Number(c), body: f.c.body }); }
        if (method === 'DELETE') { f.th.comments.nodes = f.th.comments.nodes.filter((x: J) => x !== f.c); for (const [k, l] of threads) threads.set(k, l.filter((th) => th.comments.nodes.length)); return ok('', 204); }
        return notFound(req);
      }
      const t = find(nwo, Number(b));
      if (!t || t.kind !== 'pr') return notFound(req);
      if (!c) {
        if (method === 'PATCH') {
          if (body.title !== undefined && body.title !== t.title) { pushEvent(t, 'RenamedTitleEvent', { previousTitle: t.title, currentTitle: body.title }); t.title = body.title; }
          if (body.body !== undefined) { t.body = body.body; t.bodyHTML = renderMd(body.body); }
          if (body.base) t.base = body.base;
          if (body.state === 'open' || body.state === 'closed') setState(t, body.state);
          touch(t);
          return ok({ number: t.number, state: t.state.toLowerCase(), title: t.title });
        }
        return ok({ number: t.number, title: t.title, state: t.state.toLowerCase(), head: { ref: t.head }, base: { ref: t.base } });
      }
      if (c === 'files') return ok(Number(params.get('page') ?? '1') > 1 ? [] : filesFor(t));
      if (c === 'commits') return ok(t.timeline.filter((n) => n.__typename === 'PullRequestCommit').map((n, k) => ({ ...restCommit(k), sha: n.commit.oid, commit: { ...restCommit(k).commit, message: n.commit.messageHeadline, author: { name: n.commit.author.name, date: n.commit.committedDate } }, author: restUser(n.commit.author.user.login) })));
      if (c === 'requested_reviewers') {
        const list: string[] = Array.isArray(body.reviewers) ? body.reviewers : [];
        if (method === 'POST') { for (const l of list) if (!(t.reviewers ?? []).includes(l)) { t.reviewers = [...(t.reviewers ?? []), l]; pushEvent(t, 'ReviewRequestedEvent', { requestedReviewer: actor(l) }); } return ok({ number: t.number }, 201); }
        if (method === 'DELETE') { t.reviewers = (t.reviewers ?? []).filter((x) => !list.includes(x)); for (const l of list) pushEvent(t, 'ReviewRequestRemovedEvent', { requestedReviewer: actor(l) }); return ok({ number: t.number }); }
      }
      if (c === 'comments' && method === 'POST') {
        if (e === 'replies' || rest[4] === 'replies') {
          const f = findReviewComment(Number(rest[3]));
          if (!f) return notFound(req);
          const first = f.th.comments.nodes[0];
          const rc = reviewComment(String(body.body ?? ''), first?.diffHunk ?? '', 'COMMENTED', nid('PRR'));
          rc.replyTo = first ? { id: first.id } : null;
          f.th.comments.nodes.push(rc);
          touch(t);
          return ok({ id: rc.databaseId, body: rc.body }, 201);
        }
        const line = Number(body.line ?? 1);
        const th = thread(String(body.path), line, body.side ?? 'RIGHT', false, [reviewComment(String(body.body ?? ''), hunkFor(t, String(body.path), line), 'COMMENTED', nid('PRR'))], body.start_line ?? null);
        if (body.subject_type === 'file') { th.subjectType = 'FILE'; th.line = null; }
        threadsFor(t).push(th);
        touch(t);
        return ok({ id: th.comments.nodes[0].databaseId, body: body.body }, 201);
      }
      return notFound(req);
    }
    case 'issues': {
      if (!b) {
        if (method === 'POST') {
          const n = Math.max(...things.filter((t) => t.repo === nwo).map((t) => t.number), 0) + 1;
          add({ kind: 'issue', repo: nwo, number: n, title: String(body.title ?? 'Untitled'), body: String(body.body ?? ''), bodyHTML: renderMd(String(body.body ?? '')), state: 'OPEN', author: ME, labels: Array.isArray(body.labels) ? body.labels : [], assignees: Array.isArray(body.assignees) ? body.assignees : [], milestone: MILESTONES.find((m) => m.number === body.milestone) ?? null, createdAt: nowIso(), updatedAt: nowIso(), comments: 0, timeline: [] });
          return ok({ number: n, html_url: `https://github.com/${nwo}/issues/${n}` }, 201);
        }
        return ok([]);
      }
      if (b === 'comments' && c) {
        const f = findComment(Number(c));
        if (!f) return notFound(req);
        if (method === 'PATCH') { f.c.body = String(body.body ?? ''); f.c.bodyHTML = renderMd(f.c.body); f.c.lastEditedAt = nowIso(); touch(f.t); return ok({ id: Number(c), body: f.c.body }); }
        if (method === 'DELETE') { f.t.timeline = f.t.timeline.filter((n) => n !== f.c); touch(f.t); return ok('', 204); }
        return notFound(req);
      }
      const t = find(nwo, Number(b));
      if (!t) return notFound(req);
      if (!c) {
        if (method === 'PATCH') {
          if (body.title !== undefined && body.title !== t.title) { pushEvent(t, 'RenamedTitleEvent', { previousTitle: t.title, currentTitle: body.title }); t.title = body.title; }
          if (body.body !== undefined) { t.body = body.body; t.bodyHTML = renderMd(body.body); }
          if (Array.isArray(body.labels)) setLabels(t, body.labels.map((x: J) => (typeof x === 'string' ? x : x.name)));
          if (Array.isArray(body.assignees)) {
            for (const l of body.assignees) if (!t.assignees.includes(l)) pushEvent(t, 'AssignedEvent', { assignee: actor(l) });
            for (const l of t.assignees) if (!body.assignees.includes(l)) pushEvent(t, 'UnassignedEvent', { assignee: actor(l) });
            t.assignees = [...body.assignees];
          }
          if ('milestone' in body) {
            const m = body.milestone == null ? null : MILESTONES.find((x) => x.number === body.milestone) ?? null;
            if (m) pushEvent(t, 'MilestonedEvent', { milestoneTitle: m.title }); else if (t.milestone) pushEvent(t, 'DemilestonedEvent', { milestoneTitle: t.milestone.title });
            t.milestone = m;
          }
          if (body.state === 'open' || body.state === 'closed') setState(t, body.state, body.state_reason);
          touch(t);
          return ok({ number: t.number, state: t.state.toLowerCase(), title: t.title });
        }
        return ok({ number: t.number, title: t.title, state: t.state.toLowerCase() });
      }
      if (c === 'comments') {
        if (method === 'POST') { const cm = newComment(t, String(body.body ?? '')); return ok({ id: cm.databaseId, node_id: cm.id, html_url: cm.url }, 201); }
        return ok(t.timeline.filter((n) => n.__typename === 'IssueComment'));
      }
      if (c === 'labels') {
        const names: string[] = (Array.isArray(body) ? body : Array.isArray(body.labels) ? body.labels : []).map((x: J) => (typeof x === 'string' ? x : x.name));
        if (method === 'PUT') setLabels(t, names);
        else if (method === 'POST') setLabels(t, [...new Set([...t.labels, ...names])]);
        else if (method === 'DELETE') setLabels(t, e ? t.labels.filter((l) => l !== e) : []);
        return ok(t.labels.map(label));
      }
      if (c === 'assignees') {
        const list: string[] = Array.isArray(body.assignees) ? body.assignees : [];
        if (method === 'POST') for (const l of list) if (!t.assignees.includes(l)) { t.assignees.push(l); pushEvent(t, 'AssignedEvent', { assignee: actor(l) }); }
        if (method === 'DELETE') { for (const l of list) if (t.assignees.includes(l)) pushEvent(t, 'UnassignedEvent', { assignee: actor(l) }); t.assignees = t.assignees.filter((x) => !list.includes(x)); }
        return ok({ number: t.number, assignees: t.assignees.map(restUser) }, method === 'POST' ? 201 : 200);
      }
      return notFound(req);
    }
    default:
      if (method !== 'GET') return ok({}, method === 'DELETE' ? 204 : 200);
      return notFound(req);
  }
}

export async function respond(req: GhRawRequest): Promise<GhRawResponse> {
  await sleep(60 + Math.random() * 40);
  try {
    return req.path === '/graphql' || req.path === 'https://api.github.com/graphql' ? graphql(req) : restRoute(req);
  } catch (e) {
    return reply(req, 500, { message: `Fixture error: ${e instanceof Error ? e.message : String(e)}` });
  }
}

export async function download(path: string): Promise<Uint8Array> {
  await sleep(120);
  const m = /\/actions\/jobs\/(\d+)\/logs/.exec(path);
  if (m) return new TextEncoder().encode(jobLog(Number(m[1])));
  const c = /\/repos\/[^/]+\/[^/]+\/contents\/([^?]+)/.exec(path);
  if (c) return new TextEncoder().encode(rawText(decodeURIComponent(c[1]!)));
  return new TextEncoder().encode(`Sample download for ${path}\n`);
}
