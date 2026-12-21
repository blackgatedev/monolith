// Dashboard: your PRs, review requests, assignments, mentions, notifications inbox and repositories,
// with an org switcher. Also the owner (user/org) page and global search results.
import { memo, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { Bell, Check, CheckCheck, GitPullRequest, CircleDot, Star, Lock, GitFork, BookMarked, Inbox as InboxIcon, AtSign, Eye, UserCheck, ArrowRight, Search } from 'lucide-react';
import { create } from 'zustand';
import { api, type Notification, type Repo, type SearchItem, type SearchResult } from '../api';
import { invalidate, mutateCache, useGh } from '../client';
import { DASHBOARD_QUERIES, buildQuery, parseFilters, routeQuery, scoped, type ListFilters } from '../query';
import { apiUrlToPath, ghPath, type HomeTab } from '../route';
import { goGh } from '../nav';
import { useGhAuth } from '../auth';
import { EASE, Empty, ErrorState, GhAvatar, RelTime, Seg, SkeletonRows, Spinner, StateIcon, num } from '../ui';
import { FilterBar, ItemList, ItemRow } from './Lists';
import { attempt } from './shared';
import { onWorkspaceChange, scopedKey } from '@/lib/workspaceScope';

// ── org scope (persisted per device) ───────────────────────────────────────
const scopeKey = () => scopedKey('gh.scope');
const readScope = (): string | null => { try { return localStorage.getItem(scopeKey()); } catch { return null; } };
const useScope = create<{ owner: string | null }>(() => ({ owner: readScope() }));
onWorkspaceChange(() => useScope.setState({ owner: readScope() }));
function setScope(owner: string | null) {
  useScope.setState({ owner });
  try { if (owner) localStorage.setItem(scopeKey(), owner); else localStorage.removeItem(scopeKey()); } catch { /* ignore */ }
}

export default function Home({ tab, q }: { tab: HomeTab; q?: string }) {
  const viewer = useGhAuth((s) => s.viewer);
  const owner = useScope((s) => s.owner);
  const isOrg = !!owner && owner !== viewer?.login;
  const qs = useMemo(() => {
    const out = {} as Record<keyof typeof DASHBOARD_QUERIES, string>;
    for (const [k, v] of Object.entries(DASHBOARD_QUERIES)) out[k as keyof typeof DASHBOARD_QUERIES] = scoped(v, owner, isOrg);
    return out;
  }, [owner, isOrg]);
  const dash = useGh(`dash:${owner ?? ''}`, () => api.dashboard(qs), { staleMs: 30_000, pollMs: 120_000 });
  const notes = useGh('notifications', () => api.notifications(false), { staleMs: 30_000, pollMs: 60_000 });
  const unread = (notes.data ?? []).filter((n) => n.unread).length;
  const orgs = dash.data?.viewer.organizations.nodes ?? [];

  const setTab = (t: HomeTab) => goGh(ghPath({ v: 'home', tab: t }), { replace: true });
  const hour = new Date().getHours();
  const greet = hour < 5 ? 'Up late' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  return (
    <div className="ghx-scroll">
      <div className="ghx-page wide">
        <div className="ghx-dash-head">
          <div>
            <h1 className="ghx-h1">{greet}{viewer ? `, ${viewer.name?.split(' ')[0] ?? viewer.login}` : ''}</h1>
            <p className="ghx-lede">{dash.data ? summary(dash.data.reviewRequested.issueCount, dash.data.authored.issueCount, unread) : 'Catching up with GitHub…'}</p>
          </div>
          <OrgSwitch orgs={orgs} viewer={viewer} owner={owner} />
        </div>
        <div className="ghx-dash-tabs">
          <Seg value={tab} onChange={setTab} options={[
            { value: 'overview', label: 'Overview' },
            { value: 'pulls', label: 'Pull requests', count: dash.data ? dash.data.authored.issueCount + dash.data.reviewRequested.issueCount : undefined },
            { value: 'issues', label: 'Issues', count: dash.data?.assignedIssues.issueCount },
            { value: 'inbox', label: 'Inbox', count: unread || undefined },
            { value: 'repos', label: 'Repositories' },
          ]} />
        </div>
        {tab === 'overview' && (dash.error && !dash.data ? <ErrorState error={dash.error} retry={() => void dash.refresh()} /> : (
          <div className="ghx-dash-grid">
            <div className="ghx-col">
              <Section icon={Eye} title="Waiting on your review" res={dash.data?.reviewRequested} loading={dash.loading} empty="Nobody is waiting on you. Nice." more={() => goGh(`pulls?q=${encodeURIComponent('is:open review-requested:@me')}`)} />
              <Section icon={GitPullRequest} title="Your pull requests" res={dash.data?.authored} loading={dash.loading} empty="No open pull requests." more={() => goGh(`pulls?q=${encodeURIComponent('is:open author:@me')}`)} />
              <Section icon={UserCheck} title="Assigned to you" res={merge(dash.data?.assignedPrs, dash.data?.assignedIssues)} loading={dash.loading} empty="Nothing assigned." more={() => goGh(`issues?q=${encodeURIComponent('is:open assignee:@me')}`)} />
              <Section icon={AtSign} title="Mentions" res={dash.data?.mentions} loading={dash.loading} empty="No open threads mention you." limit={5} more={() => goGh(`issues?q=${encodeURIComponent('is:open mentions:@me')}`)} />
            </div>
            <div className="ghx-col side">
              <div className="ghx-card">
                <div className="ghx-card-head"><Bell size={14} strokeWidth={1.7} /><span>Inbox</span>{unread > 0 && <span className="ghx-count">{unread}</span>}<button className="ghx-link" onClick={() => setTab('inbox')}>Open <ArrowRight size={12} /></button></div>
                {notes.loading ? <SkeletonRows n={4} h={44} /> : <NotificationList items={(notes.data ?? []).slice(0, 6)} compact />}
              </div>
              <div className="ghx-card">
                <div className="ghx-card-head"><BookMarked size={14} strokeWidth={1.7} /><span>Repositories</span><button className="ghx-link" onClick={() => setTab('repos')}>All <ArrowRight size={12} /></button></div>
                {dash.loading ? <SkeletonRows n={5} h={40} /> : <RepoMini repos={dash.data?.viewer.repositories.nodes ?? []} />}
                {!!dash.data?.viewer.starredRepositories.nodes.length && (
                  <><div className="ghx-card-sub"><Star size={12} strokeWidth={1.7} />Starred</div><RepoMini repos={dash.data.viewer.starredRepositories.nodes.slice(0, 5)} /></>
                )}
              </div>
            </div>
          </div>
        ))}
        {tab === 'pulls' && <GlobalList kind="pr" q={q} scope={owner ? `${isOrg ? 'org' : 'user'}:${owner}` : undefined} />}
        {tab === 'issues' && <GlobalList kind="issue" q={q} scope={owner ? `${isOrg ? 'org' : 'user'}:${owner}` : undefined} />}
        {tab === 'inbox' && <Inbox />}
        {tab === 'repos' && <ReposTab owner={owner} viewerRepos={dash.data?.viewer.repositories.nodes} />}
      </div>
    </div>
  );
}

function summary(reviews: number, mine: number, unread: number): string {
  const parts: string[] = [];
  if (reviews) parts.push(`${reviews} review${reviews === 1 ? '' : 's'} waiting on you`);
  if (mine) parts.push(`${mine} open pull request${mine === 1 ? '' : 's'}`);
  if (unread) parts.push(`${unread} unread notification${unread === 1 ? '' : 's'}`);
  return parts.length ? `${parts.join(' · ')}.` : 'All caught up.';
}

function merge(a?: SearchResult, b?: SearchResult): SearchResult | undefined {
  if (!a || !b) return a ?? b;
  const nodes = [...a.nodes, ...b.nodes].sort((x, y) => (x.updatedAt < y.updatedAt ? 1 : -1));
  return { issueCount: a.issueCount + b.issueCount, nodes };
}

function OrgSwitch({ orgs, viewer, owner }: { orgs: { login: string; avatarUrl: string }[]; viewer: { login: string; avatarUrl: string } | null; owner: string | null }) {
  const all = [{ login: '', avatarUrl: '' }, ...(viewer ? [viewer] : []), ...orgs];
  return (
    <div className="ghx-orgs" role="tablist" aria-label="Scope">
      {all.map((o) => {
        const on = (owner ?? '') === o.login;
        return (
          <button key={o.login || 'all'} className={`ghx-org ${on ? 'on' : ''}`} onClick={() => setScope(o.login || null)} title={o.login ? `Only ${o.login}` : 'Everything'}>
            {on && <motion.span layoutId="ghx-org-bg" className="ghx-org-bg" transition={{ duration: 0.26, ease: EASE }} />}
            {o.login ? <GhAvatar src={o.avatarUrl} login={o.login} size={18} square={o.login !== viewer?.login} /> : null}
            <span>{o.login ? o.login : 'Everything'}</span>
          </button>
        );
      })}
    </div>
  );
}

const Section = memo(function Section({ icon: I, title, res, loading, empty, limit = 6, more }: {
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; title: string; res?: SearchResult; loading: boolean; empty: string; limit?: number; more?: () => void;
}) {
  const items = (res?.nodes ?? []).filter((x): x is SearchItem => !!x?.__typename);
  return (
    <section className="ghx-section">
      <header className="ghx-section-head">
        <I size={14} strokeWidth={1.7} /><h2>{title}</h2>{res && res.issueCount > 0 && <span className="ghx-count">{res.issueCount}</span>}
        {more && res && res.issueCount > limit && <button className="ghx-link" onClick={more}>See all <ArrowRight size={12} /></button>}
      </header>
      {loading ? <SkeletonRows n={3} /> : items.length ? (
        <div className="ghx-list">{items.slice(0, limit).map((it) => <ItemRow key={it.id} it={it} showRepo />)}</div>
      ) : <div className="ghx-quiet">{empty}</div>}
    </section>
  );
});

const PRESETS: Record<'pr' | 'issue', { id: string; label: string; f: Partial<ListFilters> & { text?: string } }[]> = {
  pr: [
    { id: 'created', label: 'Created', f: { author: '@me' } },
    { id: 'assigned', label: 'Assigned', f: { assignee: '@me' } },
    { id: 'mentioned', label: 'Mentioned', f: { text: 'mentions:@me' } },
    { id: 'review', label: 'Review requests', f: { review: 'requested-me' } },
  ],
  issue: [
    { id: 'created', label: 'Created', f: { author: '@me' } },
    { id: 'assigned', label: 'Assigned', f: { assignee: '@me' } },
    { id: 'mentioned', label: 'Mentioned', f: { text: 'mentions:@me' } },
  ],
};

function GlobalList({ kind, q, scope }: { kind: 'pr' | 'issue'; q?: string; scope?: string }) {
  const filters = useMemo(() => parseFilters(`${kind === 'pr' ? 'is:pr' : 'is:issue'} ${q ?? 'is:open author:@me'}`, kind), [q, kind]);
  const involved = !!(filters.author || filters.assignee || filters.review || /mentions:|involves:|repo:|org:|user:/.test(filters.text ?? ''));
  const query = buildQuery(involved ? filters : { ...filters, text: `${filters.text ?? ''} involves:@me`.trim() }, { scope });
  const onChange = (f: ListFilters) => goGh(ghPath({ v: 'home', tab: kind === 'pr' ? 'pulls' : 'issues', q: routeQuery(f) }), { replace: true });
  const active = PRESETS[kind].find((p) => Object.entries(p.f).every(([k, v]) => (k === 'text' ? (filters.text ?? '').includes(v as string) : (filters as unknown as Record<string, unknown>)[k] === v)));
  return (
    <div>
      <div className="ghx-presets">
        {PRESETS[kind].map((p) => (
          <button key={p.id} className={`ghx-preset ${active?.id === p.id ? 'on' : ''}`} onClick={() => onChange({ kind, state: filters.state === 'all' ? 'open' : filters.state, labels: [], ...p.f })}>{p.label}</button>
        ))}
      </div>
      <FilterBar filters={filters} onChange={onChange} />
      <ItemList query={query} showRepo emptyTitle={kind === 'pr' ? 'No pull requests here' : 'No issues here'} emptyBody="Try another preset or filter." />
    </div>
  );
}

// ── Inbox ───────────────────────────────────────────────────────────────────
function Inbox() {
  const [all, setAll] = useState(false);
  const key = all ? 'notifications:all' : 'notifications';
  const notes = useGh(key, () => api.notifications(all), { staleMs: 20_000, pollMs: 60_000 });
  const items = notes.data ?? [];
  const groups = useMemo(() => {
    const m = new Map<string, Notification[]>();
    for (const n of items) { const k = n.repository.full_name; m.set(k, [...(m.get(k) ?? []), n]); }
    return [...m];
  }, [items]);
  const markAll = () => {
    const undo = mutateCache<Notification[]>(key, (cur) => cur?.map((n) => ({ ...n, unread: false })));
    void attempt(() => api.markAllRead(), 'Marked everything as read').then((ok) => { if (!ok) undo(); });
  };
  return (
    <div>
      <div className="ghx-inbox-bar">
        <Seg size="sm" value={all ? 'all' : 'unread'} onChange={(v) => setAll(v === 'all')} options={[{ value: 'unread', label: 'Unread' }, { value: 'all', label: 'All' }]} />
        <span className="ghx-grow" />
        {items.some((n) => n.unread) && <button className="ghx-btn sm" onClick={markAll}><CheckCheck size={13} strokeWidth={1.8} />Mark all as read</button>}
      </div>
      {notes.error && !notes.data ? <ErrorState error={notes.error} retry={() => void notes.refresh()} />
        : notes.loading ? <SkeletonRows n={6} h={48} />
        : !items.length ? <Empty icon={InboxIcon} title="Inbox zero" body="New review requests, mentions and activity on your threads land here." />
        : groups.map(([repo, list]) => (
          <section key={repo} className="ghx-section">
            <header className="ghx-section-head"><GhAvatar src={list[0]!.repository.owner.avatar_url} login={list[0]!.repository.owner.login} size={16} square /><h2>{repo}</h2><span className="ghx-count">{list.length}</span></header>
            <NotificationList items={list} cacheKey={key} />
          </section>
        ))}
    </div>
  );
}

const REASONS: Record<string, string> = {
  review_requested: 'Review requested', mention: 'Mentioned', team_mention: 'Team mentioned', assign: 'Assigned', author: 'Author', comment: 'Commented',
  ci_activity: 'CI activity', state_change: 'State changed', subscribed: 'Watching', manual: 'Subscribed', security_alert: 'Security alert', approval_requested: 'Approval requested',
};

function NotificationList({ items, compact, cacheKey = 'notifications' }: { items: Notification[]; compact?: boolean; cacheKey?: string }) {
  if (!items.length) return <div className="ghx-quiet">You’re all caught up.</div>;
  const markRead = (n: Notification) => {
    if (!n.unread) return;
    mutateCache<Notification[]>(cacheKey, (cur) => cur?.map((x) => (x.id === n.id ? { ...x, unread: false } : x)));
    if (cacheKey !== 'notifications') mutateCache<Notification[]>('notifications', (cur) => cur?.map((x) => (x.id === n.id ? { ...x, unread: false } : x)));
    void api.markThreadRead(n.id).catch(() => invalidate('notifications'));
  };
  const done = (n: Notification) => {
    const undo = mutateCache<Notification[]>(cacheKey, (cur) => cur?.filter((x) => x.id !== n.id));
    void attempt(() => api.markThreadDone(n.id)).then((ok) => { if (!ok) undo(); else invalidate('notifications'); });
  };
  return (
    <div className="ghx-list">
      {items.map((n) => {
        const path = apiUrlToPath(n.subject.url) ?? n.repository.full_name;
        const kind = n.subject.type === 'PullRequest' ? 'pr' : n.subject.type === 'Issue' ? 'issue' : null;
        return (
          <div key={n.id} className={`ghx-note ${n.unread ? 'unread' : ''} ${compact ? 'compact' : ''}`}>
            <button className="ghx-note-main" onClick={() => { markRead(n); goGh(path); }}>
              <span className="ghx-note-ic">{kind ? <StateIcon kind={kind} state="OPEN" size={14} /> : <Bell size={14} strokeWidth={1.7} />}</span>
              <span className="ghx-note-text">
                <span className="ghx-note-title">{n.subject.title}</span>
                <span className="ghx-note-meta">{compact && <>{n.repository.full_name} · </>}{REASONS[n.reason] ?? n.reason} · <RelTime iso={n.updated_at} /></span>
              </span>
            </button>
            {!compact && (
              <div className="ghx-note-actions">
                {n.unread && <button className="ghx-icon sm" onClick={() => markRead(n)} title="Mark as read" aria-label="Mark as read"><Eye size={13} strokeWidth={1.7} /></button>}
                <button className="ghx-icon sm" onClick={() => done(n)} title="Done" aria-label="Mark as done"><Check size={14} strokeWidth={1.9} /></button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── Repos ───────────────────────────────────────────────────────────────────
function RepoMini({ repos }: { repos: Repo[] }) {
  if (!repos.length) return <div className="ghx-quiet">No repositories yet.</div>;
  return (
    <div className="ghx-repo-mini">
      {repos.map((r) => (
        <button key={r.id} className="ghx-repo-mini-row" onClick={() => goGh(r.nameWithOwner)}>
          <GhAvatar src={r.owner.avatarUrl} login={r.owner.login} size={16} square />
          <span className="ghx-repo-mini-name">{r.nameWithOwner}</span>
          {r.isPrivate && <Lock size={11} strokeWidth={1.8} className="ghx-dim" />}
        </button>
      ))}
    </div>
  );
}

export const RepoCard = memo(function RepoCard({ r }: { r: Repo }) {
  return (
    <button className="ghx-repo" onClick={() => goGh(r.nameWithOwner)}>
      <div className="ghx-repo-top">
        <span className="ghx-repo-name">{r.nameWithOwner}</span>
        {r.isPrivate && <span className="ghx-chip"><Lock size={10} />Private</span>}
        {r.isFork && <span className="ghx-chip"><GitFork size={10} />Fork</span>}
      </div>
      <div className="ghx-repo-desc">{r.description || <span className="ghx-dim">No description</span>}</div>
      <div className="ghx-repo-meta">
        {r.primaryLanguage && <span><i className="ghx-lang" style={{ background: r.primaryLanguage.color ?? 'var(--text-3)' }} />{r.primaryLanguage.name}</span>}
        <span><Star size={12} strokeWidth={1.7} />{num(r.stargazerCount)}</span>
        {r.pushedAt && <span>Updated <RelTime iso={r.pushedAt} /></span>}
      </div>
    </button>
  );
});

function ReposTab({ owner, viewerRepos }: { owner: string | null; viewerRepos?: Repo[] }) {
  const [filter, setFilter] = useState('');
  const own = useGh(owner ? `owner:${owner}` : null, () => api.ownerRepos(owner!), { staleMs: 120_000 });
  const repos = (owner ? own.data?.repositoryOwner?.repositories.nodes : viewerRepos) ?? [];
  const list = filter ? repos.filter((r) => r.nameWithOwner.toLowerCase().includes(filter.toLowerCase())) : repos;
  return (
    <div>
      <label className="ghx-jump wide"><Search size={13} /><input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a repository" /></label>
      {owner && own.loading ? <SkeletonRows n={6} h={86} /> : !list.length ? <Empty icon={BookMarked} title="No repositories" /> : (
        <div className="ghx-repo-grid">{list.map((r) => <RepoCard key={r.id} r={r} />)}</div>
      )}
    </div>
  );
}

export function OwnerView({ owner }: { owner: string }) {
  const q = useGh(`owner:${owner}`, () => api.ownerRepos(owner), { staleMs: 120_000 });
  const [filter, setFilter] = useState('');
  const o = q.data?.repositoryOwner;
  const repos = (o?.repositories.nodes ?? []).filter((r) => !filter || r.name.toLowerCase().includes(filter.toLowerCase()));
  return (
    <div className="ghx-scroll">
      <div className="ghx-page wide">
        {q.error && !q.data ? <ErrorState error={q.error} retry={() => void q.refresh()} /> : (
          <>
            <div className="ghx-owner">
              <GhAvatar src={o?.avatarUrl} login={owner} size={56} square={o?.__typename === 'Organization'} />
              <div>
                <h1 className="ghx-h1">{o?.name || owner}</h1>
                <p className="ghx-lede">{o?.description || o?.bio || `@${owner}`}{o ? ` · ${o.repositories.totalCount} repositories` : ''}</p>
              </div>
              <div className="ghx-grow" />
              <button className="ghx-btn" onClick={() => { setScope(owner); goGh(''); }}>Focus dashboard on {owner}</button>
            </div>
            <label className="ghx-jump wide"><Search size={13} /><input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={`Find a repository in ${owner}`} /></label>
            {q.loading ? <SkeletonRows n={6} h={86} /> : <div className="ghx-repo-grid">{repos.map((r) => <RepoCard key={r.id} r={r} />)}</div>}
          </>
        )}
      </div>
    </div>
  );
}

export function SearchView({ q }: { q: string }) {
  const hasKind = /(^|\s)(is|type):(pr|issue)\b/.test(q);
  const plain = !/\w+:/.test(q);
  const repos = useGh(plain && q ? `qrepos:${q}` : null, () => api.quick(q).then((d) => d.repos.nodes.filter((r) => r?.nameWithOwner)), { staleMs: 60_000 });
  return (
    <div className="ghx-scroll">
      <div className="ghx-page">
        <h1 className="ghx-h1 sm">Results for “{q}”</h1>
        {!!repos.data?.length && (
          <section className="ghx-section">
            <header className="ghx-section-head"><BookMarked size={14} strokeWidth={1.7} /><h2>Repositories</h2></header>
            <div className="ghx-repo-grid">{repos.data.slice(0, 4).map((r) => <RepoCard key={r.id} r={r} />)}</div>
          </section>
        )}
        <section className="ghx-section">
          <header className="ghx-section-head"><CircleDot size={14} strokeWidth={1.7} /><h2>Issues and pull requests</h2>{repos.validating && <Spinner />}</header>
          <ItemList query={`${q}${hasKind ? '' : ''} archived:false sort:updated-desc`} showRepo emptyTitle="Nothing found" emptyBody="Try different words or a qualifier like repo:owner/name." />
        </section>
      </div>
    </div>
  );
}
