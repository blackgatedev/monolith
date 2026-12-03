// GitHub client + mutations against a mocked fetch (never the real API).
// Run: npx tsx --tsconfig desktop/tsconfig.json desktop/src/integrations/github/client.test.ts
import './client.test.env';
import { bridge } from '@/lib/bridge';
import { setTransportMode } from './transport';
import { rest, restFull, gql, optimistic, peek, revalidate, useRateLimit, GhError, nextLink } from './client';
import { api } from './api';

let failures = 0, passed = 0;
const check = (c: unknown, msg: string) => { if (!c) { failures++; console.log(`✗ ${msg}`); } else { passed++; console.log(`✓ ${msg}`); } };

interface Call { url: string; method: string; headers: Record<string, string>; body: unknown }
const calls: Call[] = [];
let respond: (c: Call) => { status: number; body?: unknown; headers?: Record<string, string> } = () => ({ status: 200, body: {} });

globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((v, k) => { headers[k] = v; });
  const c: Call = { url: String(input), method: init?.method ?? 'GET', headers, body: init?.body ? JSON.parse(String(init.body)) : undefined };
  calls.push(c);
  const r = respond(c);
  const body = r.status === 304 || r.body === undefined ? null : typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
  return new Response(body, { status: r.status, headers: { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '4321', 'x-ratelimit-reset': '1900000000', 'x-ratelimit-resource': 'core', ...(r.headers ?? {}) } });
}) as typeof fetch;

const TOKEN = 'ghp_TESTTOKEN0000000000000000000000000000';
(bridge.secrets as { get: (k: string) => Promise<string | null> }).get = async () => TOKEN;
setTransportMode('web');
const last = () => calls[calls.length - 1]!;

async function main() {
  // ── REST + ETag ──
  respond = (c) => (c.headers['if-none-match'] === '"v1"' ? { status: 304, headers: { etag: '"v1"' } } : { status: 200, body: { login: 'john' }, headers: { etag: '"v1"' } });
  const a = await rest<{ login: string }>('/user');
  check(a.login === 'john', 'GET parses JSON');
  check(last().headers.authorization === `Bearer ${TOKEN}`, 'token sent as bearer (web transport)');
  check(last().url === 'https://api.github.com/user', 'api.github.com base');
  const b = await restFull<{ login: string }>('/user');
  check(last().headers['if-none-match'] === '"v1"', 'second GET is conditional (If-None-Match)');
  check(b.status === 200 && b.data.login === 'john', '304 serves the cached body');
  check(useRateLimit.getState().core?.remaining === 4321, 'rate limit tracked from headers');

  // ── errors ──
  respond = () => ({ status: 422, body: { message: 'Validation Failed', errors: [{ message: 'A pull request already exists' }] } });
  try { await rest('/repos/blackgatedev/monolith/pulls', { method: 'POST', body: {} }); check(false, '422 throws'); }
  catch (e) { check(e instanceof GhError && e.status === 422 && e.message.includes('already exists'), '422 → readable GhError'); }
  respond = () => ({ status: 401, body: { message: 'Bad credentials' } });
  try { await rest('/user'); check(false, '401 throws'); } catch (e) { check((e as Error).message.includes('Sign in again'), '401 → sign-in hint'); }

  // ── GraphQL ──
  respond = () => ({ status: 200, body: { data: { viewer: { login: 'john' } } }, headers: { 'x-ratelimit-resource': 'graphql' } });
  const v = await gql<{ viewer: { login: string } }>('query V { viewer { login } }');
  check(v.viewer.login === 'john' && last().url.endsWith('/graphql') && last().method === 'POST', 'GraphQL POST /graphql');
  respond = () => ({ status: 200, body: { errors: [{ message: 'Could not resolve to a Repository' }] } });
  try { await gql('query X { x }'); check(false, 'GraphQL errors throw'); } catch (e) { check((e as Error).message.includes('Could not resolve'), 'GraphQL errors surface'); }

  // ── mutations (request shapes) ──
  respond = () => ({ status: 200, body: { data: { mergePullRequest: { pullRequest: { id: 'PR_1', merged: true } } } } });
  await api.mergePull('PR_1', 'SQUASH', 'Title (#1)', undefined, 'abc123');
  const mb = last().body as { query: string; variables: { i: Record<string, unknown> } };
  check(mb.query.includes('mergePullRequest') && mb.variables.i.mergeMethod === 'SQUASH' && mb.variables.i.expectedHeadOid === 'abc123' && mb.variables.i.commitHeadline === 'Title (#1)', 'merge: method, headline and expected head');
  await api.submitReview('PRR_9', 'APPROVE', 'LGTM');
  const sb = last().body as { query: string; variables: { i: Record<string, unknown> } };
  check(sb.query.includes('submitPullRequestReview') && sb.variables.i.event === 'APPROVE' && sb.variables.i.body === 'LGTM', 'submit review: approve with body');
  await api.addThread({ pullRequestReviewId: 'PRR_9', path: 'src/a.ts', body: 'nit', line: 12, side: 'RIGHT', startLine: 10, startSide: 'RIGHT' });
  const tb = last().body as { variables: { i: Record<string, unknown> } };
  check(tb.variables.i.line === 12 && tb.variables.i.startLine === 10 && tb.variables.i.path === 'src/a.ts', 'pending thread: multi-line range');
  await api.resolveThread('T_1', true);
  check((last().body as { query: string }).query.includes('resolveReviewThread'), 'resolve thread');
  await api.resolveThread('T_1', false);
  check((last().body as { query: string }).query.includes('unresolveReviewThread'), 'unresolve thread');
  await api.react('C_1', 'HEART', false);
  check((last().body as { query: string }).query.includes('removeReaction'), 'remove reaction');
  await api.markViewed('PR_1', 'src/a.ts', true);
  check((last().body as { query: string }).query.includes('markFileAsViewed'), 'mark file viewed');

  respond = () => ({ status: 200, body: {} });
  await api.updateIssue('blackgatedev', 'monolith', 41, { state: 'closed', state_reason: 'not_planned' });
  check(last().method === 'PATCH' && last().url.endsWith('/repos/blackgatedev/monolith/issues/41') && (last().body as { state_reason: string }).state_reason === 'not_planned', 'close issue as not planned');
  await api.updateIssue('blackgatedev', 'monolith', 41, { labels: ['bug', 'good first issue'] });
  check(JSON.stringify((last().body as { labels: string[] }).labels) === '["bug","good first issue"]', 'set labels');
  respond = () => ({ status: 204 });
  await api.deleteBranch('blackgatedev', 'monolith', 'feature/diff viewer');
  check(last().method === 'DELETE' && last().url.endsWith('/git/refs/heads/feature/diff%20viewer'), 'delete branch keeps slashes, encodes segments');
  respond = () => ({ status: 201, body: { id: 1 } });
  await api.reviewComment('blackgatedev', 'monolith', 42, { body: 'x', commit_id: 'abc', path: 'a.ts', line: 3, side: 'LEFT' });
  check((last().body as { side: string; line: number }).side === 'LEFT' && (last().body as { line: number }).line === 3, 'single review comment on the old side');
  await api.requestReviewers('blackgatedev', 'monolith', 42, ['ada-dev']);
  check(last().url.endsWith('/pulls/42/requested_reviewers') && last().method === 'POST', 'request reviewers');

  // ── optimistic updates ──
  await revalidate('t:pr', async () => ({ title: 'Old' }));
  respond = () => ({ status: 500, body: { message: 'boom' } });
  let threw = false;
  try {
    await optimistic([{ key: 't:pr', fn: ((cur: { title: string }) => ({ ...cur, title: 'New' })) as never }], async () => {
      check(peek<{ title: string }>('t:pr')?.title === 'New', 'optimistic value visible while in flight');
      await rest('/repos/blackgatedev/monolith/pulls/1', { method: 'PATCH', body: { title: 'New' } });
    });
  } catch { threw = true; }
  check(threw && peek<{ title: string }>('t:pr')?.title === 'Old', 'failed mutation rolls back');
  respond = () => ({ status: 200, body: {} });
  await optimistic([{ key: 't:pr', fn: ((cur: { title: string }) => ({ ...cur, title: 'New' })) as never }], () => rest('/repos/blackgatedev/monolith/pulls/1', { method: 'PATCH', body: { title: 'New' } }));
  check(peek<{ title: string }>('t:pr')?.title === 'New', 'successful mutation keeps the value');

  check(nextLink('<https://api.github.com/repos/a/b/pulls?page=2>; rel="next", <https://api.github.com/repos/a/b/pulls?page=5>; rel="last"') === '/repos/a/b/pulls?page=2', 'Link rel=next');
  check(nextLink('<https://api.github.com/x?page=1>; rel="prev"') === null, 'no next link');
  check(!calls.some((c) => !c.url.startsWith('https://api.github.com/')), 'every request went to the mocked api.github.com');

  console.log(`\n${passed} passed, ${failures} failed`);
  if (failures) process.exit(1);
}
void main();
