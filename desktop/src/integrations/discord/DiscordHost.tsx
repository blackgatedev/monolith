// App-level Discord host (mounted by the shell once the panel exists): the "Create Monolith task" dialog
// for a message picked in Discord. The modal is a Monolith overlay, so the native panel hides under it.
import { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowUpRight, Check, CircleCheckBig } from 'lucide-react';
import type { PageRecord } from '@monolith/shared';
import { isTaskDatabase } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { createPage, getState, navigate, selectSettings, useStore } from '@/store';
import { Modal } from '@/ui/Modal';
import { Button } from '@/ui/Button';
import { DiscordIcon } from './icon';
import { useDiscord, type DiscordTask } from './state';
import './discord.css';

export default function DiscordHost() {
  const task = useDiscord((s) => s.task);
  return <TaskModal task={task} onClose={() => useDiscord.setState({ task: null })} />;
}

function defaultTitle(t: DiscordTask): string {
  const first = t.text.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  if (first) return first.length > 120 ? `${first.slice(0, 117)}…` : first;
  return t.author ? `Follow up on ${t.author}’s message` : 'Follow up on Discord message';
}

/** TipTap JSON body: the quoted message, then who/where with a link back to it. */
function bodyFor(t: DiscordTask) {
  const lines = t.text.split('\n').map((l) => l.trimEnd());
  const quote = lines.some(Boolean)
    ? [{ type: 'blockquote', content: lines.map((l) => (l ? { type: 'paragraph', content: [{ type: 'text', text: l }] } : { type: 'paragraph' })) }]
    : [];
  return {
    type: 'doc',
    content: [
      ...quote,
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: t.author ? `From ${t.author} on Discord · ` : 'From Discord · ' },
          { type: 'text', text: 'Open message', marks: [{ type: 'link', attrs: { href: t.url, target: '_blank' } }] },
        ],
      },
    ],
  };
}

function TaskModal({ task, onClose }: { task: DiscordTask | null; onClose: () => void }) {
  const version = useStore((s) => s.version);
  const dbs = useMemo(() => {
    const s = getState();
    return [...s.records.values()].filter((r): r is PageRecord => r.type === 'page' && !r.deleted && !r.isTemplate && r.kind === 'database' && isTaskDatabase(r.database));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, !!task]);
  const inbox = selectSettings(getState())?.inboxDatabaseId ?? null;
  const [title, setTitle] = useState('');
  const [dbId, setDbId] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<PageRecord | null>(null);

  useEffect(() => {
    if (!task) return;
    setTitle(defaultTitle(task));
    setDone(null);
    setBusy(false);
    setDbId((dbs.find((d) => d.id === inbox) ?? dbs[0])?.id ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task]);

  useEffect(() => {
    if (!done) return;
    const t = setTimeout(onClose, 1400);
    return () => clearTimeout(t);
  }, [done, onClose]);

  const create = async () => {
    const db = dbs.find((d) => d.id === dbId);
    if (!task || !db || busy) return;
    setBusy(true);
    try {
      const row = await createPage({ spaceId: db.spaceId, parentId: db.id, title: title.trim() || defaultTitle(task), content: bodyFor(task) });
      setDone(row);
    } finally { setBusy(false); }
  };

  return (
    <Modal open={!!task} onClose={onClose} width={480} title={<span className="dtk-title"><CircleCheckBig size={16} strokeWidth={1.7} />Create Monolith task</span>}>
      {task && (done ? (
        <motion.div className="dtk-done" initial={{ opacity: 0, transform: 'translateY(4px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}>
          <span className="dtk-check"><Check size={16} strokeWidth={2} /></span>
          <div><b>Task created</b><span>{done.title}</span></div>
          <Button size="sm" variant="ghost" onClick={() => { onClose(); navigate({ name: 'page', id: done.id }); }}>Open</Button>
        </motion.div>
      ) : (
        <form className="dtk" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <label className="dtk-field">
            <span>Title</span>
            <input className="mono-input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus maxLength={300} />
          </label>
          {dbs.length > 1 && (
            <label className="dtk-field">
              <span>Add to</span>
              <select className="mono-input" value={dbId} onChange={(e) => setDbId(e.target.value)}>
                {dbs.map((d) => <option key={d.id} value={d.id}>{d.title || 'Untitled'}</option>)}
              </select>
            </label>
          )}
          <div className="dtk-quote">
            <div className="dtk-quote-head"><DiscordIcon size={13} /><span>{task.author || 'Message'}</span>
              <button type="button" className="dtk-link" onClick={() => void bridge.win.openExternal(task.url)} title="Open in Discord on the web"><ArrowUpRight size={12} /></button>
            </div>
            <p>{task.text || <i>No text (attachment or embed)</i>}</p>
          </div>
          {dbs.length === 0 ? (
            <div className="dtk-actions">
              <span className="form-note">You don’t have a task database yet.</span>
              <Button size="sm" variant="primary" type="button" onClick={() => { onClose(); void import('@/app/actions').then((a) => a.createDatabase('todo')); }}>Create a todo list</Button>
            </div>
          ) : (
            <div className="dtk-actions">
              <Button size="sm" variant="ghost" type="button" onClick={onClose}>Cancel</Button>
              <Button size="sm" variant="primary" type="submit" loading={busy} disabled={!dbId}>Create task</Button>
            </div>
          )}
        </form>
      ))}
    </Modal>
  );
}
