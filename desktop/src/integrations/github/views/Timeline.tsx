// Conversation timeline shared by pull requests and issues: comments, reviews (with their threads), commits
// and events. Also the review thread card used inline in the diff viewer.
import { memo, useMemo, useRef, useState } from 'react';
import {
  MoreHorizontal, Pencil, Trash2, Link2, Tag, UserPlus, UserMinus, CircleDot, CircleCheck, GitCommitHorizontal, GitMerge, Eye, Check, X,
  MessageSquare, Milestone as MilestoneIcon, RotateCcw, Type, GitBranch, Bookmark, FileCode2, ChevronDown, ChevronRight, CircleSlash, Undo2,
} from 'lucide-react';
import { bridge } from '@/lib/bridge';
import { useMenu } from '@/ui/Popover';
import { confirm } from '@/ui/Modal';
import { api, type Actor, type Comment, type ReviewThread, type TimelineItem } from '../api';
import { Html, Composer } from '../markdown';
import { goGh } from '../nav';
import { CheckIcon, GhAvatar, LabelChip, RelTime } from '../ui';
import { commentedLines, parsePatch, type DiffLine } from '../diff';
import { tokenize, useHighlighter, type Tok } from '../highlight';
import { attempt, Reactions } from './shared';

export interface ConvCtx {
  owner: string; repo: string; number: number;
  /** Pull request node id (PRs only). */
  prId?: string;
  pendingReviewId?: string | null;
  canWrite: boolean;
  refresh: () => void;
}

const ASSOC: Record<string, string> = { OWNER: 'Owner', MEMBER: 'Member', COLLABORATOR: 'Collaborator', CONTRIBUTOR: 'Contributor', FIRST_TIME_CONTRIBUTOR: 'First-time contributor' };

export const CommentCard = memo(function CommentCard({ c, ctx, kind = 'issue', badge, headExtra, isBody, onEditBody }: {
  c: Comment; ctx: ConvCtx; kind?: 'issue' | 'review'; badge?: React.ReactNode; headExtra?: React.ReactNode; isBody?: boolean; onEditBody?: (body: string) => Promise<unknown>;
}) {
  const [editing, setEditing] = useState(false);
  const menu = useMenu();
  const btn = useRef<HTMLButtonElement>(null);
  const base = useMemo(() => ({ owner: ctx.owner, repo: ctx.repo }), [ctx.owner, ctx.repo]);
  const save = async (body: string) => {
    if (onEditBody) await onEditBody(body);
    else if (kind === 'review') await api.editReviewComment(ctx.owner, ctx.repo, c.databaseId, body);
    else await api.editComment(ctx.owner, ctx.repo, c.databaseId, body);
    setEditing(false);
    ctx.refresh();
  };
  const del = async () => {
    if (!(await confirm({ title: 'Delete this comment?', body: 'This can’t be undone.', confirm: 'Delete', danger: true } as Parameters<typeof confirm>[0]))) return;
    const ok = await attempt(() => (kind === 'review' ? api.deleteReviewComment(ctx.owner, ctx.repo, c.databaseId) : api.deleteComment(ctx.owner, ctx.repo, c.databaseId)), 'Comment deleted');
    if (ok) ctx.refresh();
  };
  return (
    <div className={`ghx-cmt ${isBody ? 'body' : ''}`}>
      <div className="ghx-cmt-av"><GhAvatar src={c.author?.avatarUrl} login={c.author?.login} size={28} /></div>
      <div className="ghx-cmt-box">
        <div className="ghx-cmt-head">
          <button className="ghx-cmt-author" onClick={() => c.author && goGh(c.author.login)}>{c.author?.login ?? 'ghost'}</button>
          <span className="ghx-dim">{isBody ? 'opened' : 'commented'} <RelTime iso={c.createdAt} /></span>
          {c.lastEditedAt && <span className="ghx-dim" title={`Edited ${new Date(c.lastEditedAt).toLocaleString()}`}>· edited</span>}
          {badge}
          <span className="ghx-grow" />
          {c.authorAssociation && ASSOC[c.authorAssociation] && <span className="ghx-chip">{ASSOC[c.authorAssociation]}</span>}
          {headExtra}
          <button ref={btn} className="ghx-icon sm" onClick={() => btn.current && menu.open(btn.current)} aria-label="Comment actions"><MoreHorizontal size={14} /></button>
        </div>
        {editing ? (
          <div className="ghx-cmt-edit"><Composer initial={c.body} context={`${ctx.owner}/${ctx.repo}`} submitLabel="Update comment" onSubmit={save} onCancel={() => setEditing(false)} autoFocus allowEmpty={isBody} /></div>
        ) : (
          <Html html={c.bodyHTML} base={base} className="ghx-cmt-body" empty={isBody ? 'No description provided.' : ' '} />
        )}
        {!editing && c.reactionGroups && <div className="ghx-cmt-foot"><Reactions subjectId={c.id} groups={c.reactionGroups} /></div>}
      </div>
      {menu.render([
        ...(c.url ? [{ id: 'link', label: 'Copy link', icon: Link2, onSelect: () => void navigator.clipboard.writeText(c.url!) }] : []),
        ...(c.url ? [{ id: 'web', label: 'Open on github.com', icon: Link2, onSelect: () => void bridge.win.openExternal(c.url!) }] : []),
        ...(c.viewerCanUpdate ? [{ id: 'edit', label: 'Edit', icon: Pencil, separatorBefore: true, onSelect: () => setEditing(true) }] : []),
        ...(c.viewerCanDelete && !isBody ? [{ id: 'del', label: 'Delete', icon: Trash2, danger: true, onSelect: () => void del() }] : []),
      ], 'bottom-end')}
    </div>
  );
});

function Actorish({ a }: { a: Actor | null | undefined }) {
  return <button className="ghx-ev-actor" onClick={() => a && goGh(a.login)}><GhAvatar src={a?.avatarUrl} login={a?.login} size={16} />{a?.login ?? 'ghost'}</button>;
}

function Ev({ icon: I, cls, children, at }: { icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; cls?: string; children: React.ReactNode; at?: string }) {
  return (
    <div className={`ghx-ev ${cls ?? ''}`}>
      <span className="ghx-ev-ic"><I size={14} strokeWidth={1.8} /></span>
      <span className="ghx-ev-text">{children}{at && <> <RelTime iso={at} /></>}</span>
    </div>
  );
}

type Any = Record<string, unknown> & TimelineItem;

function itemTime(it: TimelineItem): string {
  const x = it as Any;
  return (x.createdAt as string) ?? (x.submittedAt as string) ?? ((x.commit as { committedDate?: string } | undefined)?.committedDate ?? '');
}

/** Groups consecutive commits into one block. */
function group(items: TimelineItem[]): (TimelineItem | { __typename: 'Commits'; id: string; commits: TimelineItem[] })[] {
  const out: (TimelineItem | { __typename: 'Commits'; id: string; commits: TimelineItem[] })[] = [];
  for (const it of items) {
    const last = out[out.length - 1];
    if (it.__typename === 'PullRequestCommit') {
      if (last && last.__typename === 'Commits') (last as { commits: TimelineItem[] }).commits.push(it);
      else out.push({ __typename: 'Commits', id: `c-${it.id}`, commits: [it] });
    } else out.push(it);
  }
  return out;
}

export function Timeline({ items, ctx, threads, hasNext, loadMore, loadingMore }: {
  items: TimelineItem[]; ctx: ConvCtx; threads?: ReviewThread[]; hasNext?: boolean; loadMore?: () => void; loadingMore?: boolean;
}) {
  const byReview = useMemo(() => {
    const m = new Map<string, ReviewThread[]>();
    for (const t of threads ?? []) {
      const rid = t.comments.nodes[0]?.pullRequestReview?.id;
      if (rid) m.set(rid, [...(m.get(rid) ?? []), t]);
    }
    return m;
  }, [threads]);
  const grouped = useMemo(() => group(items.filter((x) => x && x.__typename)), [items]);
  return (
    <div className="ghx-tl">
      {grouped.map((it) => <TimelineEntry key={it.id} it={it as Any} ctx={ctx} reviewThreads={byReview} />)}
      {hasNext && <button className="ghx-more" onClick={loadMore} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Load more activity'}</button>}
    </div>
  );
}

const TimelineEntry = memo(function TimelineEntry({ it, ctx, reviewThreads }: { it: Any; ctx: ConvCtx; reviewThreads: Map<string, ReviewThread[]> }) {
  const a = it.actor as Actor | null | undefined;
  const at = itemTime(it);
  switch (it.__typename) {
    case 'IssueComment':
      return <CommentCard c={it as unknown as Comment} ctx={ctx} />;
    case 'PullRequestReview': {
      const r = it as unknown as Comment & { state: string; submittedAt: string | null; comments: { totalCount: number } };
      const ts = reviewThreads.get(r.id) ?? [];
      if (r.state === 'PENDING') return null;
      const verb = r.state === 'APPROVED' ? 'approved these changes' : r.state === 'CHANGES_REQUESTED' ? 'requested changes' : r.state === 'DISMISSED' ? 'reviewed (dismissed)' : 'reviewed';
      const I = r.state === 'APPROVED' ? Check : r.state === 'CHANGES_REQUESTED' ? X : Eye;
      const cls = r.state === 'APPROVED' ? 'ok' : r.state === 'CHANGES_REQUESTED' ? 'bad' : '';
      return (
        <div className="ghx-review">
          <Ev icon={I} cls={cls} at={r.submittedAt ?? r.createdAt}><Actorish a={r.author} /> {verb}</Ev>
          {r.body?.trim() && <div className="ghx-review-body"><CommentCard c={r} ctx={ctx} /></div>}
          {ts.map((t) => <div key={t.id} className="ghx-review-thread"><ThreadCard thread={t} ctx={ctx} showHunk /></div>)}
        </div>
      );
    }
    case 'Commits': {
      const commits = (it as unknown as { commits: Any[] }).commits;
      const first = commits[0]?.commit as { author?: { user?: Actor | null; name?: string } } | undefined;
      return (
        <div className="ghx-commits">
          <Ev icon={GitCommitHorizontal} at={(commits[0]?.commit as { committedDate?: string })?.committedDate}>
            {first?.author?.user ? <Actorish a={first.author.user} /> : <b>{first?.author?.name ?? 'Someone'}</b>} added {commits.length} commit{commits.length === 1 ? '' : 's'}
          </Ev>
          <div className="ghx-commit-list">
            {commits.map((c) => {
              const cm = c.commit as { oid: string; abbreviatedOid: string; messageHeadline: string; statusCheckRollup: { state: string } | null };
              return (
                <button key={cm.oid} className="ghx-commit-line" onClick={() => goGh(`${ctx.owner}/${ctx.repo}/commit/${cm.oid}`)}>
                  <span className="ghx-commit-msg">{cm.messageHeadline}</span>
                  {cm.statusCheckRollup && <CheckIcon state={cm.statusCheckRollup.state} size={12} />}
                  <code>{cm.abbreviatedOid}</code>
                </button>
              );
            })}
          </div>
        </div>
      );
    }
    case 'LabeledEvent': case 'UnlabeledEvent':
      return <Ev icon={Tag} at={at}><Actorish a={a} /> {it.__typename === 'LabeledEvent' ? 'added' : 'removed'} <LabelChip label={it.label as { name: string; color: string }} /></Ev>;
    case 'AssignedEvent': case 'UnassignedEvent': {
      const who = it.assignee as Actor | null;
      const self = who?.login === a?.login;
      return <Ev icon={it.__typename === 'AssignedEvent' ? UserPlus : UserMinus} at={at}><Actorish a={a} /> {it.__typename === 'AssignedEvent' ? (self ? 'self-assigned this' : 'assigned') : (self ? 'removed their assignment' : 'unassigned')} {!self && <b>{who?.login}</b>}</Ev>;
    }
    case 'ReviewRequestedEvent': case 'ReviewRequestRemovedEvent': {
      const rr = it.requestedReviewer as { login?: string; name?: string } | null;
      return <Ev icon={Eye} at={at}><Actorish a={a} /> {it.__typename === 'ReviewRequestedEvent' ? 'requested a review from' : 'removed the review request for'} <b>{rr?.login ?? rr?.name ?? 'someone'}</b></Ev>;
    }
    case 'ClosedEvent': {
      const reason = it.stateReason as string | null;
      return <Ev icon={reason === 'NOT_PLANNED' ? CircleSlash : CircleCheck} cls={reason === 'NOT_PLANNED' ? '' : 'closed'} at={at}><Actorish a={a} /> closed this{reason === 'NOT_PLANNED' ? ' as not planned' : reason === 'COMPLETED' ? ' as completed' : ''}</Ev>;
    }
    case 'ReopenedEvent': return <Ev icon={CircleDot} cls="open" at={at}><Actorish a={a} /> reopened this</Ev>;
    case 'MergedEvent': {
      const cm = it.commit as { abbreviatedOid: string; oid: string } | null;
      return <Ev icon={GitMerge} cls="merged" at={at}><Actorish a={a} /> merged commit {cm && <code className="ghx-sha" onClick={() => goGh(`${ctx.owner}/${ctx.repo}/commit/${cm.oid}`)}>{cm.abbreviatedOid}</code>} into <code>{it.mergeRefName as string}</code></Ev>;
    }
    case 'RenamedTitleEvent': return <Ev icon={Type} at={at}><Actorish a={a} /> changed the title <del>{it.previousTitle as string}</del> <b>{it.currentTitle as string}</b></Ev>;
    case 'MilestonedEvent': case 'DemilestonedEvent': return <Ev icon={MilestoneIcon} at={at}><Actorish a={a} /> {it.__typename === 'MilestonedEvent' ? 'added this to the' : 'removed this from the'} <b>{it.milestoneTitle as string}</b> milestone</Ev>;
    case 'HeadRefForcePushedEvent': {
      const b = it.beforeCommit as { abbreviatedOid: string } | null, af = it.afterCommit as { abbreviatedOid: string } | null;
      return <Ev icon={GitBranch} at={at}><Actorish a={a} /> force-pushed {b && <code>{b.abbreviatedOid}</code>} → {af && <code>{af.abbreviatedOid}</code>}</Ev>;
    }
    case 'HeadRefDeletedEvent': return <Ev icon={Trash2} at={at}><Actorish a={a} /> deleted the <code>{it.headRefName as string}</code> branch</Ev>;
    case 'ReadyForReviewEvent': return <Ev icon={Eye} cls="open" at={at}><Actorish a={a} /> marked this ready for review</Ev>;
    case 'ConvertToDraftEvent': return <Ev icon={Undo2} at={at}><Actorish a={a} /> converted this to a draft</Ev>;
    case 'ReviewDismissedEvent': return <Ev icon={X} at={at}><Actorish a={a} /> dismissed a review{it.dismissalMessage ? `: ${it.dismissalMessage as string}` : ''}</Ev>;
    case 'ReferencedEvent': {
      const cm = it.commit as { oid: string; abbreviatedOid: string; messageHeadline: string } | null;
      const repo = (it.commitRepository as { nameWithOwner: string } | null)?.nameWithOwner;
      return <Ev icon={Bookmark} at={at}><Actorish a={a} /> referenced this in {cm && <button className="ghx-inline-link" onClick={() => goGh(`${repo ?? `${ctx.owner}/${ctx.repo}`}/commit/${cm.oid}`)}><code>{cm.abbreviatedOid}</code> {cm.messageHeadline}</button>}</Ev>;
    }
    case 'CrossReferencedEvent': {
      const s = it.source as { __typename: string; number: number; title: string; url: string; state: string; repository: { nameWithOwner: string } } | null;
      if (!s?.number) return null;
      const isPr = s.__typename === 'PullRequest';
      const path = `${s.repository.nameWithOwner}/${isPr ? 'pull' : 'issues'}/${s.number}`;
      return <Ev icon={Bookmark} at={at}><Actorish a={a} /> {it.willCloseTarget ? 'linked a pull request that will close this' : 'mentioned this in'} <button className="ghx-inline-link" onClick={() => goGh(path)}>{s.title} <span className="ghx-dim">{s.repository.nameWithOwner}#{s.number}</span></button></Ev>;
    }
    default:
      return null;
  }
});

// ── Review threads ──────────────────────────────────────────────────────────

export function HunkSnippet({ hunk, path, lines = 4 }: { hunk: string; path: string; lines?: number }) {
  const hl = useHighlighter();
  const all = useMemo(() => parsePatch(hunk).flatMap((h) => h.lines), [hunk]);
  const shown = all.slice(-lines);
  // highlight each side of the whole hunk (so strings/comments opened above the shown lines carry over)
  const toks = useMemo(() => {
    const m = new Map<DiffLine, Tok[]>();
    const oldL = all.filter((l) => l.type !== 'add'), newL = all.filter((l) => l.type !== 'del');
    const o = tokenize(hl, oldL.map((l) => l.text).join('\n'), path), n = tokenize(hl, newL.map((l) => l.text).join('\n'), path);
    oldL.forEach((l, i) => { if (l.type === 'del' && o[i]) m.set(l, o[i]); });
    newL.forEach((l, i) => { if (n[i]) m.set(l, n[i]); });
    return m;
  }, [all, hl, path]);
  return (
    <div className="ghx-snip">
      <div className="ghx-snip-path"><FileCode2 size={12} strokeWidth={1.7} />{path}</div>
      <div className="ghx-snip-code">
        {shown.map((l, i) => (
          <div key={i} className={`ghx-snip-line ${l.type}`}><span className="ghx-snip-n">{l.new ?? l.old}</span><span className="ghx-snip-s">{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span><code className="syn">{toks.get(l)?.length ? toks.get(l)!.map((t, k) => (t.c ? <span key={k} className={t.c}>{t.t}</span> : t.t)) : (l.text || ' ')}</code></div>
        ))}
      </div>
    </div>
  );
}

export const ThreadCard = memo(function ThreadCard({ thread, ctx, showHunk, onResolved }: { thread: ReviewThread; ctx: ConvCtx; showHunk?: boolean; onResolved?: (resolved: boolean) => void }) {
  const [open, setOpen] = useState(!thread.isResolved);
  const [replying, setReplying] = useState(false);
  const [resolved, setResolved] = useState(thread.isResolved);
  const comments = thread.comments.nodes;
  const first = comments[0];
  const pending = first?.pullRequestReview?.state === 'PENDING';
  const span = thread.startLine && thread.line ? thread.line - thread.startLine + 1 : 1;
  const original = useMemo(() => (first ? commentedLines(first.diffHunk, span, thread.diffSide) : []), [first, span, thread.diffSide]);

  const toggleResolve = async () => {
    const next = !resolved;
    setResolved(next);
    if (next) setOpen(false);
    onResolved?.(next);
    const ok = await attempt(() => api.resolveThread(thread.id, next));
    if (!ok) { setResolved(!next); onResolved?.(!next); } else ctx.refresh();
  };
  const reply = async (body: string) => {
    if (ctx.pendingReviewId) await api.replyThread(thread.id, body, ctx.pendingReviewId);
    else if (first) await api.replyReviewComment(ctx.owner, ctx.repo, ctx.number, first.databaseId, body);
    setReplying(false);
    ctx.refresh();
  };
  if (!first) return null;
  return (
    <div className={`ghx-thread ${resolved ? 'resolved' : ''}`}>
      <button className="ghx-thread-head" onClick={() => setOpen((v) => !v)}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <span className="ghx-thread-path">{thread.path}{thread.line ? <span className="ghx-dim">:{thread.startLine && thread.startLine !== thread.line ? `${thread.startLine}–` : ''}{thread.line}</span> : null}</span>
        {thread.isOutdated && <span className="ghx-chip">Outdated</span>}
        {pending && <span className="ghx-chip warn">Pending</span>}
        {resolved && <span className="ghx-chip ok">Resolved{thread.resolvedBy ? ` by ${thread.resolvedBy.login}` : ''}</span>}
        {!open && <span className="ghx-dim ghx-thread-count"><MessageSquare size={12} />{comments.length}</span>}
      </button>
      {open && (
        <div className="ghx-thread-body">
          {showHunk && <HunkSnippet hunk={first.diffHunk} path={thread.path} />}
          {comments.map((c) => (
            <ThreadComment key={c.id} c={c} ctx={ctx} original={original} />
          ))}
          <div className="ghx-thread-foot">
            {replying ? (
              <Composer compact autoFocus context={`${ctx.owner}/${ctx.repo}`} placeholder="Reply…" submitLabel={ctx.pendingReviewId ? 'Add to review' : 'Reply'} onSubmit={reply} onCancel={() => setReplying(false)} suggestLines={original} />
            ) : (
              <div className="ghx-thread-actions">
                <button className="ghx-reply-fake" onClick={() => setReplying(true)}>Reply…</button>
                {(resolved ? thread.viewerCanUnresolve : thread.viewerCanResolve) && (
                  <button className="ghx-btn sm" onClick={() => void toggleResolve()}>{resolved ? <><RotateCcw size={12} />Unresolve</> : <><Check size={12} />Resolve conversation</>}</button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

function ThreadComment({ c, ctx, original }: { c: ReviewThread['comments']['nodes'][number]; ctx: ConvCtx; original: string[] }) {
  const [editing, setEditing] = useState(false);
  const menu = useMenu();
  const btn = useRef<HTMLButtonElement>(null);
  const base = useMemo(() => ({ owner: ctx.owner, repo: ctx.repo }), [ctx.owner, ctx.repo]);
  const sug = useMemo(() => ({ original }), [original]);
  return (
    <div className="ghx-tc">
      <GhAvatar src={c.author?.avatarUrl} login={c.author?.login} size={22} />
      <div className="ghx-tc-main">
        <div className="ghx-tc-head">
          <b>{c.author?.login ?? 'ghost'}</b> <RelTime iso={c.createdAt} />
          {c.pullRequestReview?.state === 'PENDING' && <span className="ghx-chip warn">Pending</span>}
          <span className="ghx-grow" />
          {(c.viewerCanUpdate || c.viewerCanDelete) && <button ref={btn} className="ghx-icon sm" onClick={() => btn.current && menu.open(btn.current)} aria-label="Comment actions"><MoreHorizontal size={13} /></button>}
        </div>
        {editing ? (
          <Composer compact initial={c.body} submitLabel="Update" autoFocus onCancel={() => setEditing(false)} suggestLines={original}
            onSubmit={async (b) => { await api.editReviewComment(ctx.owner, ctx.repo, c.databaseId, b); setEditing(false); ctx.refresh(); }} />
        ) : (
          <Html html={c.bodyHTML} base={base} suggestion={c.body.includes('```suggestion') ? sug : undefined} className="ghx-tc-body" empty=" " />
        )}
        {!editing && c.reactionGroups && <Reactions subjectId={c.id} groups={c.reactionGroups} />}
      </div>
      {menu.render([
        ...(c.viewerCanUpdate ? [{ id: 'edit', label: 'Edit', icon: Pencil, onSelect: () => setEditing(true) }] : []),
        ...(c.viewerCanDelete ? [{ id: 'del', label: 'Delete', icon: Trash2, danger: true, onSelect: () => void attempt(() => api.deleteReviewComment(ctx.owner, ctx.repo, c.databaseId), 'Comment deleted').then((ok) => ok && ctx.refresh()) }] : []),
      ], 'bottom-end')}
    </div>
  );
}
