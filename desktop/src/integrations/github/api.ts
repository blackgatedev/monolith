// GitHub endpoints + data shapes. GraphQL where it saves round-trips (dashboard, lists, PR/issue detail,
// review threads); REST elsewhere (files, contents, commits, actions, releases, mutations with simple bodies).
import { gql, rest, restFull, restPages, download } from './client';

// ── Shapes ──────────────────────────────────────────────────────────────────
export interface Actor { login: string; avatarUrl: string; __typename?: string; name?: string | null }
export interface Label { id?: string; name: string; color: string; description?: string | null }
export type ReactionContent = 'THUMBS_UP' | 'THUMBS_DOWN' | 'LAUGH' | 'HOORAY' | 'CONFUSED' | 'HEART' | 'ROCKET' | 'EYES';
export interface ReactionGroup { content: ReactionContent; viewerHasReacted: boolean; reactors: { totalCount: number } }
export type CheckState = 'SUCCESS' | 'FAILURE' | 'PENDING' | 'ERROR' | 'EXPECTED' | null;
export type ReviewDecision = 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;

export interface Repo {
  id: string; nameWithOwner: string; name: string; owner: Actor; description: string | null; isPrivate: boolean; isFork: boolean;
  stargazerCount: number; primaryLanguage: { name: string; color: string | null } | null; pushedAt: string | null; viewerHasStarred?: boolean;
}

export interface SearchItem {
  __typename: 'PullRequest' | 'Issue';
  id: string; number: number; title: string; url: string; state: 'OPEN' | 'CLOSED' | 'MERGED'; isDraft?: boolean; stateReason?: string | null;
  createdAt: string; updatedAt: string; author: Actor | null; repository: { nameWithOwner: string };
  labels: { nodes: Label[] }; comments: { totalCount: number }; assignees: { nodes: Actor[] };
  reviewDecision?: ReviewDecision; additions?: number; deletions?: number;
  commits?: { nodes: { commit: { statusCheckRollup: { state: CheckState } | null } }[] };
}
export interface SearchResult { issueCount: number; nodes: SearchItem[]; pageInfo?: { hasNextPage: boolean; endCursor: string | null } }

export interface Org { login: string; avatarUrl: string; name: string | null }
export interface Viewer { login: string; name: string | null; avatarUrl: string; organizations: { nodes: Org[] } }
export interface Dashboard {
  viewer: Viewer & { repositories: { nodes: Repo[] }; starredRepositories: { nodes: Repo[] } };
  authored: SearchResult; reviewRequested: SearchResult; assignedPrs: SearchResult; assignedIssues: SearchResult; mentions: SearchResult;
}

export type TimelineItem = { __typename: string; id: string; createdAt?: string; actor?: Actor | null } & Record<string, unknown>;
export interface Comment {
  id: string; databaseId: number; author: Actor | null; body: string; bodyHTML: string; createdAt: string; lastEditedAt?: string | null;
  viewerCanUpdate: boolean; viewerCanDelete?: boolean; reactionGroups: ReactionGroup[]; authorAssociation?: string; url?: string;
}
export interface CheckContext {
  __typename: 'CheckRun' | 'StatusContext';
  name?: string; status?: string; conclusion?: string | null; detailsUrl?: string | null; startedAt?: string | null; completedAt?: string | null;
  checkSuite?: { workflowRun: { databaseId: number; workflow: { name: string } } | null; app?: { name: string } | null } | null;
  context?: string; state?: string; targetUrl?: string | null; description?: string | null;
}
export interface Milestone { id?: string; number?: number; title: string; dueOn?: string | null }
export interface LinkedIssue { number: number; title: string; url: string; state: string; repository: { nameWithOwner: string } }

export interface IssueBase {
  id: string; number: number; title: string; body: string; bodyHTML: string; url: string; state: 'OPEN' | 'CLOSED' | 'MERGED';
  createdAt: string; updatedAt: string; author: Actor | null; authorAssociation?: string;
  labels: { nodes: Label[] }; assignees: { nodes: Actor[] }; milestone: Milestone | null;
  reactionGroups: ReactionGroup[]; viewerCanUpdate: boolean; viewerDidAuthor?: boolean; locked?: boolean;
  participants: { totalCount: number; nodes: Actor[] };
  timelineItems: { totalCount?: number; pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: TimelineItem[] };
  repository: RepoMeta;
}
export interface RepoMeta {
  id: string; nameWithOwner: string; viewerPermission: 'ADMIN' | 'MAINTAIN' | 'WRITE' | 'TRIAGE' | 'READ' | null;
  mergeCommitAllowed?: boolean; squashMergeAllowed?: boolean; rebaseMergeAllowed?: boolean; deleteBranchOnMerge?: boolean;
}
export interface Issue extends IssueBase { stateReason: string | null; closedAt: string | null }
export interface PullRequest extends IssueBase {
  isDraft: boolean; merged: boolean; mergedAt: string | null; mergedBy: Actor | null; closed: boolean;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'; mergeStateStatus: string; reviewDecision: ReviewDecision;
  additions: number; deletions: number; changedFiles: number; headRefName: string; baseRefName: string; headRefOid: string; baseRefOid: string;
  headRepository: { nameWithOwner: string } | null; isCrossRepository: boolean; maintainerCanModify?: boolean;
  commits: { totalCount: number; nodes: { commit: { oid: string; statusCheckRollup: { state: CheckState; contexts: { nodes: CheckContext[] } } | null } }[] };
  reviewRequests: { nodes: { requestedReviewer: (Actor & { __typename: 'User' }) | { __typename: 'Team'; name: string; slug: string } | null }[] };
  latestOpinionatedReviews: { nodes: { author: Actor | null; state: string }[] };
  closingIssuesReferences: { nodes: LinkedIssue[] };
  pending: { nodes: { id: string; databaseId: number; body: string; comments: { totalCount: number } }[] };
  viewerCanMergeAsAdmin?: boolean;
}

export interface ReviewThread {
  id: string; isResolved: boolean; isOutdated: boolean; isCollapsed?: boolean; path: string;
  line: number | null; originalLine: number | null; startLine: number | null; diffSide: 'LEFT' | 'RIGHT'; startDiffSide: 'LEFT' | 'RIGHT' | null;
  subjectType?: 'LINE' | 'FILE'; viewerCanResolve: boolean; viewerCanUnresolve: boolean; resolvedBy?: Actor | null;
  comments: { nodes: (Comment & { diffHunk: string; pullRequestReview: { id: string; state: string } | null; replyTo?: { id: string } | null })[] };
}

// REST shapes (subset)
export interface RestUser { login: string; avatar_url: string; name?: string | null }
export interface PrFile { sha: string; filename: string; status: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged'; additions: number; deletions: number; changes: number; patch?: string; previous_filename?: string }
export interface RestCommit {
  sha: string; html_url: string; commit: { message: string; author: { name: string; date: string } | null; committer: { name: string; date: string } | null; comment_count?: number };
  author: RestUser | null; committer: RestUser | null; parents: { sha: string }[]; stats?: { additions: number; deletions: number; total: number }; files?: PrFile[];
}
export interface RepoInfo {
  id: number; node_id: string; full_name: string; name: string; owner: RestUser; description: string | null; private: boolean; fork: boolean; archived: boolean;
  default_branch: string; stargazers_count: number; forks_count: number; open_issues_count: number; watchers_count: number; subscribers_count?: number;
  language: string | null; topics?: string[]; homepage?: string | null; html_url: string; pushed_at: string; license?: { spdx_id: string; name: string } | null;
  permissions?: { admin: boolean; maintain?: boolean; push: boolean; triage?: boolean; pull: boolean }; has_issues: boolean; parent?: { full_name: string };
}
export interface ContentEntry { type: 'file' | 'dir' | 'symlink' | 'submodule'; name: string; path: string; sha: string; size: number; download_url: string | null }
export interface Branch { name: string; commit: { sha: string }; protected: boolean }
export interface Tag { name: string; commit: { sha: string }; zipball_url: string; tarball_url: string }
export interface Release {
  id: number; tag_name: string; name: string | null; body_html?: string; body?: string | null; draft: boolean; prerelease: boolean;
  created_at: string; published_at: string | null; author: RestUser; html_url: string; target_commitish: string;
  assets: { id: number; name: string; size: number; download_count: number; browser_download_url: string }[];
}
export interface Workflow { id: number; name: string; path: string; state: string }
export interface WorkflowRun {
  id: number; name: string | null; display_title: string; run_number: number; event: string; status: string | null; conclusion: string | null;
  head_branch: string | null; head_sha: string; created_at: string; updated_at: string; run_started_at?: string; html_url: string;
  actor: RestUser | null; workflow_id: number; run_attempt?: number; path?: string;
}
export interface JobStep { name: string; status: string; conclusion: string | null; number: number; started_at: string | null; completed_at: string | null }
export interface Job { id: number; name: string; status: string; conclusion: string | null; started_at: string | null; completed_at: string | null; steps?: JobStep[]; html_url: string; runner_name?: string | null }
export interface Notification {
  id: string; unread: boolean; reason: string; updated_at: string; last_read_at: string | null;
  subject: { title: string; url: string | null; latest_comment_url: string | null; type: string };
  repository: { full_name: string; owner: RestUser; private: boolean };
}
export interface Compare { status: string; ahead_by: number; behind_by: number; total_commits: number; commits: RestCommit[]; files?: PrFile[]; html_url: string }

// ── GraphQL documents ───────────────────────────────────────────────────────
const ACTOR = 'login avatarUrl';
const REACTIONS = 'reactionGroups { content viewerHasReacted reactors { totalCount } }';
const REPO = `id nameWithOwner name owner { ${ACTOR} } description isPrivate isFork stargazerCount primaryLanguage { name color } pushedAt viewerHasStarred`;
const ITEM = `__typename
  ... on PullRequest { id number title url state isDraft createdAt updatedAt author { ${ACTOR} } repository { nameWithOwner }
    labels(first: 6) { nodes { name color } } comments { totalCount } assignees(first: 4) { nodes { ${ACTOR} } }
    reviewDecision additions deletions commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }
  ... on Issue { id number title url state stateReason createdAt updatedAt author { ${ACTOR} } repository { nameWithOwner }
    labels(first: 6) { nodes { name color } } comments { totalCount } assignees(first: 4) { nodes { ${ACTOR} } } }`;
const search = (alias: string, v: string, n = 20) => `${alias}: search(query: $${v}, type: ISSUE, first: ${n}) { issueCount nodes { ${ITEM} } }`;

export const Q_DASHBOARD = `query Dashboard($a: String!, $r: String!, $ap: String!, $ai: String!, $m: String!) {
  viewer { login name avatarUrl organizations(first: 30) { nodes { login avatarUrl name } }
    repositories(first: 12, orderBy: { field: PUSHED_AT, direction: DESC }, ownerAffiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER]) { nodes { ${REPO} } }
    starredRepositories(first: 8, orderBy: { field: STARRED_AT, direction: DESC }) { nodes { ${REPO} } } }
  ${search('authored', 'a')} ${search('reviewRequested', 'r')} ${search('assignedPrs', 'ap')} ${search('assignedIssues', 'ai')} ${search('mentions', 'm')}
}`;

export const Q_SEARCH = `query Search($q: String!, $first: Int!, $after: String) {
  search(query: $q, type: ISSUE, first: $first, after: $after) { issueCount pageInfo { hasNextPage endCursor } nodes { ${ITEM} } }
}`;

export const Q_QUICK = `query Quick($q: String!, $rq: String!) {
  items: search(query: $q, type: ISSUE, first: 6) { issueCount nodes { ${ITEM} } }
  repos: search(query: $rq, type: REPOSITORY, first: 5) { nodes { ... on Repository { ${REPO} } } }
}`;

export const Q_OWNER_REPOS = `query OwnerRepos($owner: String!) {
  repositoryOwner(login: $owner) { login avatarUrl ... on Organization { name description } ... on User { name bio }
    repositories(first: 50, orderBy: { field: PUSHED_AT, direction: DESC }) { totalCount nodes { ${REPO} } } }
}`;

const TL_COMMON = `
  ... on IssueComment { id databaseId author { ${ACTOR} } authorAssociation body bodyHTML createdAt lastEditedAt viewerCanUpdate viewerCanDelete url ${REACTIONS} }
  ... on LabeledEvent { id createdAt actor { ${ACTOR} } label { name color } }
  ... on UnlabeledEvent { id createdAt actor { ${ACTOR} } label { name color } }
  ... on AssignedEvent { id createdAt actor { ${ACTOR} } assignee { ... on User { ${ACTOR} } ... on Bot { ${ACTOR} } } }
  ... on UnassignedEvent { id createdAt actor { ${ACTOR} } assignee { ... on User { ${ACTOR} } ... on Bot { ${ACTOR} } } }
  ... on ClosedEvent { id createdAt actor { ${ACTOR} } stateReason }
  ... on ReopenedEvent { id createdAt actor { ${ACTOR} } }
  ... on RenamedTitleEvent { id createdAt actor { ${ACTOR} } previousTitle currentTitle }
  ... on MilestonedEvent { id createdAt actor { ${ACTOR} } milestoneTitle }
  ... on DemilestonedEvent { id createdAt actor { ${ACTOR} } milestoneTitle }
  ... on ReferencedEvent { id createdAt actor { ${ACTOR} } commit { oid abbreviatedOid messageHeadline } commitRepository { nameWithOwner } }
  ... on CrossReferencedEvent { id createdAt actor { ${ACTOR} } willCloseTarget source { __typename
    ... on Issue { number title url state repository { nameWithOwner } } ... on PullRequest { number title url state repository { nameWithOwner } } } }`;
const TL_PR = `
  ... on PullRequestReview { id databaseId author { ${ACTOR} } authorAssociation state body bodyHTML submittedAt createdAt viewerCanUpdate url comments { totalCount } ${REACTIONS} }
  ... on PullRequestCommit { id commit { oid abbreviatedOid messageHeadline committedDate author { name user { ${ACTOR} } } statusCheckRollup { state } } }
  ... on ReviewRequestedEvent { id createdAt actor { ${ACTOR} } requestedReviewer { __typename ... on User { ${ACTOR} } ... on Team { name slug } } }
  ... on ReviewRequestRemovedEvent { id createdAt actor { ${ACTOR} } requestedReviewer { __typename ... on User { ${ACTOR} } ... on Team { name slug } } }
  ... on MergedEvent { id createdAt actor { ${ACTOR} } commit { oid abbreviatedOid } mergeRefName }
  ... on HeadRefForcePushedEvent { id createdAt actor { ${ACTOR} } beforeCommit { abbreviatedOid } afterCommit { abbreviatedOid } }
  ... on HeadRefDeletedEvent { id createdAt actor { ${ACTOR} } headRefName }
  ... on ReadyForReviewEvent { id createdAt actor { ${ACTOR} } }
  ... on ConvertToDraftEvent { id createdAt actor { ${ACTOR} } }
  ... on ReviewDismissedEvent { id createdAt actor { ${ACTOR} } dismissalMessage }`;
const COMMON_TYPES = 'ISSUE_COMMENT, LABELED_EVENT, UNLABELED_EVENT, ASSIGNED_EVENT, UNASSIGNED_EVENT, CLOSED_EVENT, REOPENED_EVENT, RENAMED_TITLE_EVENT, MILESTONED_EVENT, DEMILESTONED_EVENT, REFERENCED_EVENT, CROSS_REFERENCED_EVENT';
const PR_TYPES = `${COMMON_TYPES}, PULL_REQUEST_REVIEW, PULL_REQUEST_COMMIT, REVIEW_REQUESTED_EVENT, REVIEW_REQUEST_REMOVED_EVENT, MERGED_EVENT, HEAD_REF_FORCE_PUSHED_EVENT, HEAD_REF_DELETED_EVENT, READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT, REVIEW_DISMISSED_EVENT`;

const REPO_META = 'id nameWithOwner viewerPermission mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed deleteBranchOnMerge';
const BASE = `id number title body bodyHTML url state createdAt updatedAt author { ${ACTOR} } authorAssociation
  labels(first: 30) { nodes { id name color description } } assignees(first: 20) { nodes { ${ACTOR} } } milestone { id number title dueOn }
  ${REACTIONS} viewerCanUpdate viewerDidAuthor locked participants(first: 12) { totalCount nodes { ${ACTOR} } }`;

export const Q_PULL = `query PullDetail($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) { ${REPO_META}
    pullRequest(number: $number) { ${BASE}
      isDraft merged mergedAt mergedBy { ${ACTOR} } closed mergeable mergeStateStatus reviewDecision viewerCanMergeAsAdmin
      additions deletions changedFiles headRefName baseRefName headRefOid baseRefOid headRepository { nameWithOwner } isCrossRepository maintainerCanModify
      commits(last: 1) { totalCount nodes { commit { oid statusCheckRollup { state contexts(first: 100) { nodes { __typename
        ... on CheckRun { name status conclusion detailsUrl startedAt completedAt checkSuite { app { name } workflowRun { databaseId workflow { name } } } }
        ... on StatusContext { context state targetUrl description } } } } } } }
      reviewRequests(first: 20) { nodes { requestedReviewer { __typename ... on User { ${ACTOR} } ... on Team { name slug } } } }
      latestOpinionatedReviews(first: 20) { nodes { author { ${ACTOR} } state } }
      closingIssuesReferences(first: 10) { nodes { number title url state repository { nameWithOwner } } }
      pending: reviews(first: 1, states: [PENDING]) { nodes { id databaseId body comments { totalCount } } }
      timelineItems(first: 100, after: $after, itemTypes: [${PR_TYPES}]) { totalCount pageInfo { hasNextPage endCursor } nodes { __typename ${TL_COMMON} ${TL_PR} } }
    }
  }
}`;

export const Q_ISSUE = `query IssueDetail($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) { ${REPO_META}
    issueOrPullRequest(number: $number) { __typename
      ... on Issue { ${BASE} stateReason closedAt
        timelineItems(first: 100, after: $after, itemTypes: [${COMMON_TYPES}]) { totalCount pageInfo { hasNextPage endCursor } nodes { __typename ${TL_COMMON} } } }
    }
  }
}`;

export const Q_THREADS = `query PullThreads($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) { id
    reviewThreads(first: 100) { nodes { id isResolved isOutdated isCollapsed path line originalLine startLine diffSide startDiffSide subjectType viewerCanResolve viewerCanUnresolve resolvedBy { ${ACTOR} }
      comments(first: 60) { nodes { id databaseId author { ${ACTOR} } body bodyHTML createdAt lastEditedAt viewerCanUpdate viewerCanDelete diffHunk replyTo { id } pullRequestReview { id state } ${REACTIONS} } } } }
    files(first: 100) { nodes { path viewerViewedState } }
  } }
}`;

export const Q_REPO_LABELS = `query RepoPickers($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    labels(first: 100, orderBy: { field: NAME, direction: ASC }) { nodes { id name color description } }
    milestones(first: 30, states: OPEN, orderBy: { field: DUE_DATE, direction: ASC }) { nodes { id number title dueOn } }
    assignableUsers(first: 100) { nodes { ${ACTOR} name } }
  }
}`;

// ── Calls ───────────────────────────────────────────────────────────────────
const R = (o: string, r: string) => `/repos/${encodeURIComponent(o)}/${encodeURIComponent(r)}`;
const HTML = 'application/vnd.github.html+json';
const RAW = 'application/vnd.github.raw+json';

export const api = {
  viewer: () => restFull<RestUser & { name: string | null }>('/user'),
  dashboard: (q: { authored: string; reviewRequested: string; assignedPrs: string; assignedIssues: string; mentions: string }) =>
    gql<Dashboard>(Q_DASHBOARD, { a: q.authored, r: q.reviewRequested, ap: q.assignedPrs, ai: q.assignedIssues, m: q.mentions }),
  search: (q: string, first = 30, after?: string | null) => gql<{ search: SearchResult }>(Q_SEARCH, { q, first, after: after ?? null }).then((d) => d.search),
  quick: (text: string) => gql<{ items: SearchResult; repos: { nodes: Repo[] } }>(Q_QUICK, { q: `${text} archived:false sort:updated-desc`, rq: `${text} sort:updated-desc` }),
  ownerRepos: (owner: string) => gql<{ repositoryOwner: (Actor & { name?: string | null; description?: string | null; bio?: string | null; repositories: { totalCount: number; nodes: Repo[] } }) | null }>(Q_OWNER_REPOS, { owner }),
  notifications: (all = false) => restPages<Notification>(`/notifications?per_page=50&all=${all}`, 2),
  markThreadRead: (id: string) => rest(`/notifications/threads/${id}`, { method: 'PATCH' }),
  markThreadDone: (id: string) => rest(`/notifications/threads/${id}`, { method: 'DELETE' }),
  markAllRead: () => rest('/notifications', { method: 'PUT', body: { read: true } }),

  pull: (o: string, r: string, n: number, after?: string | null) =>
    gql<{ repository: (RepoMeta & { pullRequest: PullRequest | null }) | null }>(Q_PULL, { owner: o, repo: r, number: n, after: after ?? null }),
  issue: (o: string, r: string, n: number, after?: string | null) =>
    gql<{ repository: (RepoMeta & { issueOrPullRequest: ({ __typename: 'Issue' } & Issue) | { __typename: 'PullRequest' } | null }) | null }>(Q_ISSUE, { owner: o, repo: r, number: n, after: after ?? null }),
  threads: (o: string, r: string, n: number) =>
    gql<{ repository: { pullRequest: { id: string; reviewThreads: { nodes: ReviewThread[] }; files: { nodes: { path: string; viewerViewedState: 'VIEWED' | 'UNVIEWED' | 'DISMISSED' }[] } } } }>(Q_THREADS, { owner: o, repo: r, number: n }),
  pickers: (o: string, r: string) =>
    gql<{ repository: { labels: { nodes: Label[] }; milestones: { nodes: Milestone[] }; assignableUsers: { nodes: Actor[] } } }>(Q_REPO_LABELS, { owner: o, repo: r }),
  pullFiles: (o: string, r: string, n: number) => restPages<PrFile>(`${R(o, r)}/pulls/${n}/files?per_page=100`, 30),
  pullCommits: (o: string, r: string, n: number) => restPages<RestCommit>(`${R(o, r)}/pulls/${n}/commits?per_page=100`, 3),

  repo: (o: string, r: string) => rest<RepoInfo>(R(o, r)),
  readme: (o: string, r: string, ref?: string, dir?: string) =>
    rest<string>(`${R(o, r)}/readme${dir ? `/${dir.split('/').map(encodeURIComponent).join('/')}` : ''}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`, { accept: HTML, raw: true }),
  contents: (o: string, r: string, path: string, ref?: string) =>
    rest<ContentEntry[] | (ContentEntry & { content?: string; encoding?: string })>(`${R(o, r)}/contents/${path.split('/').filter(Boolean).map(encodeURIComponent).join('/')}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`),
  rawFile: (o: string, r: string, path: string, ref?: string) =>
    rest<string>(`${R(o, r)}/contents/${path.split('/').filter(Boolean).map(encodeURIComponent).join('/')}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`, { accept: RAW, raw: true }),
  branches: (o: string, r: string) => restPages<Branch>(`${R(o, r)}/branches?per_page=100`, 5),
  tags: (o: string, r: string) => restPages<Tag>(`${R(o, r)}/tags?per_page=100`, 3),
  releases: (o: string, r: string) => restPages<Release>(`${R(o, r)}/releases?per_page=30`, 1, { accept: HTML }),
  commits: (o: string, r: string, ref?: string, page = 1) => rest<RestCommit[]>(`${R(o, r)}/commits?per_page=40&page=${page}${ref ? `&sha=${encodeURIComponent(ref)}` : ''}`),
  commit: (o: string, r: string, sha: string) => rest<RestCommit>(`${R(o, r)}/commits/${encodeURIComponent(sha)}`),
  compare: (o: string, r: string, base: string, head: string) => rest<Compare>(`${R(o, r)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`),

  workflows: (o: string, r: string) => rest<{ workflows: Workflow[] }>(`${R(o, r)}/actions/workflows?per_page=100`).then((d) => d.workflows),
  runs: (o: string, r: string, workflow?: string, branch?: string) =>
    rest<{ total_count: number; workflow_runs: WorkflowRun[] }>(`${R(o, r)}/actions/${workflow ? `workflows/${encodeURIComponent(workflow)}/` : ''}runs?per_page=40${branch ? `&branch=${encodeURIComponent(branch)}` : ''}`),
  run: (o: string, r: string, id: number) => rest<WorkflowRun>(`${R(o, r)}/actions/runs/${id}`),
  jobs: (o: string, r: string, id: number) => rest<{ jobs: Job[] }>(`${R(o, r)}/actions/runs/${id}/jobs?per_page=100`).then((d) => d.jobs),
  jobLog: async (o: string, r: string, jobId: number) => new TextDecoder().decode(await download(`${R(o, r)}/actions/jobs/${jobId}/logs`)),
  rerun: (o: string, r: string, id: number, failedOnly = false) => rest(`${R(o, r)}/actions/runs/${id}/${failedOnly ? 'rerun-failed-jobs' : 'rerun'}`, { method: 'POST' }),
  cancelRun: (o: string, r: string, id: number) => rest(`${R(o, r)}/actions/runs/${id}/cancel`, { method: 'POST' }),

  renderMarkdown: (text: string, context?: string) => rest<string>('/markdown', { method: 'POST', body: { text, mode: 'gfm', context }, raw: true, accept: 'text/html' }),

  // ── mutations ──
  comment: (o: string, r: string, n: number, body: string) => rest<{ id: number; node_id: string; html_url: string }>(`${R(o, r)}/issues/${n}/comments`, { method: 'POST', body: { body } }),
  editComment: (o: string, r: string, id: number, body: string) => rest(`${R(o, r)}/issues/comments/${id}`, { method: 'PATCH', body: { body } }),
  deleteComment: (o: string, r: string, id: number) => rest(`${R(o, r)}/issues/comments/${id}`, { method: 'DELETE' }),
  editReviewComment: (o: string, r: string, id: number, body: string) => rest(`${R(o, r)}/pulls/comments/${id}`, { method: 'PATCH', body: { body } }),
  deleteReviewComment: (o: string, r: string, id: number) => rest(`${R(o, r)}/pulls/comments/${id}`, { method: 'DELETE' }),
  updateIssue: (o: string, r: string, n: number, patch: { title?: string; body?: string; state?: 'open' | 'closed'; state_reason?: string; milestone?: number | null; labels?: string[]; assignees?: string[] }) =>
    rest(`${R(o, r)}/issues/${n}`, { method: 'PATCH', body: patch }),
  updatePull: (o: string, r: string, n: number, patch: { title?: string; body?: string; state?: 'open' | 'closed'; base?: string }) =>
    rest(`${R(o, r)}/pulls/${n}`, { method: 'PATCH', body: patch }),
  createIssue: (o: string, r: string, p: { title: string; body?: string; labels?: string[]; assignees?: string[]; milestone?: number }) =>
    rest<{ number: number; html_url: string }>(`${R(o, r)}/issues`, { method: 'POST', body: p }),
  createPull: (o: string, r: string, p: { title: string; head: string; base: string; body?: string; draft?: boolean }) =>
    rest<{ number: number; html_url: string }>(`${R(o, r)}/pulls`, { method: 'POST', body: p }),
  requestReviewers: (o: string, r: string, n: number, reviewers: string[]) => rest(`${R(o, r)}/pulls/${n}/requested_reviewers`, { method: 'POST', body: { reviewers } }),
  removeReviewers: (o: string, r: string, n: number, reviewers: string[]) => rest(`${R(o, r)}/pulls/${n}/requested_reviewers`, { method: 'DELETE', body: { reviewers } }),
  deleteBranch: (o: string, r: string, branch: string) => rest(`${R(o, r)}/git/refs/heads/${branch.split('/').map(encodeURIComponent).join('/')}`, { method: 'DELETE' }),
  reviewComment: (o: string, r: string, n: number, p: { body: string; commit_id: string; path: string; line?: number; side?: 'LEFT' | 'RIGHT'; start_line?: number; start_side?: 'LEFT' | 'RIGHT'; subject_type?: 'line' | 'file' }) =>
    rest(`${R(o, r)}/pulls/${n}/comments`, { method: 'POST', body: p }),
  replyReviewComment: (o: string, r: string, n: number, commentId: number, body: string) => rest(`${R(o, r)}/pulls/${n}/comments/${commentId}/replies`, { method: 'POST', body: { body } }),
  star: (o: string, r: string, on: boolean) => rest(`/user/starred/${encodeURIComponent(o)}/${encodeURIComponent(r)}`, { method: on ? 'PUT' : 'DELETE' }),

  mergePull: (pullRequestId: string, method: 'MERGE' | 'SQUASH' | 'REBASE', commitHeadline?: string, commitBody?: string, expectedHeadOid?: string) =>
    gql(`mutation Merge($i: MergePullRequestInput!) { mergePullRequest(input: $i) { pullRequest { id merged } } }`,
      { i: { pullRequestId, mergeMethod: method, ...(commitHeadline ? { commitHeadline } : {}), ...(commitBody !== undefined ? { commitBody } : {}), ...(expectedHeadOid ? { expectedHeadOid } : {}) } }),
  readyForReview: (pullRequestId: string) => gql(`mutation Ready($i: MarkPullRequestReadyForReviewInput!) { markPullRequestReadyForReview(input: $i) { pullRequest { id isDraft } } }`, { i: { pullRequestId } }),
  toDraft: (pullRequestId: string) => gql(`mutation Draft($i: ConvertPullRequestToDraftInput!) { convertPullRequestToDraft(input: $i) { pullRequest { id isDraft } } }`, { i: { pullRequestId } }),
  react: (subjectId: string, content: ReactionContent, on: boolean) =>
    gql(on ? `mutation React($i: AddReactionInput!) { addReaction(input: $i) { reaction { content } } }` : `mutation Unreact($i: RemoveReactionInput!) { removeReaction(input: $i) { reaction { content } } }`, { i: { subjectId, content } }),
  startReview: (pullRequestId: string, commitOID?: string) =>
    gql<{ addPullRequestReview: { pullRequestReview: { id: string } } }>(`mutation StartReview($i: AddPullRequestReviewInput!) { addPullRequestReview(input: $i) { pullRequestReview { id } } }`, { i: { pullRequestId, ...(commitOID ? { commitOID } : {}) } })
      .then((d) => d.addPullRequestReview.pullRequestReview.id),
  addThread: (i: { pullRequestReviewId?: string; pullRequestId?: string; path: string; body: string; line?: number; side?: 'LEFT' | 'RIGHT'; startLine?: number; startSide?: 'LEFT' | 'RIGHT'; subjectType?: 'LINE' | 'FILE' }) =>
    gql(`mutation AddThread($i: AddPullRequestReviewThreadInput!) { addPullRequestReviewThread(input: $i) { thread { id } } }`, { i }),
  replyThread: (pullRequestReviewThreadId: string, body: string, pullRequestReviewId?: string) =>
    gql(`mutation Reply($i: AddPullRequestReviewThreadReplyInput!) { addPullRequestReviewThreadReply(input: $i) { comment { id } } }`, { i: { pullRequestReviewThreadId, body, ...(pullRequestReviewId ? { pullRequestReviewId } : {}) } }),
  submitReview: (pullRequestReviewId: string, event: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES', body?: string) =>
    gql(`mutation Submit($i: SubmitPullRequestReviewInput!) { submitPullRequestReview(input: $i) { pullRequestReview { id state } } }`, { i: { pullRequestReviewId, event, ...(body ? { body } : {}) } }),
  /** Review without a pending draft (one shot). */
  submitNewReview: (pullRequestId: string, event: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES', body?: string) =>
    gql(`mutation Review($i: AddPullRequestReviewInput!) { addPullRequestReview(input: $i) { pullRequestReview { id state } } }`, { i: { pullRequestId, event, ...(body ? { body } : {}) } }),
  discardReview: (pullRequestReviewId: string) => gql(`mutation Discard($i: DeletePullRequestReviewInput!) { deletePullRequestReview(input: $i) { pullRequestReview { id } } }`, { i: { pullRequestReviewId } }),
  resolveThread: (threadId: string, on: boolean) =>
    gql(on ? `mutation Resolve($i: ResolveReviewThreadInput!) { resolveReviewThread(input: $i) { thread { id isResolved } } }` : `mutation Unresolve($i: UnresolveReviewThreadInput!) { unresolveReviewThread(input: $i) { thread { id isResolved } } }`, { i: { threadId } }),
  markViewed: (pullRequestId: string, path: string, on: boolean) =>
    gql(on ? `mutation Viewed($i: MarkFileAsViewedInput!) { markFileAsViewed(input: $i) { clientMutationId } }` : `mutation Unviewed($i: UnmarkFileAsViewedInput!) { unmarkFileAsViewed(input: $i) { clientMutationId } }`, { i: { pullRequestId, path } }),
};

export const REACTIONS_LIST: { content: ReactionContent; emoji: string }[] = [
  { content: 'THUMBS_UP', emoji: '👍' }, { content: 'THUMBS_DOWN', emoji: '👎' }, { content: 'LAUGH', emoji: '😄' }, { content: 'HOORAY', emoji: '🎉' },
  { content: 'CONFUSED', emoji: '😕' }, { content: 'HEART', emoji: '❤️' }, { content: 'ROCKET', emoji: '🚀' }, { content: 'EYES', emoji: '👀' },
];

export const repoKey = (o: string, r: string) => `${o}/${r}`.toLowerCase();
