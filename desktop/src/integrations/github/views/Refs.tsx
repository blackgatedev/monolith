// Releases, tags and branches.
import { useMemo, useState } from 'react';
import { Tag as TagIcon, GitBranch, Package, Download, ShieldCheck, GitCompare, Search, ExternalLink } from 'lucide-react';
import { bridge } from '@/lib/bridge';
import { api } from '../api';
import { useGh } from '../client';
import { ghPath } from '../route';
import { goGh } from '../nav';
import { Html } from '../markdown';
import { Empty, ErrorState, GhAvatar, RelTime, Seg, SkeletonRows, num } from '../ui';
import { useRepoInfo } from './shared';

type Kind = 'releases' | 'tags' | 'branches';

export default function Refs({ r }: { r: { v: Kind; owner: string; repo: string } }) {
  const { owner, repo } = r;
  return (
    <div className="ghx-scroll">
      <div className="ghx-page">
        <div className="ghx-code-bar">
          <Seg value={r.v} onChange={(v) => goGh(ghPath({ v, owner, repo }), { replace: true })} options={[{ value: 'releases', label: 'Releases' }, { value: 'tags', label: 'Tags' }, { value: 'branches', label: 'Branches' }]} />
        </div>
        {r.v === 'releases' && <Releases owner={owner} repo={repo} />}
        {r.v === 'tags' && <Tags owner={owner} repo={repo} />}
        {r.v === 'branches' && <Branches owner={owner} repo={repo} />}
      </div>
    </div>
  );
}

function Releases({ owner, repo }: { owner: string; repo: string }) {
  const q = useGh(`releases:${owner}/${repo}`.toLowerCase(), () => api.releases(owner, repo), { staleMs: 120_000 });
  const base = useMemo(() => ({ owner, repo }), [owner, repo]);
  if (q.error && !q.data) return <ErrorState error={q.error} retry={() => void q.refresh()} />;
  if (!q.data) return <SkeletonRows n={3} h={140} />;
  if (!q.data.length) return <Empty icon={Package} title="No releases yet" body="Releases package software along with release notes and binaries." />;
  return (
    <div className="ghx-releases">
      {q.data.map((rel, i) => (
        <article key={rel.id} className="ghx-release">
          <aside className="ghx-release-side">
            <RelTime iso={rel.published_at ?? rel.created_at} />
            <span className="ghx-branch static"><TagIcon size={11} />{rel.tag_name}</span>
            <span className="ghx-dim sm"><GhAvatar src={rel.author.avatar_url} login={rel.author.login} size={14} /> {rel.author.login}</span>
          </aside>
          <div className="ghx-release-main">
            <header>
              <h2>{rel.name || rel.tag_name}</h2>
              {i === 0 && !rel.prerelease && !rel.draft && <span className="ghx-chip ok">Latest</span>}
              {rel.prerelease && <span className="ghx-chip warn">Pre-release</span>}
              {rel.draft && <span className="ghx-chip">Draft</span>}
              <span className="ghx-grow" />
              <button className="ghx-icon sm" onClick={() => void bridge.win.openExternal(rel.html_url)} aria-label="Open on github.com"><ExternalLink size={13} /></button>
            </header>
            <Html html={rel.body_html ?? ''} base={base} empty="No release notes." className="ghx-release-body" />
            {rel.assets.length > 0 && (
              <div className="ghx-assets">
                <div className="ghx-side-title">Assets <span className="ghx-count">{rel.assets.length}</span></div>
                {rel.assets.map((a) => (
                  <button key={a.id} className="ghx-asset" onClick={() => void bridge.win.openExternal(a.browser_download_url)}>
                    <Package size={13} /><span className="ghx-ellipsis">{a.name}</span><span className="ghx-grow" /><span className="ghx-dim">{(a.size / 1048576).toFixed(1)} MB</span><span className="ghx-dim"><Download size={11} /> {num(a.download_count)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </article>
      ))}
    </div>
  );
}

function Tags({ owner, repo }: { owner: string; repo: string }) {
  const q = useGh(`tags:${owner}/${repo}`.toLowerCase(), () => api.tags(owner, repo), { staleMs: 120_000 });
  if (q.error && !q.data) return <ErrorState error={q.error} retry={() => void q.refresh()} />;
  if (!q.data) return <SkeletonRows n={6} h={40} />;
  if (!q.data.length) return <Empty icon={TagIcon} title="No tags" />;
  return (
    <div className="ghx-card flush">
      {q.data.map((t) => (
        <div key={t.name} className="ghx-ref-row">
          <TagIcon size={14} strokeWidth={1.7} />
          <button className="ghx-ref-name" onClick={() => goGh(ghPath({ v: 'code', owner, repo, ref: t.name }))}>{t.name}</button>
          <span className="ghx-grow" />
          <code className="ghx-sha" onClick={() => goGh(`${owner}/${repo}/commit/${t.commit.sha}`)}>{t.commit.sha.slice(0, 7)}</code>
          <button className="ghx-icon sm" title="Download zip" onClick={() => void bridge.win.openExternal(`https://github.com/${owner}/${repo}/archive/refs/tags/${encodeURIComponent(t.name)}.zip`)}><Download size={13} /></button>
        </div>
      ))}
    </div>
  );
}

function Branches({ owner, repo }: { owner: string; repo: string }) {
  const info = useRepoInfo(owner, repo);
  const q = useGh(`branches:${owner}/${repo}`.toLowerCase(), () => api.branches(owner, repo), { staleMs: 60_000 });
  const [filter, setFilter] = useState('');
  if (q.error && !q.data) return <ErrorState error={q.error} retry={() => void q.refresh()} />;
  if (!q.data) return <SkeletonRows n={6} h={40} />;
  const def = info.data?.default_branch;
  const list = q.data.filter((b) => !filter || b.name.toLowerCase().includes(filter.toLowerCase())).sort((a, b) => (a.name === def ? -1 : b.name === def ? 1 : a.name.localeCompare(b.name)));
  return (
    <>
      <label className="ghx-jump wide"><Search size={13} /><input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search branches" /></label>
      <div className="ghx-card flush">
        {list.map((b) => (
          <div key={b.name} className="ghx-ref-row">
            <GitBranch size={14} strokeWidth={1.7} />
            <button className="ghx-ref-name" onClick={() => goGh(ghPath({ v: 'code', owner, repo, ref: b.name }))}>{b.name}</button>
            {b.name === def && <span className="ghx-chip">default</span>}
            {b.protected && <span className="ghx-chip" title="Protected branch"><ShieldCheck size={10} />protected</span>}
            <span className="ghx-grow" />
            <code className="ghx-sha" onClick={() => goGh(`${owner}/${repo}/commit/${b.commit.sha}`)}>{b.commit.sha.slice(0, 7)}</code>
            {def && b.name !== def && <button className="ghx-btn sm ghost" onClick={() => goGh(ghPath({ v: 'compare', owner, repo, base: def, head: b.name }))}><GitCompare size={12} />Compare</button>}
          </div>
        ))}
      </div>
    </>
  );
}
