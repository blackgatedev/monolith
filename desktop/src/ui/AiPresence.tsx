// AI presence primitives: avatar with live ring, shimmer status, live timers, session cards,
// and the row indicator + hover card used by database views, the tree and page view.
import { memo, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Terminal, Code2, MousePointer2, Monitor, Bot, GitBranch, FolderGit2, CircleCheck, FlaskConical, Bug, Ban, CircleSlash, ChevronRight } from 'lucide-react';
import type { AiAgentKind, AiSession } from '@monolith/shared';
import { formatElapsed, modelLabel, OUTCOME_LABEL, useNow1s } from '@/store/ai';
import { Avatar } from './Avatar';
import { detailsTrigger } from './aiDetailsStore';
import { Popover } from './Popover';
import { Spark } from './Spark';
import { Tooltip } from './Tooltip';
import './ai.css';

const EASE = [0.22, 1, 0.36, 1] as const;

export const AGENT_ICON: Record<AiAgentKind, React.ComponentType<{ size?: number; strokeWidth?: number }>> = {
  'claude-code': Terminal, codex: Code2, cursor: MousePointer2, 'gemini-cli': Terminal, 'claude-desktop': Monitor, other: Bot,
};

const PHASE_LABEL: Record<AiSession['phase'], string> = { starting: 'Starting', working: 'Working', testing: 'Testing', waiting: 'Needs your input', idle: 'Idle', finishing: 'Finishing' };

/** Avatar of the human the agent works for, wrapped in a rotating conic ring, with an agent glyph. */
export const AiAvatar = memo(function AiAvatar({ s, size = 30, live = true }: { s: Pick<AiSession, 'userName' | 'userAvatarAssetId' | 'agent'> & { userId?: string | null }; size?: number; live?: boolean }) {
  const G = AGENT_ICON[s.agent] ?? Bot;
  return (
    <span className={`ai-avatar ${live ? 'live' : ''}`} style={{ width: size + 6, height: size + 6 }}>
      <span className="ai-avatar-ring" />
      <Avatar userId={s.userId} name={s.userName} assetId={s.userAvatarAssetId} size={size} />
      <span className="ai-avatar-glyph"><G size={Math.max(8, size * 0.3)} strokeWidth={2} /></span>
    </span>
  );
});

export function Elapsed({ since, until, className }: { since: number; until?: number | null; className?: string }) {
  const now = useNow1s();
  return <span className={`ai-elapsed ${className ?? ''}`}>{formatElapsed((until ?? now) - since)}</span>;
}

/** Status line with a light sweep; animates (blur crossfade) when the text changes. */
export function ShimmerText({ text, className, still }: { text: string; className?: string; still?: boolean }) {
  return (
    <span className={`ai-status-wrap ${className ?? ''}`}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={text} className={`ai-status ${still ? '' : 'shimmer'}`}
          initial={{ opacity: 0, y: 6, filter: 'blur(3px)' }} animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
          exit={{ opacity: 0, y: -6, filter: 'blur(3px)', transition: { duration: 0.16 } }}
          transition={{ duration: 0.32, ease: EASE }}
        >{text}</motion.span>
      </AnimatePresence>
    </span>
  );
}

export const OUTCOME_ICON: Record<NonNullable<AiSession['outcome']>, React.ComponentType<{ size?: number; strokeWidth?: number }>> = {
  done: CircleCheck, implemented_untested: FlaskConical, bugged: Bug, blocked: Ban, abandoned: CircleSlash,
};
export function OutcomeChip({ outcome }: { outcome: AiSession['outcome'] }) {
  if (!outcome) return null;
  const I = OUTCOME_ICON[outcome];
  return <span className={`ai-outcome o-${outcome}`}><I size={12} strokeWidth={2} />{OUTCOME_LABEL[outcome]}</span>;
}

export function ModelChip({ model }: { model: string }) {
  return model ? <span className="ai-chip ai-model">{modelLabel(model)}</span> : null;
}

/** Chevron that slides in on hover/focus of a clickable AI row. */
export function MoreHint() {
  return <span className="ai-more" aria-hidden><ChevronRight size={14} strokeWidth={1.8} /></span>;
}

/**
 * Full session card (popover rows, hover cards, home widget). Click / Enter / Space opens the
 * details popover; `anchor` re-targets it (e.g. the row indicator when the card is in a hover card).
 */
export const SessionCard = memo(function SessionCard({ s, compact, anchor, before, tip = true }: { s: AiSession; compact?: boolean; anchor?: () => HTMLElement | null; before?: () => void; tip?: boolean }) {
  const ended = !!s.endedAt;
  const first = s.userName.split(' ')[0] ?? s.userName;
  const card = (
    <div className={`ai-card ai-clickable ${ended ? 'ended' : ''} ${compact ? 'compact' : ''}`} {...detailsTrigger(s, { anchor, before })}>
      <MoreHint />
      <AiAvatar s={s} size={compact ? 24 : 30} live={!ended} />
      <div className="ai-card-main">
        <div className="ai-card-top">
          <span className="ai-card-who"><b>{first}</b><span className="ai-dot">·</span>{s.agentLabel}</span>
          <ModelChip model={s.model} />
          <span className="ai-card-fill" />
          {ended ? <OutcomeChip outcome={s.outcome} /> : <Elapsed since={s.startedAt} />}
        </div>
        <div className="ai-card-task">{s.task}</div>
        {ended
          ? s.summary && <div className="ai-card-summary">{s.summary}</div>
          : <div className="ai-card-status"><Spark size={13} spin={s.phase !== 'idle' && s.phase !== 'waiting'} /><ShimmerText text={s.status || PHASE_LABEL[s.phase]} still={s.phase === 'idle' || s.phase === 'waiting'} /></div>}
        {!compact && (
          <div className="ai-card-meta">
            {!ended && <span className={`ai-chip ai-phase p-${s.phase}`}>{PHASE_LABEL[s.phase]}</span>}
            {!ended && s.progress !== null && (
              <span className="ai-progress" title={`${Math.round(s.progress * 100)}%`}>
                <motion.span className="ai-progress-fill" initial={false} animate={{ scaleX: Math.max(0.02, s.progress) }} transition={{ duration: 0.6, ease: EASE }} />
              </span>
            )}
            {s.project && <span className="ai-chip"><FolderGit2 size={11} />{s.project}</span>}
            {s.branch && <span className="ai-chip mono"><GitBranch size={11} />{s.branch}</span>}
            {ended && <span className="ai-chip">{formatElapsed(s.endedAt! - s.startedAt)}</span>}
          </div>
        )}
      </div>
    </div>
  );
  return tip ? <Tooltip content="Click for details" delay={400}>{card}</Tooltip> : card;
});

/** Tiny spark + ring-wrapped avatar that sits beside a row title. Hover → card with full details. */
export const AiRowIndicator = memo(function AiRowIndicator({ s, showAvatar = true }: { s: AiSession; showAvatar?: boolean }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const t = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enter = () => { if (t.current) clearTimeout(t.current); t.current = setTimeout(() => setAnchor(ref.current), 260); };
  const leave = () => { if (t.current) clearTimeout(t.current); t.current = setTimeout(() => setAnchor(null), 160); };
  useEffect(() => () => { if (t.current) clearTimeout(t.current); }, []);
  const close = () => { if (t.current) clearTimeout(t.current); setAnchor(null); };
  return (
    <>
      <span ref={ref} className="ai-row-ind clickable" onPointerEnter={enter} onPointerLeave={leave} aria-label={`${s.agentLabel} is working here: details`}
        {...detailsTrigger(s, { before: close })}>
        <Spark size={14} spin className="ai-row-spark" />
        {showAvatar && (
          <span className="ai-mini-avatar">
            <span className="ai-mini-ring" />
            <Avatar userId={s.userId} name={s.userName} assetId={s.userAvatarAssetId} size={16} />
          </span>
        )}
      </span>
      <Popover open={!!anchor} anchor={anchor} onClose={() => setAnchor(null)} placement="bottom-start" width={360} className="ai-hovercard">
        <div onPointerEnter={() => { if (t.current) clearTimeout(t.current); }} onPointerLeave={leave}>
          <SessionCard s={s} anchor={() => ref.current} before={close} tip={false} />
          <div className="ai-hover-hint">Click for details</div>
        </div>
      </Popover>
    </>
  );
});

/** Pulsing dot for the sidebar tree. */
export function AiDot() {
  return <span className="ai-tree-dot" aria-label="An AI is working here" />;
}
