// Issue detail (timeline, comment, edit, close/reopen with reason, labels/assignees/milestone, reactions)
// and the new-issue form.
import { useCallback, useEffect, useRef, useState } from 'react';
import { CircleCheck, CircleSlash, MoreHorizontal, Pencil, ExternalLink, Copy, ListTodo, RotateCcw, AlertTriangle, ChevronDown, Tag, User } from 'lucide-react';
import { bridge } from '@/lib/bridge';
import { useMenu } from '@/ui/Popover';
import { toast } from '@/ui/Toast';
import { api, type Issue, type TimelineItem, type RepoMeta } from '../api';
import { errorText, invalidate, mutateCache, useGh } from '../client';
import { goGh } from '../nav';
import { useGhAuth } from '../auth';
import { Composer } from '../markdown';
import { Empty, ErrorState, GhAvatar, LabelChip, Picker, RelTime, SkeletonRows, Spinner, StatePill } from '../ui';
import { CommentCard, Timeline, type ConvCtx } from './Timeline';
import { MetaBlocks, Participants } from './Pull';
import { attempt, createTaskFrom, usePickers } from './shared';

type IssueData = { repository: (RepoMeta & { issueOrPullRequest: ({ __typename: 'Issue' } & Issue) | { __typename: 'PullRequest' } | null }) | null };

export default function IssueView({ r }: { r: { owner: string; repo: string; number: number } }) {
  const { owner, repo, number } = r;
  const key = `issue:${owner}/${repo}/${number}`.toLowerCase();
  const q = useGh<IssueData>(key, () => api.issue(owner, repo, number), { staleMs: 20_000, pollMs: 90_000 });
  const node = q.data?.repository?.issueOrPullRequest ?? null;
  const meta = q.data?.repository ?? null;
  // github.com/…/issues/N also addresses PRs: hop over
  useEffect(() => { if (node?.__typename === 'PullRequest') goGh(`${owner}/${repo}/pull/${number}`, { replace: true }); }, [node?.__typename, owner, repo, number]);
  const issue = node?.__typename === 'Issue' ? (node as Issue) : null;

  const [extra, setExtra] = useState<{ items: TimelineItem[]; cursor: string | null; hasNext: boolean; loading: boolean }>({ items: [], cursor: null, hasNext: false, loading: false });
  useEffect(() => { if (issue) setExtra({ items: [], cursor: issue.timelineItems.pageInfo.endCursor, hasNext: issue.timelineItems.pageInfo.hasNextPage, loading: false }); }, [issue?.timelineItems]); // eslint-disable-line react-hooks/exhaustive-deps
  const loadMore = async () => {
    if (!extra.cursor) return;
    setExtra((x) => ({ ...x, loading: true }));
    try {
      const d = await api.issue(owner, repo, number, extra.cursor);
      const n = d.repository?.issueOrPullRequest;
      const t = n && n.__typename === 'Issue' ? (n as Issue).timelineItems : null;
      setExtra((x) => ({ items: [...x.items, ...(t?.nodes ?? [])], cursor: t?.pageInfo.endCursor ?? null, hasNext: !!t?.pageInfo.hasNextPage, loading: false }));
    } catch (e) { toast.error(errorText(e)); setExtra((x) => ({ ...x, loading: false })); }
  };
  const refresh = useCallback(() => { void q.refresh(); invalidate('dash:'); }, [q]);

  if (q.error && !issue) return <div className="ghx-scroll"><div className="ghx-page"><ErrorState error={q.error} retry={() => void q.refresh()} /></div></div>;
  if (!issue || !meta) {
    if (q.data && !node) return <div className="ghx-scroll"><div className="ghx-page"><Empty icon={AlertTriangle} title="Issue not found" body={`${owner}/${repo}#${number} doesn’t exist or you can’t see it.`} /></div></div>;
    return <div className="ghx-scroll"><div className="ghx-page"><div className="ghx-skel" style={{ height: 34, width: '55%', marginBottom: 14 }} /><SkeletonRows n={5} h={80} /></div></div>;
  }
  const canWrite = meta.viewerPermission === 'ADMIN' || meta.viewerPermission === 'MAINTAIN' || meta.viewerPermission === 'WRITE' || meta.viewerPermission === 'TRIAGE';
  const ctx: ConvCtx = { owner, repo, number, canWrite, refresh };
  const canClose = canWrite || !!issue.viewerDidAuthor;
  const setState = async (state: 'open' | 'closed', reason?: 'completed' | 'not_planned', body?: string) => {
    const undo = mutateCache<IssueData>(key, (d) => d?.repository?.issueOrPullRequest ? { ...d, repository: { ...d.repository, issueOrPullRequest: { ...(d.repository.issueOrPullRequest as Issue), state: state === 'open' ? 'OPEN' : 'CLOSED', stateReason: reason === 'not_planned' ? 'NOT_PLANNED' : reason ? 'COMPLETED' : null } as Issue & { __typename: 'Issue' } } } : d);
    const ok = await attempt(async () => {
      if (body?.trim()) await api.comment(owner, repo, number, body);
      await api.updateIssue(owner, repo, number, { state, ...(reason ? { state_reason: reason } : state === 'open' ? { state_reason: 'reopened' } : {}) });
    }, state === 'closed' ? 'Issue closed' : 'Issue reopened');
    if (!ok) undo(); else refresh();
    if (!ok) throw new Error('not saved');
  };

  return (
    <div className="ghx-scroll">
      <div className="ghx-page">
        <IssueHeader issue={issue} ctx={ctx} cacheKey={key} />
        <div className="ghx-detail">
          <div className="ghx-detail-main">
            <CommentCard isBody c={{ id: issue.id, databaseId: 0, author: issue.author, body: issue.body, bodyHTML: issue.bodyHTML, createdAt: issue.createdAt, viewerCanUpdate: issue.viewerCanUpdate, reactionGroups: issue.reactionGroups, authorAssociation: issue.authorAssociation, url: issue.url }}
              ctx={ctx} onEditBody={async (body) => { await api.updateIssue(owner, repo, number, { body }); }} />
            <Timeline items={[...issue.timelineItems.nodes, ...extra.items]} ctx={ctx} hasNext={extra.hasNext} loadMore={() => void loadMore()} loadingMore={extra.loading} />
            {issue.locked ? <div className="ghx-quiet">This conversation is locked.</div> : (
              <div className="ghx-new-cmt">
                <GhAvatar src={useGhAuth.getState().viewer?.avatarUrl} login={useGhAuth.getState().viewer?.login} size={28} />
                <Composer context={`${owner}/${repo}`} submitLabel="Comment" onSubmit={async (b) => { await api.comment(owner, repo, number, b); refresh(); }}
                  allowEmpty={false}
                  secondary={canClose ? (issue.state === 'OPEN'
                    ? [{ label: 'Close as not planned', onClick: (b) => setState('closed', 'not_planned', b) }, { label: 'Close issue', onClick: (b) => setState('closed', 'completed', b) }]
                    : [{ label: 'Reopen issue', onClick: (b) => setState('open', undefined, b) }]) : undefined} />
              </div>
            )}
          </div>
          <aside className="ghx-detail-side">
            <MetaBlocks item={issue} ctx={ctx} cacheKey={key} kind="issue" />
            <Participants list={issue.participants.nodes} total={issue.participants.totalCount} />
          </aside>
        </div>
      </div>
    </div>
  );
}

function IssueHeader({ issue, ctx, cacheKey }: { issue: Issue; ctx: ConvCtx; cacheKey: string }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(issue.title);
  useEffect(() => setTitle(issue.title), [issue.title]);
  const menu = useMenu();
  const btn = useRef<HTMLButtonElement>(null);
  const save = async () => {
    const t = title.trim();
    setEditing(false);
    if (!t || t === issue.title) return;
    const undo = mutateCache<IssueData>(cacheKey, (d) => d?.repository?.issueOrPullRequest ? { ...d, repository: { ...d.repository, issueOrPullRequest: { ...(d.repository.issueOrPullRequest as Issue), title: t } as Issue & { __typename: 'Issue' } } } : d);
    if (!(await attempt(() => api.updateIssue(ctx.owner, ctx.repo, ctx.number, { title: t })))) undo(); else ctx.refresh();
  };
  return (
    <div className="ghx-dhead">
      <div className="ghx-dtitle-row">
        {editing ? (
          <form className="ghx-title-edit" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { setTitle(issue.title); setEditing(false); } }} />
            <button className="ghx-btn primary sm">Save</button>
            <button type="button" className="ghx-btn ghost sm" onClick={() => setEditing(false)}>Cancel</button>
          </form>
        ) : <h1 className="ghx-dtitle" onDoubleClick={() => issue.viewerCanUpdate && setEditing(true)}>{issue.title} <span className="ghx-dnum">#{issue.number}</span></h1>}
        {!editing && (
          <div className="ghx-dtitle-actions">
            {issue.viewerCanUpdate && <button className="ghx-btn sm" onClick={() => setEditing(true)}><Pencil size={12} />Edit</button>}
            <button className="ghx-btn sm primary" onClick={() => goGh(`${ctx.owner}/${ctx.repo}/issues/new`)}>New issue</button>
            <button ref={btn} className="ghx-icon" onClick={() => btn.current && menu.open(btn.current)} aria-label="More actions"><MoreHorizontal size={16} /></button>
          </div>
        )}
      </div>
      <div className="ghx-dmeta">
        <StatePill kind="issue" state={issue.state} reason={issue.stateReason} />
        <span><b>{issue.author?.login ?? 'ghost'}</b> opened this issue <RelTime iso={issue.createdAt} /></span>
      </div>
      {menu.render([
        { id: 'web', label: 'Open on github.com', icon: ExternalLink, onSelect: () => void bridge.win.openExternal(issue.url) },
        { id: 'copy', label: 'Copy link', icon: Copy, onSelect: () => void navigator.clipboard.writeText(issue.url).then(() => toast.success('Link copied')) },
        { id: 'task', label: 'Create Monolith task', icon: ListTodo, onSelect: () => void createTaskFrom(`${issue.title} (${ctx.owner}/${ctx.repo}#${issue.number})`, issue.url) },
        ...(issue.state === 'OPEN' && (ctx.canWrite || issue.viewerDidAuthor) ? [
          { id: 'close', label: 'Close as completed', icon: CircleCheck, separatorBefore: true, onSelect: () => void attempt(() => api.updateIssue(ctx.owner, ctx.repo, ctx.number, { state: 'closed', state_reason: 'completed' }), 'Issue closed').then((ok) => ok && ctx.refresh()) },
          { id: 'np', label: 'Close as not planned', icon: CircleSlash, onSelect: () => void attempt(() => api.updateIssue(ctx.owner, ctx.repo, ctx.number, { state: 'closed', state_reason: 'not_planned' }), 'Issue closed').then((ok) => ok && ctx.refresh()) },
        ] : []),
        ...(issue.state === 'CLOSED' && (ctx.canWrite || issue.viewerDidAuthor) ? [{ id: 'reopen', label: 'Reopen issue', icon: RotateCcw, separatorBefore: true, onSelect: () => void attempt(() => api.updateIssue(ctx.owner, ctx.repo, ctx.number, { state: 'open' }), 'Issue reopened').then((ok) => ok && ctx.refresh()) }] : []),
      ], 'bottom-end')}
    </div>
  );
}

export function NewIssue({ owner, repo }: { owner: string; repo: string }) {
  const [title, setTitle] = useState('');
  const [labels, setLabels] = useState<string[]>([]);
  const [assignees, setAssignees] = useState<string[]>([]);
  const [open, setOpen] = useState<null | 'labels' | 'assignees'>(null);
  const [err, setErr] = useState<string | null>(null);
  const lBtn = useRef<HTMLButtonElement>(null), aBtn = useRef<HTMLButtonElement>(null);
  const pickers = usePickers(owner, repo);
  const submit = async (body: string) => {
    if (!title.trim()) { setErr('Add a title'); throw new Error('Add a title'); }
    const r = await api.createIssue(owner, repo, { title: title.trim(), body, labels, assignees });
    toast.success(`Created #${r.number}`);
    invalidate('search:');
    goGh(`${owner}/${repo}/issues/${r.number}`, { replace: true });
  };
  return (
    <div className="ghx-scroll">
      <div className="ghx-page narrow">
        <h1 className="ghx-h1 sm">New issue in {owner}/{repo}</h1>
        <input className="ghx-input big" autoFocus placeholder="Title" value={title} onChange={(e) => { setTitle(e.target.value); setErr(null); }} />
        <div className="ghx-new-meta">
          <button ref={lBtn} className="ghx-fbtn" onClick={() => setOpen('labels')}><Tag size={13} />{labels.length ? '' : 'Labels'}{labels.map((l) => <LabelChip key={l} label={pickers.data?.labels.nodes.find((x) => x.name === l) ?? { name: l, color: '888888' }} />)}<ChevronDown size={12} /></button>
          <button ref={aBtn} className="ghx-fbtn" onClick={() => setOpen('assignees')}><User size={13} />{assignees.length ? assignees.join(', ') : 'Assignees'}<ChevronDown size={12} /></button>
          {pickers.loading && <Spinner />}
        </div>
        {err && <div className="ghc-err">{err}</div>}
        <Composer context={`${owner}/${repo}`} placeholder="Describe the issue. Markdown supported." submitLabel="Create issue" onSubmit={submit} onCancel={() => history.length ? goGh(`${owner}/${repo}/issues`) : undefined} allowEmpty />
        <Picker anchor={lBtn.current} open={open === 'labels'} onClose={() => setOpen(null)} title="Apply labels" loading={pickers.loading}
          items={(pickers.data?.labels.nodes ?? []).map((l) => ({ id: l.name, label: l.name, sub: l.description ?? undefined, color: l.color }))} selected={labels} onApply={setLabels} />
        <Picker anchor={aBtn.current} open={open === 'assignees'} onClose={() => setOpen(null)} title="Assignees" loading={pickers.loading}
          items={(pickers.data?.assignableUsers.nodes ?? []).map((u) => ({ id: u.login, label: u.login, sub: u.name ?? undefined, avatar: u.avatarUrl }))} selected={assignees} onApply={setAssignees} />
      </div>
    </div>
  );
}
