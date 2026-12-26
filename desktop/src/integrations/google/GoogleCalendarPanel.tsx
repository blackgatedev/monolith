// Settings panel for Google Calendar sync.
import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { formatDistanceToNowStrict } from 'date-fns';
import { icons, type LucideIcon } from 'lucide-react';
import type { PageRecord } from '@monolith/shared';
import { bridge, isWeb } from '@/lib/bridge';
import { useActiveWorkspace, useSettings, useSpaces, useStore } from '@/store';
import { workspaceOfScope } from '@/lib/features';
import { connect, disconnect, getClient, saveClient } from './auth';
import { loadGoogleOAuth } from './auth.web';
import { createTargetDatabase, loadGoogleState, refreshCalendars, runSync, setGoogleState, settingsGoogle, updateSettingsGoogle, useGoogle } from './sync';
import './google.css';

const EASE = [0.22, 1, 0.36, 1] as const;
function I({ name, size = 15, className }: { name: string; size?: number; className?: string }) {
  const L = (icons as Record<string, LucideIcon>)[name] ?? icons.Circle;
  return <L size={size} strokeWidth={1.7} className={className} />;
}

export function GoogleCalendarPanel() {
  const desktop = bridge.kind === 'tauri';
  const available = desktop || isWeb;
  const [oauthReady, setOauthReady] = useState(!isWeb);
  const g = useGoogle();
  const settings = useSettings();
  const workspace = useActiveWorkspace();
  const wsId = workspace?.id ?? null;
  // Each workspace has its own Google account and setup; only this workspace's spaces and databases are offered.
  const spaces = useSpaces().filter((sp) => (sp.workspaceId ?? null) === wsId);
  const records = useStore((s) => s.records);
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [fromEnv, setFromEnv] = useState(false);
  const [busy, setBusy] = useState<null | 'connect' | 'create' | 'save'>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showSetup, setShowSetup] = useState(false);
  const [space, setSpace] = useState<string>('');
  const [, tick] = useState(0);

  useEffect(() => {
    if (isWeb) void loadGoogleOAuth().then(() => setOauthReady(true), (e) => setErr(e.message));
  }, []);
  useEffect(() => {
    void loadGoogleState();
    getClient().then((c) => { setClientId(c.clientId); setSecret(c.clientSecret ?? ''); setFromEnv(c.fromEnv); setShowSetup(!c.clientId); }).catch(() => setShowSetup(true));
    const t = setInterval(() => {
      tick((n) => n + 1);
      if (isWeb) void import('./auth').then(({ isConnected }) => isConnected()).then((connected) => useGoogle.setState({ connected }));
    }, 15_000);
    return () => clearInterval(t);
  }, [wsId]);
  useEffect(() => { if ((!space || !spaces.some((sp) => sp.id === space)) && spaces[0]) setSpace(spaces[0].id); }, [spaces, space]);
  useEffect(() => { if (available && g.connected && !g.calendars.length) refreshCalendars().catch((e) => setErr(String(e?.message ?? e))); }, [available, g.connected, g.calendars.length]);

  const dbs = useMemo(() => [...records.values()].filter((r): r is PageRecord => r.type === 'page' && !r.deleted && r.kind === 'database' && !!r.database?.properties.some((p) => p.type === 'date') && workspaceOfScope(r.spaceId, records) === wsId), [records, wsId]);
  void settings; // re-render on settings changes
  const google = settingsGoogle();
  const target = dbs.find((d) => d.id === google.calendarDatabaseId);
  const writable = g.calendars.filter((c) => c.accessRole === 'owner' || c.accessRole === 'writer');
  const selectedIds = new Set(google.calendarIds.map((id) => (id === 'primary' ? g.calendars.find((c) => c.primary)?.id ?? id : id)));

  const doConnect = async () => {
    setErr(null); setBusy('connect');
    try {
      if (!isWeb) await saveClient(clientId, secret);
      await connect(isWeb ? clientId : undefined);
      useGoogle.setState({ connected: true });
      await refreshCalendars();
      setShowSetup(false);
      void runSync();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };
  const toggleCal = (id: string, on: boolean) => {
    const primary = g.calendars.find((c) => c.primary)?.id;
    const ids = new Set([...selectedIds]);
    on ? ids.add(id) : ids.delete(id);
    void updateSettingsGoogle({ calendarIds: [...ids].map((x) => (x === primary ? 'primary' : x)) });
  };

  return (
    <div className={`gc ${available ? '' : 'gc-disabled'}`}>
      <header className="gc-head">
        <div className="gc-logo"><I name="CalendarSync" size={20} /></div>
        <div className="gc-head-text">
          <h2>Google Calendar</h2>
          <p>Two-way sync between your Google calendars and Monolith databases. Connected for <b>{workspace?.name ?? 'Personal'}</b> only; each workspace signs in separately.</p>
        </div>
        <StatusPill desktop={available} connected={g.connected} syncing={g.syncing} error={g.lastError} />
      </header>

      {isWeb && <div className="gc-note">Google Calendar sync runs while Monolith is open. Reconnect after a reload or when Google access expires.</div>}
      {!available && (
        <div className="gc-note">
          <I name="MonitorSmartphone" size={16} />
          <div><b>Available in the desktop app.</b> Signing in with Google needs a local loopback listener and the system keychain to keep your token safe, so sync runs only in Monolith for desktop. Settings below are shown for reference.</div>
        </div>
      )}

      {/* connection */}
      <section className="gc-card">
        {g.connected ? (
          <div className="gc-row">
            <div className="gc-avatar">{(g.email ?? 'G')[0]!.toUpperCase()}</div>
            <div className="gc-grow">
              <div className="gc-strong">{g.email ?? 'Connected'}</div>
              <div className="gc-sub">{g.lastSync ? `Last synced ${formatDistanceToNowStrict(g.lastSync, { addSuffix: true })}` : 'Not synced yet'}</div>
            </div>
            <button className="gc-btn" disabled={!available || g.syncing} onClick={() => runSync()}>
              <I name="RefreshCw" size={14} className={g.syncing ? 'gc-spin' : ''} /> {g.syncing ? 'Syncing…' : 'Sync now'}
            </button>
            <button className="gc-btn ghost" disabled={!available} onClick={async () => { await disconnect(); useGoogle.setState({ connected: false }); await setGoogleState({ syncTokens: {}, email: null, calendars: [] }); }}>Disconnect</button>
          </div>
        ) : (
          <div className="gc-row">
            <div className="gc-grow">
              <div className="gc-strong">Connect your Google account</div>
              <div className="gc-sub">Monolith asks for calendar access only. Tokens stay on this device.</div>
            </div>
            <button className="gc-btn primary" disabled={!available || !oauthReady || !clientId.trim() || busy === 'connect'} onClick={doConnect}>
              {busy === 'connect' ? <><I name="LoaderCircle" size={14} className="gc-spin" /> Waiting for browser…</> : <><I name="LogIn" size={14} /> Connect</>}
            </button>
          </div>
        )}
        {g.connected && (
          <div className="gc-stats">
            <Stat label="Imported" value={g.imported} />
            <Stat label="Pushed" value={g.pushed} />
            <Stat label="Removed" value={g.removed} />
            <Stat label="Calendars" value={selectedIds.size} />
          </div>
        )}
        <AnimatePresence>
          {(err || g.lastError) && (
            <motion.div className="gc-error" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.2, ease: EASE }}>
              <I name="TriangleExclamationPoint" size={14} /> {err ?? g.lastError}
            </motion.div>
          )}
        </AnimatePresence>
      </section>

      {/* setup */}
      <section className="gc-card">
        <button className="gc-section-toggle" onClick={() => setShowSetup((s) => !s)}>
          <I name="KeyRound" size={15} />
          <span className="gc-grow">OAuth client {fromEnv && <span className="gc-badge">built-in</span>}</span>
          <motion.span animate={{ rotate: showSetup ? 180 : 0 }} transition={{ duration: 0.2, ease: EASE }} style={{ display: 'inline-flex' }}><I name="ChevronDown" size={15} /></motion.span>
        </button>
        <AnimatePresence initial={false}>
          {showSetup && (
            <motion.div className="gc-setup" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.24, ease: EASE }}>
              <ol className="gc-steps">
                <li>Open <a href="https://console.cloud.google.com/projectcreate" onClick={(e) => { e.preventDefault(); bridge.win.openExternal('https://console.cloud.google.com/projectcreate'); }}>Google Cloud Console</a> and create a project (any name).</li>
                <li>In <b>APIs &amp; Services → Library</b>, search for <b>Google Calendar API</b> and click <b>Enable</b>.</li>
                <li>In <b>OAuth consent screen</b>, choose <b>External</b>, fill in the app name and your email, add the scope <code>…/auth/calendar</code>, and add yourself under <b>Test users</b>.</li>
                {isWeb ? <>
                  <li>Create a <b>Web application</b> OAuth client and add <code>{location.origin}</code> to its authorized JavaScript origins.</li>
                  <li>Paste the client ID below and click <b>Connect</b>.</li>
                </> : <>
                  <li>In <b>Credentials → Create credentials → OAuth client ID</b>, choose application type <b>Desktop app</b>.</li>
                  <li>Copy the <b>Client ID</b> and <b>Client secret</b> below, then click <b>Connect</b>. Sign-in redirects to a local loopback address automatically.</li>
                </>}
              </ol>
              <label className="gc-field"><span>Client ID</span><input className="gc-input" value={clientId} placeholder="1234567890-abc.apps.googleusercontent.com" onChange={(e) => setClientId(e.target.value)} spellCheck={false} /></label>
              {!isWeb && <label className="gc-field"><span>Client secret</span><input className="gc-input" type="password" value={secret} placeholder="GOCSPX-…" onChange={(e) => setSecret(e.target.value)} spellCheck={false} /></label>}
              <div className="gc-row end">
                {!isWeb && <span className="gc-sub gc-grow">The secret is stored in your system keychain.</span>}
                <button className="gc-btn" disabled={!available || busy === 'save'} onClick={async () => { setBusy('save'); await saveClient(clientId, secret).catch((e) => setErr(String(e))); setBusy(null); }}>Save</button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </section>

      {/* calendars */}
      <section className={`gc-card ${g.connected ? '' : 'gc-muted'}`}>
        <div className="gc-section-title"><I name="CalendarDays" size={15} /> Calendars to import</div>
        {g.calendars.length ? (
          <div className="gc-cals">
            {g.calendars.map((c) => (
              <label key={c.id} className="gc-cal">
                <input type="checkbox" checked={selectedIds.has(c.id)} disabled={!available} onChange={(e) => toggleCal(c.id, e.target.checked)} />
                <span className="gc-check" aria-hidden><I name="Check" size={11} /></span>
                <span className="gc-dot" style={{ background: c.backgroundColor ?? 'var(--text-3)' }} />
                <span className="gc-grow gc-ellipsis">{c.summaryOverride ?? c.summary}</span>
                {c.primary && <span className="gc-badge">primary</span>}
                {c.accessRole === 'reader' && <span className="gc-badge">read-only</span>}
              </label>
            ))}
          </div>
        ) : <div className="gc-sub gc-pad">{g.connected ? 'Loading calendars…' : 'Connect to choose calendars.'}</div>}
      </section>

      {/* target */}
      <section className={`gc-card ${g.connected ? '' : 'gc-muted'}`}>
        <div className="gc-section-title"><I name="Table2" size={15} /> Monolith calendar database</div>
        <div className="gc-sub gc-pad">Imported events become rows here. Edits to these rows sync back to Google.</div>
        <div className="gc-row">
          <select className="gc-input gc-grow" value={target?.id ?? ''} disabled={!available || !settings} onChange={(e) => void updateSettingsGoogle({ calendarDatabaseId: e.target.value || null })}>
            <option value="">Choose a database…</option>
            {dbs.map((d) => <option key={d.id} value={d.id}>{d.title || 'Untitled'}</option>)}
          </select>
          <span className="gc-or">or</span>
          {spaces.length > 1 && (
            <select className="gc-input" value={space} onChange={(e) => setSpace(e.target.value)} disabled={!available}>
              {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
          <button className="gc-btn" disabled={!available || !space || busy === 'create' || !settings} onClick={async () => { setBusy('create'); try { await createTargetDatabase(space); } catch (e) { setErr(String(e)); } setBusy(null); }}>
            <I name="Plus" size={14} /> Create new
          </button>
        </div>
      </section>

      {/* push */}
      <section className={`gc-card ${g.connected ? '' : 'gc-muted'}`}>
        <label className="gc-row gc-toggle-row">
          <div className="gc-grow">
            <div className="gc-strong">Push tasks with due dates</div>
            <div className="gc-sub">Rows in any database with a Due date role appear as events. Renames and reschedules follow; deleting a row removes its event.</div>
          </div>
          <button type="button" role="switch" aria-checked={g.pushTasks} disabled={!available} className={`gc-switch ${g.pushTasks ? 'on' : ''}`} onClick={() => setGoogleState({ pushTasks: !g.pushTasks })}><span /></button>
        </label>
        <div className="gc-row">
          <span className="gc-sub gc-grow">Create new events in</span>
          <select className="gc-input" value={g.pushCalendarId} disabled={!available || !g.connected} onChange={(e) => setGoogleState({ pushCalendarId: e.target.value })}>
            <option value="primary">Primary calendar</option>
            {writable.filter((c) => !c.primary).map((c) => <option key={c.id} value={c.id}>{c.summaryOverride ?? c.summary}</option>)}
          </select>
        </div>
      </section>
      <p className="gc-foot">Sync runs every minute, when Monolith regains focus, and a few seconds after you edit. Recurring events import as individual occurrences.</p>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return <div className="gc-stat"><div className="gc-stat-v">{value}</div><div className="gc-stat-l">{label}</div></div>;
}

function StatusPill({ desktop, connected, syncing, error }: { desktop: boolean; connected: boolean; syncing: boolean; error: string | null }) {
  const [label, tone] = !desktop ? ['Desktop only', 'idle'] : syncing ? ['Syncing', 'busy'] : error && connected ? ['Attention', 'warn'] : connected ? ['Connected', 'ok'] : ['Not connected', 'idle'];
  return <span className={`gc-pill ${tone}`}><span className="gc-pill-dot" />{label}</span>;
}
