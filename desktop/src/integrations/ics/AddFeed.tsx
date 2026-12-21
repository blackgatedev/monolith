// Paste URL → preview (name, Canvas detection, counts, upcoming) → options → Subscribe / Import once.
// Used by Settings → Integrations and by the "Import calendar URL…" dialog.
import { useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { format } from 'date-fns';
import { icons, type LucideIcon } from 'lucide-react';
import type { CalendarFeed, Color, PageRecord } from '@monolith/shared';
import { getRoleProperty, redactUrlsIn } from '@monolith/shared';
import { useActiveWorkspaceId, useSpaces, useStore } from '@/store';
import { FEED_COLORS, type FeedPreview, type SyncResult } from './engine';
import { feedsOf, importOnce, preview, subscribe } from './sync';
import { featureAllowedIn, workspaceOfScope } from '@/lib/features';

export const EASE = [0.22, 1, 0.36, 1] as const;
export function I({ name, size = 15, className }: { name: string; size?: number; className?: string }) {
  const L = (icons as Record<string, LucideIcon>)[name] ?? icons.Circle;
  return <L size={size} strokeWidth={1.7} className={className} />;
}

export const REFRESH_CHOICES: [number, string][] = [[15, 'Every 15 min'], [30, 'Every 30 min'], [60, 'Every hour'], [180, 'Every 3 hours'], [720, 'Every 12 hours'], [1440, 'Daily']];

export function useTargetDatabases(mode: CalendarFeed['mode']) {
  const records = useStore((s) => s.records);
  const ws = useActiveWorkspaceId();
  return useMemo(() => [...records.values()].filter((r): r is PageRecord => r.type === 'page' && !r.deleted && !r.isTemplate && r.kind === 'database' && !!r.database
    && workspaceOfScope(r.spaceId, records) === ws // subscriptions belong to the workspace you're in
    && featureAllowedIn('calendarFeeds', r.spaceId) // workspaces that turned calendar feeds off aren't offered
    && (mode === 'tasks' ? !!getRoleProperty(r.database, 'status') || r.database.properties.some((p) => p.type === 'status') : r.database.properties.some((p) => p.type === 'date')))
    .sort((a, b) => (a.title || '').localeCompare(b.title || '')), [records, mode, ws]);
}

export function ColorPicker({ value, onChange }: { value: Color; onChange: (c: Color) => void }) {
  return (
    <div className="icsx-swatches" role="radiogroup" aria-label="Color">
      {FEED_COLORS.map((c) => (
        <button key={c} type="button" role="radio" aria-checked={value === c} aria-label={c} title={c} className={`icsx-swatch ${value === c ? 'on' : ''}`} style={{ ['--sw' as string]: `var(--tag-${c}-fg)` }} onClick={() => onChange(c)} />
      ))}
    </div>
  );
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string, string?][]; onChange: (v: T) => void }) {
  return (
    <div className="icsx-seg" role="radiogroup">
      {options.map(([v, label, icon]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>
          {value === v && <motion.span layoutId={`seg-${options.map((o) => o[0]).join('-')}`} className="icsx-seg-bg" transition={{ duration: 0.2, ease: EASE }} />}
          <span className="icsx-seg-label">{icon && <I name={icon} size={13} />}{label}</span>
        </button>
      ))}
    </div>
  );
}

export interface AddFeedProps {
  /** Pre-selected target database (from a database's New menu). */
  databaseId?: string | null;
  spaceId?: string | null;
  compact?: boolean;
  onDone?: (r: { databaseId: string | null; subscribed: boolean; result: SyncResult | null }) => void;
  onCancel?: () => void;
}

export function AddFeed({ databaseId = null, spaceId = null, compact, onDone, onCancel }: AddFeedProps) {
  const ws = useActiveWorkspaceId();
  const spaces = useSpaces().filter((sp) => (sp.workspaceId ?? null) === ws);
  const [url, setUrl] = useState('');
  const [pv, setPv] = useState<FeedPreview | null>(null);
  const [busy, setBusy] = useState<null | 'check' | 'sub' | 'once'>(null);
  const [err, setErr] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [mode, setMode] = useState<CalendarFeed['mode']>('events');
  const [target, setTarget] = useState<string>(databaseId ?? '');
  const [space, setSpace] = useState<string>(spaceId ?? '');
  const [refresh, setRefresh] = useState(30);
  const [color, setColor] = useState<Color>(FEED_COLORS[feedsOf().length % FEED_COLORS.length]!);
  const [onRemove, setOnRemove] = useState<'archive' | 'mark'>('archive');
  const dbs = useTargetDatabases(mode);
  const input = useRef<HTMLInputElement>(null);
  const isValid = (u: string) => /^(https?|webcals?):\/\/[^\s/]+\.[^\s]+/i.test(u.trim()) || /^(https?|webcals?):\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(u.trim());
  const valid = isValid(url);

  const check = async (u = url) => {
    if (!isValid(u) || busy) return;
    setBusy('check'); setErr(null);
    try {
      const p = await preview(u.trim());
      setPv(p);
      setName(p.name);
      if (!databaseId) setMode(p.suggestedMode);
    } catch (e) {
      setPv(null);
      setErr(redactUrlsIn(e instanceof Error ? e.message : String(e)));
    } finally { setBusy(null); }
  };

  const go = async (kind: 'sub' | 'once') => {
    if (!pv || busy) return;
    setBusy(kind); setErr(null);
    const input = { url: url.trim(), name: name.trim() || pv.name, mode, color, targetDatabaseId: target || null, refreshMinutes: refresh, onRemove, spaceId: space || spaceId || null };
    try {
      if (kind === 'sub') {
        const { feed, result } = await subscribe(input);
        if (result?.status === 'error') setErr(result.error ?? 'Sync failed');
        onDone?.({ databaseId: result?.databaseId ?? feed.targetDatabaseId, subscribed: true, result });
      } else {
        const r = await importOnce(input);
        if (r.status === 'error') { setErr(r.error ?? 'Import failed'); return; }
        onDone?.({ databaseId: r.databaseId, subscribed: false, result: r });
      }
      setUrl(''); setPv(null);
    } catch (e) {
      setErr(redactUrlsIn(e instanceof Error ? e.message : String(e)));
    } finally { setBusy(null); }
  };

  return (
    <div className={`icsx-add ${compact ? 'compact' : ''}`}>
      <div className="icsx-url">
        <I name="Link2" size={15} className="icsx-url-ic" />
        <input
          ref={input} className="icsx-url-input" value={url} spellCheck={false} autoComplete="off" autoCorrect="off" aria-label="Calendar URL"
          placeholder="Paste a calendar link: https://… or webcal://…"
          onChange={(e) => { setUrl(e.target.value); if (pv) setPv(null); setErr(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void check(); } }}
          onPaste={(e) => { const t = e.clipboardData.getData('text').trim(); if (t && !url.trim() && isValid(t)) setTimeout(() => void check(t), 0); }}
        />
        <button className="icsx-btn" disabled={!valid || !!busy} onClick={() => void check()}>
          {busy === 'check' ? <><I name="LoaderCircle" size={14} className="icsx-spin" /> Checking…</> : <><I name="ScanSearch" size={14} /> Check</>}
        </button>
      </div>

      <AnimatePresence initial={false}>
        {err && (
          <motion.div className="icsx-error" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.2, ease: EASE }}>
            <I name="TriangleAlert" size={14} /> <span>{err}</span>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {pv && (
          <motion.div className="icsx-preview" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.28, ease: EASE }}>
            <div className="icsx-pv-inner">
              <div className="icsx-pv-head">
                <span className="icsx-pv-dot" style={{ background: `var(--tag-${color}-fg)` }} />
                <input className="icsx-name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Calendar name" spellCheck={false} />
                {pv.isCanvas && <span className="icsx-badge canvas"><I name="GraduationCap" size={11} /> Canvas</span>}
                <span className="icsx-pv-url" title="The full link stays private">{pv.display}</span>
              </div>
              <div className="icsx-pv-stats">
                {pv.assignments > 0 && <span><b>{pv.assignments}</b> assignments</span>}
                {pv.events > 0 && <span><b>{pv.events}</b> events</span>}
                {pv.todos > 0 && <span><b>{pv.todos}</b> to-dos</span>}
                {!pv.total && <span>No upcoming items right now. New ones will appear as the calendar changes.</span>}
                {pv.courses.length > 0 && <span className="icsx-courses">{pv.courses.slice(0, 4).map((c) => <em key={c}>{c}</em>)}{pv.courses.length > 4 && <em>+{pv.courses.length - 4}</em>}</span>}
              </div>
              {pv.upcoming.length > 0 && (
                <ul className="icsx-upcoming">
                  {pv.upcoming.slice(0, compact ? 3 : 4).map((u, i) => (
                    <li key={i}>
                      <span className="icsx-up-date">{format(u.start, u.allDay ? 'EEE, MMM d' : 'EEE, MMM d · h:mm a')}</span>
                      <span className="icsx-up-title">{u.title}</span>
                      {u.kind === 'assignment' && <I name="NotebookPen" size={12} className="icsx-up-kind" />}
                    </li>
                  ))}
                </ul>
              )}

              <div className="icsx-grid">
                <label className="icsx-field"><span>Import as</span>
                  <Seg value={mode} onChange={(m) => { setMode(m); setTarget(''); }} options={[['events', 'Events', 'CalendarDays'], ['tasks', 'Tasks', 'CircleCheckBig']]} />
                  <small>{mode === 'tasks' ? (pv.isCanvas ? 'Assignments become tasks with a due date, course and link. Your status is never overwritten.' : 'Each item becomes a task with a due date. Your status is never overwritten.') : 'Each event becomes a row in a calendar database.'}{pv.suggestedMode === mode && pv.isCanvas ? ' Suggested for Canvas.' : ''}</small>
                </label>
                <label className="icsx-field"><span>Database</span>
                  <select className="icsx-input" value={target} onChange={(e) => setTarget(e.target.value)}>
                    <option value="">{mode === 'tasks' ? 'New task database' : 'New calendar database'}</option>
                    {dbs.map((d) => <option key={d.id} value={d.id}>{d.title || 'Untitled'}</option>)}
                  </select>
                  {!target && spaces.length > 1 && (
                    <select className="icsx-input" value={space} onChange={(e) => setSpace(e.target.value)} aria-label="Space for the new database">
                      <option value="">Default space</option>
                      {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  )}
                </label>
                <label className="icsx-field"><span>Refresh</span>
                  <select className="icsx-input" value={refresh} onChange={(e) => setRefresh(Number(e.target.value))}>
                    {REFRESH_CHOICES.map(([m, l]) => <option key={m} value={m}>{l}</option>)}
                  </select>
                </label>
                <label className="icsx-field"><span>When an event leaves the feed</span>
                  <Seg value={onRemove} onChange={setOnRemove} options={[['archive', 'Move to trash'], ['mark', 'Keep, mark removed']]} />
                </label>
                <div className="icsx-field"><span>Color</span><ColorPicker value={color} onChange={setColor} /></div>
              </div>

              <div className="icsx-actions">
                {onCancel && <button className="icsx-btn ghost" onClick={onCancel}>Cancel</button>}
                <span className="icsx-grow" />
                <button className="icsx-btn" disabled={!!busy} onClick={() => void go('once')} title="Copy the events now without staying subscribed">
                  {busy === 'once' ? <><I name="LoaderCircle" size={14} className="icsx-spin" /> Importing…</> : <><I name="Download" size={14} /> Import once</>}
                </button>
                <button className="icsx-btn primary" disabled={!!busy} onClick={() => void go('sub')}>
                  {busy === 'sub' ? <><I name="LoaderCircle" size={14} className="icsx-spin" /> Subscribing…</> : <><I name="Rss" size={14} /> Subscribe</>}
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
