// Inbox: the notification center (AI, mentions, requests, tasks) plus due tasks and join requests.
import { memo, useMemo, useState } from 'react';
import { AnimatePresence, motion, type PanInfo } from 'motion/react';
import { Inbox as InboxIcon, Check, CheckCheck, X, Bell, AtSign, UserPlus, ListTodo, CircleDot, Gamepad2 } from 'lucide-react';
import type { AppNotification, SpaceRecord } from '@monolith/shared';
import { navigate, useSpaces, useStore } from '@/store';
import { apiJson } from '@/lib/api';
import { useSyncStore } from '@/lib/sync';
import { KIND_GROUP, markRead, openNotificationTarget, removeNotification, useNotifications, agentLabelOf } from '@/store/notifications';
import { Avatar } from '@/ui/Avatar';
import { Button } from '@/ui/Button';
import { IconView } from '@/ui/IconView';
import { Spark } from '@/ui/Spark';
import { Tooltip } from '@/ui/Tooltip';
import { toast } from '@/ui/Toast';
import { collect, endOfToday, type Task } from './tasks';
import { TaskRow, capture } from './HomeWidgets';
import { dropRequest, fetchMembers, useRequests } from './members';
import { relTime } from './format';

type Filter = 'all' | 'ai' | 'mentions' | 'requests' | 'tasks' | 'games';
const FILTERS: { id: Filter; label: string; icon: React.ComponentType<{ size?: number }> }[] = [
  { id: 'all', label: 'All', icon: Bell },
  { id: 'ai', label: 'AI', icon: ({ size }) => <Spark size={(size ?? 14) - 2} /> },
  { id: 'mentions', label: 'Mentions', icon: AtSign },
  { id: 'requests', label: 'Requests', icon: UserPlus },
  { id: 'tasks', label: 'Tasks', icon: ListTodo },
  { id: 'games', label: 'Games', icon: Gamepad2 },
];
const EASE = [0.22, 1, 0.36, 1] as const;

export function Inbox() {
  const [filter, setFilter] = useState<Filter>('all');
  const items = useNotifications((s) => s.items);
  const unread = useNotifications((s) => s.unread);
  const records = useStore((s) => s.records);
  const due = useMemo(() => collect(records).filter((t) => !t.done && t.due !== null && t.due <= endOfToday()).sort((a, b) => a.due! - b.due!), [records]);
  const spaces = useSpaces();
  const roles = useSyncStore((s) => s.roles);
  const adminCloud = spaces.filter((s) => s.storage === 'cloud' && (roles[s.id] === 'owner' || roles[s.id] === 'admin'));

  const shown = items.filter((n) => filter === 'all' || (filter === 'tasks' ? KIND_GROUP[n.kind] === 'tasks' : KIND_GROUP[n.kind] === filter));
  const start = new Date().setHours(0, 0, 0, 0);
  const today = shown.filter((n) => n.createdAt >= start);
  const earlier = shown.filter((n) => n.createdAt < start);
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: 0, ai: 0, mentions: 0, requests: 0, tasks: 0, games: 0 };
    for (const n of items) if (!n.readAt) { c.all++; c[KIND_GROUP[n.kind] as Filter]++; }
    return c;
  }, [items]);

  return (
    <div className="page scroll">
      <div className="page-inner inbox">
        <header className="inbox-head">
          <div className="inbox-title-row">
            <h1>Inbox</h1>
            {unread > 0 && <Button size="sm" variant="ghost" icon={CheckCheck} onClick={() => void markRead('all')}>Mark all read</Button>}
          </div>
          <p>What needs you: agents finishing work, mentions, requests and tasks that are due.</p>
        </header>
        <nav className="inbox-filters">
          {FILTERS.map((f) => (
            <button key={f.id} className={`inbox-filter ${filter === f.id ? 'active' : ''}`} onClick={() => setFilter(f.id)}>
              {filter === f.id && <motion.span layoutId="inbox-filter" className="inbox-filter-bg" transition={{ duration: 0.24, ease: EASE }} />}
              <span className="inbox-filter-in"><f.icon size={14} />{f.label}{counts[f.id] > 0 && <span className="inbox-filter-n">{counts[f.id]}</span>}</span>
            </button>
          ))}
        </nav>

        {(filter === 'all' || filter === 'requests') && adminCloud.map((s) => <SpaceRequests key={s.id} space={s} />)}
        {(filter === 'all' || filter === 'tasks') && due.length > 0 && <DueTasks tasks={due} />}

        {today.length > 0 && <NoticeGroup title="Today" items={today} />}
        {earlier.length > 0 && <NoticeGroup title="Earlier" items={earlier} />}
        {!shown.length && !(filter === 'tasks' && due.length) && (
          <motion.div className="empty-state" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE }}>
            <InboxIcon size={26} strokeWidth={1.3} />
            <div className="empty-title">{filter === 'all' ? 'You’re all caught up' : `No ${FILTERS.find((f) => f.id === filter)!.label.toLowerCase()} notifications`}</div>
            <div className="empty-body">When an agent finishes, someone mentions you, or a task lands on your plate, it shows up here.</div>
          </motion.div>
        )}
        {filter === 'tasks' && <InboxCapture />}
      </div>
    </div>
  );
}

function NoticeGroup({ title, items }: { title: string; items: AppNotification[] }) {
  return (
    <section className="inbox-group">
      <h2>{title}<span className="inbox-count">{items.length}</span></h2>
      <div className="notice-list">
        <AnimatePresence initial={false}>
          {items.map((n) => <NoticeRow key={n.id} n={n} />)}
        </AnimatePresence>
      </div>
    </section>
  );
}

const NoticeRow = memo(function NoticeRow({ n }: { n: AppNotification }) {
  const ai = n.kind.startsWith('ai.');
  const onDragEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.x < -120 || info.velocity.x < -600) removeNotification(n.id);
    else if (info.offset.x > 120 || info.velocity.x > 600) void markRead([n.id]);
  };
  return (
    <motion.div
      layout className={`notice-row ${n.readAt ? 'read' : 'unread'}`}
      initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0, x: 0 }} exit={{ opacity: 0, x: -60, height: 0, marginTop: 0, transition: { duration: 0.22 } }}
      transition={{ duration: 0.3, ease: EASE }}
      drag="x" dragConstraints={{ left: 0, right: 0 }} dragElastic={0.35} onDragEnd={onDragEnd}
      onClick={() => void openNotificationTarget(n)} role="button" tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter') void openNotificationTarget(n); }}
    >
      <span className="notice-unread" />
      <span className="notice-media">
        {n.actor ? <Avatar userId={n.actor.userId} name={n.actor.name} assetId={n.actor.avatarAssetId} size={34} /> : <span className="notice-icon"><IconView icon={n.icon} size={16} fallback={CircleDot} /></span>}
        {ai && <span className="mono-notice-badge"><Spark size={9} /></span>}
      </span>
      <span className="notice-text">
        <span className="notice-top">
          <span className="notice-title">{n.title}</span>
          {n.actor?.agent && <span className="mono-notice-agent">{agentLabelOf(n.actor.agent)}</span>}
        </span>
        <span className="notice-body">{n.body}</span>
      </span>
      <span className="notice-time">{relTime(n.createdAt)}</span>
      <span className="notice-actions" onClick={(e) => e.stopPropagation()}>
        {!n.readAt && <Tooltip content="Mark as read"><button className="mono-iconbtn" onClick={() => void markRead([n.id])}><Check size={14} /></button></Tooltip>}
        <Tooltip content="Dismiss"><button className="mono-iconbtn" onClick={() => removeNotification(n.id)}><X size={14} /></button></Tooltip>
      </span>
    </motion.div>
  );
});

function DueTasks({ tasks }: { tasks: Task[] }) {
  return (
    <section className="inbox-group">
      <h2>Due<span className="inbox-count">{tasks.length}</span></h2>
      <ul className="tasks">{tasks.slice(0, 12).map((t) => <TaskRow key={t.row.id} task={t} showDb />)}</ul>
    </section>
  );
}

function InboxCapture() {
  const [v, setV] = useState('');
  return (
    <div className="capture inbox-capture" style={{ marginTop: 12 }}>
      <input className="capture-input" placeholder="Add a task to your Inbox…" value={v} onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) { void capture(v.trim()); setV(''); } }} />
    </div>
  );
}

function SpaceRequests({ space }: { space: SpaceRecord }) {
  const reqs = useRequests(space.id);
  if (!reqs.length) return null;
  const act = async (userId: string, approve: boolean) => {
    dropRequest(space.id, userId);
    try {
      await apiJson(`/spaces/${space.id}/requests/${userId}/${approve ? 'approve' : 'deny'}`, { method: 'POST', body: JSON.stringify(approve ? { role: 'editor' } : {}) });
      if (approve) { void fetchMembers(space.id); toast.success('Request approved'); }
    } catch { toast.error('Couldn’t update the request'); }
  };
  return (
    <section className="inbox-group">
      <h2><IconView icon={space.icon} size={14} /> Requests to join {space.name}</h2>
      <AnimatePresence initial={false}>
        {reqs.map((r) => (
          <motion.div key={r.userId} className="member" layout exit={{ opacity: 0, height: 0 }}>
            <Avatar userId={r.userId} name={r.user?.name ?? '?'} assetId={r.user?.avatarAssetId} size={30} />
            <div className="member-text"><div className="member-name">{r.user?.name}</div><div className="member-sub">{r.message || `@${r.user?.username ?? ''}`}</div></div>
            <Button size="sm" variant="ghost" icon={X} onClick={() => void act(r.userId, false)}>Deny</Button>
            <Button size="sm" variant="primary" icon={Check} onClick={() => void act(r.userId, true)}>Approve</Button>
          </motion.div>
        ))}
      </AnimatePresence>
      <button className="link-btn" onClick={() => navigate({ name: 'space', id: space.id, tab: 'requests' })}>Open space requests</button>
    </section>
  );
}
