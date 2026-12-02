// "Last active · on what": AI team rows, the "last worked on" line, history timeline, and the
// row presence (live indicator, or a quiet history spark with a hover card).
import { memo, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronRight, History } from 'lucide-react';
import type { AiLastActive, AiSession, ID } from '@monolith/shared';
import { getState, navigate } from '@/store';
import { fetchAiPageHistory, formatElapsed, modelLabel, useAiOnPage, useLastAiOnPage, usePageHistory } from '@/store/ai';
import { AiAvatar, AiRowIndicator, ModelChip, OutcomeChip } from './AiPresence';
import { Popover } from './Popover';
import { Spark } from './Spark';
import { Tooltip } from './Tooltip';
import './ai.css';

const EASE = [0.22, 1, 0.36, 1] as const;

export function ago(t: number): string {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
  const d = Math.round(s / 86_400);
  return d === 1 ? 'yesterday' : d < 7 ? `${d}d ago` : new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
}
const first = (name: string) => name.split(' ')[0] ?? name;
const endOf = (x: AiSession | AiLastActive) => ('lastActiveAt' in x ? x.lastActiveAt : x.endedAt ?? x.updatedAt);

function openPage(pageId: ID | null) {
  if (pageId && getState().records.has(pageId)) navigate({ name: 'page', id: pageId });
}

/** One AI identity in the "AI team" list. */
export const AiTeamRow = memo(function AiTeamRow({ x, compact }: { x: AiLastActive; compact?: boolean }) {
  return (
    <div className={`ai-team-row ${compact ? 'compact' : ''}`}>
      <AiAvatar s={x} size={compact ? 22 : 26} live={x.active} />
      <div className="ai-team-main">
        <div className="ai-team-top">
          <span className="ai-card-who"><b>{first(x.userName)}</b><span className="ai-dot">·</span>{x.agentLabel}</span>
          {!compact && <ModelChip model={x.model} />}
          <span className="ai-card-fill" />
          {x.active
            ? <span className="ai-live"><span className="ai-live-dot" />Working now</span>
            : <span className="ai-last">Last active {ago(x.lastActiveAt)}</span>}
        </div>
        <div className="ai-team-what">
          <button className="ai-team-task" disabled={!x.pageId} onClick={() => openPage(x.pageId)} title={x.pageTitle ?? undefined}>
            {x.task || x.pageTitle || 'Untitled task'}
          </button>
          {!x.active && x.outcome && (
            x.summary ? <Tooltip content={x.summary}><span><OutcomeChip outcome={x.outcome} /></span></Tooltip> : <OutcomeChip outcome={x.outcome} />
          )}
        </div>
      </div>
    </div>
  );
});

/** "Last worked on by John's Claude Code · 3h ago · [outcome]" */
export function LastWorkedLine({ x }: { x: AiSession | AiLastActive }) {
  return (
    <span className="ai-lastline">
      <Spark size={12} />
      <span>Last worked on by <b>{first(x.userName)}’s {x.agentLabel}</b></span>
      <span className="ai-pagebar-sep" />
      <span className="ai-elapsed">{ago(endOf(x))}</span>
      {x.outcome && <OutcomeChip outcome={x.outcome} />}
    </span>
  );
}

/** Timeline of AI sessions on a page (fetches `/ai/page/:id`, merged with local history). */
export function AiHistoryTimeline({ pageId }: { pageId: ID }) {
  const list = usePageHistory(pageId);
  useEffect(() => { void fetchAiPageHistory(pageId); }, [pageId]);
  if (!list) return <div className="ai-timeline-empty">Loading history…</div>;
  if (!list.length) return <div className="ai-timeline-empty">No AI has worked on this yet.</div>;
  return (
    <ol className="ai-timeline">
      {list.slice(0, 20).map((s, i) => (
        <motion.li key={s.id} className="ai-tl-item" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.26, ease: EASE, delay: Math.min(i, 8) * 0.03 }}>
          <span className="ai-tl-rail" />
          <AiAvatar s={s} size={20} live={!s.endedAt} />
          <div className="ai-tl-main">
            <div className="ai-tl-top">
              <span className="ai-card-who"><b>{first(s.userName)}</b><span className="ai-dot">·</span>{s.agentLabel}</span>
              <span className="ai-chip ai-model">{modelLabel(s.model)}</span>
              <span className="ai-card-fill" />
              <span className="ai-elapsed">{new Date(s.startedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
            </div>
            <div className="ai-tl-task">{s.task}</div>
            <div className="ai-tl-meta">
              {s.endedAt ? <OutcomeChip outcome={s.outcome} /> : <span className="ai-live"><span className="ai-live-dot" />Working now</span>}
              <span className="ai-chip">{formatElapsed((s.endedAt ?? Date.now()) - s.startedAt).replace(/ \d+s$/, '')}</span>
              {s.summary && <span className="ai-tl-summary">{s.summary}</span>}
            </div>
          </div>
        </motion.li>
      ))}
    </ol>
  );
}

/** Hover-card content for history: last line + collapsible timeline. */
export function AiHistoryCard({ pageId, last }: { pageId: ID; last: AiSession | AiLastActive }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="ai-hist-card">
      <div className="ai-hist-head">
        <AiAvatar s={last} size={26} live={false} />
        <div className="ai-hist-text">
          <div className="ai-hist-title">Last worked on by <b>{first(last.userName)}’s {last.agentLabel}</b></div>
          <div className="ai-hist-sub">{ago(endOf(last))} · {modelLabel(last.model)}</div>
        </div>
        <OutcomeChip outcome={last.outcome} />
      </div>
      <div className="ai-hist-task">{last.task}</div>
      {last.summary && <div className="ai-card-summary">{last.summary}</div>}
      <button className="ai-hist-toggle" onClick={() => setOpen(!open)}>
        <History size={12} /> View history <ChevronRight size={12} style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform 200ms var(--ease-out)' }} />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.24, ease: EASE }} style={{ overflow: 'hidden' }}>
            <AiHistoryTimeline pageId={pageId} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Row/card presence: live indicator when an AI is working, otherwise a quiet history spark. */
export const AiRowPresence = memo(function AiRowPresence({ pageId }: { pageId: ID }) {
  const live = useAiOnPage(pageId);
  const last = useLastAiOnPage(live ? null : pageId);
  if (live) return <AiRowIndicator s={live} />;
  if (!last) return null;
  return <HistorySpark pageId={pageId} last={last} />;
});

function HistorySpark({ pageId, last }: { pageId: ID; last: AiSession | AiLastActive }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const t = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enter = () => { if (t.current) clearTimeout(t.current); t.current = setTimeout(() => setAnchor(ref.current), 300); };
  const leave = () => { if (t.current) clearTimeout(t.current); t.current = setTimeout(() => setAnchor(null), 200); };
  useEffect(() => () => { if (t.current) clearTimeout(t.current); }, []);
  return (
    <>
      <span ref={ref} className="ai-row-ind history" onPointerEnter={enter} onPointerLeave={leave} onClick={(e) => e.stopPropagation()} aria-label="AI history">
        <Spark size={12} />
      </span>
      <Popover open={!!anchor} anchor={anchor} onClose={() => setAnchor(null)} placement="bottom-start" width={380} className="ai-hovercard">
        <div onPointerEnter={() => { if (t.current) clearTimeout(t.current); }} onPointerLeave={leave}>
          <AiHistoryCard pageId={pageId} last={last} />
        </div>
      </Popover>
    </>
  );
}
