// Small GitHub-view primitives: state icons, labels, avatars, relative time, pickers, empty/error states.
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { formatDistanceToNowStrict, format } from 'date-fns';
import {
  GitPullRequest, GitPullRequestDraft, GitMerge, GitPullRequestClosed, CircleDot, CircleCheck, CircleSlash, Check, X, Dot, Loader2, Search,
  AlertTriangle, RefreshCw, CircleDashed, MinusCircle,
} from 'lucide-react';
import { Popover } from '@/ui/Popover';
import { GithubIcon } from './icon';
import type { CheckState, Label } from './api';
import { errorText } from './client';

export const EASE = [0.22, 1, 0.36, 1] as const;
type LucideIcon = React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;

export function GitHubMark({ size = 16 }: { size?: number }) { return <GithubIcon size={size} />; }

export type ItemKind = 'pr' | 'issue';
export function stateOf(kind: ItemKind, state: string, draft?: boolean, reason?: string | null): { icon: LucideIcon; cls: string; label: string } {
  if (kind === 'pr') {
    if (state === 'MERGED') return { icon: GitMerge, cls: 'merged', label: 'Merged' };
    if (state === 'CLOSED') return { icon: GitPullRequestClosed, cls: 'closed', label: 'Closed' };
    if (draft) return { icon: GitPullRequestDraft, cls: 'draft', label: 'Draft' };
    return { icon: GitPullRequest, cls: 'open', label: 'Open' };
  }
  if (state === 'CLOSED') return reason === 'NOT_PLANNED' ? { icon: CircleSlash, cls: 'draft', label: 'Closed as not planned' } : { icon: CircleCheck, cls: 'merged', label: 'Closed' };
  return { icon: CircleDot, cls: 'open', label: 'Open' };
}

export function StateIcon({ kind, state, draft, reason, size = 16 }: { kind: ItemKind; state: string; draft?: boolean; reason?: string | null; size?: number }) {
  const s = stateOf(kind, state, draft, reason);
  const I = s.icon;
  return <span className={`ghx-state ${s.cls}`} title={s.label}><I size={size} strokeWidth={1.8} /></span>;
}

export function StatePill({ kind, state, draft, reason }: { kind: ItemKind; state: string; draft?: boolean; reason?: string | null }) {
  const s = stateOf(kind, state, draft, reason);
  const I = s.icon;
  return <span className={`ghx-pill ${s.cls}`}><I size={14} strokeWidth={1.9} />{s.label}</span>;
}

export const LabelChip = memo(function LabelChip({ label, onClick }: { label: Pick<Label, 'name' | 'color'> & { description?: string | null }; onClick?: () => void }) {
  const style = { '--lc': `#${/^[0-9a-f]{6}$/i.test(label.color) ? label.color : '888888'}` } as React.CSSProperties;
  const El = onClick ? 'button' : 'span';
  return <El className="ghx-label" style={style} title={label.description ?? undefined} onClick={onClick}>{label.name}</El>;
});

export const GhAvatar = memo(function GhAvatar({ src, login, size = 20, square }: { src?: string | null; login?: string | null; size?: number; square?: boolean }) {
  const [failed, setFailed] = useState(false);
  const url = src && !failed ? (src.startsWith('data:') ? src : `${src}${src.includes('?') ? '&' : '?'}s=${Math.round(size * 2)}`) : null;
  return (
    <span className={`ghx-av ${square || login?.endsWith('[bot]') ? 'sq' : ''}`} style={{ width: size, height: size }} title={login ?? undefined}>
      {url ? <img src={url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} /> : <span>{(login ?? '?').slice(0, 1).toUpperCase()}</span>}
    </span>
  );
});

export function RelTime({ iso, prefix }: { iso: string | null | undefined; prefix?: string }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 60_000); return () => clearInterval(t); }, []);
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const diff = Date.now() - d.getTime();
  const text = diff < -45_000 ? `in ${formatDistanceToNowStrict(d)}` : diff < 45_000 ? 'just now' : diff > 300 * 86_400_000 ? format(d, 'MMM d, yyyy') : `${formatDistanceToNowStrict(d)} ago`;
  return <time className="ghx-time" dateTime={iso} title={format(d, 'PPpp')}>{prefix ? `${prefix} ` : ''}{text}</time>;
}

export function CheckIcon({ state, size = 14 }: { state: CheckState | string | null | undefined; size?: number }) {
  const s = (state ?? '').toUpperCase();
  if (s === 'SUCCESS' || s === 'COMPLETED_SUCCESS') return <span className="ghx-check ok" title="Checks passed"><Check size={size} strokeWidth={2.4} /></span>;
  if (s === 'FAILURE' || s === 'ERROR' || s === 'TIMED_OUT' || s === 'STARTUP_FAILURE') return <span className="ghx-check bad" title="Checks failed"><X size={size} strokeWidth={2.4} /></span>;
  if (s === 'PENDING' || s === 'EXPECTED' || s === 'IN_PROGRESS' || s === 'QUEUED' || s === 'WAITING' || s === 'REQUESTED') return <span className="ghx-check wait" title="Checks running"><Dot size={size + 6} strokeWidth={4} /></span>;
  if (s === 'SKIPPED' || s === 'NEUTRAL' || s === 'CANCELLED' || s === 'STALE') return <span className="ghx-check skip" title={s.toLowerCase()}><MinusCircle size={size} strokeWidth={1.8} /></span>;
  if (!s) return null;
  return <span className="ghx-check skip"><CircleDashed size={size} strokeWidth={1.8} /></span>;
}

/** Conclusion/status of a check run or job → a CheckIcon state. */
export function runState(status: string | null | undefined, conclusion: string | null | undefined): string {
  if (status && status !== 'completed' && status !== 'COMPLETED') return 'PENDING';
  const c = (conclusion ?? '').toUpperCase();
  if (c === 'SUCCESS') return 'SUCCESS';
  if (c === 'FAILURE' || c === 'TIMED_OUT' || c === 'STARTUP_FAILURE' || c === 'ACTION_REQUIRED') return 'FAILURE';
  return c || 'NEUTRAL';
}

export function Spinner({ size = 14 }: { size?: number }) { return <Loader2 size={size} className="mono-spin" />; }

export function Empty({ icon: I, title, body, action }: { icon?: LucideIcon; title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <motion.div className="ghx-empty" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.32, ease: EASE }}>
      {I && <div className="ghx-empty-ic"><I size={20} strokeWidth={1.5} /></div>}
      <div className="ghx-empty-title">{title}</div>
      {body && <div className="ghx-empty-body">{body}</div>}
      {action}
    </motion.div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <Empty icon={AlertTriangle} title="Couldn’t load this from GitHub" body={errorText(error)}
      action={retry && <button className="ghx-btn" onClick={retry}><RefreshCw size={13} strokeWidth={1.8} /> Try again</button>} />
  );
}

export function SkeletonRows({ n = 6, h = 52 }: { n?: number; h?: number }) {
  return <div className="ghx-skel-list">{Array.from({ length: n }, (_, i) => <div key={i} className="ghx-skel" style={{ height: h, animationDelay: `${i * 60}ms` }} />)}</div>;
}

export function Seg<T extends string>({ value, options, onChange, size }: { value: T; options: { value: T; label: ReactNode; count?: number }[]; onChange: (v: T) => void; size?: 'sm' }) {
  return (
    <div className={`ghx-seg ${size ?? ''}`} role="tablist">
      {options.map((o) => (
        <button key={o.value} role="tab" aria-selected={o.value === value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.value === value && <motion.span layoutId={`seg-${options.map((x) => x.value).join('')}`} className="ghx-seg-bg" transition={{ duration: 0.24, ease: EASE }} />}
          <span className="ghx-seg-label">{o.label}{o.count !== undefined && <span className="ghx-count">{o.count}</span>}</span>
        </button>
      ))}
    </div>
  );
}

// ── Picker (labels, assignees, reviewers, milestone, branch) ───────────────
export interface PickItem { id: string; label: string; sub?: string; color?: string; avatar?: string; icon?: ReactNode }

export function Picker({ anchor, open, onClose, title, items, selected, multi = true, onApply, placeholder = 'Filter', loading, allowCreate }: {
  anchor: HTMLElement | null; open: boolean; onClose: () => void; title: string; items: PickItem[]; selected: string[]; multi?: boolean;
  onApply: (ids: string[]) => void; placeholder?: string; loading?: boolean; allowCreate?: (q: string) => PickItem | null;
}) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string[]>(selected);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) { setSel(selected); setQ(''); setActive(0); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    const base = s ? items.filter((i) => i.label.toLowerCase().includes(s) || i.sub?.toLowerCase().includes(s)) : items;
    const extra = s && allowCreate && !items.some((i) => i.label.toLowerCase() === s) ? allowCreate(q.trim()) : null;
    // selected first
    const arr = [...base].sort((a, b) => Number(sel.includes(b.id)) - Number(sel.includes(a.id)));
    return extra ? [...arr, extra] : arr;
  }, [q, items, sel, allowCreate]);
  const close = () => {
    const changed = sel.length !== selected.length || sel.some((x) => !selected.includes(x));
    if (changed && multi) onApply(sel);
    onClose();
  };
  const toggle = (id: string) => {
    if (!multi) { onApply(sel.includes(id) ? [] : [id]); onClose(); return; }
    setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  };
  return (
    <Popover open={open} anchor={anchor} onClose={close} width={300} placement="bottom-end">
      <div className="ghx-pick" onKeyDown={(e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(filtered.length - 1, a + 1)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
        else if (e.key === 'Enter') { e.preventDefault(); const it = filtered[active]; if (it) toggle(it.id); }
      }}>
        <div className="ghx-pick-title">{title}</div>
        <label className="ghx-pick-search"><Search size={13} strokeWidth={1.8} /><input autoFocus value={q} placeholder={placeholder} onChange={(e) => { setQ(e.target.value); setActive(0); }} /></label>
        <div className="ghx-pick-list" ref={listRef}>
          {loading && <div className="ghx-pick-empty"><Spinner /> Loading…</div>}
          {!loading && !filtered.length && <div className="ghx-pick-empty">Nothing matches</div>}
          {filtered.map((it, i) => (
            <button key={it.id} className={`ghx-pick-item ${i === active ? 'active' : ''}`} onPointerEnter={() => setActive(i)} onClick={() => toggle(it.id)}>
              <span className="ghx-pick-check">{sel.includes(it.id) && <Check size={13} strokeWidth={2.2} />}</span>
              {it.color && <span className="ghx-pick-swatch" style={{ background: `#${it.color}` }} />}
              {it.avatar !== undefined && <GhAvatar src={it.avatar} login={it.label} size={18} />}
              {it.icon}
              <span className="ghx-pick-text"><span className="ghx-pick-label">{it.label}</span>{it.sub && <span className="ghx-pick-sub">{it.sub}</span>}</span>
            </button>
          ))}
        </div>
      </div>
    </Popover>
  );
}

export function num(n: number): string {
  return n >= 10_000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : n.toLocaleString();
}

export function Diffstat({ add, del, blocks = true }: { add: number; del: number; blocks?: boolean }) {
  const total = add + del;
  const g = total ? Math.round((add / total) * 5) : 0;
  return (
    <span className="ghx-diffstat">
      <span className="add">+{num(add)}</span><span className="del">−{num(del)}</span>
      {blocks && <span className="ghx-blocks">{Array.from({ length: 5 }, (_, i) => <i key={i} className={total === 0 ? '' : i < g ? 'a' : 'd'} />)}</span>}
    </span>
  );
}
