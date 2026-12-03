// Commits list, commit detail (diff) and compare branches → create a pull request.
import { useMemo, useRef, useState } from 'react';
import { GitCommitHorizontal, GitBranch, ArrowLeft, ChevronDown, GitPullRequest, Copy, ExternalLink, GitCompare } from 'lucide-react';
import { bridge } from '@/lib/bridge';
import { toast } from '@/ui/Toast';
import { api, type RestCommit } from '../api';
import { useGh, invalidate } from '../client';
import { ghPath } from '../route';
import { goGh } from '../nav';
import { Composer } from '../markdown';
import { Diffstat, Empty, ErrorState, GhAvatar, Picker, RelTime, SkeletonRows, Spinner, type PickItem } from '../ui';
import { DiffFiles } from './Files';
import { CommitRows } from './Pull';
import { useRepoInfo } from './shared';

export default function Commits({ r }: { r: { owner: string; repo: string; ref?: string } }) {
  const { owner, repo } = r;
  const info = useRepoInfo(owner, repo);
  const ref = r.ref ?? info.data?.default_branch;
  const [pages, setPages] = useState<RestCommit[][]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const first = useGh(ref ? `commits:${owner}/${repo}/${ref}`.toLowerCase() : null, () => api.commits(owner, repo, ref), { staleMs: 30_000 });
  const all = useMemo(() => [...(first.data ?? []), ...pages.flat()], [first.data, pages]);
  const more = async () => {
    setLoadingMore(true);
    try { const next = await api.commits(owner, repo, ref, pages.length + 2); setPages((p) => [...p, next]); } finally { setLoadingMore(false); }
  };
  const byDay = useMemo(() => {
    const m = new Map<string, RestCommit[]>();
    for (const c of all) {
      const d = new Date(c.commit.author?.date ?? c.commit.committer?.date ?? 0).toDateString();
      m.set(d, [...(m.get(d) ?? []), c]);
    }
    return [...m];
  }, [all]);
  const lastPageFull = (pages[pages.length - 1] ?? first.data ?? []).length >= 40;
  return (
    <div className="ghx-scroll">
      <div className="ghx-page">
        <div className="ghx-code-bar">
          {info.data && <BranchPick owner={owner} repo={repo} value={ref ?? ''} onPick={(b) => goGh(ghPath({ v: 'commits', owner, repo, ref: b }))} />}
          <span className="ghx-grow" />
          <button className="ghx-fbtn" onClick={() => goGh(`${owner}/${repo}/compare`)}><GitCompare size={13} />Compare</button>
        </div>
        {first.error && !first.data ? <ErrorState error={first.error} retry={() => void first.refresh()} /> : !first.data ? <SkeletonRows n={8} h={52} /> : !all.length ? <Empty icon={GitCommitHorizontal} title="No commits" /> : (
          <>
            {byDay.map(([day, list]) => (
              <section key={day} className="ghx-section">
                <header className="ghx-section-head"><GitCommitHorizontal size={14} strokeWidth={1.7} /><h2>Commits on {new Date(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</h2></header>
                <CommitRows owner={owner} repo={repo} commits={list} />
              </section>
            ))}
            {lastPageFull && <button className="ghx-more" onClick={() => void more()} disabled={loadingMore}>{loadingMore ? <Spinner /> : 'Older commits'}</button>}
          </>
        )}
      </div>
    </div>
  );
}

export function BranchPick({ owner, repo, value, onPick, label }: { owner: string; repo: string; value: string; onPick: (b: string) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const br = useGh(open ? `branches:${owner}/${repo}`.toLowerCase() : null, () => api.branches(owner, repo), { staleMs: 60_000 });
  const items: PickItem[] = (br.data ?? []).map((b) => ({ id: b.name, label: b.name, sub: b.protected ? 'protected' : undefined }));
  return (
    <>
      <button ref={btn} className="ghx-fbtn" onClick={() => setOpen(true)}><GitBranch size={13} />{label && <span className="ghx-dim">{label}</span>}<span className="ghx-ellipsis">{value || 'Choose branch'}</span><ChevronDown size={12} /></button>
      <Picker anchor={btn.current} open={open} onClose={() => setOpen(false)} title="Choose a branch" multi={false} items={items} selected={value ? [value] : []} loading={br.loading}
        onApply={(ids) => ids[0] && onPick(ids[0])} placeholder="Find a branch" allowCreate={(q) => ({ id: q, label: q, sub: 'use this ref' })} />
    </>
  );
}

export function CommitView({ r }: { r: { owner: string; repo: string; sha: string } }) {
  const { owner, repo, sha } = r;
  const q = useGh(`commit:${owner}/${repo}/${sha}`.toLowerCase(), () => api.commit(owner, repo, sha), { staleMs: 600_000 });
  if (q.error && !q.data) return <div className="ghx-scroll"><div className="ghx-page"><ErrorState error={q.error} retry={() => void q.refresh()} /></div></div>;
  if (!q.data) return <div className="ghx-scroll"><div className="ghx-page"><SkeletonRows n={6} h={44} /></div></div>;
  const c = q.data;
  const [head, ...rest] = c.commit.message.split('\n');
  const body = rest.join('\n').trim();
  return (
    <div className="ghx-scroll noscroll">
      <div className="ghx-page full">
        <div className="ghx-commit-head">
          <button className="ghx-icon" onClick={() => goGh(`${owner}/${repo}/commits`)} aria-label="All commits"><ArrowLeft size={15} /></button>
          <div className="ghx-commit-text">
            <h1 className="ghx-dtitle sm">{head}</h1>
            {body && <pre className="ghx-commit-body">{body}</pre>}
            <div className="ghx-dmeta">
              <GhAvatar src={c.author?.avatar_url} login={c.author?.login ?? c.commit.author?.name} size={18} />
              <b>{c.author?.login ?? c.commit.author?.name}</b> committed <RelTime iso={c.commit.author?.date} />
              {c.parents.length > 0 && <span className="ghx-dim">· {c.parents.length > 1 ? 'parents' : 'parent'} {c.parents.map((p) => <code key={p.sha} className="ghx-sha" onClick={() => goGh(`${owner}/${repo}/commit/${p.sha}`)}>{p.sha.slice(0, 7)}</code>)}</span>}
              <span className="ghx-grow" />
              <code className="ghx-sha" onClick={() => void navigator.clipboard.writeText(c.sha).then(() => toast.success('SHA copied'))} title="Copy SHA">{c.sha.slice(0, 10)} <Copy size={11} /></code>
              {c.stats && <Diffstat add={c.stats.additions} del={c.stats.deletions} />}
              <button className="ghx-icon sm" onClick={() => void bridge.win.openExternal(c.html_url)} aria-label="Open on github.com"><ExternalLink size={13} /></button>
            </div>
          </div>
        </div>
        <DiffFiles files={c.files ?? []} owner={owner} repo={repo} headSha={c.sha} />
      </div>
    </div>
  );
}

export function Compare({ r }: { r: { owner: string; repo: string; base?: string; head?: string } }) {
  const { owner, repo } = r;
  const info = useRepoInfo(owner, repo);
  const base = r.base ?? info.data?.default_branch ?? '';
  const head = r.head ?? '';
  const q = useGh(base && head && base !== head ? `compare:${owner}/${repo}/${base}...${head}`.toLowerCase() : null, () => api.compare(owner, repo, base, head), { staleMs: 30_000 });
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [draft, setDraft] = useState(false);
  const set = (b: string, h: string) => goGh(ghPath({ v: 'compare', owner, repo, base: b, head: h }), { replace: true });
  const defaultTitle = useMemo(() => (q.data?.commits.length === 1 ? q.data.commits[0]!.commit.message.split('\n')[0]! : head.replace(/[-_/]+/g, ' ').replace(/^\w/, (x) => x.toUpperCase())), [q.data, head]);
  const create = async (body: string) => {
    const pr = await api.createPull(owner, repo, { title: (title || defaultTitle).trim(), head, base, body, draft });
    toast.success(`Opened #${pr.number}`);
    invalidate('search:'); invalidate('dash:');
    goGh(`${owner}/${repo}/pull/${pr.number}`);
  };
  return (
    <div className={`ghx-scroll ${q.data && !creating ? 'noscroll' : ''}`}>
      <div className={`ghx-page ${q.data && !creating ? 'full' : ''}`}>
        <h1 className="ghx-h1 sm">Compare changes</h1>
        <div className="ghx-compare-bar">
          <BranchPick owner={owner} repo={repo} label="base:" value={base} onPick={(b) => set(b, head)} />
          <ArrowLeft size={14} className="ghx-dim" />
          <BranchPick owner={owner} repo={repo} label="compare:" value={head} onPick={(h) => set(base, h)} />
          {q.data && <span className={`ghx-chip ${q.data.status === 'diverged' ? 'warn' : 'ok'}`}>{q.data.ahead_by} ahead · {q.data.behind_by} behind</span>}
          <span className="ghx-grow" />
          {q.data && q.data.ahead_by > 0 && !creating && <button className="ghx-btn primary sm" onClick={() => setCreating(true)}><GitPullRequest size={13} />Create pull request</button>}
        </div>
        {!head ? <Empty icon={GitCompare} title="Choose a branch to compare" body="Pick the branch with your changes. You can then open a pull request from it." />
          : base === head ? <Empty icon={GitCompare} title="Choose different branches" body="The base and compare branches are the same." />
          : q.error && !q.data ? <ErrorState error={q.error} retry={() => void q.refresh()} />
          : !q.data ? <div className="ghx-center pad"><Spinner size={16} /></div>
          : creating ? (
            <div className="ghx-create-pr">
              <input className="ghx-input big" autoFocus value={title} placeholder={defaultTitle} onChange={(e) => setTitle(e.target.value)} />
              <Composer context={`${owner}/${repo}`} placeholder="Describe your changes" submitLabel={draft ? 'Create draft pull request' : 'Create pull request'} allowEmpty onSubmit={create} onCancel={() => setCreating(false)} />
              <label className="ghx-check-label"><input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} />Create as draft</label>
              <div className="ghx-section"><CommitRows owner={owner} repo={repo} commits={q.data.commits} /></div>
            </div>
          ) : q.data.total_commits === 0 ? <Empty icon={GitCompare} title="There isn’t anything to compare" body={`${base} is up to date with all commits from ${head}.`} />
          : <DiffFiles files={q.data.files ?? []} owner={owner} repo={repo} headSha={q.data.commits[q.data.commits.length - 1]?.sha ?? head} />}
      </div>
    </div>
  );
}
