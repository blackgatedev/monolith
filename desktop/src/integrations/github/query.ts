// GitHub search query syntax: tokenize, read filters back out, and build queries from list filters. Pure.

export type ItemState = 'open' | 'closed' | 'merged' | 'all';
export type ReviewFilter = '' | 'none' | 'required' | 'approved' | 'changes_requested' | 'reviewed-by-me' | 'requested-me';

export interface ListFilters {
  kind: 'pr' | 'issue';
  state: ItemState;
  author?: string;
  assignee?: string;
  labels?: string[];
  review?: ReviewFilter;
  /** Free text and any qualifiers we don't model (kept verbatim). */
  text?: string;
  sort?: 'updated' | 'created' | 'comments';
}

/** Splits on whitespace, keeping "quoted phrases" and key:"quoted values" together. */
export function tokenize(q: string): string[] {
  const out: string[] = [];
  const re = /(-?[\w-]+:"[^"]*"?)|("[^"]*"?)|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(q))) out.push(m[0]);
  return out;
}

const quote = (v: string) => (/[\s"]/.test(v) ? `"${v.replace(/"/g, '')}"` : v);
const unquote = (v: string) => v.replace(/^"|"$/g, '');

/** Reads a query string into filters (anything unmodeled stays in `text`). */
export function parseFilters(q: string, kind: 'pr' | 'issue' = 'pr'): ListFilters {
  const f: ListFilters = { kind, state: 'all', labels: [] };
  const rest: string[] = [];
  let sawState = false;
  for (const tok of tokenize(q)) {
    const i = tok.indexOf(':');
    const key = i > 0 ? tok.slice(0, i).toLowerCase() : '';
    const val = i > 0 ? unquote(tok.slice(i + 1)) : '';
    if (key === 'is' || key === 'state') {
      if (val === 'pr') { f.kind = 'pr'; continue; }
      if (val === 'issue') { f.kind = 'issue'; continue; }
      if (val === 'open' || val === 'closed' || val === 'merged') { f.state = val; sawState = true; continue; }
    }
    if (key === 'type' && (val === 'pr' || val === 'issue')) { f.kind = val; continue; }
    if (key === 'author') { f.author = val; continue; }
    if (key === 'assignee') { f.assignee = val; continue; }
    if (key === 'label') { f.labels!.push(val); continue; }
    if (key === 'review' && (val === 'none' || val === 'required' || val === 'approved' || val === 'changes_requested')) { f.review = val; continue; }
    if (key === 'reviewed-by' && val === '@me') { f.review = 'reviewed-by-me'; continue; }
    if (key === 'review-requested' && val === '@me') { f.review = 'requested-me'; continue; }
    if (key === 'sort') {
      const s = val.split('-')[0];
      if (s === 'updated' || s === 'created' || s === 'comments') { f.sort = s; continue; }
    }
    rest.push(tok);
  }
  if (!sawState) f.state = 'all';
  if (rest.length) f.text = rest.join(' ');
  return f;
}

/** Filters → query. `repo` scopes it ("owner/name"); `scope` adds e.g. "org:blackgatedev". */
export function buildQuery(f: ListFilters, opts: { repo?: string; scope?: string } = {}): string {
  const parts: string[] = [f.kind === 'pr' ? 'is:pr' : 'is:issue'];
  if (opts.repo) parts.push(`repo:${opts.repo}`);
  if (opts.scope) parts.push(opts.scope);
  if (f.state === 'merged' && f.kind === 'pr') parts.push('is:merged');
  else if (f.state !== 'all' && f.state !== 'merged') parts.push(`is:${f.state}`);
  if (f.author) parts.push(`author:${quote(f.author)}`);
  if (f.assignee) parts.push(`assignee:${quote(f.assignee)}`);
  for (const l of f.labels ?? []) parts.push(`label:${quote(l)}`);
  switch (f.review) {
    case 'none': case 'required': case 'approved': case 'changes_requested': parts.push(`review:${f.review}`); break;
    case 'reviewed-by-me': parts.push('reviewed-by:@me'); break;
    case 'requested-me': parts.push('review-requested:@me'); break;
    default: break;
  }
  if (f.text?.trim()) parts.push(f.text.trim());
  if (!/(^|\s)archived:/.test(f.text ?? '')) parts.push('archived:false');
  parts.push(`sort:${f.sort ?? 'updated'}-desc`);
  return parts.join(' ');
}

/** The user-visible part of a list query (repo/kind/sort/archived are implied by the view). */
export function visibleQuery(f: ListFilters): string {
  const q = buildQuery(f, {});
  return q.split(' ').filter((t) => !/^(is:pr|is:issue|archived:false|sort:updated-desc)$/.test(t)).join(' ');
}

/** Route form of a list query: like visibleQuery, but never empty for 'all' (empty means the default, is:open). */
export function routeQuery(f: ListFilters): string | undefined {
  return visibleQuery(f) || (f.state === 'all' ? 'sort:updated-desc' : undefined);
}

/** Toggle a qualifier in a free-form query string (e.g. label chips). */
export function toggleQualifier(q: string, key: string, value: string): string {
  const toks = tokenize(q);
  const needle = `${key}:${quote(value)}`.toLowerCase();
  const has = toks.some((t) => t.toLowerCase() === needle);
  return (has ? toks.filter((t) => t.toLowerCase() !== needle) : [...toks, `${key}:${quote(value)}`]).join(' ');
}

export const DASHBOARD_QUERIES = {
  authored: 'is:open is:pr author:@me archived:false sort:updated-desc',
  reviewRequested: 'is:open is:pr review-requested:@me archived:false sort:updated-desc',
  assignedPrs: 'is:open is:pr assignee:@me archived:false sort:updated-desc',
  assignedIssues: 'is:open is:issue assignee:@me archived:false sort:updated-desc',
  mentions: 'is:open mentions:@me archived:false sort:updated-desc',
} as const;

/** Adds an owner scope ("org:x" or "user:x") to a dashboard query. */
export function scoped(q: string, owner: string | null, isOrg: boolean): string {
  return owner ? `${q} ${isOrg ? 'org' : 'user'}:${owner}` : q;
}
