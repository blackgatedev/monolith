// GitHub view routing. Internal locations are github.com paths ("owner/repo/pull/12/files"), so deep links,
// "open on github.com" and back/forward are all the same string. Pure: no React, no store.

export type PullTab = 'conversation' | 'commits' | 'checks' | 'files';
export type HomeTab = 'overview' | 'pulls' | 'issues' | 'inbox' | 'repos';

export type GhRoute =
  | { v: 'home'; tab: HomeTab; q?: string }
  | { v: 'owner'; owner: string }
  | { v: 'search'; q: string }
  | { v: 'code'; owner: string; repo: string; ref?: string; path?: string; blob?: boolean }
  | { v: 'pulls'; owner: string; repo: string; q?: string }
  | { v: 'pull'; owner: string; repo: string; number: number; tab: PullTab }
  | { v: 'issues'; owner: string; repo: string; q?: string }
  | { v: 'issue'; owner: string; repo: string; number: number }
  | { v: 'newIssue'; owner: string; repo: string }
  | { v: 'commits'; owner: string; repo: string; ref?: string }
  | { v: 'commit'; owner: string; repo: string; sha: string }
  | { v: 'compare'; owner: string; repo: string; base?: string; head?: string }
  | { v: 'actions'; owner: string; repo: string; workflow?: string }
  | { v: 'run'; owner: string; repo: string; runId: number; jobId?: number }
  | { v: 'releases'; owner: string; repo: string }
  | { v: 'branches'; owner: string; repo: string }
  | { v: 'tags'; owner: string; repo: string };

export type RepoRoute = Extract<GhRoute, { owner: string; repo: string }>;

const enc = (s: string) => encodeURIComponent(s);
/** Refs may contain "/": keep them in one segment. Paths keep their slashes. */
const encRef = (s: string) => encodeURIComponent(s);
const encPath = (p: string) => p.split('/').filter(Boolean).map(enc).join('/');
const dec = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

const RESERVED_OWNERS = new Set(['settings', 'login', 'logout', 'marketplace', 'explore', 'topics', 'sponsors', 'features', 'about', 'pricing', 'new', 'codespaces', 'orgs', 'apps']);

/** github.com path (optionally with ?query) → route. Unknown shapes fall back to the closest view. */
export function parseGhPath(raw: string): GhRoute {
  const [pathPart = '', queryPart = ''] = raw.replace(/^\/+/, '').split('?', 2) as [string?, string?];
  const params = new URLSearchParams(queryPart);
  const q = params.get('q') ?? undefined;
  const seg = pathPart.split('/').filter(Boolean).map(dec);
  if (!seg.length) return { v: 'home', tab: (params.get('tab') as HomeTab | null) ?? 'overview', q };
  const [a, b, c, d, ...rest] = seg;
  if (seg.length === 1) {
    if (a === 'pulls') return { v: 'home', tab: 'pulls', q };
    if (a === 'issues') return { v: 'home', tab: 'issues', q };
    if (a === 'notifications') return { v: 'home', tab: 'inbox' };
    if (a === 'search') return { v: 'search', q: q ?? '' };
    if (a === 'repositories' || a === 'repos') return { v: 'home', tab: 'repos' };
    return { v: 'owner', owner: a! };
  }
  if (a === 'orgs' && b) return { v: 'owner', owner: b };
  const owner = a!, repo = (b ?? '').replace(/\.git$/, '');
  if (!c) return { v: 'code', owner, repo };
  switch (c) {
    case 'pulls': return { v: 'pulls', owner, repo, q };
    case 'pull': {
      const n = Number(d);
      if (!Number.isFinite(n) || n <= 0) return { v: 'pulls', owner, repo };
      const t = rest[0];
      const tab: PullTab = t === 'files' ? 'files' : t === 'commits' ? 'commits' : t === 'checks' ? 'checks' : 'conversation';
      return { v: 'pull', owner, repo, number: n, tab };
    }
    case 'issues': {
      if (d === 'new') return { v: 'newIssue', owner, repo };
      const n = Number(d);
      return d && Number.isFinite(n) && n > 0 ? { v: 'issue', owner, repo, number: n } : { v: 'issues', owner, repo, q };
    }
    case 'tree': case 'blob': {
      if (!d) return { v: 'code', owner, repo };
      const path = rest.join('/');
      return { v: 'code', owner, repo, ref: d, path: path || undefined, blob: c === 'blob' && !!path };
    }
    case 'commits': return { v: 'commits', owner, repo, ref: d };
    case 'commit': return d ? { v: 'commit', owner, repo, sha: d } : { v: 'commits', owner, repo };
    case 'compare': {
      if (!d) return { v: 'compare', owner, repo };
      const spec = [d, ...rest].join('/');
      const i = spec.indexOf('...');
      if (i < 0) return { v: 'compare', owner, repo, head: spec };
      return { v: 'compare', owner, repo, base: spec.slice(0, i) || undefined, head: spec.slice(i + 3) || undefined };
    }
    case 'actions': {
      if (d === 'runs' && rest[0]) {
        const runId = Number(rest[0]);
        const jobId = rest[1] === 'job' && rest[2] ? Number(rest[2]) : undefined;
        if (Number.isFinite(runId)) return { v: 'run', owner, repo, runId, jobId: jobId && Number.isFinite(jobId) ? jobId : undefined };
      }
      if (d === 'workflows' && rest[0]) return { v: 'actions', owner, repo, workflow: rest[0] };
      return { v: 'actions', owner, repo };
    }
    case 'releases': return { v: 'releases', owner, repo };
    case 'branches': return { v: 'branches', owner, repo };
    case 'tags': return { v: 'tags', owner, repo };
    default: return { v: 'code', owner, repo };
  }
}

/** Route → github.com path (no leading slash). Inverse of parseGhPath for every route it produces. */
export function ghPath(r: GhRoute): string {
  const qs = (q?: string) => (q ? `?q=${enc(q)}` : '');
  switch (r.v) {
    case 'home':
      return r.tab === 'pulls' ? `pulls${qs(r.q)}` : r.tab === 'issues' ? `issues${qs(r.q)}` : r.tab === 'inbox' ? 'notifications' : r.tab === 'repos' ? 'repositories' : '';
    case 'owner': return enc(r.owner);
    case 'search': return `search${qs(r.q)}`;
    default: break;
  }
  const base = `${enc(r.owner)}/${enc(r.repo)}`;
  switch (r.v) {
    case 'code':
      if (!r.ref && !r.path) return base;
      return `${base}/${r.blob ? 'blob' : 'tree'}/${encRef(r.ref ?? 'HEAD')}${r.path ? `/${encPath(r.path)}` : ''}`;
    case 'pulls': return `${base}/pulls${qs(r.q)}`;
    case 'pull': return `${base}/pull/${r.number}${r.tab === 'conversation' ? '' : `/${r.tab}`}`;
    case 'issues': return `${base}/issues${qs(r.q)}`;
    case 'issue': return `${base}/issues/${r.number}`;
    case 'newIssue': return `${base}/issues/new`;
    case 'commits': return `${base}/commits${r.ref ? `/${encRef(r.ref)}` : ''}`;
    case 'commit': return `${base}/commit/${enc(r.sha)}`;
    case 'compare': return `${base}/compare${r.base || r.head ? `/${r.base ? `${encRef(r.base)}...` : ''}${encRef(r.head ?? '')}` : ''}`;
    case 'actions': return `${base}/actions${r.workflow ? `/workflows/${enc(r.workflow)}` : ''}`;
    case 'run': return `${base}/actions/runs/${r.runId}${r.jobId ? `/job/${r.jobId}` : ''}`;
    case 'releases': return `${base}/releases`;
    case 'branches': return `${base}/branches`;
    case 'tags': return `${base}/tags`;
  }
}

/** Accepts https://github.com/…, github.com/…, www.github.com/… (and `owner/repo#12`). Returns the internal path or null. */
export function parseGitHubUrl(input: string): string | null {
  const s = input.trim();
  const short = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})#(\d+)$/.exec(s);
  if (short) return `${short[1]}/${short[2]}/issues/${short[3]}`;
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`); } catch { return null; }
  const host = url.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') return null;
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const first = url.pathname.split('/').filter(Boolean)[0];
  if (first && RESERVED_OWNERS.has(first.toLowerCase()) && first.toLowerCase() !== 'orgs') return null;
  const path = url.pathname.replace(/^\/+|\/+$/g, '');
  const q = url.searchParams.get('q');
  // a PR's "issues/N" URL redirects to "pull/N" on github.com; we resolve that in the view
  return `${path}${q ? `?q=${enc(q)}` : ''}`;
}

export const webUrl = (path: string) => `https://github.com/${path.replace(/^\/+/, '')}`;

/** api.github.com subject URL (notifications) → internal path. */
export function apiUrlToPath(api: string | null | undefined): string | null {
  if (!api) return null;
  const m = /^https:\/\/api\.github\.com\/repos\/([^/]+)\/([^/]+)\/(pulls|issues|commits|releases)\/([^/?#]+)/.exec(api);
  if (!m) {
    const r = /^https:\/\/api\.github\.com\/repos\/([^/]+)\/([^/]+)\/?$/.exec(api);
    return r ? `${r[1]}/${r[2]}` : null;
  }
  const [, o, r, kind, id] = m;
  if (kind === 'pulls') return `${o}/${r}/pull/${id}`;
  if (kind === 'issues') return `${o}/${r}/issues/${id}`;
  if (kind === 'commits') return `${o}/${r}/commit/${id}`;
  return `${o}/${r}/releases`;
}

export function repoOf(r: GhRoute): { owner: string; repo: string } | null {
  return 'repo' in r && 'owner' in r ? { owner: r.owner, repo: r.repo } : null;
}
