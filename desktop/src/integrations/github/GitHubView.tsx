// The GitHub view (lazy chunk): auth gate, header (crumbs, repo tabs, jump box), routed sub-views, rate limit.
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUpRight, Code2, GitPullRequest, CircleDot, PlayCircle, GitCommitHorizontal, Tag, Search, RefreshCw, Lock } from 'lucide-react';
import { useRoute } from '@/store';
import { bridge } from '@/lib/bridge';
import { Tooltip } from '@/ui/Tooltip';
import { initGitHubAuth, useGhAuth } from './auth';
import { ghPath, parseGhPath, parseGitHubUrl, webUrl, type GhRoute } from './route';
import { goGh } from './nav';
import { useRateLimit, invalidate, useGh } from './client';
import { api } from './api';
import { EASE, GitHubMark, GhAvatar, Spinner } from './ui';
import { SignIn } from './SignIn';
import './github.css';

const Home = lazy(() => import('./views/Home'));
const PullView = lazy(() => import('./views/Pull'));
const IssueView = lazy(() => import('./views/Issue'));
const NewIssue = lazy(() => import('./views/Issue').then((m) => ({ default: m.NewIssue })));
const RepoLists = lazy(() => import('./views/Lists'));
const Code = lazy(() => import('./views/Code'));
const Commits = lazy(() => import('./views/Commits'));
const CommitView = lazy(() => import('./views/Commits').then((m) => ({ default: m.CommitView })));
const Compare = lazy(() => import('./views/Commits').then((m) => ({ default: m.Compare })));
const Actions = lazy(() => import('./views/Actions'));
const RunView = lazy(() => import('./views/Actions').then((m) => ({ default: m.RunView })));
const Refs = lazy(() => import('./views/Refs'));
const OwnerView = lazy(() => import('./views/Home').then((m) => ({ default: m.OwnerView })));
const SearchView = lazy(() => import('./views/Home').then((m) => ({ default: m.SearchView })));

export function GitHubView() {
  const status = useGhAuth((s) => s.status);
  useEffect(() => { void initGitHubAuth(); }, []);
  const route = useRoute();
  const path = route.name === 'github' ? route.path ?? '' : '';
  const gh = useMemo(() => parseGhPath(path), [path]);

  if (status === 'unknown') return <div className="ghx ghx-center"><Spinner size={18} /></div>;
  if (status === 'signedOut') return <div className="ghx"><div className="ghx-scroll"><SignIn /></div></div>;
  return (
    <div className="ghx">
      <Header gh={gh} />
      <div className="ghx-body">
        <Suspense fallback={<div className="ghx-center"><Spinner size={16} /></div>}>
          <Routed gh={gh} path={path} />
        </Suspense>
      </div>
      <RateCorner />
    </div>
  );
}
export default GitHubView;

function Routed({ gh, path }: { gh: GhRoute; path: string }) {
  // repo-level views share a key so tab switches inside a PR don't remount the page
  const key = gh.v === 'pull' ? `pull:${gh.owner}/${gh.repo}/${gh.number}` : gh.v === 'code' ? `code:${gh.owner}/${gh.repo}` : gh.v === 'home' ? 'home' : path.split('?')[0];
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.div key={key} className="ghx-route"
        initial={{ opacity: 0, transform: 'translateY(6px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }}
        exit={{ opacity: 0, transition: { duration: 0.12 } }} transition={{ duration: 0.28, ease: EASE }}>
        {view(gh)}
      </motion.div>
    </AnimatePresence>
  );
}

function view(gh: GhRoute) {
  switch (gh.v) {
    case 'home': return <Home tab={gh.tab} q={gh.q} />;
    case 'owner': return <OwnerView owner={gh.owner} />;
    case 'search': return <SearchView q={gh.q} />;
    case 'pull': return <PullView r={gh} />;
    case 'issue': return <IssueView r={gh} />;
    case 'newIssue': return <NewIssue owner={gh.owner} repo={gh.repo} />;
    case 'pulls': case 'issues': return <RepoLists r={gh} />;
    case 'code': return <Code r={gh} />;
    case 'commits': return <Commits r={gh} />;
    case 'commit': return <CommitView r={gh} />;
    case 'compare': return <Compare r={gh} />;
    case 'actions': return <Actions r={gh} />;
    case 'run': return <RunView r={gh} />;
    case 'releases': case 'branches': case 'tags': return <Refs r={gh} />;
  }
}

// ── Header ──────────────────────────────────────────────────────────────────
const REPO_TABS = [
  { v: 'code', label: 'Code', icon: Code2 },
  { v: 'pulls', label: 'Pull requests', icon: GitPullRequest },
  { v: 'issues', label: 'Issues', icon: CircleDot },
  { v: 'actions', label: 'Actions', icon: PlayCircle },
  { v: 'commits', label: 'Commits', icon: GitCommitHorizontal },
  { v: 'releases', label: 'Releases', icon: Tag },
] as const;

function tabOf(gh: GhRoute): string {
  switch (gh.v) {
    case 'pull': case 'pulls': case 'compare': return 'pulls';
    case 'issue': case 'issues': case 'newIssue': return 'issues';
    case 'run': case 'actions': return 'actions';
    case 'commit': case 'commits': return 'commits';
    case 'releases': case 'tags': case 'branches': return 'releases';
    default: return 'code';
  }
}

function Header({ gh }: { gh: GhRoute }) {
  const viewer = useGhAuth((s) => s.viewer);
  const repo = 'repo' in gh ? { owner: gh.owner, repo: gh.repo } : null;
  const info = useGh(repo ? `repo:${repo.owner}/${repo.repo}`.toLowerCase() : null, () => api.repo(repo!.owner, repo!.repo), { staleMs: 120_000 });
  const cur = tabOf(gh);
  const [spin, setSpin] = useState(false);
  const refresh = () => { setSpin(true); invalidate(''); setTimeout(() => setSpin(false), 600); };
  return (
    <header className="ghx-head">
      <div className="ghx-head-row">
        <nav className="ghx-crumbs" aria-label="Location">
          <button className="ghx-crumb home" onClick={() => goGh('')} title="GitHub home"><GitHubMark size={16} /></button>
          {repo ? (
            <>
              <span className="ghx-sep">/</span>
              <button className="ghx-crumb" onClick={() => goGh(repo.owner)}>{repo.owner}</button>
              <span className="ghx-sep">/</span>
              <button className="ghx-crumb strong" onClick={() => goGh(`${repo.owner}/${repo.repo}`)}>{repo.repo}</button>
              {info.data?.private && <span className="ghx-chip"><Lock size={10} strokeWidth={2} />Private</span>}
            </>
          ) : gh.v === 'owner' ? (
            <><span className="ghx-sep">/</span><span className="ghx-crumb strong">{gh.owner}</span></>
          ) : (
            <span className="ghx-crumb strong plain">GitHub</span>
          )}
        </nav>
        <div className="ghx-head-right">
          <JumpBox gh={gh} />
          <Tooltip content="Refresh">
            <button className="ghx-icon" onClick={refresh} aria-label="Refresh"><RefreshCw size={14} strokeWidth={1.7} className={spin ? 'ghx-spin-once' : ''} /></button>
          </Tooltip>
          <Tooltip content="Open on github.com">
            <button className="ghx-icon" onClick={() => void bridge.win.openExternal(webUrl(ghPath(gh)))} aria-label="Open on github.com"><ArrowUpRight size={15} strokeWidth={1.7} /></button>
          </Tooltip>
          {viewer && <button className="ghx-me" onClick={() => goGh(viewer.login)} title={`@${viewer.login}`}><GhAvatar src={viewer.avatarUrl} login={viewer.login} size={22} /></button>}
        </div>
      </div>
      {repo && (
        <nav className="ghx-tabs" aria-label="Repository">
          {REPO_TABS.filter((t) => t.v !== 'issues' || info.data?.has_issues !== false).map((t) => {
            const I = t.icon;
            const on = cur === t.v;
            return (
              <button key={t.v} className={`ghx-tab ${on ? 'on' : ''}`} onClick={() => goGh(ghPath({ v: t.v, owner: repo.owner, repo: repo.repo } as GhRoute))}>
                <I size={14} strokeWidth={1.7} />{t.label}
                {t.v === 'issues' && info.data && info.data.open_issues_count > 0 && <span className="ghx-count">{info.data.open_issues_count}</span>}
                {on && <motion.span layoutId="ghx-tab-line" className="ghx-tab-line" transition={{ duration: 0.28, ease: EASE }} />}
              </button>
            );
          })}
        </nav>
      )}
    </header>
  );
}

/** Search or paste a github.com URL. Scoped to the repo when inside one. */
function JumpBox({ gh }: { gh: GhRoute }) {
  const [v, setV] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const repo = 'repo' in gh ? `${gh.owner}/${gh.repo}` : null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && !(e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) { e.preventDefault(); ref.current?.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const submit = () => {
    const s = v.trim();
    if (!s) return;
    const url = parseGitHubUrl(s);
    if (url !== null && (s.includes('github.com') || /#\d+$/.test(s))) { goGh(url); setV(''); ref.current?.blur(); return; }
    if (/^#?\d+$/.test(s) && repo) { goGh(`${repo}/issues/${s.replace('#', '')}`); setV(''); return; }
    if (/^[\w.-]+\/[\w.-]+$/.test(s)) { goGh(s); setV(''); return; }
    goGh(`search?q=${encodeURIComponent(repo ? `repo:${repo} ${s}` : s)}`);
    setV('');
    ref.current?.blur();
  };
  return (
    <label className="ghx-jump">
      <Search size={13} strokeWidth={1.8} />
      <input ref={ref} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') { setV(''); ref.current?.blur(); } }}
        placeholder={repo ? `Search ${repo} or paste a link` : 'Search GitHub or paste a link'} />
      <kbd>/</kbd>
    </label>
  );
}

function RateCorner() {
  const { core, graphql } = useRateLimit();
  const r = graphql && core ? (graphql.remaining / graphql.limit < core.remaining / core.limit ? graphql : core) : graphql ?? core;
  if (!r) return null;
  const low = r.remaining / r.limit < 0.1;
  const mins = Math.max(0, Math.round((r.reset - Date.now()) / 60_000));
  return (
    <div className={`ghx-rate ${low ? 'low' : ''}`} title={`REST ${core ? `${core.remaining}/${core.limit}` : '–'} · GraphQL ${graphql ? `${graphql.remaining}/${graphql.limit}` : '–'}`}>
      {r.remaining.toLocaleString()} / {r.limit.toLocaleString()} · resets {mins ? `in ${mins}m` : 'soon'}
    </div>
  );
}
