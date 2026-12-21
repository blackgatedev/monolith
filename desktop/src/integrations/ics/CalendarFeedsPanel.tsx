// Settings → Integrations → Calendar subscriptions.
import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { formatDistanceToNowStrict } from 'date-fns';
import type { CalendarFeed, PageRecord } from '@monolith/shared';
import { redactFeedUrl } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { navigate, setUi, useActiveWorkspaceId, useSettings, useStore } from '@/store';
import { workspaceOfScope } from '@/lib/features';
import { Modal } from '@/ui/Modal';
import { toast } from '@/ui/Toast';
import { AddFeed, ColorPicker, EASE, I, REFRESH_CHOICES, Seg } from './AddFeed';
import { rowsOfFeed } from './engine';
import { setFeed, syncNow, unsubscribe, useIcs } from './sync';
import './ics.css';

export function CalendarFeedsPanel() {
  const settings = useSettings();
  const ws = useActiveWorkspaceId();
  const records = useStore((s) => s.records);
  // Each workspace lists only its own subscriptions: a feed belongs to its target database's (or chosen space's) workspace.
  const feeds = (settings?.calendarFeeds ?? []).filter((f) => {
    const scope = (f.targetDatabaseId && records.get(f.targetDatabaseId)?.spaceId) || f.spaceId;
    return (scope ? workspaceOfScope(scope, records) : null) === ws;
  });
  const [adding, setAdding] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 20_000); return () => clearInterval(t); }, []);
  const active = feeds.filter((f) => f.enabled).length;
  const showAdd = adding || !feeds.length;

  return (
    <div className="icsx">
      <header className="icsx-head">
        <div className="icsx-logo"><I name="Rss" size={19} /></div>
        <div className="icsx-head-text">
          <h2>Calendar subscriptions</h2>
          <p>Subscribe to any iCal / ICS / webcal link: Canvas, Outlook, school, team and sports calendars.</p>
        </div>
        <span className={`icsx-pill ${active ? 'ok' : ''}`}><span className="icsx-pill-dot" />{feeds.length ? `${active} active` : 'None yet'}</span>
      </header>

      {bridge.kind !== 'tauri' && (
        <div className="icsx-note"><I name="MonitorSmartphone" size={15} /><div><b>Best in the desktop app.</b> Browsers block most calendar servers (CORS), so refreshing here may fail. Subscriptions sync to your desktop, which keeps them up to date.</div></div>
      )}

      <AnimatePresence initial={false}>
        {feeds.map((f) => <FeedCard key={f.id} feed={f} />)}
      </AnimatePresence>

      <section className="icsx-card">
        {showAdd ? (
          <>
            <div className="icsx-section-title"><I name="CalendarPlus" size={15} /> Add a calendar
              {feeds.length > 0 && <button className="icsx-iconbtn icsx-ml" onClick={() => setAdding(false)} aria-label="Close"><I name="X" size={14} /></button>}
            </div>
            <AddFeed onDone={(r) => {
              setAdding(false);
              if (r.result?.status === 'ok') toast.success(`${r.subscribed ? 'Subscribed' : 'Imported'}: ${r.result.created} new item${r.result.created === 1 ? '' : 's'}`);
            }} />
            <p className="icsx-hint"><I name="Lock" size={12} /> Calendar links often contain a private key. Monolith hides it everywhere and only fetches from this device.
              In Canvas: <b>Calendar → Calendar Feed</b> copies yours.</p>
          </>
        ) : (
          <button className="icsx-addrow" onClick={() => setAdding(true)}><I name="Plus" size={15} /> Add a calendar URL</button>
        )}
      </section>
    </div>
  );
}

function FeedCard({ feed }: { feed: CalendarFeed }) {
  const syncing = useIcs((s) => !!s.syncing[feed.id]);
  const last = useIcs((s) => s.results[feed.id]);
  const records = useStore((s) => s.records);
  const db = feed.targetDatabaseId ? (records.get(feed.targetDatabaseId) as PageRecord | undefined) : undefined;
  const count = useMemo(() => rowsOfFeed(records.values(), feed.id).length, [records, feed.id]);
  const [reveal, setReveal] = useState(false);
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);

  const status = syncing ? 'Syncing…' : feed.lastError ? null : !feed.enabled ? 'Paused' : feed.lastSyncAt ? `Synced ${formatDistanceToNowStrict(feed.lastSyncAt, { addSuffix: true })}` : 'Waiting for first sync';
  const run = async () => {
    const r = await syncNow(feed.id);
    if (r.status === 'ok') toast.success(`${feed.name}: ${r.created} new, ${r.updated} updated${r.removed ? `, ${r.removed} removed` : ''}`);
    else if (r.status === 'unchanged') toast(`${feed.name} is up to date`);
  };

  return (
    <motion.section layout className={`icsx-card icsx-feed ${feed.enabled ? '' : 'paused'}`} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.98 }} transition={{ duration: 0.24, ease: EASE }}>
      <div className="icsx-row">
        <span className="icsx-dot" style={{ background: `var(--tag-${feed.color}-fg)`, boxShadow: `0 0 10px var(--tag-${feed.color}-bg)` }} />
        <div className="icsx-grow">
          <div className="icsx-strong icsx-ellipsis">{feed.name}
            <span className="icsx-badge">{feed.mode === 'tasks' ? 'Tasks' : 'Events'}</span>
          </div>
          <button className={`icsx-url-line ${reveal ? 'shown' : ''}`} onClick={() => setReveal((v) => !v)} title={reveal ? 'Hide link' : 'Show full link'}>
            <I name={reveal ? 'EyeOff' : 'Eye'} size={12} />
            <span className="icsx-ellipsis">{reveal ? feed.url : redactFeedUrl(feed.url)}</span>
          </button>
        </div>
        {reveal && <button className="icsx-iconbtn" title="Copy link" onClick={() => { void navigator.clipboard?.writeText(feed.url); toast('Link copied'); }}><I name="Copy" size={14} /></button>}
        <button className="icsx-btn" disabled={syncing} onClick={() => void run()}>
          <I name="RefreshCw" size={14} className={syncing ? 'icsx-spin' : ''} /> {syncing ? 'Syncing…' : 'Sync now'}
        </button>
        <button type="button" role="switch" aria-checked={feed.enabled} title={feed.enabled ? 'Pause' : 'Resume'} className={`icsx-switch ${feed.enabled ? 'on' : ''}`} onClick={() => void setFeed(feed.id, { enabled: !feed.enabled })}><span /></button>
        <button className={`icsx-iconbtn ${open ? 'on' : ''}`} aria-label="Options" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <motion.span animate={{ rotate: open ? 180 : 0 }} transition={{ duration: 0.2, ease: EASE }} style={{ display: 'inline-flex' }}><I name="ChevronDown" size={15} /></motion.span>
        </button>
      </div>

      <div className="icsx-meta">
        {status && <span className="icsx-status">{syncing && <I name="LoaderCircle" size={12} className="icsx-spin" />}{status}</span>}
        <span>{count} item{count === 1 ? '' : 's'}</span>
        {db && !db.deleted && <button className="icsx-link" onClick={() => { setUi({ settingsOpen: false }); navigate({ name: 'page', id: db.id }); }}><I name="Table2" size={12} /> {db.title || 'Untitled'}</button>}
        {last?.status === 'ok' && (last.created || last.updated || last.removed) ? <span className="icsx-delta">+{last.created} · ~{last.updated}{last.removed ? ` · −${last.removed}` : ''}</span> : null}
      </div>

      <AnimatePresence initial={false}>
        {feed.lastError && !syncing && (
          <motion.div className="icsx-error" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.2, ease: EASE }}>
            <I name="TriangleAlert" size={14} /><span className="icsx-grow">{feed.lastError}</span>
            <button className="icsx-btn sm" onClick={() => void run()}><I name="RotateCcw" size={13} /> Retry</button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div className="icsx-options" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.24, ease: EASE }}>
            <div className="icsx-grid">
              <label className="icsx-field"><span>Name</span>
                <input className="icsx-input" defaultValue={feed.name} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== feed.name) void setFeed(feed.id, { name: v }); }} />
              </label>
              <label className="icsx-field"><span>Refresh</span>
                <select className="icsx-input" value={feed.refreshMinutes} onChange={(e) => void setFeed(feed.id, { refreshMinutes: Number(e.target.value) })}>
                  {REFRESH_CHOICES.some(([m]) => m === feed.refreshMinutes) ? null : <option value={feed.refreshMinutes}>Every {feed.refreshMinutes} min</option>}
                  {REFRESH_CHOICES.map(([m, l]) => <option key={m} value={m}>{l}</option>)}
                </select>
              </label>
              <label className="icsx-field"><span>When an event leaves the feed</span>
                <Seg value={feed.onRemove ?? 'archive'} onChange={(v) => void setFeed(feed.id, { onRemove: v })} options={[['archive', 'Move to trash'], ['mark', 'Keep, mark removed']]} />
              </label>
              <div className="icsx-field"><span>Color</span><ColorPicker value={feed.color} onChange={(c) => void setFeed(feed.id, { color: c })} /></div>
            </div>
            <div className="icsx-actions">
              <span className="icsx-sub icsx-grow">{feed.mode === 'tasks' ? 'Due dates, titles and descriptions follow the feed. Status is yours.' : 'Titles, times, places and descriptions follow the feed; your other edits stay.'}</span>
              <button className="icsx-btn danger" onClick={() => setRemoving(true)}><I name="Trash2" size={14} /> Remove</button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <RemoveDialog feed={feed} count={count} open={removing} onClose={() => setRemoving(false)} />
    </motion.section>
  );
}

function RemoveDialog({ feed, count, open, onClose }: { feed: CalendarFeed; count: number; open: boolean; onClose: () => void }) {
  const [alsoItems, setAlsoItems] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onClose={onClose} width={420} title={`Remove “${feed.name}”?`} description="Monolith stops refreshing this calendar on all your devices.">
      <label className="icsx-check">
        <input type="checkbox" checked={alsoItems} onChange={(e) => setAlsoItems(e.target.checked)} />
        <span className="icsx-checkbox" aria-hidden><I name="Check" size={11} /></span>
        <span>Also remove the {count} imported item{count === 1 ? '' : 's'} <small>(moved to trash, restorable)</small></span>
      </label>
      <div className="icsx-actions">
        <span className="icsx-grow" />
        <button className="icsx-btn ghost" onClick={onClose}>Cancel</button>
        <button className="icsx-btn danger solid" disabled={busy} onClick={async () => {
          setBusy(true);
          try { const r = await unsubscribe(feed.id, alsoItems); toast(`Removed ${feed.name}${r.removed ? ` and ${r.removed} items` : ''}`); onClose(); }
          catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
          finally { setBusy(false); }
        }}>Remove</button>
      </div>
    </Modal>
  );
}
