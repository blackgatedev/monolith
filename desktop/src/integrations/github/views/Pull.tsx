// Pull request detail: header (editable title, branches, state), tabs (conversation, commits, checks, files),
// sidebar (reviewers, assignees, labels, milestone, linked issues), review submission and the merge box.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  GitMerge, GitPullRequestClosed, GitPullRequestDraft, Eye, Check, X, ChevronDown, Copy, MoreHorizontal, Pencil, Trash2, ExternalLink, RotateCcw,
  MessageSquare, GitCommitHorizontal, ListChecks, FileDiff, AlertTriangle, CircleCheck, CircleDot, GitBranch, ListTodo, Settings2, Loader2,
} from 'lucide-react';
import { bridge } from '@/lib/bridge';
import { useMenu, Popover } from '@/ui/Popover';
import { confirm } from '@/ui/Modal';
import { toast } from '@/ui/Toast';
import { api, type Actor, type CheckContext, type PullRequest, type TimelineItem, type Label, type Milestone } from '../api';
import { errorText, invalidate, mutateCache, useGh } from '../client';
import { ghPath, type PullTab } from '../route';
import { goGh } from '../nav';
import { useGhAuth } from '../auth';
import { Composer, Html } from '../markdown';
import { CheckIcon, Diffstat, EASE, Empty, ErrorState, GhAvatar, LabelChip, RelTime, SkeletonRows, Spinner, StatePill, runState, Picker, type PickItem } from '../ui';
import { CommentCard, Timeline, type ConvCtx } from './Timeline';
import { DiffFiles, type ReviewCtx } from './Files';
import { attempt, createTaskFrom, usePickers } from './shared';

type PullData = { repository: (import('../api').RepoMeta & { pullRequest: PullRequest | null }) | null };

export default function PullView({ r }: { r: { owner: string; repo: string; number: number; tab: PullTab } }) {
  const { owner, repo, number } = r;
  const key = `pull:${owner}/${repo}/${number}`.toLowerCase();
  const q = useGh<PullData>(key, () => api.pull(owner, repo, number), { staleMs: 20_000, pollMs: 90_000 });
  const threadsKey = `threads:${owner}/${repo}/${number}`.toLowerCase();
  const th = useGh(threadsKey, () => api.threads(owner, repo, number).then((d) => d.repository.pullRequest), { staleMs: 20_000 });
  const pr = q.data?.repository?.pullRequest ?? null;
  const meta = q.data?.repository ?? null;

  // timeline pages beyond the first
  const [extra, setExtra] = useState<{ items: TimelineItem[]; cursor: string | null; hasNext: boolean; loading: boolean }>({ items: [], cursor: null, hasNext: false, loading: false });
  useEffect(() => { if (pr) setExtra({ items: [], cursor: pr.timelineItems.pageInfo.endCursor, hasNext: pr.timelineItems.pageInfo.hasNextPage, loading: false }); }, [pr?.timelineItems]); // eslint-disable-line react-hooks/exhaustive-deps
  const loadMore = async () => {
    if (!extra.cursor) return;
    setExtra((x) => ({ ...x, loading: true }));
    try {
      const d = await api.pull(owner, repo, number, extra.cursor);
      const t = d.repository?.pullRequest?.timelineItems;
      setExtra((x) => ({ items: [...x.items, ...(t?.nodes ?? [])], cursor: t?.pageInfo.endCursor ?? null, hasNext: !!t?.pageInfo.hasNextPage, loading: false }));
    } catch (e) { toast.error(errorText(e)); setExtra((x) => ({ ...x, loading: false })); }
  };

  const refresh = useCallback(() => { void q.refresh(); invalidate(threadsKey); invalidate(`dash:`); }, [q, threadsKey]);
  const [viewedLocal, setViewedLocal] = useState<Record<string, boolean>>({});
  const viewed = useMemo(() => {
    const v: Record<string, boolean> = {};
    for (const f of th.data?.files.nodes ?? []) v[f.path] = f.viewerViewedState === 'VIEWED';
    return { ...v, ...viewedLocal };
  }, [th.data, viewedLocal]);
  const setViewed = useCallback((path: string, on: boolean) => {
    setViewedLocal((v) => ({ ...v, [path]: on }));
    if (pr) void attempt(() => api.markViewed(pr.id, path, on)).then((ok) => { if (!ok) setViewedLocal((v) => ({ ...v, [path]: !on })); });
  }, [pr]);

  if (q.error && !pr) return <div className="ghx-scroll"><div className="ghx-page"><ErrorState error={q.error} retry={() => void q.refresh()} /></div></div>;
  if (!pr || !meta) {
    if (q.data && !pr) return <div className="ghx-scroll"><div className="ghx-page"><Empty icon={AlertTriangle} title="Pull request not found" body={`${owner}/${repo}#${number} doesn’t exist or you can’t see it.`} /></div></div>;
    return <div className="ghx-scroll"><div className="ghx-page"><div className="ghx-skel" style={{ height: 34, width: '60%', marginBottom: 14 }} /><SkeletonRows n={5} h={80} /></div></div>;
  }

  const canWrite = meta.viewerPermission === 'ADMIN' || meta.viewerPermission === 'MAINTAIN' || meta.viewerPermission === 'WRITE';
  const pendingId = pr.pending.nodes[0]?.id ?? null;
  const ctx: ConvCtx = { owner, repo, number, prId: pr.id, pendingReviewId: pendingId, canWrite, refresh };
  const reviewCtx: ReviewCtx = { ...ctx, prId: pr.id, headSha: pr.headRefOid, threads: th.data?.reviewThreads.nodes ?? [], viewed, setViewed };
  const checks = pr.commits.nodes[0]?.commit.statusCheckRollup;
  const tab = r.tab;
  const setTab = (t: PullTab) => goGh(ghPath({ v: 'pull', owner, repo, number, tab: t }), { replace: true });
  const comments = pr.timelineItems.nodes.filter((x) => x.__typename === 'IssueComment' || x.__typename === 'PullRequestReview').length;

  return (
    <div className={`ghx-scroll ${tab === 'files' ? 'noscroll' : ''}`}>
      <div className={`ghx-page ${tab === 'files' ? 'full' : ''}`}>
        <PullHeader pr={pr} ctx={ctx} pullKey={key} />
        <div className="ghx-ptabs">
          <PTab on={tab === 'conversation'} onClick={() => setTab('conversation')} icon={MessageSquare} label="Conversation" count={comments} />
          <PTab on={tab === 'commits'} onClick={() => setTab('commits')} icon={GitCommitHorizontal} label="Commits" count={pr.commits.totalCount} />
          <PTab on={tab === 'checks'} onClick={() => setTab('checks')} icon={ListChecks} label="Checks" count={checks?.contexts.nodes.length} state={checks?.state} />
          <PTab on={tab === 'files'} onClick={() => setTab('files')} icon={FileDiff} label="Files changed" count={pr.changedFiles} />
          <span className="ghx-grow" />
          <Diffstat add={pr.additions} del={pr.deletions} />
          {pr.state === 'OPEN' && <ReviewButton pr={pr} ctx={ctx} />}
        </div>
        {tab === 'conversation' && (
          <div className="ghx-detail">
            <div className="ghx-detail-main">
              <CommentCard isBody c={{ id: pr.id, databaseId: 0, author: pr.author, body: pr.body, bodyHTML: pr.bodyHTML, createdAt: pr.createdAt, viewerCanUpdate: pr.viewerCanUpdate, reactionGroups: pr.reactionGroups, authorAssociation: pr.authorAssociation, url: pr.url }}
                ctx={ctx} onEditBody={async (body) => { await api.updatePull(owner, repo, number, { body }); }} />
              <Timeline items={[...pr.timelineItems.nodes, ...extra.items]} ctx={ctx} threads={th.data?.reviewThreads.nodes} hasNext={extra.hasNext} loadMore={() => void loadMore()} loadingMore={extra.loading} />
              <MergeBox pr={pr} meta={meta} ctx={ctx} pullKey={key} />
              <div className="ghx-new-cmt">
                <GhAvatar src={useGhAuth.getState().viewer?.avatarUrl} login={useGhAuth.getState().viewer?.login} size={28} />
                <Composer context={`${owner}/${repo}`} submitLabel="Comment"
                  onSubmit={async (b) => { await api.comment(owner, repo, number, b); refresh(); }}
                  secondary={pr.state !== 'MERGED' && (canWrite || pr.viewerDidAuthor) ? [{
                    label: pr.state === 'OPEN' ? 'Close with comment' : 'Reopen with comment',
                    onClick: async (b) => { if (b.trim()) await api.comment(owner, repo, number, b); await api.updatePull(owner, repo, number, { state: pr.state === 'OPEN' ? 'closed' : 'open' }); refresh(); },
                  }] : undefined} allowEmpty={false} />
              </div>
            </div>
            <PullSidebar pr={pr} ctx={ctx} pullKey={key} />
          </div>
        )}
        {tab === 'commits' && <PullCommits owner={owner} repo={repo} number={number} />}
        {tab === 'checks' && <Checks contexts={checks?.contexts.nodes ?? []} owner={owner} repo={repo} />}
        {tab === 'files' && <PullFiles owner={owner} repo={repo} number={number} headSha={pr.headRefOid} review={reviewCtx} />}
      </div>
    </div>
  );
}

function PTab({ on, onClick, icon: I, label, count, state }: { on: boolean; onClick: () => void; icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; label: string; count?: number; state?: string | null }) {
  return (
    <button className={`ghx-ptab ${on ? 'on' : ''}`} onClick={onClick}>
      <I size={14} strokeWidth={1.7} />{label}{count !== undefined && <span className="ghx-count">{count}</span>}{state && <CheckIcon state={state} size={11} />}
      {on && <motion.span layoutId="ghx-ptab-line" className="ghx-tab-line" transition={{ duration: 0.28, ease: EASE }} />}
    </button>
  );
}

function PullHeader({ pr, ctx, pullKey }: { pr: PullRequest; ctx: ConvCtx; pullKey: string }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(pr.title);
  useEffect(() => setTitle(pr.title), [pr.title]);
  const menu = useMenu();
  const btn = useRef<HTMLButtonElement>(null);
  const state = pr.merged ? 'MERGED' : pr.state;
  const saveTitle = async () => {
    const t = title.trim();
    setEditing(false);
    if (!t || t === pr.title) return;
    const undo = mutateCache<PullData>(pullKey, (d) => d && d.repository?.pullRequest ? { ...d, repository: { ...d.repository, pullRequest: { ...d.repository.pullRequest, title: t } } } : d);
    if (!(await attempt(() => api.updatePull(ctx.owner, ctx.repo, ctx.number, { title: t })))) undo(); else ctx.refresh();
  };
  const setState = async (s: 'open' | 'closed') => {
    if (s === 'closed' && !(await confirm({ title: 'Close this pull request?', body: 'You can reopen it later.', confirm: 'Close pull request' }))) return;
    if (await attempt(() => api.updatePull(ctx.owner, ctx.repo, ctx.number, { state: s }), s === 'closed' ? 'Pull request closed' : 'Pull request reopened')) ctx.refresh();
  };
  const draftToggle = async () => {
    if (await attempt(() => (pr.isDraft ? api.readyForReview(pr.id) : api.toDraft(pr.id)), pr.isDraft ? 'Marked ready for review' : 'Converted to draft')) ctx.refresh();
  };
  const branch = (name: string, repoName?: string | null) => (
    <button className="ghx-branch" title="Copy branch name" onClick={() => void navigator.clipboard.writeText(name).then(() => toast.success('Branch name copied'))}>
      <GitBranch size={11} strokeWidth={1.8} />{repoName && repoName !== `${ctx.owner}/${ctx.repo}` ? `${repoName.split('/')[0]}:` : ''}{name}
    </button>
  );
  const canEdit = pr.viewerCanUpdate;
  return (
    <div className="ghx-dhead">
      <div className="ghx-dtitle-row">
        {editing ? (
          <form className="ghx-title-edit" onSubmit={(e) => { e.preventDefault(); void saveTitle(); }}>
            <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { setTitle(pr.title); setEditing(false); } }} />
            <button className="ghx-btn primary sm">Save</button>
            <button type="button" className="ghx-btn ghost sm" onClick={() => { setTitle(pr.title); setEditing(false); }}>Cancel</button>
          </form>
        ) : (
          <h1 className="ghx-dtitle" onDoubleClick={() => canEdit && setEditing(true)}>{pr.title} <span className="ghx-dnum">#{pr.number}</span></h1>
        )}
        {!editing && (
          <div className="ghx-dtitle-actions">
            {canEdit && <button className="ghx-btn sm" onClick={() => setEditing(true)}><Pencil size={12} />Edit</button>}
            <button ref={btn} className="ghx-icon" onClick={() => btn.current && menu.open(btn.current)} aria-label="More actions"><MoreHorizontal size={16} /></button>
          </div>
        )}
      </div>
      <div className="ghx-dmeta">
        <StatePill kind="pr" state={state} draft={pr.isDraft} />
        <span>
          <b>{pr.author?.login ?? 'ghost'}</b> {pr.merged ? <>merged {pr.commits.totalCount} commit{pr.commits.totalCount === 1 ? '' : 's'} into</> : <>wants to merge {pr.commits.totalCount} commit{pr.commits.totalCount === 1 ? '' : 's'} into</>} {branch(pr.baseRefName)} from {branch(pr.headRefName, pr.headRepository?.nameWithOwner)}
        </span>
        <span className="ghx-dim">· <RelTime iso={pr.merged ? pr.mergedAt : pr.createdAt} /></span>
      </div>
      {menu.render([
        { id: 'web', label: 'Open on github.com', icon: ExternalLink, onSelect: () => void bridge.win.openExternal(pr.url) },
        { id: 'copy', label: 'Copy link', icon: Copy, onSelect: () => void navigator.clipboard.writeText(pr.url).then(() => toast.success('Link copied')) },
        { id: 'task', label: 'Create Monolith task', icon: ListTodo, onSelect: () => void createTaskFrom(`${pr.title} (${ctx.owner}/${ctx.repo}#${pr.number})`, pr.url) },
        ...(pr.state === 'OPEN' && canEdit ? [{ id: 'draft', label: pr.isDraft ? 'Mark ready for review' : 'Convert to draft', icon: pr.isDraft ? Eye : GitPullRequestDraft, separatorBefore: true, onSelect: () => void draftToggle() }] : []),
        ...(canEdit && pr.state === 'OPEN' ? [{ id: 'close', label: 'Close pull request', icon: GitPullRequestClosed, danger: true, onSelect: () => void setState('closed') }] : []),
        ...(canEdit && pr.state === 'CLOSED' && !pr.merged ? [{ id: 'reopen', label: 'Reopen pull request', icon: RotateCcw, onSelect: () => void setState('open') }] : []),
      ], 'bottom-end')}
    </div>
  );
}

// ── Review submission ───────────────────────────────────────────────────────
function ReviewButton({ pr, ctx }: { pr: PullRequest; ctx: ConvCtx }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const pending = pr.pending.nodes[0];
  const [event, setEvent] = useState<'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'>('COMMENT');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const own = !!pr.viewerDidAuthor;
  const submit = async () => {
    if (event !== 'APPROVE' && !body.trim() && !pending?.comments.totalCount) { toast.error('Add a comment to submit this review'); return; }
    setBusy(true);
    const ok = await attempt(() => (pending ? api.submitReview(pending.id, event, body || undefined) : api.submitNewReview(pr.id, event, body || undefined)),
      event === 'APPROVE' ? 'Approved' : event === 'REQUEST_CHANGES' ? 'Changes requested' : 'Review submitted');
    setBusy(false);
    if (ok) { setOpen(false); setBody(''); ctx.refresh(); }
  };
  const discard = async () => {
    if (!pending || !(await confirm({ title: 'Discard your pending review?', body: `${pending.comments.totalCount} pending comment(s) will be deleted.`, confirm: 'Discard', danger: true }))) return;
    if (await attempt(() => api.discardReview(pending.id), 'Pending review discarded')) { setOpen(false); ctx.refresh(); }
  };
  return (
    <>
      <button ref={btn} className={`ghx-btn sm ${pending ? 'primary' : ''}`} onClick={() => setOpen(true)}>
        <Eye size={13} strokeWidth={1.8} />{pending ? `Finish review` : 'Review'}{pending && pending.comments.totalCount > 0 && <span className="ghx-count inv">{pending.comments.totalCount}</span>}<ChevronDown size={12} />
      </button>
      <Popover open={open} anchor={btn.current} onClose={() => setOpen(false)} placement="bottom-end" width={420}>
        <div className="ghx-review-pop" onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') void submit(); e.stopPropagation(); }}>
          <div className="ghx-pick-title">Finish your review</div>
          <textarea autoFocus className="ghc-input" rows={4} placeholder="Leave a comment" value={body} onChange={(e) => setBody(e.target.value)} />
          <div className="ghx-radios">
            {([['COMMENT', 'Comment', 'General feedback without explicit approval.', MessageSquare], ['APPROVE', 'Approve', 'Give your approval to merge.', Check], ['REQUEST_CHANGES', 'Request changes', 'Feedback that must be addressed before merging.', X]] as const).map(([v, l, d, I]) => (
              <label key={v} className={`ghx-radio ${event === v ? 'on' : ''} ${own && v !== 'COMMENT' ? 'off' : ''}`} title={own && v !== 'COMMENT' ? 'You can’t approve or request changes on your own pull request' : undefined}>
                <input type="radio" name="ev" checked={event === v} disabled={own && v !== 'COMMENT'} onChange={() => setEvent(v)} />
                <I size={14} strokeWidth={1.9} /><span><b>{l}</b><span>{d}</span></span>
              </label>
            ))}
          </div>
          <div className="ghx-review-foot">
            {pending && <button className="ghx-btn ghost sm danger" onClick={() => void discard()}><Trash2 size={12} />Discard {pending.comments.totalCount} pending</button>}
            <span className="ghx-grow" />
            <button className="ghx-btn primary sm" disabled={busy} onClick={() => void submit()}>{busy ? <Spinner /> : 'Submit review'}</button>
          </div>
        </div>
      </Popover>
    </>
  );
}

// ── Merge box ───────────────────────────────────────────────────────────────
type MergeMethod = 'MERGE' | 'SQUASH' | 'REBASE';
const METHOD_LABEL: Record<MergeMethod, string> = { MERGE: 'Create a merge commit', SQUASH: 'Squash and merge', REBASE: 'Rebase and merge' };

function MergeBox({ pr, meta, ctx, pullKey }: { pr: PullRequest; meta: import('../api').RepoMeta; ctx: ConvCtx; pullKey: string }) {
  const allowed = (['SQUASH', 'MERGE', 'REBASE'] as MergeMethod[]).filter((m) => (m === 'MERGE' ? meta.mergeCommitAllowed : m === 'SQUASH' ? meta.squashMergeAllowed : meta.rebaseMergeAllowed) !== false);
  const [method, setMethod] = useState<MergeMethod>(() => {
    try { const m = localStorage.getItem(`gh.merge.${meta.nameWithOwner}`) as MergeMethod | null; if (m && allowed.includes(m)) return m; } catch { /* ignore */ }
    return allowed[0] ?? 'MERGE';
  });
  const [confirming, setConfirming] = useState(false);
  const [headline, setHeadline] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleteBranch, setDeleteBranch] = useState(!meta.deleteBranchOnMerge);
  const menu = useMenu();
  const btn = useRef<HTMLButtonElement>(null);
  const checks = pr.commits.nodes[0]?.commit.statusCheckRollup;
  const ctxs = checks?.contexts.nodes ?? [];
  const failing = ctxs.filter((c) => runState(c.status ?? (c.state ? 'completed' : null), c.conclusion ?? c.state) === 'FAILURE').length;
  const pending = ctxs.filter((c) => runState(c.status ?? (c.state === 'PENDING' ? 'in_progress' : 'completed'), c.conclusion ?? c.state) === 'PENDING').length;
  const canWrite = ctx.canWrite;

  if (pr.merged) {
    return (
      <div className="ghx-merge merged">
        <div className="ghx-merge-ic"><GitMerge size={18} /></div>
        <div className="ghx-merge-text"><b>Pull request successfully merged{pr.mergedBy ? ` by ${pr.mergedBy.login}` : ''}</b><span>The {pr.headRefName} branch can be safely deleted.</span></div>
        {canWrite && !pr.isCrossRepository && <button className="ghx-btn sm" onClick={() => void attempt(() => api.deleteBranch(ctx.owner, ctx.repo, pr.headRefName), 'Branch deleted').then((ok) => ok && ctx.refresh())}><Trash2 size={12} />Delete branch</button>}
      </div>
    );
  }
  if (pr.state === 'CLOSED') {
    return <div className="ghx-merge closed"><div className="ghx-merge-ic"><GitPullRequestClosed size={18} /></div><div className="ghx-merge-text"><b>Closed with unmerged commits</b><span>This pull request is closed.</span></div></div>;
  }

  const conflict = pr.mergeable === 'CONFLICTING';
  const blocked = pr.mergeStateStatus === 'BLOCKED';
  const behind = pr.mergeStateStatus === 'BEHIND';
  const ready = !pr.isDraft && !conflict && pr.mergeable === 'MERGEABLE' && (!blocked || pr.viewerCanMergeAsAdmin);
  const tone = conflict || failing ? 'bad' : ready ? 'ok' : 'wait';

  const doMerge = async () => {
    setBusy(true);
    try {
      try { localStorage.setItem(`gh.merge.${meta.nameWithOwner}`, method); } catch { /* ignore */ }
      const undo = mutateCache<PullData>(pullKey, (d) => d?.repository?.pullRequest ? { ...d, repository: { ...d.repository, pullRequest: { ...d.repository.pullRequest, merged: true, state: 'MERGED' } } } : d);
      try { await api.mergePull(pr.id, method, headline.trim() || undefined, undefined, pr.headRefOid); }
      catch (e) { undo(); throw e; }
      toast.success('Pull request merged');
      if (deleteBranch && !pr.isCrossRepository && !meta.deleteBranchOnMerge) await attempt(() => api.deleteBranch(ctx.owner, ctx.repo, pr.headRefName));
      setConfirming(false);
      ctx.refresh();
    } catch (e) { toast.error(errorText(e)); }
    finally { setBusy(false); }
  };

  return (
    <div className={`ghx-merge ${tone}`}>
      <div className="ghx-merge-rows">
        <MergeRow ok={pr.reviewDecision === 'APPROVED' ? true : pr.reviewDecision === 'CHANGES_REQUESTED' ? false : null}
          title={pr.reviewDecision === 'APPROVED' ? 'Changes approved' : pr.reviewDecision === 'CHANGES_REQUESTED' ? 'Changes requested' : pr.reviewDecision === 'REVIEW_REQUIRED' ? 'Review required' : 'No required reviews'}
          sub={pr.latestOpinionatedReviews.nodes.length ? pr.latestOpinionatedReviews.nodes.map((r) => `${r.author?.login ?? 'ghost'} ${r.state === 'APPROVED' ? 'approved' : r.state === 'CHANGES_REQUESTED' ? 'requested changes' : 'commented'}`).join(' · ') : undefined} />
        {ctxs.length > 0 && <MergeRow ok={failing ? false : pending ? null : true} title={failing ? `${failing} failing check${failing === 1 ? '' : 's'}` : pending ? `${pending} check${pending === 1 ? '' : 's'} in progress` : 'All checks have passed'} sub={`${ctxs.length} check${ctxs.length === 1 ? '' : 's'}`} />}
        <MergeRow ok={conflict ? false : pr.mergeable === 'MERGEABLE' ? true : null}
          title={conflict ? 'This branch has conflicts that must be resolved' : pr.mergeable === 'UNKNOWN' ? 'Checking mergeability…' : behind ? 'This branch is out of date with the base branch' : blocked ? 'Merging is blocked' : 'No conflicts with the base branch'}
          sub={conflict ? 'Resolve conflicts on github.com or locally.' : blocked ? 'Branch protection rules aren’t satisfied yet.' : undefined} />
      </div>
      {pr.isDraft ? (
        <div className="ghx-merge-act">
          <span className="ghx-dim">This pull request is still a work in progress.</span>
          {pr.viewerCanUpdate && <button className="ghx-btn sm" onClick={() => void attempt(() => api.readyForReview(pr.id), 'Marked ready for review').then((ok) => ok && ctx.refresh())}><Eye size={12} />Ready for review</button>}
        </div>
      ) : canWrite ? (
        <AnimatePresence initial={false} mode="wait">
          {confirming ? (
            <motion.div key="c" className="ghx-merge-confirm" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2, ease: EASE }}>
              {method !== 'REBASE' && <input className="ghx-input" value={headline} onChange={(e) => setHeadline(e.target.value)} placeholder={method === 'SQUASH' ? `${pr.title} (#${pr.number})` : `Merge pull request #${pr.number} from ${pr.headRefName}`} />}
              {!pr.isCrossRepository && !meta.deleteBranchOnMerge && <label className="ghx-check-label"><input type="checkbox" checked={deleteBranch} onChange={(e) => setDeleteBranch(e.target.checked)} />Delete <code>{pr.headRefName}</code> after merging</label>}
              <div className="ghx-merge-act">
                <button className="ghx-btn primary" disabled={busy} onClick={() => void doMerge()}>{busy ? <Loader2 size={13} className="mono-spin" /> : <GitMerge size={13} />}Confirm {METHOD_LABEL[method].toLowerCase()}</button>
                <button className="ghx-btn ghost" onClick={() => setConfirming(false)}>Cancel</button>
              </div>
            </motion.div>
          ) : (
            <motion.div key="m" className="ghx-merge-act" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
              <div className="ghx-split">
                <button className={`ghx-btn ${ready ? 'primary' : ''}`} disabled={!allowed.length || conflict || (blocked && !pr.viewerCanMergeAsAdmin)} onClick={() => setConfirming(true)}><GitMerge size={13} />{METHOD_LABEL[method]}</button>
                <button ref={btn} className={`ghx-btn ${ready ? 'primary' : ''} caret`} onClick={() => btn.current && menu.open(btn.current)} aria-label="Merge method"><ChevronDown size={13} /></button>
              </div>
              {blocked && pr.viewerCanMergeAsAdmin && <span className="ghx-dim">You can bypass branch protections as an admin.</span>}
            </motion.div>
          )}
        </AnimatePresence>
      ) : (
        <div className="ghx-merge-act"><span className="ghx-dim">Only people with write access can merge.</span></div>
      )}
      {menu.render(allowed.map((m) => ({ id: m, label: METHOD_LABEL[m], checked: m === method, onSelect: () => setMethod(m) })), 'bottom-start')}
    </div>
  );
}

function MergeRow({ ok, title, sub }: { ok: boolean | null; title: string; sub?: string }) {
  return (
    <div className="ghx-merge-row">
      <span className={`ghx-merge-dot ${ok === true ? 'ok' : ok === false ? 'bad' : 'wait'}`}>{ok === true ? <Check size={12} strokeWidth={2.6} /> : ok === false ? <X size={12} strokeWidth={2.6} /> : <CircleDot size={12} strokeWidth={2.4} />}</span>
      <div><b>{title}</b>{sub && <span>{sub}</span>}</div>
    </div>
  );
}

// ── Sidebar ─────────────────────────────────────────────────────────────────
function PullSidebar({ pr, ctx, pullKey }: { pr: PullRequest; ctx: ConvCtx; pullKey: string }) {
  return (
    <aside className="ghx-detail-side">
      <ReviewersBlock pr={pr} ctx={ctx} pullKey={pullKey} />
      <MetaBlocks item={pr} ctx={ctx} cacheKey={pullKey} kind="pr" />
      {pr.closingIssuesReferences.nodes.length > 0 && (
        <div className="ghx-side-block">
          <div className="ghx-side-title">Closes</div>
          {pr.closingIssuesReferences.nodes.map((i) => (
            <button key={i.url} className="ghx-side-link" onClick={() => goGh(`${i.repository.nameWithOwner}/issues/${i.number}`)}>
              {i.state === 'OPEN' ? <CircleDot size={13} className="ghx-state open" /> : <CircleCheck size={13} className="ghx-state merged" />}<span>{i.title}</span><span className="ghx-dim">#{i.number}</span>
            </button>
          ))}
        </div>
      )}
      <Participants list={pr.participants.nodes} total={pr.participants.totalCount} />
    </aside>
  );
}

export function Participants({ list, total }: { list: Actor[]; total: number }) {
  if (!list.length) return null;
  return (
    <div className="ghx-side-block">
      <div className="ghx-side-title">{total} participant{total === 1 ? '' : 's'}</div>
      <div className="ghx-avwrap">{list.map((a) => <button key={a.login} onClick={() => goGh(a.login)} className="ghx-av-btn"><GhAvatar src={a.avatarUrl} login={a.login} size={24} /></button>)}</div>
    </div>
  );
}

function ReviewersBlock({ pr, ctx, pullKey }: { pr: PullRequest; ctx: ConvCtx; pullKey: string }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const pickers = usePickers(open ? ctx.owner : undefined, ctx.repo);
  const requested = pr.reviewRequests.nodes.map((n) => n.requestedReviewer).filter((x): x is Actor & { __typename: 'User' } => !!x && x.__typename === 'User');
  const reviewed = pr.latestOpinionatedReviews.nodes;
  const items: PickItem[] = (pickers.data?.assignableUsers.nodes ?? []).filter((u) => u.login !== pr.author?.login).map((u) => ({ id: u.login, label: u.login, sub: u.name ?? undefined, avatar: u.avatarUrl }));
  const apply = async (ids: string[]) => {
    const cur = requested.map((r) => r.login);
    const add = ids.filter((x) => !cur.includes(x)), rem = cur.filter((x) => !ids.includes(x));
    const users = pickers.data?.assignableUsers.nodes ?? [];
    const undo = mutateCache<PullData>(pullKey, (d) => d?.repository?.pullRequest ? { ...d, repository: { ...d.repository, pullRequest: { ...d.repository.pullRequest, reviewRequests: { nodes: ids.map((id) => ({ requestedReviewer: { __typename: 'User' as const, login: id, avatarUrl: users.find((u) => u.login === id)?.avatarUrl ?? '' } })) } } } } : d);
    const ok = await attempt(async () => { if (add.length) await api.requestReviewers(ctx.owner, ctx.repo, ctx.number, add); if (rem.length) await api.removeReviewers(ctx.owner, ctx.repo, ctx.number, rem); });
    if (!ok) undo(); else ctx.refresh();
  };
  return (
    <div className="ghx-side-block">
      <button ref={btn} className="ghx-side-title btn" disabled={!ctx.canWrite} onClick={() => setOpen(true)}>Reviewers{ctx.canWrite && <Settings2 size={13} />}</button>
      {!requested.length && !reviewed.length && <div className="ghx-dim sm">No reviews</div>}
      {reviewed.map((r) => (
        <div key={r.author?.login} className="ghx-side-person"><GhAvatar src={r.author?.avatarUrl} login={r.author?.login} size={18} /><span>{r.author?.login}</span>
          <span className={`ghx-rev-state ${r.state === 'APPROVED' ? 'ok' : r.state === 'CHANGES_REQUESTED' ? 'bad' : ''}`} title={r.state.toLowerCase().replace('_', ' ')}>{r.state === 'APPROVED' ? <Check size={13} strokeWidth={2.4} /> : r.state === 'CHANGES_REQUESTED' ? <X size={13} strokeWidth={2.4} /> : <MessageSquare size={12} />}</span></div>
      ))}
      {requested.filter((r) => !reviewed.some((x) => x.author?.login === r.login)).map((r) => (
        <div key={r.login} className="ghx-side-person"><GhAvatar src={r.avatarUrl} login={r.login} size={18} /><span>{r.login}</span><span className="ghx-rev-state wait" title="Awaiting review"><CircleDot size={11} /></span></div>
      ))}
      {pr.reviewRequests.nodes.filter((n) => n.requestedReviewer?.__typename === 'Team').map((n) => <div key={(n.requestedReviewer as { slug: string }).slug} className="ghx-side-person"><span className="ghx-team">T</span><span>{(n.requestedReviewer as { name: string }).name}</span></div>)}
      <Picker anchor={btn.current} open={open} onClose={() => setOpen(false)} title="Request up to 15 reviewers" items={items} selected={requested.map((r) => r.login)} onApply={(ids) => void apply(ids)} loading={pickers.loading} placeholder="Type or choose a user" />
    </div>
  );
}

/** Assignees, labels and milestone (shared with issues). */
export function MetaBlocks({ item, ctx, cacheKey, kind }: { item: { assignees: { nodes: Actor[] }; labels: { nodes: Label[] }; milestone: Milestone | null }; ctx: ConvCtx; cacheKey: string; kind: 'pr' | 'issue' }) {
  const [open, setOpen] = useState<null | 'assignees' | 'labels' | 'milestone'>(null);
  const aBtn = useRef<HTMLButtonElement>(null), lBtn = useRef<HTMLButtonElement>(null), mBtn = useRef<HTMLButtonElement>(null);
  const pickers = usePickers(open ? ctx.owner : undefined, ctx.repo);
  const canTriage = ctx.canWrite;
  const patchItem = (fn: (x: Record<string, unknown>) => Record<string, unknown>) => mutateCache<Record<string, unknown>>(cacheKey, (d) => {
    const repo = d?.repository as Record<string, unknown> | undefined;
    if (!repo) return d;
    const k = kind === 'pr' ? 'pullRequest' : 'issueOrPullRequest';
    const it = repo[k] as Record<string, unknown> | undefined;
    return it ? { ...d, repository: { ...repo, [k]: fn(it) } } : d;
  });
  const setLabels = async (names: string[]) => {
    const all = pickers.data?.labels.nodes ?? [];
    const undo = patchItem((x) => ({ ...x, labels: { nodes: names.map((n) => all.find((l) => l.name === n) ?? { name: n, color: '888888' }) } }));
    if (!(await attempt(() => api.updateIssue(ctx.owner, ctx.repo, ctx.number, { labels: names })))) undo(); else ctx.refresh();
  };
  const setAssignees = async (logins: string[]) => {
    const users = pickers.data?.assignableUsers.nodes ?? [];
    const undo = patchItem((x) => ({ ...x, assignees: { nodes: logins.map((l) => users.find((u) => u.login === l) ?? { login: l, avatarUrl: '' }) } }));
    if (!(await attempt(() => api.updateIssue(ctx.owner, ctx.repo, ctx.number, { assignees: logins })))) undo(); else ctx.refresh();
  };
  const setMilestone = async (ids: string[]) => {
    const ms = (pickers.data?.milestones.nodes ?? []).find((m) => String(m.number) === ids[0]) ?? null;
    const undo = patchItem((x) => ({ ...x, milestone: ms }));
    if (!(await attempt(() => api.updateIssue(ctx.owner, ctx.repo, ctx.number, { milestone: ms?.number ?? null })))) undo(); else ctx.refresh();
  };
  const me = useGhAuth((s) => s.viewer);
  return (
    <>
      <div className="ghx-side-block">
        <button ref={aBtn} className="ghx-side-title btn" disabled={!canTriage} onClick={() => setOpen('assignees')}>Assignees{canTriage && <Settings2 size={13} />}</button>
        {item.assignees.nodes.length ? item.assignees.nodes.map((a) => <div key={a.login} className="ghx-side-person"><GhAvatar src={a.avatarUrl} login={a.login} size={18} /><span>{a.login}</span></div>)
          : <div className="ghx-dim sm">No one{canTriage && me && <> · <button className="ghx-link" onClick={() => void setAssignees([me.login])}>assign yourself</button></>}</div>}
      </div>
      <div className="ghx-side-block">
        <button ref={lBtn} className="ghx-side-title btn" disabled={!canTriage} onClick={() => setOpen('labels')}>Labels{canTriage && <Settings2 size={13} />}</button>
        {item.labels.nodes.length ? <div className="ghx-labels">{item.labels.nodes.map((l) => <LabelChip key={l.name} label={l} />)}</div> : <div className="ghx-dim sm">None yet</div>}
      </div>
      <div className="ghx-side-block">
        <button ref={mBtn} className="ghx-side-title btn" disabled={!canTriage} onClick={() => setOpen('milestone')}>Milestone{canTriage && <Settings2 size={13} />}</button>
        {item.milestone ? <div className="ghx-side-person"><span>{item.milestone.title}</span>{item.milestone.dueOn && <span className="ghx-dim">due <RelTime iso={item.milestone.dueOn} /></span>}</div> : <div className="ghx-dim sm">No milestone</div>}
      </div>
      <Picker anchor={aBtn.current} open={open === 'assignees'} onClose={() => setOpen(null)} title="Assign up to 10 people" loading={pickers.loading}
        items={(pickers.data?.assignableUsers.nodes ?? []).map((u) => ({ id: u.login, label: u.login, sub: u.name ?? undefined, avatar: u.avatarUrl }))}
        selected={item.assignees.nodes.map((a) => a.login)} onApply={(ids) => void setAssignees(ids)} />
      <Picker anchor={lBtn.current} open={open === 'labels'} onClose={() => setOpen(null)} title="Apply labels" loading={pickers.loading}
        items={(pickers.data?.labels.nodes ?? []).map((l) => ({ id: l.name, label: l.name, sub: l.description ?? undefined, color: l.color }))}
        selected={item.labels.nodes.map((l) => l.name)} onApply={(ids) => void setLabels(ids)} />
      <Picker anchor={mBtn.current} open={open === 'milestone'} onClose={() => setOpen(null)} title="Set milestone" multi={false} loading={pickers.loading}
        items={(pickers.data?.milestones.nodes ?? []).map((m) => ({ id: String(m.number), label: m.title, sub: m.dueOn ? `Due ${new Date(m.dueOn).toLocaleDateString()}` : undefined }))}
        selected={item.milestone?.number ? [String(item.milestone.number)] : []} onApply={(ids) => void setMilestone(ids)} />
    </>
  );
}

// ── Commits / checks / files tabs ───────────────────────────────────────────
function PullCommits({ owner, repo, number }: { owner: string; repo: string; number: number }) {
  const q = useGh(`pullcommits:${owner}/${repo}/${number}`.toLowerCase(), () => api.pullCommits(owner, repo, number), { staleMs: 30_000 });
  if (q.error && !q.data) return <ErrorState error={q.error} retry={() => void q.refresh()} />;
  if (!q.data) return <SkeletonRows n={5} h={50} />;
  return <CommitRows owner={owner} repo={repo} commits={q.data} />;
}

export function CommitRows({ owner, repo, commits }: { owner: string; repo: string; commits: import('../api').RestCommit[] }) {
  if (!commits.length) return <Empty icon={GitCommitHorizontal} title="No commits" />;
  return (
    <div className="ghx-list">
      {commits.map((c) => {
        const [head, ...rest] = c.commit.message.split('\n');
        return (
          <button key={c.sha} className="ghx-row commit" onClick={() => goGh(`${owner}/${repo}/commit/${c.sha}`)}>
            <GhAvatar src={c.author?.avatar_url} login={c.author?.login ?? c.commit.author?.name} size={22} />
            <div className="ghx-row-main">
              <div className="ghx-row-title"><span className="ghx-row-text">{head}</span>{rest.join('').trim() && <span className="ghx-dim">…</span>}</div>
              <div className="ghx-row-meta"><b>{c.author?.login ?? c.commit.author?.name}</b> committed <RelTime iso={c.commit.author?.date ?? c.commit.committer?.date} /></div>
            </div>
            <div className="ghx-row-side">
              <code className="ghx-sha" onClick={(e) => { e.stopPropagation(); void navigator.clipboard.writeText(c.sha).then(() => toast.success('SHA copied')); }} title="Copy full SHA">{c.sha.slice(0, 7)}</code>
            </div>
          </button>
        );
      })}
    </div>
  );
}

function Checks({ contexts, owner, repo }: { contexts: CheckContext[]; owner: string; repo: string }) {
  if (!contexts.length) return <Empty icon={ListChecks} title="No checks" body="This repository has no status checks or workflows for this commit." />;
  const sorted = [...contexts].sort((a, b) => order(a) - order(b));
  return (
    <div className="ghx-card flush">
      {sorted.map((c, i) => {
        const isRun = c.__typename === 'CheckRun';
        const st = isRun ? runState(c.status, c.conclusion) : (c.state ?? '');
        const runId = c.checkSuite?.workflowRun?.databaseId;
        const dur = c.startedAt && c.completedAt ? Math.max(1, Math.round((new Date(c.completedAt).getTime() - new Date(c.startedAt).getTime()) / 1000)) : null;
        return (
          <button key={i} className="ghx-check-row" onClick={() => (runId ? goGh(`${owner}/${repo}/actions/runs/${runId}`) : (c.detailsUrl ?? c.targetUrl) && void bridge.win.openExternal((c.detailsUrl ?? c.targetUrl)!))}>
            <CheckIcon state={st} />
            <span className="ghx-check-name">{isRun ? `${c.checkSuite?.workflowRun?.workflow.name ? `${c.checkSuite.workflowRun.workflow.name} / ` : ''}${c.name}` : c.context}</span>
            <span className="ghx-dim">{isRun ? (c.status !== 'COMPLETED' ? (c.status ?? '').toLowerCase().replace('_', ' ') : (c.conclusion ?? '').toLowerCase()) : c.description}</span>
            <span className="ghx-grow" />
            {dur && <span className="ghx-dim">{dur >= 60 ? `${Math.floor(dur / 60)}m ${dur % 60}s` : `${dur}s`}</span>}
            {!runId && <ExternalLink size={12} className="ghx-dim" />}
          </button>
        );
      })}
    </div>
  );
}
function order(c: CheckContext) {
  const s = c.__typename === 'CheckRun' ? runState(c.status, c.conclusion) : c.state;
  return s === 'FAILURE' || s === 'ERROR' ? 0 : s === 'PENDING' ? 1 : 2;
}

function PullFiles({ owner, repo, number, headSha, review }: { owner: string; repo: string; number: number; headSha: string; review: ReviewCtx }) {
  const q = useGh(`pullfiles:${owner}/${repo}/${number}/${headSha}`.toLowerCase(), () => api.pullFiles(owner, repo, number), { staleMs: 60_000 });
  if (q.error && !q.data) return <ErrorState error={q.error} retry={() => void q.refresh()} />;
  if (!q.data) return <div className="ghx-center pad"><Spinner size={16} /></div>;
  return <DiffFiles files={q.data} owner={owner} repo={repo} headSha={headSha} review={review} />;
}

export { Html };
