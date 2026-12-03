// Code browser: repo home (about, branch/tag picker, file list, README), directory listings and the file viewer.
import { memo, useMemo, useRef, useState } from 'react';
import { Folder, FileText, GitBranch, ChevronDown, Star, GitFork, Eye, Copy, Scale, Link as LinkIcon, History, Tag as TagIcon, BookOpen, Code2, Download, Lock, Archive } from 'lucide-react';
import { bridge } from '@/lib/bridge';
import { toast } from '@/ui/Toast';
import { api, type ContentEntry, type RepoInfo } from '../api';
import { useGh, invalidate } from '../client';
import { ghPath } from '../route';
import { goGh } from '../nav';
import { Html } from '../markdown';
import { tokenize, useHighlighter } from '../highlight';
import { languageOf } from '../diff';
import { Empty, ErrorState, Picker, RelTime, Seg, SkeletonRows, Spinner, num, type PickItem } from '../ui';
import { attempt, useRepoInfo } from './shared';

export default function Code({ r }: { r: { owner: string; repo: string; ref?: string; path?: string; blob?: boolean } }) {
  const { owner, repo } = r;
  const info = useRepoInfo(owner, repo);
  if (info.error && !info.data) return <div className="ghx-scroll"><div className="ghx-page"><ErrorState error={info.error} retry={() => void info.refresh()} /></div></div>;
  if (!info.data) return <div className="ghx-scroll"><div className="ghx-page"><SkeletonRows n={8} h={36} /></div></div>;
  const ref = r.ref ?? info.data.default_branch;
  return (
    <div className="ghx-scroll">
      <div className="ghx-page wide">
        {r.blob && r.path ? <BlobView info={info.data} refName={ref} path={r.path} /> : <Tree info={info.data} refName={ref} path={r.path ?? ''} isHome={!r.ref && !r.path} />}
      </div>
    </div>
  );
}

function RefPicker({ info, refName, path, blob }: { info: RepoInfo; refName: string; path?: string; blob?: boolean }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const br = useGh(open ? `branches:${info.full_name}`.toLowerCase() : null, () => api.branches(info.owner.login, info.name), { staleMs: 60_000 });
  const tg = useGh(open ? `tags:${info.full_name}`.toLowerCase() : null, () => api.tags(info.owner.login, info.name), { staleMs: 120_000 });
  const items: PickItem[] = useMemo(() => [
    ...(br.data ?? []).map((b) => ({ id: b.name, label: b.name, sub: b.name === info.default_branch ? 'default' : b.protected ? 'protected' : undefined, icon: <GitBranch size={13} strokeWidth={1.7} /> })),
    ...(tg.data ?? []).map((t) => ({ id: t.name, label: t.name, sub: 'tag', icon: <TagIcon size={13} strokeWidth={1.7} /> })),
  ], [br.data, tg.data, info.default_branch]);
  return (
    <>
      <button ref={btn} className="ghx-fbtn" onClick={() => setOpen(true)}><GitBranch size={13} strokeWidth={1.7} /><span className="ghx-ellipsis">{refName.length > 40 ? refName.slice(0, 7) : refName}</span><ChevronDown size={12} /></button>
      <Picker anchor={btn.current} open={open} onClose={() => setOpen(false)} title="Switch branches or tags" multi={false} items={items} selected={[refName]} loading={br.loading}
        onApply={(ids) => ids[0] && goGh(ghPath({ v: 'code', owner: info.owner.login, repo: info.name, ref: ids[0], path, blob }))} placeholder="Find a branch or tag" />
    </>
  );
}

function Crumbs({ info, refName, path }: { info: RepoInfo; refName: string; path: string }) {
  const parts = path.split('/').filter(Boolean);
  return (
    <nav className="ghx-path">
      <button onClick={() => goGh(ghPath({ v: 'code', owner: info.owner.login, repo: info.name, ref: refName }))}>{info.name}</button>
      {parts.map((p, i) => (
        <span key={i}><span className="ghx-sep">/</span>
          {i === parts.length - 1 ? <b>{p}</b> : <button onClick={() => goGh(ghPath({ v: 'code', owner: info.owner.login, repo: info.name, ref: refName, path: parts.slice(0, i + 1).join('/') }))}>{p}</button>}
        </span>
      ))}
    </nav>
  );
}

function Tree({ info, refName, path, isHome }: { info: RepoInfo; refName: string; path: string; isHome: boolean }) {
  const o = info.owner.login, n = info.name;
  const q = useGh(`contents:${info.full_name}/${refName}/${path}`.toLowerCase(), () => api.contents(o, n, path, refName), { staleMs: 60_000 });
  const entries = Array.isArray(q.data) ? q.data : [];
  const readmeEntry = entries.find((e) => e.type === 'file' && /^readme(\.(md|markdown|mdx|txt|rst))?$/i.test(e.name));
  const readme = useGh(readmeEntry ? `readme:${info.full_name}/${refName}/${path}`.toLowerCase() : null, () => api.readme(o, n, refName, path || undefined), { staleMs: 120_000 });
  const sorted = useMemo(() => [...entries].sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1)), [entries]);
  const base = useMemo(() => ({ owner: o, repo: n, ref: refName, dir: path }), [o, n, refName, path]);
  return (
    <div className={`ghx-code ${isHome ? 'home' : ''}`}>
      <div className="ghx-code-main">
        <div className="ghx-code-bar">
          <RefPicker info={info} refName={refName} path={path || undefined} />
          {path && <Crumbs info={info} refName={refName} path={path} />}
          <span className="ghx-grow" />
          <button className="ghx-fbtn" onClick={() => goGh(ghPath({ v: 'commits', owner: o, repo: n, ref: refName }))}><History size={13} />Commits</button>
          {isHome && <CloneButton info={info} />}
        </div>
        {q.error && !q.data ? <ErrorState error={q.error} retry={() => void q.refresh()} /> : !q.data ? <SkeletonRows n={8} h={34} /> : !Array.isArray(q.data) ? (
          <Empty icon={FileText} title="This is a file" action={<button className="ghx-btn" onClick={() => goGh(ghPath({ v: 'code', owner: o, repo: n, ref: refName, path, blob: true }))}>View file</button>} />
        ) : (
          <div className="ghx-files">
            {path && <button className="ghx-file-row up" onClick={() => goGh(ghPath({ v: 'code', owner: o, repo: n, ref: refName, path: path.split('/').slice(0, -1).join('/') || undefined }))}><Folder size={15} strokeWidth={1.6} /><span>..</span></button>}
            {sorted.map((e) => <FileRow key={e.path} e={e} o={o} n={n} refName={refName} />)}
            {!sorted.length && <div className="ghx-quiet">This folder is empty.</div>}
          </div>
        )}
        {readmeEntry && (
          <div className="ghx-readme">
            <div className="ghx-readme-head"><BookOpen size={14} strokeWidth={1.7} />{readmeEntry.name}</div>
            {readme.data ? <Html html={readme.data} base={base} className="ghx-readme-body" /> : readme.error ? <div className="ghx-quiet">Couldn’t render the README.</div> : <div className="ghx-center pad"><Spinner /></div>}
          </div>
        )}
      </div>
      {isHome && <About info={info} />}
    </div>
  );
}

const FileRow = memo(function FileRow({ e, o, n, refName }: { e: ContentEntry; o: string; n: string; refName: string }) {
  const dir = e.type === 'dir';
  const go = () => {
    if (e.type === 'submodule') { toast('Submodules open on github.com'); void bridge.win.openExternal(`https://github.com/${o}/${n}/tree/${refName}/${e.path}`); return; }
    goGh(ghPath({ v: 'code', owner: o, repo: n, ref: refName, path: e.path, blob: !dir }));
  };
  return (
    <button className="ghx-file-row" onClick={go}>
      {dir ? <Folder size={15} strokeWidth={1.6} className="ghx-folder" /> : <FileText size={15} strokeWidth={1.6} />}
      <span className="ghx-file-name">{e.name}</span>
      <span className="ghx-grow" />
      {!dir && e.size > 0 && <span className="ghx-dim">{bytes(e.size)}</span>}
    </button>
  );
});

function bytes(n: number) { return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`; }

function CloneButton({ info }: { info: RepoInfo }) {
  const url = `${info.html_url}.git`;
  return <button className="ghx-btn sm primary" onClick={() => void navigator.clipboard.writeText(url).then(() => toast.success('Clone URL copied'))} title={url}><Code2 size={13} />Clone<Copy size={12} /></button>;
}

function About({ info }: { info: RepoInfo }) {
  const [starred, setStarred] = useState<boolean | null>(null);
  const star = async () => {
    const next = !starred;
    setStarred(next);
    if (!(await attempt(() => api.star(info.owner.login, info.name, next), next ? 'Starred' : 'Unstarred'))) setStarred(!next);
    else invalidate('dash:');
  };
  return (
    <aside className="ghx-about">
      <div className="ghx-side-title">About</div>
      <p className="ghx-about-desc">{info.description || <span className="ghx-dim">No description, website, or topics provided.</span>}</p>
      {info.homepage && <button className="ghx-side-link" onClick={() => void bridge.win.openExternal(info.homepage!)}><LinkIcon size={13} /><span className="ghx-ellipsis">{info.homepage.replace(/^https?:\/\//, '')}</span></button>}
      {!!info.topics?.length && <div className="ghx-topics">{info.topics.map((t) => <span key={t} className="ghx-topic">{t}</span>)}</div>}
      <div className="ghx-about-stats">
        {info.private && <span><Lock size={13} />Private</span>}
        {info.archived && <span><Archive size={13} />Archived</span>}
        {info.license && <span><Scale size={13} />{info.license.spdx_id !== 'NOASSERTION' ? info.license.spdx_id : info.license.name}</span>}
        <span><Star size={13} />{num(info.stargazers_count)} stars</span>
        <span><Eye size={13} />{num(info.subscribers_count ?? info.watchers_count)} watching</span>
        <span><GitFork size={13} />{num(info.forks_count)} forks</span>
        {info.language && <span><Code2 size={13} />{info.language}</span>}
      </div>
      <div className="ghx-about-actions">
        <button className={`ghx-btn sm ${starred ? 'on' : ''}`} onClick={() => void star()}><Star size={13} fill={starred ? 'currentColor' : 'none'} />{starred ? 'Starred' : 'Star'}</button>
        <button className="ghx-btn sm" onClick={() => goGh(`${info.full_name}/releases`)}><TagIcon size={13} />Releases</button>
      </div>
      <div className="ghx-dim sm">Updated <RelTime iso={info.pushed_at} /></div>
    </aside>
  );
}

const IMG = /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i;

function BlobView({ info, refName, path }: { info: RepoInfo; refName: string; path: string }) {
  const o = info.owner.login, n = info.name;
  const isImg = IMG.test(path) || path.toLowerCase().endsWith('.svg');
  const isMd = /\.(md|markdown|mdx)$/i.test(path);
  const [view, setView] = useState<'rendered' | 'source'>(isMd ? 'rendered' : 'source');
  const text = useGh(!isImg ? `raw:${info.full_name}/${refName}/${path}`.toLowerCase() : null, () => api.rawFile(o, n, path, refName), { staleMs: 60_000 });
  const img = useGh(isImg ? `img:${info.full_name}/${refName}/${path}`.toLowerCase() : null, async () => {
    const c = await api.contents(o, n, path, refName);
    if (Array.isArray(c) || !c.content) throw new Error('Image too large to preview here.');
    const mime = path.toLowerCase().endsWith('.svg') ? 'image/svg+xml' : `image/${path.split('.').pop()!.toLowerCase().replace('jpg', 'jpeg')}`;
    return `data:${mime};base64,${c.content.replace(/\n/g, '')}`;
  }, { staleMs: 300_000 });
  const md = useGh(isMd && view === 'rendered' && text.data ? `md:${info.full_name}/${refName}/${path}`.toLowerCase() : null, () => api.renderMarkdown(text.data!, info.full_name), { staleMs: 300_000 });
  const lines = text.data?.replace(/\r\n/g, '\n').split('\n') ?? [];
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const base = useMemo(() => ({ owner: o, repo: n, ref: refName, dir: path.split('/').slice(0, -1).join('/') }), [o, n, refName, path]);
  return (
    <div className="ghx-code">
      <div className="ghx-code-main">
        <div className="ghx-code-bar">
          <RefPicker info={info} refName={refName} path={path} blob />
          <Crumbs info={info} refName={refName} path={path} />
          <span className="ghx-grow" />
          <button className="ghx-fbtn" onClick={() => goGh(`${info.full_name}/commits/${encodeURIComponent(refName)}`)}><History size={13} />History</button>
        </div>
        <div className="ghx-blob">
          <div className="ghx-blob-head">
            {isMd && <Seg size="sm" value={view} onChange={setView} options={[{ value: 'rendered', label: 'Preview' }, { value: 'source', label: 'Code' }]} />}
            <span className="ghx-dim">{text.data ? `${lines.length.toLocaleString()} lines · ${bytes(new TextEncoder().encode(text.data).length)}` : ''}{languageOf(path) ? ` · ${languageOf(path)}` : ''}</span>
            <span className="ghx-grow" />
            {text.data && <button className="ghx-icon sm" title="Copy file contents" onClick={() => void navigator.clipboard.writeText(text.data!).then(() => toast.success('Copied'))}><Copy size={13} /></button>}
            <button className="ghx-icon sm" title="Raw on github.com" onClick={() => void bridge.win.openExternal(`https://github.com/${info.full_name}/raw/${refName}/${path}`)}><Download size={13} /></button>
          </div>
          {isImg ? (img.data ? <div className="ghx-blob-img"><img src={img.data} alt={path} /></div> : img.error ? <div className="ghx-quiet">{String((img.error as Error).message)}</div> : <div className="ghx-center pad"><Spinner /></div>)
            : text.error ? <ErrorState error={text.error} retry={() => void text.refresh()} />
            : !text.data && text.loading ? <div className="ghx-center pad"><Spinner /></div>
            : isMd && view === 'rendered' ? (md.data ? <Html html={md.data} base={base} className="ghx-readme-body" /> : <div className="ghx-center pad"><Spinner /></div>)
            : <CodeLines lines={lines} path={path} />}
        </div>
      </div>
    </div>
  );
}

/** Highlighted, line-numbered file. Chunks use content-visibility so huge files stay cheap to lay out. */
export function CodeLines({ lines, path }: { lines: string[]; path: string }) {
  const hl = useHighlighter();
  const toks = useMemo(() => tokenize(hl, lines.join('\n'), path), [hl, lines, path]);
  const [sel, setSel] = useState<number | null>(null);
  const chunks = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i < lines.length; i += 200) out.push(i);
    return out;
  }, [lines.length]);
  if (!lines.length) return <div className="ghx-quiet">Empty file.</div>;
  return (
    <div className="ghx-lines">
      {chunks.map((start) => (
        <div key={start} className="ghx-lines-chunk" style={{ containIntrinsicSize: `auto ${Math.min(200, lines.length - start) * 20}px` }}>
          {lines.slice(start, start + 200).map((l, j) => {
            const i = start + j;
            const t = toks[i];
            return (
              <div key={i} className={`ghx-line ${sel === i ? 'sel' : ''}`}>
                <span className="ghx-ln" onClick={() => setSel(sel === i ? null : i)}>{i + 1}</span>
                <code className="syn">{t && t.length ? t.map((x, k) => (x.c ? <span key={k} className={x.c}>{x.t}</span> : x.t)) : (l || ' ')}</code>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
