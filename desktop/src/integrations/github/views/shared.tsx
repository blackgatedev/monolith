// Shared hooks and widgets for GitHub views.
import { useRef, useState } from 'react';
import { SmilePlus } from 'lucide-react';
import { Popover } from '@/ui/Popover';
import { toast } from '@/ui/Toast';
import { api, REACTIONS_LIST, type ReactionContent, type ReactionGroup } from '../api';
import { errorText, useGh } from '../client';

export function usePickers(owner?: string, repo?: string) {
  return useGh(owner && repo ? `pickers:${owner}/${repo}`.toLowerCase() : null, () => api.pickers(owner!, repo!).then((d) => d.repository), { staleMs: 300_000 });
}

export function useRepoInfo(owner: string, repo: string) {
  return useGh(`repo:${owner}/${repo}`.toLowerCase(), () => api.repo(owner, repo), { staleMs: 120_000 });
}

/** Runs a mutation with a toast on failure. Returns true on success. */
export async function attempt(fn: () => Promise<unknown>, ok?: string): Promise<boolean> {
  try { await fn(); if (ok) toast.success(ok); return true; }
  catch (e) { toast.error(errorText(e)); return false; }
}

export function Reactions({ subjectId, groups, onChange }: { subjectId: string; groups: ReactionGroup[]; onChange?: (next: ReactionGroup[]) => void }) {
  const [local, setLocal] = useState<ReactionGroup[] | null>(null);
  const cur = local ?? groups;
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const toggle = async (content: ReactionContent) => {
    const g = cur.find((x) => x.content === content);
    const on = !g?.viewerHasReacted;
    const next = REACTIONS_LIST.map(({ content: c }) => {
      const x = cur.find((y) => y.content === c) ?? { content: c, viewerHasReacted: false, reactors: { totalCount: 0 } };
      return c === content ? { ...x, viewerHasReacted: on, reactors: { totalCount: Math.max(0, x.reactors.totalCount + (on ? 1 : -1)) } } : x;
    });
    setLocal(next);
    onChange?.(next);
    const okd = await attempt(() => api.react(subjectId, content, on));
    if (!okd) setLocal(cur);
  };
  const shown = cur.filter((g) => g.reactors.totalCount > 0);
  return (
    <div className="ghx-reacts">
      {shown.map((g) => (
        <button key={g.content} className={`ghx-react ${g.viewerHasReacted ? 'on' : ''}`} onClick={() => void toggle(g.content)}>
          <span>{REACTIONS_LIST.find((r) => r.content === g.content)?.emoji}</span>{g.reactors.totalCount}
        </button>
      ))}
      <button ref={btn} className="ghx-react add" onClick={() => setOpen(true)} aria-label="Add reaction" title="Add reaction"><SmilePlus size={14} strokeWidth={1.7} /></button>
      <Popover open={open} anchor={btn.current} onClose={() => setOpen(false)} placement="top-start">
        <div className="ghx-react-pick">
          {REACTIONS_LIST.map((r) => (
            <button key={r.content} className={cur.find((g) => g.content === r.content)?.viewerHasReacted ? 'on' : ''} onClick={() => { setOpen(false); void toggle(r.content); }} title={r.content.toLowerCase().replace('_', ' ')}>{r.emoji}</button>
          ))}
        </div>
      </Popover>
    </div>
  );
}

/** "Create Monolith task": a row in the inbox task database (or the first task database) linking back to GitHub. */
export async function createTaskFrom(title: string, url: string) {
  const [{ getState, createPage, navigate, selectSettings }, { isTaskDatabase }] = await Promise.all([import('@/store'), import('@monolith/shared')]);
  const s = getState();
  const st = selectSettings(s);
  type Page = import('@monolith/shared').PageRecord;
  let db = st?.inboxDatabaseId ? (s.records.get(st.inboxDatabaseId) as Page | undefined) : undefined;
  if (!db || db.deleted) db = [...s.records.values()].find((r): r is Page => r.type === 'page' && !r.deleted && !r.isTemplate && r.kind === 'database' && isTaskDatabase(r.database));
  if (!db) { toast.error('Create a task list first (New todo list), then try again.'); return; }
  const content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] }] }] };
  const row = await createPage({ spaceId: db.spaceId, parentId: db.id, title, content } as Parameters<typeof createPage>[0]);
  toast.success(`Task added to ${db.title || 'your task list'}`, { action: { label: 'Open', onClick: () => navigate({ name: 'page', id: row.id }) } });
}
