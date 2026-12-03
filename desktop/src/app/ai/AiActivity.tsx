// Titlebar AI pill + activity popover, the page-view presence bar, and the Home "AI activity" widget.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronRight } from 'lucide-react';
import type { AiSession, ID } from '@monolith/shared';
import { navigate, useActiveWorkspaceId, getState } from '@/store';
import { useFeature } from '@/lib/features';
import { formatElapsed, modelLabel, useAiLastActive, useAiOnPage, useAiSessions, useEndedAiSessions, useLastAiOnPage, useLastEndedOnPage, OUTCOME_LABEL } from '@/store/ai';
import { AiHistoryTimeline, AiTeamRow, LastWorkedLine } from '@/ui/AiHistory';
import { History } from 'lucide-react';
import { AvatarStack } from '@/ui/Avatar';
import { Popover } from '@/ui/Popover';
import { Spark } from '@/ui/Spark';
import { Elapsed, OutcomeChip, SessionCard, ShimmerText, AiAvatar } from '@/ui/AiPresence';
import { Tooltip } from '@/ui/Tooltip';
import './ai.css';

const EASE = [0.22, 1, 0.36, 1] as const;

function openSession(s: AiSession) {
  if (s.pageId && getState().records.has(s.pageId)) navigate({ name: 'page', id: s.pageId });
}

function uniqueUsers(list: AiSession[]) {
  const m = new Map<string, { id: string; name: string; avatarAssetId: string | null }>();
  for (const s of list) if (!m.has(s.userId)) m.set(s.userId, { id: s.userId, name: s.userName, avatarAssetId: s.userAvatarAssetId });
  return [...m.values()];
}

export function AiPill() {
  const ws = useActiveWorkspaceId();
  const active = useAiSessions({ workspaceId: ws });
  const ended = useEndedAiSessions({ workspaceId: ws });
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const team = useAiLastActive(ws);
  const recentEnded = ended.filter((s) => Date.now() - s.endedAt! < 10 * 60_000);
  const show = active.length > 0 || recentEnded.length > 0 || team.length > 0;
  return (
    <>
      <AnimatePresence initial={false}>
        {show && (
          <motion.button
            ref={btn} key="pill"
            data-tour="ai-pill"
            className={`ai-pill ${active.length ? 'live' : 'idle'}`}
            initial={{ opacity: 0, scale: 0.9, filter: 'blur(4px)' }} animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
            exit={{ opacity: 0, scale: 0.95, filter: 'blur(4px)' }} transition={{ duration: 0.28, ease: EASE }}
            onClick={() => setAnchor(anchor ? null : btn.current)}
            aria-label="AI activity"
          >
            <Spark size={15} spin={active.length > 0} pulse={active.length > 0} />
            {active.length > 0 && <AvatarStack users={uniqueUsers(active)} size={18} max={3} />}
            <span className="ai-pill-label">
              {active.length ? `${active.length} agent${active.length === 1 ? '' : 's'}` : recentEnded.length ? `${recentEnded.length} finished` : 'AI'}
            </span>
          </motion.button>
        )}
      </AnimatePresence>
      <Popover open={!!anchor} anchor={anchor} onClose={() => setAnchor(null)} placement="bottom-end" width={420} className="ai-popover">
        <AiPanel active={active} ended={ended} onPick={(s) => { setAnchor(null); openSession(s); }} team={<AiTeam ws={ws} onPick={() => setAnchor(null)} />} />
      </Popover>
    </>
  );
}

function AiPanel({ active, ended, onPick, team }: { active: AiSession[]; ended: AiSession[]; onPick: (s: AiSession) => void; team?: React.ReactNode }) {
  const presenceOn = useFeature('aiPresence');
  const [showEnded, setShowEnded] = useState(active.length === 0);
  return (
    <div className="ai-panel">
      <div className="ai-panel-head">
        <Spark size={16} spin={active.length > 0} />
        <span className="ai-panel-title">AI activity</span>
        <span className="ai-panel-count">{active.length ? `${active.length} working` : 'All quiet'}</span>
      </div>
      {active.length === 0 && <div className="ai-panel-empty">{presenceOn ? 'No agents are working right now.' : 'Teammates’ AI activity is hidden in this workspace by an admin.'}</div>}
      <div className="ai-panel-list">
        <AnimatePresence initial={false}>
          {active.map((s) => (
            <motion.div key={s.id} layout initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.28, ease: EASE }}>
              <SessionCard s={s} onOpen={s.pageId ? () => onPick(s) : undefined} />
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
      {team}
      {ended.length > 0 && (
        <div className="ai-panel-ended">
          <button className="ai-panel-toggle" onClick={() => setShowEnded(!showEnded)}>
            <ChevronRight size={13} style={{ transform: showEnded ? 'rotate(90deg)' : undefined, transition: 'transform 200ms var(--ease-out)' }} />
            Recently finished <span className="ai-panel-count">{ended.length}</span>
          </button>
          <AnimatePresence initial={false}>
            {showEnded && (
              <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.24, ease: EASE }} style={{ overflow: 'hidden' }}>
                {ended.slice(0, 8).map((s) => <SessionCard key={s.id} s={s} onOpen={s.pageId ? () => onPick(s) : undefined} />)}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}

/** Slim bar under the titlebar when an agent works on this page; morphs into an outcome chip when it ends. */
export const AiPageBar = memo(function AiPageBar({ pageId }: { pageId: ID }) {
  const s = useAiOnPage(pageId);
  const last = useLastEndedOnPage(pageId);
  const [showOutcome, setShowOutcome] = useState<AiSession | null>(null);
  const prev = useRef<AiSession | undefined>(undefined);
  useEffect(() => {
    if (prev.current && !s && last && last.id === prev.current.id) {
      setShowOutcome(last);
      const t = setTimeout(() => setShowOutcome(null), 6000);
      prev.current = s;
      return () => clearTimeout(t);
    }
    prev.current = s;
  }, [s, last]);
  return (
    <div className="ai-pagebar-slot">
      <AnimatePresence mode="wait" initial={false}>
        {s ? (
          <motion.div key={`live-${s.id}`} className="ai-pagebar"
            initial={{ opacity: 0, y: -12, filter: 'blur(4px)' }} animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: -12, filter: 'blur(4px)', transition: { duration: 0.2 } }} transition={{ duration: 0.36, ease: EASE }}>
            <span className="ai-pagebar-glow" />
            <AiAvatar s={s} size={18} />
            <span className="ai-pagebar-who"><b>{s.userName.split(' ')[0]}’s {s.agentLabel}</b> is working on this</span>
            <span className="ai-pagebar-sep" />
            <span className="ai-pagebar-model">{modelLabel(s.model)}</span>
            <span className="ai-pagebar-sep" />
            <Elapsed since={s.startedAt} />
            <span className="ai-pagebar-sep" />
            <span className="ai-pagebar-status"><Spark size={13} spin /><ShimmerText text={s.status || s.task} /></span>
          </motion.div>
        ) : showOutcome ? (
          <motion.div key={`end-${showOutcome.id}`} className="ai-pagebar ended"
            initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, y: -10, transition: { duration: 0.2 } }} transition={{ duration: 0.3, ease: EASE }}>
            <Spark size={11} />
            <span className="ai-pagebar-who"><b>{showOutcome.agentLabel}</b> finished</span>
            <OutcomeChip outcome={showOutcome.outcome} />
            {showOutcome.summary && <span className="ai-pagebar-status still">{showOutcome.summary}</span>}
            <span className="ai-elapsed">{formatElapsed(showOutcome.endedAt! - showOutcome.startedAt)}</span>
          </motion.div>
        ) : <PageHistoryPill pageId={pageId} />}
      </AnimatePresence>
    </div>
  );
});

function PageHistoryPill({ pageId }: { pageId: ID }) {
  const last = useLastAiOnPage(pageId);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (!last) return null;
  return (
    <motion.div key={`hist-${pageId}`} className="ai-pagebar history"
      initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8, transition: { duration: 0.16 } }} transition={{ duration: 0.3, ease: EASE }}>
      <LastWorkedLine x={last} />
      <button className="ai-pagebar-btn" onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}><History size={12} /> View history</button>
      <Popover open={!!anchor} anchor={anchor} onClose={() => setAnchor(null)} placement="bottom-end" width={420} className="ai-popover">
        <div className="ai-panel">
          <div className="ai-panel-head"><History size={13} /><span className="ai-panel-title">AI history</span></div>
          <AiHistoryTimeline pageId={pageId} />
        </div>
      </Popover>
    </motion.div>
  );
}

function AiTeam({ ws, onPick }: { ws: ID | null; onPick: () => void }) {
  const team = useAiLastActive(ws);
  if (!team.length) return null;
  return (
    <div className="ai-team" onClick={(e) => { if ((e.target as HTMLElement).closest('.ai-team-task')) onPick(); }}>
      <div className="ai-team-head">AI team <span className="ai-panel-count">{team.filter((t) => t.active).length} live · {team.length}</span></div>
      {team.slice(0, 12).map((x) => <AiTeamRow key={`${x.userId}:${x.agent}`} x={x} />)}
    </div>
  );
}

/** Home widget body: live sessions + today summary. */
export function AiActivityWidget() {
  const ws = useActiveWorkspaceId();
  const presenceOn = useFeature('aiPresence', ws);
  const active = useAiSessions({ workspaceId: ws });
  const ended = useEndedAiSessions({ workspaceId: ws });
  const today = useMemo(() => {
    const start = new Date().setHours(0, 0, 0, 0);
    const list = [...active, ...ended].filter((s) => s.startedAt >= start);
    const total = list.reduce((n, s) => n + ((s.endedAt ?? Date.now()) - s.startedAt), 0);
    const outcomes: Record<string, number> = {};
    for (const s of ended) if (s.outcome && s.startedAt >= start) outcomes[s.outcome] = (outcomes[s.outcome] ?? 0) + 1;
    return { count: list.length, total, outcomes };
  }, [active, ended]);
  return (
    <div className="ai-widget">
      {active.length ? (
        <div className="ai-widget-list">{active.slice(0, 4).map((s) => <SessionCard key={s.id} s={s} compact onOpen={s.pageId ? () => openSession(s) : undefined} />)}</div>
      ) : (
        <div className="ai-widget-quiet"><Spark size={14} /> {presenceOn ? 'No agents working right now' : 'Teammates’ AI activity is hidden here by an admin'}</div>
      )}
      <AiWidgetTeam ws={ws} />
      <div className="ai-widget-today">
        <div><span className="ai-widget-n">{today.count}</span><span className="ai-widget-l">sessions today</span></div>
        <div><span className="ai-widget-n">{formatElapsed(today.total).replace(/ \d+s$/, '')}</span><span className="ai-widget-l">agent time</span></div>
        <div className="ai-widget-outcomes">
          {Object.entries(today.outcomes).map(([k, n]) => (
            <Tooltip key={k} content={OUTCOME_LABEL[k as keyof typeof OUTCOME_LABEL]}><span><OutcomeChip outcome={k as AiSession['outcome']} /> <span className="ai-widget-x">×{n}</span></span></Tooltip>
          ))}
        </div>
      </div>
    </div>
  );
}

function AiWidgetTeam({ ws }: { ws: ID | null }) {
  const team = useAiLastActive(ws).filter((x) => !x.active);
  if (!team.length) return null;
  return (
    <div className="ai-widget-team">
      <div className="ai-widget-label">AI team</div>
      {team.slice(0, 4).map((x) => <AiTeamRow key={`${x.userId}:${x.agent}`} x={x} compact />)}
    </div>
  );
}
