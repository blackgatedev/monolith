// Details popover for one AI session: agent + model, who, the full (redacted) task text, live
// status/progress, project · branch, timings, linked page, outcome. One instance app-wide
// (<AiDetailsHost/> in App), opened by any AI row via `detailsTrigger` / `openAiDetails`.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowUpRight, Check, Copy, FileText, FolderGit2, GitBranch, X } from 'lucide-react';
import type { AiLastActive, AiSession, ID, PageRecord } from '@monolith/shared';
import { getState, navigate, useStore } from '@/store';
import { formatElapsed, isActive, modelLabel, OUTCOME_LABEL, useAiStore, useNow1s } from '@/store/ai';
import { AiAvatar, Elapsed, OutcomeChip, ShimmerText } from './AiPresence';
import { closeAiDetails, useAiDetails, type AiDetailsSource } from './aiDetailsStore';
import { Popover } from './Popover';
import { Spark } from './Spark';
import { toast } from './Toast';
import './ai.css';

const EASE = [0.22, 1, 0.36, 1] as const;
const WIDTH = 400;
const PHASE_LABEL: Record<AiSession['phase'], string> = { starting: 'Starting', working: 'Working', testing: 'Testing', waiting: 'Needs your input', idle: 'Idle', finishing: 'Finishing' };

/** Everything the popover shows, from a live session or a last-active entry. */
interface View {
  userId: ID; userName: string; userAvatarAssetId: ID | null; agent: AiSession['agent']; agentLabel: string; model: string;
  task: string; detail: string | null; status: string; phase: AiSession['phase'] | null; progress: number | null;
  project: string | null; branch: string | null; startedAt: number | null; updatedAt: number; endedAt: number | null;
  live: boolean; outcome: AiSession['outcome']; summary: string | null; steps: number | null; pageId: ID | null; pageTitle: string | null;
}

function fromSession(s: AiSession): View {
  return {
    userId: s.userId, userName: s.userName, userAvatarAssetId: s.userAvatarAssetId, agent: s.agent, agentLabel: s.agentLabel, model: s.model,
    task: s.task, detail: s.detail ?? null, status: s.status, phase: s.phase, progress: s.progress, project: s.project, branch: s.branch,
    startedAt: s.startedAt, updatedAt: s.updatedAt, endedAt: s.endedAt, live: isActive(s), outcome: s.outcome, summary: s.summary,
    steps: s.steps, pageId: s.pageId, pageTitle: null,
  };
}
function fromLastActive(x: AiLastActive): View {
  return {
    userId: x.userId, userName: x.userName, userAvatarAssetId: x.userAvatarAssetId, agent: x.agent, agentLabel: x.agentLabel, model: x.model,
    task: x.task, detail: x.detail ?? null, status: x.status, phase: x.phase ?? null, progress: x.progress ?? null,
    project: x.project ?? null, branch: x.branch ?? null, startedAt: x.startedAt ?? null, updatedAt: x.lastActiveAt,
    endedAt: x.active ? null : x.endedAt ?? x.lastActiveAt, live: x.active, outcome: x.outcome, summary: x.summary,
    steps: x.steps ?? null, pageId: x.pageId, pageTitle: x.pageTitle,
  };
}

/** Freshest copy of the session: live store, page/local history, latest last-active entry. */
function useLiveSource(id: string | null, fallback: AiDetailsSource | null): AiDetailsSource | null {
  const hit = useAiStore((s) => {
    if (!id) return undefined;
    const live = s.sessions[id];
    if (live) return live;
    for (const list of Object.values(s.pageHistory)) { const h = list.find((x) => x.id === id); if (h) return h; }
    const h = s.localHistory.find((x) => x.id === id);
    if (h) return h;
    return Object.values(s.lastActive).find((x) => x.sessionId === id);
  });
  return hit ?? fallback;
}

/** Mounted once (App): the popover itself. */
export function AiDetailsHost() {
  const { id, source, anchor } = useAiDetails();
  const src = useLiveSource(id, source);
  const [height, setHeight] = useState(360);
  const lastRect = useRef<DOMRect | null>(null);
  const open = !!id && !!src && !!anchor;

  // Return focus to the row that opened it.
  useEffect(() => {
    if (!open || !anchor) return;
    return () => { if (anchor.isConnected) anchor.focus({ preventScroll: true }); };
  }, [open, anchor]);

  let at: HTMLElement | DOMRect | null = null;
  if (anchor) {
    if (anchor.isConnected) lastRect.current = placeRect(anchor, height);
    at = lastRect.current;
  }
  return (
    <Popover open={open} anchor={at} onClose={closeAiDetails} placement="bottom-start" offset={0} width={Math.min(WIDTH, window.innerWidth - 16)} className="ai-details-pop">
      {src && <DetailsBody key={id} src={src} onHeight={setHeight} />}
    </Popover>
  );
}

/**
 * Anchor rect for the popover. A row inside another popover (the AI activity panel, a hover card)
 * gets the details beside that panel, top-aligned with the row; any other row gets them below it.
 */
function placeRect(anchor: HTMLElement, h: number): DOMRect {
  const r = anchor.getBoundingClientRect();
  const host = anchor.closest('.mono-popover');
  const vw = window.innerWidth, vh = window.innerHeight;
  const w = Math.min(WIDTH, vw - 16);
  if (host) {
    const p = host.getBoundingClientRect();
    const x = p.left - w - 10 >= 8 ? p.left - w - 10 : p.right + 10 + w <= vw - 8 ? p.right + 10 : null;
    if (x !== null) {
      const y = Math.max(8, Math.min(r.top, vh - Math.min(h, vh - 16) - 8));
      return new DOMRect(x, y, 0, 0);
    }
  }
  return new DOMRect(r.left, r.bottom + 6, Math.max(0, r.width), 0);
}

function DetailsBody({ src, onHeight }: { src: AiDetailsSource; onHeight: (h: number) => void }) {
  const v = 'sessionId' in src ? fromLastActive(src) : fromSession(src);
  const ref = useRef<HTMLDivElement>(null);
  const pageTitle = useStore((s) => {
    if (!v.pageId) return null;
    const rec = s.records.get(v.pageId) as PageRecord | undefined;
    return rec?.type === 'page' && !rec.deleted ? rec.title || 'Untitled' : null;
  }) ?? v.pageTitle;
  const canOpen = !!v.pageId && !!pageTitle && getState().records.has(v.pageId);
  const first = v.userName.split(' ')[0] ?? v.userName;
  const text = bodyOf(v.detail, v.task);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    onHeight(el.offsetHeight);
    const ro = new ResizeObserver(() => onHeight(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [onHeight]);
  useEffect(() => { requestAnimationFrame(() => ref.current?.focus({ preventScroll: true })); }, []);

  return (
    <div ref={ref} className="ai-details" role="dialog" aria-label={`${first}’s ${v.agentLabel}`} tabIndex={-1}>
      <header className="ai-details-head">
        <AiAvatar s={v} size={30} live={v.live} />
        <div className="ai-details-who">
          <div className="ai-details-agent">{v.agentLabel}{v.model && <span className="ai-chip ai-model">{modelLabel(v.model)}</span>}</div>
          <div className="ai-details-user">for <b>{v.userName}</b></div>
        </div>
        <button className="ai-details-x" onClick={closeAiDetails} aria-label="Close details"><X size={14} strokeWidth={1.8} /></button>
      </header>

      <section className="ai-details-msg">
        <div className="ai-details-label">
          <span>Task</span>
          <CopyButton text={text ?? v.task} />
        </div>
        <div className="ai-details-task">{v.task || 'Untitled task'}</div>
        {text && <div className="ai-details-text">{text}</div>}
      </section>

      <section className="ai-details-state">
        {v.live ? (
          <>
            <div className="ai-details-status">
              <Spark size={13} spin={v.phase !== 'waiting' && v.phase !== 'idle'} />
              <ShimmerText text={v.status || (v.phase ? PHASE_LABEL[v.phase] : 'Working')} still={v.phase === 'waiting' || v.phase === 'idle'} />
            </div>
            <div className="ai-details-chips">
              {v.phase && <span className={`ai-chip ai-phase p-${v.phase}`}>{PHASE_LABEL[v.phase]}</span>}
              {v.progress !== null && (
                <span className="ai-details-progress">
                  <span className="ai-progress wide">
                    <motion.span className="ai-progress-fill" initial={false} animate={{ scaleX: Math.max(0.02, v.progress) }} transition={{ duration: 0.6, ease: EASE }} />
                  </span>
                  <span className="ai-elapsed">{Math.round(v.progress * 100)}%</span>
                </span>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="ai-details-chips">
              {v.outcome ? <OutcomeChip outcome={v.outcome} /> : <span className="ai-chip">Idle · last active</span>}
            </div>
            {v.summary && <div className="ai-details-summary">{v.summary}</div>}
            {!v.summary && v.outcome && <div className="ai-details-summary muted">{OUTCOME_LABEL[v.outcome]}, no summary given.</div>}
          </>
        )}
      </section>

      <dl className="ai-details-meta">
        {(v.project || v.branch) && (
          <Row k="Project">
            <span className="ai-details-repo">
              {v.project && <span><FolderGit2 size={12} />{v.project}</span>}
              {v.project && v.branch && <span className="ai-dot">·</span>}
              {v.branch && <span className="mono"><GitBranch size={12} />{v.branch}</span>}
            </span>
          </Row>
        )}
        {v.startedAt !== null && <Row k="Started">{clock(v.startedAt)}</Row>}
        {v.startedAt !== null && <Row k={v.live ? 'Elapsed' : 'Duration'}><Elapsed since={v.startedAt} until={v.endedAt} className="strong" /></Row>}
        <Row k={v.live ? 'Last update' : 'Ended'}><Ago t={v.endedAt ?? v.updatedAt} /></Row>
        {v.steps !== null && <Row k="Steps">{v.steps}</Row>}
      </dl>

      {v.pageId && (
        <button
          className="ai-details-page" disabled={!canOpen}
          onClick={() => { if (!canOpen) return; closeAiDetails(); navigate({ name: 'page', id: v.pageId! }); }}
          title={canOpen ? 'Open page' : 'You can’t open this page'}
        >
          <FileText size={13} />
          <span className="ai-details-page-t">{pageTitle ?? 'Linked page'}</span>
          {canOpen && <ArrowUpRight size={13} className="ai-details-page-go" />}
        </button>
      )}
    </div>
  );
}

/** The detail text minus what the title already shows (its first line, when the title is that line unclipped). */
function bodyOf(detail: string | null, task: string): string | null {
  const d = detail?.trim();
  if (!d || d === task.trim()) return null;
  const [head, ...rest] = d.split('\n');
  if (head?.trim() === task.trim()) return rest.join('\n').trim() || null;
  return d;
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return <div className="ai-details-row"><dt>{k}</dt><dd>{children}</dd></div>;
}

function clock(t: number) {
  const d = new Date(t);
  const today = new Date().toDateString() === d.toDateString();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return today ? `Today, ${time}` : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

/** Live-ticking "12s ago" / "4m ago". */
function Ago({ t }: { t: number }) {
  const now = useNow1s();
  const s = Math.max(0, Math.round((now - t) / 1000));
  const text = s < 5 ? 'just now' : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86_400 ? `${formatElapsed(now - t).replace(/ \d+s$/, '')} ago` : clock(t);
  return <span className="ai-elapsed strong">{text}</span>;
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1400); return () => clearTimeout(t); }, [done]);
  return (
    <button
      className={`ai-details-copy ${done ? 'done' : ''}`} disabled={!text}
      onClick={async () => {
        try { await navigator.clipboard.writeText(text); setDone(true); } catch { toast.error('Couldn’t copy'); }
      }}
      aria-label="Copy task text"
    >
      {done ? <Check size={12} strokeWidth={2} /> : <Copy size={12} strokeWidth={1.8} />}
      <span>{done ? 'Copied' : 'Copy'}</span>
    </button>
  );
}
