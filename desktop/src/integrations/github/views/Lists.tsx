// PR / issue lists: rows, the filter bar (state, author, labels, review, raw query) and the repo list views.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { MessageSquare, GitPullRequest, CircleDot, Plus, ChevronDown, User, Tag, Eye, ArrowDownWideNarrow, X } from 'lucide-react';
import { useMenu } from '@/ui/Popover';
import { api, type SearchItem, type SearchResult } from '../api';
import { useGh } from '../client';
import { buildQuery, parseFilters, routeQuery, visibleQuery, type ListFilters, type ReviewFilter } from '../query';
import { ghPath, type RepoRoute } from '../route';
import { goGh } from '../nav';
import { CheckIcon, Empty, ErrorState, GhAvatar, LabelChip, Picker, RelTime, Seg, SkeletonRows, Spinner, StateIcon, type PickItem } from '../ui';
import { usePickers } from './shared';

export const ItemRow = memo(function ItemRow({ it, showRepo }: { it: SearchItem; showRepo?: boolean }) {
  const isPr = it.__typename === 'PullRequest';
  const [o, r] = it.repository.nameWithOwner.split('/') as [string, string];
  const path = isPr ? `${o}/${r}/pull/${it.number}` : `${o}/${r}/issues/${it.number}`;
  const checks = it.commits?.nodes[0]?.commit.statusCheckRollup?.state;
  return (
    <a className="ghx-row" href={`https://github.com/${path}`} onClick={(e) => { e.preventDefault(); goGh(path); }}>
      <StateIcon kind={isPr ? 'pr' : 'issue'} state={it.state} draft={it.isDraft} reason={it.stateReason} />
      <div className="ghx-row-main">
        <div className="ghx-row-title">
          <span className="ghx-row-text">{it.title}</span>
          {it.labels.nodes.map((l) => <LabelChip key={l.name} label={l} />)}
        </div>
        <div className="ghx-row-meta">
          {showRepo && <span className="ghx-row-repo">{it.repository.nameWithOwner}</span>}
          <span>#{it.number}</span>
          <span>·</span>
          <span>{it.state === 'OPEN' ? 'opened' : 'updated'} <RelTime iso={it.state === 'OPEN' ? it.createdAt : it.updatedAt} /> by {it.author?.login ?? 'ghost'}</span>
          {isPr && it.isDraft && <span className="ghx-chip">Draft</span>}
          {isPr && it.reviewDecision === 'APPROVED' && <span className="ghx-chip ok">Approved</span>}
          {isPr && it.reviewDecision === 'CHANGES_REQUESTED' && <span className="ghx-chip bad">Changes requested</span>}
          {isPr && it.reviewDecision === 'REVIEW_REQUIRED' && it.state === 'OPEN' && <span className="ghx-chip">Review required</span>}
        </div>
      </div>
      <div className="ghx-row-side">
        {checks && <CheckIcon state={checks} />}
        {it.assignees.nodes.length > 0 && <span className="ghx-avstack">{it.assignees.nodes.slice(0, 3).map((a) => <GhAvatar key={a.login} src={a.avatarUrl} login={a.login} size={18} />)}</span>}
        {it.comments.totalCount > 0 && <span className="ghx-row-cmt"><MessageSquare size={13} strokeWidth={1.7} />{it.comments.totalCount}</span>}
      </div>
    </a>
  );
});

/** Search with "load more" (GraphQL cursor). */
export function useSearchList(query: string | null, first = 30) {
  const q = useGh<SearchResult>(query ? `search:${first}:${query}` : null, () => api.search(query!, first), { staleMs: 20_000 });
  const [more, setMore] = useState<{ items: SearchItem[]; cursor: string | null; hasNext: boolean; loading: boolean }>({ items: [], cursor: null, hasNext: false, loading: false });
  useEffect(() => { setMore({ items: [], cursor: q.data?.pageInfo?.endCursor ?? null, hasNext: !!q.data?.pageInfo?.hasNextPage, loading: false }); }, [q.data]);
  const loadMore = async () => {
    if (!query || !more.cursor || more.loading) return;
    setMore((m) => ({ ...m, loading: true }));
    try {
      const r = await api.search(query, first, more.cursor);
      setMore((m) => ({ items: [...m.items, ...r.nodes], cursor: r.pageInfo?.endCursor ?? null, hasNext: !!r.pageInfo?.hasNextPage, loading: false }));
    } catch { setMore((m) => ({ ...m, loading: false })); }
  };
  const items = useMemo(() => [...(q.data?.nodes ?? []), ...more.items].filter((x) => x && x.__typename), [q.data, more.items]);
  return { ...q, items, total: q.data?.issueCount ?? 0, hasNext: more.hasNext, loadMore, loadingMore: more.loading };
}

export function ItemList({ query, showRepo, emptyTitle, emptyBody }: { query: string; showRepo?: boolean; emptyTitle: string; emptyBody?: string }) {
  const s = useSearchList(query);
  if (s.error && !s.items.length) return <ErrorState error={s.error} retry={() => void s.refresh()} />;
  if (s.loading) return <SkeletonRows />;
  if (!s.items.length) return <Empty icon={/is:pr/.test(query) ? GitPullRequest : CircleDot} title={emptyTitle} body={emptyBody} />;
  return (
    <div className="ghx-list">
      {s.items.map((it) => <ItemRow key={it.id} it={it} showRepo={showRepo} />)}
      {s.hasNext && <button className="ghx-more" onClick={() => void s.loadMore()} disabled={s.loadingMore}>{s.loadingMore ? <Spinner /> : `Load more · ${s.items.length} of ${s.total.toLocaleString()}`}</button>}
    </div>
  );
}

// ── Filter bar ──────────────────────────────────────────────────────────────
const REVIEW_OPTS: { value: ReviewFilter; label: string }[] = [
  { value: '', label: 'Any review status' }, { value: 'none', label: 'No reviews' }, { value: 'required', label: 'Review required' },
  { value: 'approved', label: 'Approved' }, { value: 'changes_requested', label: 'Changes requested' },
  { value: 'reviewed-by-me', label: 'Reviewed by you' }, { value: 'requested-me', label: 'Awaiting your review' },
];

export function FilterBar({ filters, onChange, repo, right }: { filters: ListFilters; onChange: (f: ListFilters) => void; repo?: { owner: string; repo: string }; right?: React.ReactNode }) {
  const [text, setText] = useState(visibleQuery(filters));
  useEffect(() => { setText(visibleQuery(filters)); }, [filters]);
  const pickers = usePickers(repo?.owner, repo?.repo);
  const [pick, setPick] = useState<null | 'label' | 'author' | 'assignee'>(null);
  const labelBtn = useRef<HTMLButtonElement>(null), authorBtn = useRef<HTMLButtonElement>(null), assigneeBtn = useRef<HTMLButtonElement>(null);
  const reviewMenu = useMenu(), sortMenu = useMenu();
  const reviewBtn = useRef<HTMLButtonElement>(null), sortBtn = useRef<HTMLButtonElement>(null);
  const isPr = filters.kind === 'pr';
  const people: PickItem[] = useMemo(() => [{ id: '@me', label: 'You', sub: '@me', avatar: '' }, ...(pickers.data?.assignableUsers.nodes ?? []).map((u) => ({ id: u.login, label: u.login, sub: u.name ?? undefined, avatar: u.avatarUrl }))], [pickers.data]);
  const labels: PickItem[] = useMemo(() => (pickers.data?.labels.nodes ?? []).map((l) => ({ id: l.name, label: l.name, sub: l.description ?? undefined, color: l.color })), [pickers.data]);
  const free = (id: string) => ({ id, label: id });

  return (
    <div className="ghx-filters">
      <Seg value={filters.state} onChange={(state) => onChange({ ...filters, state })}
        options={[{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }, ...(isPr ? [{ value: 'merged' as const, label: 'Merged' }] : []), { value: 'all', label: 'All' }]} />
      <form className="ghx-q" onSubmit={(e) => { e.preventDefault(); onChange({ ...parseFilters(`${isPr ? 'is:pr' : 'is:issue'} ${text}`, filters.kind) }); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`Filter ${isPr ? 'pull requests' : 'issues'}: is:open label:bug author:@me…`} spellCheck={false} />
        {text && <button type="button" className="ghx-q-x" onClick={() => onChange({ kind: filters.kind, state: 'open', labels: [] })} aria-label="Clear"><X size={12} /></button>}
      </form>
      <div className="ghx-filter-btns">
        <button ref={authorBtn} className={`ghx-fbtn ${filters.author ? 'on' : ''}`} onClick={() => setPick('author')}><User size={13} strokeWidth={1.7} />{filters.author ?? 'Author'}<ChevronDown size={12} /></button>
        {repo && <button ref={labelBtn} className={`ghx-fbtn ${filters.labels?.length ? 'on' : ''}`} onClick={() => setPick('label')}><Tag size={13} strokeWidth={1.7} />{filters.labels?.length ? filters.labels.join(', ') : 'Label'}<ChevronDown size={12} /></button>}
        {!isPr && repo && <button ref={assigneeBtn} className={`ghx-fbtn ${filters.assignee ? 'on' : ''}`} onClick={() => setPick('assignee')}><User size={13} strokeWidth={1.7} />{filters.assignee ?? 'Assignee'}<ChevronDown size={12} /></button>}
        {isPr && <button ref={reviewBtn} className={`ghx-fbtn ${filters.review ? 'on' : ''}`} onClick={() => reviewBtn.current && reviewMenu.open(reviewBtn.current)}><Eye size={13} strokeWidth={1.7} />{REVIEW_OPTS.find((o) => o.value === (filters.review ?? ''))?.label.replace('Any review status', 'Reviews')}<ChevronDown size={12} /></button>}
        <button ref={sortBtn} className="ghx-fbtn" onClick={() => sortBtn.current && sortMenu.open(sortBtn.current)} title="Sort"><ArrowDownWideNarrow size={13} strokeWidth={1.7} />{filters.sort === 'created' ? 'Newest' : filters.sort === 'comments' ? 'Most commented' : 'Recently updated'}</button>
        {right}
      </div>
      <Picker anchor={authorBtn.current} open={pick === 'author'} onClose={() => setPick(null)} title="Filter by author" multi={false} items={people} selected={filters.author ? [filters.author] : []}
        onApply={(ids) => onChange({ ...filters, author: ids[0] })} loading={pickers.loading && !!repo} allowCreate={(q) => free(q.replace(/^@/, ''))} placeholder="Filter users" />
      <Picker anchor={assigneeBtn.current} open={pick === 'assignee'} onClose={() => setPick(null)} title="Filter by assignee" multi={false} items={people} selected={filters.assignee ? [filters.assignee] : []}
        onApply={(ids) => onChange({ ...filters, assignee: ids[0] })} loading={pickers.loading} placeholder="Filter users" />
      <Picker anchor={labelBtn.current} open={pick === 'label'} onClose={() => setPick(null)} title="Filter by label" items={labels} selected={filters.labels ?? []}
        onApply={(ids) => onChange({ ...filters, labels: ids })} loading={pickers.loading} placeholder="Filter labels" />
      {reviewMenu.render(REVIEW_OPTS.map((o) => ({ id: o.value || 'any', label: o.label, checked: (filters.review ?? '') === o.value, onSelect: () => onChange({ ...filters, review: o.value || undefined }) })))}
      {sortMenu.render([
        { id: 'updated', label: 'Recently updated', checked: !filters.sort || filters.sort === 'updated', onSelect: () => onChange({ ...filters, sort: 'updated' }) },
        { id: 'created', label: 'Newest', checked: filters.sort === 'created', onSelect: () => onChange({ ...filters, sort: 'created' }) },
        { id: 'comments', label: 'Most commented', checked: filters.sort === 'comments', onSelect: () => onChange({ ...filters, sort: 'comments' }) },
      ], 'bottom-end')}
    </div>
  );
}

/** Repo-scoped PR / issue list (route q = the visible query). */
export default function RepoLists({ r }: { r: Extract<RepoRoute, { v: 'pulls' | 'issues' }> }) {
  const kind = r.v === 'pulls' ? 'pr' : 'issue';
  const filters = useMemo(() => parseFilters(`${kind === 'pr' ? 'is:pr' : 'is:issue'} ${r.q ?? 'is:open'}`, kind), [r.q, kind]);
  const query = buildQuery(filters, { repo: `${r.owner}/${r.repo}` });
  const onChange = (f: ListFilters) => goGh(ghPath({ ...r, q: routeQuery(f) }), { replace: true });
  return (
    <div className="ghx-scroll">
      <div className="ghx-page">
        <FilterBar filters={filters} onChange={onChange} repo={r}
          right={kind === 'pr'
            ? <button className="ghx-btn primary sm" onClick={() => goGh(`${r.owner}/${r.repo}/compare`)}><Plus size={13} strokeWidth={2} />New pull request</button>
            : <button className="ghx-btn primary sm" onClick={() => goGh(`${r.owner}/${r.repo}/issues/new`)}><Plus size={13} strokeWidth={2} />New issue</button>} />
        <ItemList query={query} emptyTitle={kind === 'pr' ? 'No pull requests match' : 'No issues match'} emptyBody="Try another filter, or clear the query." />
      </div>
    </div>
  );
}
