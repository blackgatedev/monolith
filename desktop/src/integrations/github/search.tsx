// Universal search (Ctrl+Space) source: PRs, issues and repos when signed in, plus pasted github.com links.
// Eager-safe: the API client loads lazily on the first query.
import { useEffect, useMemo, useRef, useState } from 'react';
import { GitPullRequest, CircleDot, BookMarked, Search, GitMerge, CircleCheck } from 'lucide-react';
import { GithubIcon } from './icon';
import { useGhAuth, initGitHubAuth } from './auth';
import { parseGitHubUrl } from './route';
import { goGh } from './nav';

export interface GhSearchItem {
  key: string;
  title: string;
  crumbs: string[];
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
  run: () => void;
  keywords?: string;
}

const cache = new Map<string, GhSearchItem[]>();

export function useGitHubSearch(text: string, open: boolean): { items: GhSearchItem[]; loading: boolean } {
  const status = useGhAuth((s) => s.status);
  const [res, setRes] = useState<{ q: string; items: GhSearchItem[] }>({ q: '', items: [] });
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  useEffect(() => { if (open) void initGitHubAuth(); }, [open]);
  const q = text.trim();
  const url = q ? parseGitHubUrl(q) : null;
  const isLink = url !== null && /github\.com/i.test(q);

  useEffect(() => {
    if (!open || status !== 'signedIn' || q.length < 2 || isLink) { setRes({ q, items: [] }); setLoading(false); return; }
    const hit = cache.get(q);
    if (hit) { setRes({ q, items: hit }); return; }
    const my = ++seq.current;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const { api } = await import('./api');
        const d = await api.quick(q);
        const items: GhSearchItem[] = [];
        for (const it of d.items.nodes) {
          if (!it?.__typename) continue;
          const isPr = it.__typename === 'PullRequest';
          const path = `${it.repository.nameWithOwner}/${isPr ? 'pull' : 'issues'}/${it.number}`;
          const icon = isPr ? (it.state === 'MERGED' ? GitMerge : GitPullRequest) : it.state === 'CLOSED' ? CircleCheck : CircleDot;
          items.push({ key: `gh:${path}`, title: it.title, crumbs: [`${it.repository.nameWithOwner}#${it.number}`, isPr ? 'Pull request' : 'Issue', it.state.toLowerCase()], icon, run: () => goGh(path), keywords: `${it.number}` });
        }
        for (const r of d.repos.nodes) {
          if (!r?.nameWithOwner) continue;
          items.push({ key: `gh:${r.nameWithOwner}`, title: r.nameWithOwner, crumbs: ['Repository', ...(r.description ? [r.description.slice(0, 60)] : [])], icon: BookMarked, run: () => goGh(r.nameWithOwner) });
        }
        cache.set(q, items);
        if (cache.size > 60) cache.delete(cache.keys().next().value!);
        if (my === seq.current) setRes({ q, items });
      } catch {
        if (my === seq.current) setRes({ q, items: [] });
      } finally {
        if (my === seq.current) setLoading(false);
      }
    }, 280);
    return () => clearTimeout(t);
  }, [q, open, status, isLink]);

  const items = useMemo(() => {
    const out: GhSearchItem[] = [];
    if (isLink && url !== null) out.push({ key: 'gh:link', title: `Open ${url || 'GitHub'} in Monolith`, crumbs: ['GitHub link'], icon: GithubIcon, run: () => goGh(url) });
    if (res.q === q) out.push(...res.items);
    if (status === 'signedIn' && q.length >= 2 && !isLink) out.push({ key: 'gh:search', title: `Search GitHub for “${q}”`, crumbs: ['GitHub'], icon: Search, run: () => goGh(`search?q=${encodeURIComponent(q)}`) });
    return out;
  }, [isLink, url, res, q, status]);
  return { items, loading };
}
