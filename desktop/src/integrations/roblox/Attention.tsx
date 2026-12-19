// The attention system. One top priority, told as a story; everything else as a quiet, ranked list.
// Opening anything reveals one layer at a time: Summary (what, what it's worth, what to do) → Evidence → How we know.
import { memo, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlarmClockOff, ArrowRight, BellOff, Check, CheckCircle2, ChevronDown, ListPlus, Sparkles } from 'lucide-react';
import type { RbxGame, RbxInsight } from '@monolith/shared';
import { navigate, useStore } from '@/store';
import { Menu, Popover } from '@/ui/Popover';
import { toast } from '@/ui/Toast';
import { TimeChart } from './charts';
import { HowWeKnow, VERDICT } from './Reasoning';
import { ago, fmt, pct, pts } from './format';
import { createInsightTask, taskDatabases, taskStatus } from './links';
import { patchInsight, useRoblox } from './store';
import { rbx } from './api';

const EASE = [0.22, 1, 0.36, 1] as const;
const SEV_LABEL: Record<RbxInsight['severity'], string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };
const sevWord = (i: RbxInsight) => i.tone === 'win' ? 'Win' : i.tone === 'opportunity' ? 'Opportunity' : SEV_LABEL[i.severity];
const trendWord = (t: RbxInsight['trend']) => t === 'worsening' ? 'worsening' : t === 'improving' ? 'easing' : t === 'new' ? 'new' : 'steady';
const live = (i: RbxInsight) => i.status === 'open' || (i.status === 'snoozed' && (i.snoozedUntil ?? 0) < Date.now());

/** The one number that matters most for an insight, as text. */
function headline(i: RbxInsight): { value: string; unit: string } | null {
  const r = i.impactRange?.robuxPerWeek;
  if (r) return { value: `${fmt(Math.min(...r), 'robux')}–${fmt(Math.max(...r), 'robux').replace('R$ ', '')}`, unit: i.tone === 'win' ? 'per week gained' : 'per week at stake' };
  if (i.robuxImpact != null) return { value: fmt(i.robuxImpact, 'robux'), unit: i.tone === 'win' ? 'per week gained' : 'per week at stake' };
  if (i.affectedPlayers != null) return { value: '~' + fmt(i.affectedPlayers, 'users'), unit: 'players per day' };
  return null;
}

/** The single most important thing, given room to breathe. */
export function TopPriority({ game, insight: i, focus }: { game: RbxGame; insight: RbxInsight; focus: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (focus) setOpen(true); }, [focus]);
  const h = headline(i);
  const v = i.control ? VERDICT[i.control.verdict] : null;
  return <section className="rx-top" data-sev={i.severity} data-tone={i.tone} data-insight={i.id} data-tour="rx-top">
    <div className="rx-top-main">
      <span className="rx-top-k"><i /> Top priority · <b>{sevWord(i)}</b>{i.trend === 'worsening' && <em> · getting worse</em>}</span>
      <h2>{i.title}</h2>
      <p>{i.summary}</p>
      {i.chain && i.chain.length > 1 && <ol className="rx-top-chain" aria-label="What happened">{i.chain.map((c, n) => <li key={n} data-kind={c.kind}>{n > 0 && <ArrowRight size={12} />}<span>{c.label}</span></li>)}</ol>}
      <div className="rx-top-actions">
        <button type="button" className="rx-btn" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Hide details' : 'See why and what to do'}</button>
        {v && <span className="rz-verdict" data-tone={v.tone} title={v.text}>{v.label}</span>}
        <span className="rx-top-conf">{Math.round(i.confidence * 100)}% sure</span>
      </div>
    </div>
    {h && <div className="rx-top-num"><b>{h.value}</b><span>{h.unit}</span>
      {i.affectedPlayers != null && h.unit !== 'players per day' && <small>~{fmt(i.affectedPlayers, 'users')} players a day affected</small>}</div>}
    <AnimatePresence initial={false}>{open && <motion.div className="rx-top-detail" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.32, ease: EASE }}>
      <InsightDetail insight={i} game={game} hideSummary />
    </motion.div>}</AnimatePresence>
  </section>;
}

/** What's working: wins and problems that are getting better, each with the reason in one line. */
export function WhatsWorking({ wins, items }: { wins: RbxInsight[]; items: RbxInsight[] }) {
  const good = [...wins.filter(live), ...items.filter((i) => live(i) && i.trend === 'improving' && i.tone !== 'win')].sort((a, b) => b.priority - a.priority).slice(0, 3);
  if (!good.length) return null;
  return <section className="rx-working" aria-label="What's working" data-tour="rx-working">
    {good.map((i, n) => {
      const improving = i.tone !== 'win';
      const why = i.chain?.filter((c) => c.kind !== 'money').map((c) => c.label) ?? [];
      const h = headline(i);
      return <button key={i.id} type="button" className="rx-work" data-kind={improving ? 'improving' : 'win'} style={{ ['--i' as string]: n }} onClick={() => useRoblox.setState({ focusInsight: i.id })}>
        <span className="rx-work-k"><Sparkles size={11} /> {improving ? 'Getting better' : 'Working'}</span>
        <b>{i.title}</b>
        {why.length > 1 ? <span className="rx-work-why">{why.slice(0, 3).map((w, k) => <span key={k}>{k > 0 && <ArrowRight size={11} />} {w}</span>)}</span>
          : <span className="rx-work-why">{i.summary.split(/(?<=\.)\s/)[0]}</span>}
        {h && !improving && <span className="rx-work-num">{h.value}<small>{h.unit.replace(' at stake', '')}</small></span>}
      </button>;
    })}
  </section>;
}

export function Attention({ game, items, wins, focus, onFocused, skip }: { game: RbxGame; items: RbxInsight[]; wins: RbxInsight[]; focus: string | null; onFocused: () => void; skip?: string }) {
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    if (!focus) return;
    if (focus !== skip) setOpen(focus);
    onFocused();
    setTimeout(() => document.querySelector(`[data-insight="${focus}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 250);
  }, [focus, onFocused, skip]);
  const rest = items.filter((i) => live(i) && i.id !== skip);
  const goodNews = wins.filter(live);
  if (!rest.length && !goodNews.length) return null;
  return <section className="rx-attention" aria-labelledby="rx-att-h" data-tour="rx-attention">
    {rest.length > 0 && <>
      <header className="rx-list-h"><h2 id="rx-att-h">Also worth a look</h2><span>{rest.length} · ranked by what’s at stake</span></header>
      <ol className="rx-insights">{rest.map((i, n) => <InsightCard key={i.id} insight={i} game={game} index={n} open={open === i.id} onToggle={() => setOpen(open === i.id ? null : i.id)} />)}</ol>
    </>}
    {goodNews.length > 0 && <>
      <header className="rx-list-h rx-list-h-win"><h2><Sparkles size={14} /> Going well</h2><span>{goodNews.length} · what’s working and why</span></header>
      <ol className="rx-insights">{goodNews.map((i, n) => <InsightCard key={i.id} insight={i} game={game} index={n} open={open === i.id} onToggle={() => setOpen(open === i.id ? null : i.id)} />)}</ol>
    </>}
  </section>;
}

export const InsightCard = memo(function InsightCard({ insight: i, game, open, onToggle, index }: { insight: RbxInsight; game: RbxGame; open: boolean; onToggle: () => void; index: number }) {
  const h = headline(i);
  return <li className="rx-insight" data-insight={i.id} data-tone={i.tone} data-sev={i.severity} data-open={open || undefined} style={{ ['--i' as string]: index }}>
    <button type="button" className="rx-insight-head" aria-expanded={open} onClick={onToggle}>
      <span className="rx-sev" aria-hidden="true" />
      <span className="rx-insight-main">
        <strong>{i.title}</strong>
        <span className="rx-insight-meta"><b data-sev={i.severity} data-tone={i.tone}>{sevWord(i)}</b> · {trendWord(i.trend)} · since {ago(i.firstSeenAt)}</span>
      </span>
      {h && <span className="rx-insight-num"><b>{h.value}</b><small>{h.unit}</small></span>}
      <ChevronDown size={16} className="rx-chev" />
    </button>
    <AnimatePresence initial={false}>
      {open && <motion.div className="rx-insight-body" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.32, ease: EASE }}>
        <InsightDetail insight={i} game={game} />
      </motion.div>}
    </AnimatePresence>
  </li>;
});

type Tab = 'summary' | 'evidence' | 'how';
function InsightDetail({ insight: i, game, hideSummary }: { insight: RbxInsight; game: RbxGame; hideSummary?: boolean }) {
  const hasHow = !!(i.chain?.length || i.control || i.explainedBy?.length || i.coMoving?.length || i.whatIf || i.caveats.length);
  const [tab, setTab] = useState<Tab>('summary');
  const tabs: { id: Tab; label: string; show: boolean }[] = [
    { id: 'summary', label: 'Summary', show: true },
    { id: 'evidence', label: `Evidence${i.evidence.length ? ' · ' + i.evidence.length : ''}`, show: i.evidence.length > 0 || i.segments.length > 0 },
    { id: 'how', label: 'How we know', show: hasHow },
  ];
  return <div className="rx-detail">
    <div className="rx-tabs" role="tablist">{tabs.filter((t) => t.show).map((t) => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
      {tab === t.id && <motion.span layoutId={'rx-tab-' + i.id} className="rx-tab-bg" transition={{ duration: 0.24, ease: EASE }} />}<span>{t.label}</span>
    </button>)}</div>
    <AnimatePresence mode="wait" initial={false}>
      <motion.div key={tab} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2, ease: EASE }}>
        {tab === 'summary' && <SummaryTab insight={i} hideSummary={hideSummary} />}
        {tab === 'evidence' && <EvidenceTab insight={i} />}
        {tab === 'how' && <div className="rx-how"><HowWeKnow insight={i} />
          {i.caveats.length > 0 && <div className="rx-caveats"><span className="rx-mini-h">Limits of this finding</span>{i.caveats.map((c, n) => <p key={n}>{c}</p>)}</div>}
          {i.related.length > 0 && <div className="rx-related"><span className="rx-mini-h">Folded into this one</span>{i.related.map((r) => <span key={r.id}>{r.title}</span>)}</div>}
        </div>}
      </motion.div>
    </AnimatePresence>
    <InsightActions insight={i} game={game} />
  </div>;
}

function SummaryTab({ insight: i, hideSummary }: { insight: RbxInsight; hideSummary?: boolean }) {
  const r = i.impactRange;
  const top = i.explainedBy?.[0] ?? i.segments[0];
  const facts = [
    r?.robuxPerWeek ? { k: i.tone === 'win' ? 'Gained' : 'At stake', v: `${fmt(Math.min(...r.robuxPerWeek), 'robux')}–${fmt(Math.max(...r.robuxPerWeek), 'robux').replace('R$ ', '')}`, s: 'per week' } : i.robuxImpact != null ? { k: i.tone === 'win' ? 'Gained' : 'At stake', v: fmt(i.robuxImpact, 'robux'), s: 'per week' } : null,
    r?.playersPerDay ? { k: 'Players', v: `${fmt(Math.min(...r.playersPerDay), 'users')}–${fmt(Math.max(...r.playersPerDay), 'users')}`, s: 'affected per day' } : i.affectedPlayers != null ? { k: 'Players', v: '~' + fmt(i.affectedPlayers, 'users'), s: 'affected per day' } : null,
    top ? { k: 'Mostly', v: top.value, s: `${Math.round(top.share * 100)}% of it` } : null,
    { k: 'Confidence', v: Math.round(i.confidence * 100) + '%', s: i.control ? VERDICT[i.control.verdict].label.toLowerCase() : 'based on the evidence' },
  ].filter(Boolean) as { k: string; v: string; s: string }[];
  return <div className="rx-sum">
    {!hideSummary && <p className="rx-summary">{i.summary}</p>}
    <div className="rx-facts">{facts.slice(0, 4).map((f) => <div key={f.k}><small>{f.k}</small><b>{f.v}</b><span>{f.s}</span></div>)}</div>
    {i.actions.length > 0 && <div className="rx-actions"><span className="rx-mini-h">What to do</span><ol>{i.actions.map((a, n) => <li key={n}><span>{n + 1}</span>{a}</li>)}</ol></div>}
    {i.whatIf && <p className="rx-whatif-line"><Sparkles size={12} /> {i.whatIf.label}: <b>{i.whatIf.robuxPerWeek ? `+${fmt(Math.min(...i.whatIf.robuxPerWeek.map(Math.abs)), 'robux')}–${fmt(Math.max(...i.whatIf.robuxPerWeek.map(Math.abs)), 'robux').replace('R$ ', '')}/week` : i.whatIf.playersPerDay ? `${fmt(Math.max(...i.whatIf.playersPerDay.map(Math.abs)), 'users')} players/day` : ''}</b></p>}
  </div>;
}

function EvidenceTab({ insight: i }: { insight: RbxInsight }) {
  return <div className="rx-evtab">
    {i.evidence.length > 0 && <div className="rx-evidence">
      {i.evidence.map((e, n) => {
        const bad = e.change != null && (e.metric.includes('Crash') || e.metric.includes('DataStore') ? e.change > 0 : e.change < 0) && i.tone !== 'win';
        return <figure key={e.metric + n} className="rx-ev">
          <figcaption><span>{e.label}</span><b>{fmt(e.observed, e.unit)}</b>
            <small>normally {fmt(e.baseline, e.unit)} · <em data-bad={bad || undefined}>{e.unit === 'ratio' ? pts(e.observed, e.baseline, e.unit) : pct(e.change)}</em></small></figcaption>
          <TimeChart compact height={74} granularity={e.granularity} band={e.band} window={e.window}
            series={[{ id: e.metric, label: e.label, points: e.points, unit: e.unit, tone: bad ? 'bad' : i.tone === 'win' ? 'good' : 'primary', area: true }]} />
        </figure>;
      })}
    </div>}
    {i.segments.length > 0 && <div className="rx-segments"><span className="rx-mini-h">Where it’s concentrated</span>
      {i.segments.map((s) => <div key={s.dim + s.value} className="rx-seg"><span>{s.value}</span><i><b style={{ width: Math.round(s.share * 100) + '%' }} /></i><em>{Math.round(s.share * 100)}%</em></div>)}</div>}
  </div>;
}

function InsightActions({ insight: i, game }: { insight: RbxInsight; game: RbxGame }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const snoozeRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<'task' | 'snooze' | null>(null);
  useStore((s) => (i.taskId ? s.records.get(i.taskId)?.updatedAt : 0));
  const task = taskStatus(i.taskId);
  const make = async (dbId: string) => {
    const db = taskDatabases().find((d) => d.id === dbId);
    if (!db) return;
    try {
      const id = await createInsightTask(i, game, db);
      await patchInsight(i, { taskId: id });
      if (!game.taskDatabaseId) void rbx.updateGame(game.id, { taskDatabaseId: db.id }).catch(() => {});
      toast.success('Task created', { action: { label: 'Open', onClick: () => navigate({ name: 'page', id }) } });
    } catch { toast.error('Couldn’t create the task'); }
  };
  const act = async (patch: Parameters<typeof patchInsight>[1], msg: string) => {
    try { await patchInsight(i, patch); toast(msg); } catch { toast.error('Couldn’t update this insight'); }
  };
  const dbs = menu === 'task' ? taskDatabases() : [];
  return <footer className="rx-detail-foot">
    {task ? <button type="button" className="rx-chip-btn" data-on onClick={() => navigate({ name: 'page', id: i.taskId! })}>
      <Check size={13} /> {task.title.slice(0, 40)}{task.status ? <small>{task.status}</small> : null}
    </button> : <button ref={anchor} type="button" className="rx-btn" data-tour="rx-create-task" onClick={() => {
      const d = taskDatabases();
      const preferred = d.find((x) => x.id === game.taskDatabaseId);
      if (preferred) void make(preferred.id);
      else if (d.length === 1) void make(d[0]!.id);
      else if (!d.length) toast('Create a task database first (New → Database → Tasks)');
      else setMenu('task');
    }}><ListPlus size={14} /> Create task</button>}
    {i.tone !== 'win' && <button ref={snoozeRef} type="button" className="rx-ghost" onClick={() => setMenu('snooze')}><AlarmClockOff size={14} /> Snooze</button>}
    {i.tone !== 'win' && <button type="button" className="rx-ghost" onClick={() => void act({ status: 'resolved' }, 'Marked as resolved. Monolith will reopen it if the problem comes back.')}><CheckCircle2 size={14} /> Resolved</button>}
    <button type="button" className="rx-ghost" onClick={() => void act({ status: 'dismissed' }, 'Dismissed. Monolith won’t raise this again unless it gets worse.')}><BellOff size={14} /> Dismiss</button>
    <Popover open={menu === 'task'} onClose={() => setMenu(null)} anchor={anchor.current} placement="top-start">
      <Menu onClose={() => setMenu(null)} items={dbs.slice(0, 12).map((d) => ({ id: d.id, label: d.title || 'Untitled database', section: d === dbs[0] ? 'Add the task to' : undefined, onSelect: () => void make(d.id) }))} />
    </Popover>
    <Popover open={menu === 'snooze'} onClose={() => setMenu(null)} anchor={snoozeRef.current} placement="top-start">
      <Menu onClose={() => setMenu(null)} items={[
        { id: '1d', label: 'Until tomorrow', onSelect: () => void act({ status: 'snoozed', snoozedUntil: Date.now() + 86_400_000 }, 'Snoozed until tomorrow') },
        { id: '7d', label: 'For a week', onSelect: () => void act({ status: 'snoozed', snoozedUntil: Date.now() + 7 * 86_400_000 }, 'Snoozed for a week') },
        { id: 'rel', label: 'For a month', onSelect: () => void act({ status: 'snoozed', snoozedUntil: Date.now() + 30 * 86_400_000 }, 'Snoozed for a month') },
      ]} />
    </Popover>
  </footer>;
}
