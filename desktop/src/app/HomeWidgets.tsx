// Home widgets. Each widget subscribes narrowly; heavy derivations are memoized on the records Map.
import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Pin, PinOff, ArrowUpRight, Clock3, CalendarCheck2, Zap, CalendarRange, LayoutGrid, Clock as ClockIcon, BarChart3, CornerDownLeft, Table2, Plus } from 'lucide-react';
import type { AnyRecord, ID, PageRecord, WidgetType } from '@monolith/shared';
import { getState, mutateMany, navigate, selectRows, setUi, updatePage, updateSettings, useSettings, useSpaces, useStore, usePage, selectSettings } from '@/store';
import { newPage as newPageRecord } from '@monolith/shared';
import { IconView } from '@/ui/IconView';
import { toast } from '@/ui/Toast';
import { createDatabase, togglePin } from './actions';
import { Tooltip } from '@/ui/Tooltip';
import { useContextMenu } from '@/ui/ContextMenu';
import { relTime } from './format';
import { collect, dueLabel, setDone, todayTasks, upcomingTasks, type Task } from './tasks';
import { loadDatabase, type DatabaseModule } from './external';
import { AiActivityWidget } from './ai/AiActivity';
import { Spark } from '@/ui/Spark';
import { Gamepad2 } from 'lucide-react';

const RobloxWidgetLazy = lazy(() => import('@/integrations/roblox/Widget').then((m) => ({ default: m.RobloxWidget })));
function RobloxWidgetBody() { return <Suspense fallback={null}><RobloxWidgetLazy /></Suspense>; }

function SparkIcon({ size = 18 }: { size?: number }) { return <Spark size={size - 2} />; }

const EASE = [0.22, 1, 0.36, 1] as const;
type Body = React.ComponentType<{ column: 'main' | 'side' }>;

export const WIDGETS: Record<WidgetType, { icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; Body: Body; Action?: React.ComponentType; defaultColumn: 'main' | 'side' }> = {
  pinned: { icon: Pin, Body: PinnedBody, defaultColumn: 'main' },
  recent: { icon: Clock3, Body: RecentBody, defaultColumn: 'main' },
  today: { icon: CalendarCheck2, Body: TodayBody, defaultColumn: 'side' },
  quickCapture: { icon: Zap, Body: CaptureBody, defaultColumn: 'side' },
  upcoming: { icon: CalendarRange, Body: UpcomingBody, defaultColumn: 'side' },
  spaces: { icon: LayoutGrid, Body: SpacesBody, defaultColumn: 'main' },
  clock: { icon: ClockIcon, Body: ClockBody, defaultColumn: 'side' },
  stats: { icon: BarChart3, Body: StatsBody, defaultColumn: 'side' },
  aiActivity: { icon: SparkIcon, Body: AiActivityWidget, defaultColumn: 'side' },
  roblox: { icon: Gamepad2, Body: RobloxWidgetBody, defaultColumn: 'side' },
};

function useNow(ms = 60_000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

// ── Page lists ──────────────────────────────────────────────────────────────
const PageRow = memo(function PageRow({ id, at, now, pinned }: { id: ID; at?: number; now: number; pinned?: boolean }) {
  const page = usePage(id);
  const cm = useContextMenu();
  if (!page || page.deleted) return null;
  const row = (
    <button className="list-row" onClick={() => navigate({ name: 'page', id })} onContextMenu={pinned ? cm.onContextMenu : undefined}>
      <span className="list-row-icon"><IconView icon={page.icon} size={17} fallback={page.kind === 'database' ? Table2 : undefined} /></span>
      <span className="list-row-title">{page.title || 'Untitled'}</span>
      <span className="list-row-meta">{relTime(at ?? page.updatedAt, now)}</span>
    </button>
  );
  if (!pinned) return row;
  // Pinned rows: every pin (starter pins included) can be unpinned right here, on hover or from the context menu.
  return (
    <div className="list-row-wrap">
      {row}
      <Tooltip content="Unpin">
        <button className="mono-iconbtn xs list-row-action" aria-label={`Unpin ${page.title || 'Untitled'}`} onClick={() => togglePin(id)}><PinOff size={14} /></button>
      </Tooltip>
      {cm.isOpen && cm.render([
        { id: 'open', label: 'Open', icon: ArrowUpRight, onSelect: () => navigate({ name: 'page', id }) },
        { id: 'unpin', label: 'Unpin', icon: PinOff, onSelect: () => togglePin(id) },
      ])}
    </div>
  );
});

function PinnedBody() {
  const pinned = useSettings()?.pinned ?? [];
  const alive = useStore((s) => pinned.filter((id) => { const r = s.records.get(id); return r && !r.deleted && !(r.type === 'page' && r.isTemplate); }).join(','));
  const now = useNow();
  const ids = alive ? alive.split(',') : [];
  if (!ids.length) return <Empty title="Nothing pinned yet" body="Pin pages you come back to from the page menu." />;
  return <div className="list">{ids.slice(0, 8).map((id) => <PageRow key={id} id={id} now={now} pinned />)}</div>;
}

function RecentBody() {
  const recent = useSettings()?.recent ?? [];
  const now = useNow();
  const alive = useStore((s) => recent.filter((r) => { const x = s.records.get(r.id); return x && !x.deleted && !(x.type === 'page' && x.isTemplate); }).slice(0, 6).map((r) => `${r.id}:${r.at}`).join(','));
  const items = alive ? alive.split(',').map((x) => { const [id, at] = x.split(':'); return { id: id!, at: Number(at) }; }) : [];
  if (!items.length) return <Empty title="No recent pages" body="Pages you open show up here." />;
  return <div className="list">{items.map((r) => <PageRow key={r.id} id={r.id} at={r.at} now={now} />)}</div>;
}

// ── Tasks ───────────────────────────────────────────────────────────────────
function useDbModule() {
  const [m, setM] = useState<DatabaseModule | null>(null);
  useEffect(() => { void loadDatabase().then(setM); }, []);
  return m;
}

function idOf(x: unknown): ID | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as { row?: { id?: string }; id?: string };
  return o.row?.id ?? o.id ?? null;
}

function TodayBody() {
  const records = useStore((s) => s.records);
  const mod = useDbModule();
  const kept = useRef(new Set<ID>()); // checked during this view: keep visible for the strike-through
  const tasks = useMemo(() => {
    let list: Task[];
    if (mod?.getTodayTasks) {
      try {
        const ids = mod.getTodayTasks(records).map(idOf).filter(Boolean) as ID[];
        const byId = new Map(collect(records).map((t) => [t.row.id, t]));
        list = ids.map((id) => byId.get(id)).filter((t): t is Task => !!t);
        for (const id of kept.current) if (!ids.includes(id) && byId.get(id)) list.push(byId.get(id)!);
      } catch { list = todayTasks(records); }
    } else list = todayTasks(records);
    return list.slice(0, 8);
  }, [records, mod]);

  if (!tasks.length) {
    return <Empty title="Nothing due today" body="Tasks with a due date of today show up here." action={{ label: 'Open Inbox', onClick: () => navigate({ name: 'inbox' }) }} />;
  }
  return (
    <ul className="tasks">
      <AnimatePresence initial={false}>
        {tasks.map((t) => <TaskRow key={t.row.id} task={t} onToggle={() => kept.current.add(t.row.id)} />)}
      </AnimatePresence>
    </ul>
  );
}

export const TaskRow = memo(function TaskRow({ task, onToggle, showDb }: { task: Task; onToggle?: () => void; showDb?: boolean }) {
  const label = dueLabel(task);
  const overdue = !task.done && task.due !== null && task.due < new Date().setHours(0, 0, 0, 0);
  return (
    <motion.li
      layout="position" className={`task ${task.done ? 'done' : ''}`}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.15 } }}
      transition={{ duration: 0.24, ease: EASE }}
    >
      <button
        className="checkbox" role="checkbox" aria-checked={task.done} aria-label={task.done ? 'Mark as not done' : 'Mark as done'}
        onClick={() => { onToggle?.(); void setDone(task.row, task.db, !task.done); }}
      >
        <svg viewBox="0 0 16 16" width="16" height="16">
          <motion.path
            d="M3.5 8.4 6.6 11.3 12.5 4.9" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"
            initial={false} animate={{ pathLength: task.done ? 1 : 0, opacity: task.done ? 1 : 0 }} transition={{ duration: 0.22, ease: EASE }}
          />
        </svg>
      </button>
      <button className="task-title" onClick={() => navigate({ name: 'page', id: task.row.id })}>
        <span className="strike-wrap">
          {task.row.title || 'Untitled'}
          <motion.span className="strike" initial={false} animate={{ scaleX: task.done ? 1 : 0 }} transition={{ duration: 0.28, ease: EASE }} />
        </span>
        {showDb && <span className="task-db">{task.db.title}</span>}
      </button>
      {label && <span className={`task-due ${overdue ? 'overdue' : ''}`}>{label}</span>}
    </motion.li>
  );
});

function UpcomingBody() {
  const records = useStore((s) => s.records);
  const tasks = useMemo(() => upcomingTasks(records, 7).slice(0, 6), [records]);
  if (!tasks.length) return <Empty title="A clear week" body="Nothing scheduled for the next 7 days." />;
  return <ul className="tasks">{tasks.map((t) => <TaskRow key={t.row.id} task={t} />)}</ul>;
}

// ── Quick capture ───────────────────────────────────────────────────────────
async function ensureInbox(): Promise<PageRecord | null> {
  const s = getState();
  const settings = selectSettings(s);
  const existing = settings?.inboxDatabaseId ? s.records.get(settings.inboxDatabaseId) : undefined;
  if (existing && !existing.deleted && existing.type === 'page') return existing;
  const db = await createDatabase('todo', { open: false });
  if (!db) return null;
  // the inbox starts empty: drop template sample rows
  const samples = selectRows(getState(), db.id);
  if (samples.length) await mutateMany(samples.map((r) => ({ type: 'page', id: r.id, spaceId: r.spaceId, patch: { deleted: true } })));
  await updatePage(db, { title: 'Inbox', icon: { type: 'lucide', name: 'Inbox' } });
  await updateSettings({ inboxDatabaseId: db.id });
  return getState().records.get(db.id) as PageRecord;
}

export async function capture(text: string) {
  const db = await ensureInbox();
  if (!db) { toast.error('Couldn’t create an Inbox database'); return; }
  const uid = getState().session?.user.id ?? 'local';
  const rows = selectRows(getState(), db.id);
  const { keyBetween } = await import('@monolith/shared');
  const row = newPageRecord({ spaceId: db.spaceId, userId: uid, parentId: db.id, title: text, sortKey: keyBetween(null, rows.reduce<string | null>((m, r) => (m === null || r.sortKey < m ? r.sortKey : m), null)) });
  await mutateMany([{ type: 'page', id: row.id, spaceId: row.spaceId, patch: row }]);
  toast.success('Captured to Inbox', { action: { label: 'Open', onClick: () => navigate({ name: 'page', id: db.id }) } });
}

function CaptureBody() {
  const [v, setV] = useState('');
  const [flash, setFlash] = useState(0);
  const submit = async () => {
    const text = v.trim();
    if (!text) return;
    setV('');
    setFlash((n) => n + 1);
    await capture(text);
  };
  return (
    <div className="capture">
      <input
        className="capture-input" placeholder="Type a note, task, or idea…" value={v}
        onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
      />
      <motion.button key={flash} className="capture-enter" aria-label="Capture" onClick={() => void submit()} initial={flash ? { scale: 0.85 } : false} animate={{ scale: 1 }} transition={{ duration: 0.3, ease: EASE }}>
        <CornerDownLeft size={15} strokeWidth={1.7} />
      </motion.button>
    </div>
  );
}

// ── Spaces / clock / stats ─────────────────────────────────────────────────
function SpacesBody() {
  const spaces = useSpaces();
  const counts = useStore((s) => {
    const c: Record<string, number> = {};
    for (const r of s.records.values()) if (r.type === 'page' && !r.deleted) c[r.spaceId] = (c[r.spaceId] ?? 0) + 1;
    return JSON.stringify(c);
  });
  const c = JSON.parse(counts) as Record<string, number>;
  if (!spaces.length) return <Empty title="No spaces" body="Spaces hold your pages." action={{ label: 'Create a space', onClick: () => setUi({ createSpaceOpen: true }) }} />;
  return (
    <div className="space-tiles">
      {spaces.map((sp) => (
        <button key={sp.id} className="space-tile" onClick={() => navigate({ name: 'space', id: sp.id })}>
          <IconView icon={sp.icon} size={20} fallback={LayoutGrid} />
          <span className="space-tile-name">{sp.name}</span>
          <span className="space-tile-meta">{c[sp.id] ?? 0} pages · {sp.storage === 'cloud' ? 'Cloud' : 'Local'}</span>
        </button>
      ))}
    </div>
  );
}

function ClockBody() {
  const now = useNow(1000);
  const d = new Date(now);
  return (
    <div className="clock">
      <div className="clock-time">{d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</div>
      <div className="clock-date">{d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</div>
    </div>
  );
}

function StatsBody() {
  const records = useStore((s) => s.records);
  const stats = useMemo(() => computeStats(records), [records]);
  return (
    <div className="stats">
      <Stat n={stats.pages} label="Pages" />
      <Stat n={stats.databases} label="Databases" />
      <Stat n={stats.doneWeek} label="Done this week" />
      <Stat n={stats.editedToday} label="Edited today" />
    </div>
  );
}
function computeStats(records: Map<ID, AnyRecord>) {
  let pages = 0, databases = 0, editedToday = 0;
  const today = new Date().setHours(0, 0, 0, 0);
  const weekAgo = Date.now() - 7 * 86_400_000;
  for (const r of records.values()) {
    if (r.type !== 'page' || r.deleted) continue;
    if (r.kind === 'database') databases++;
    else if (!r.parentId || records.get(r.parentId)?.type === 'page' && (records.get(r.parentId) as PageRecord).kind !== 'database') pages++;
    if (r.updatedAt >= today) editedToday++;
  }
  const doneWeek = collect(records).filter((t) => t.done && t.row.updatedAt >= weekAgo).length;
  return { pages, databases, doneWeek, editedToday };
}
function Stat({ n, label }: { n: number; label: string }) {
  return <div className="stat"><div className="stat-n">{n.toLocaleString()}</div><div className="stat-l">{label}</div></div>;
}

function Empty({ title, body, action }: { title: string; body: string; action?: { label: string; onClick: () => void } }) {
  return (
    <div className="widget-empty">
      <div className="widget-empty-title">{title}</div>
      <div className="widget-empty-body">{body}</div>
      {action && <button className="widget-empty-action" onClick={action.onClick}><Plus size={13} /> {action.label}</button>}
    </div>
  );
}

