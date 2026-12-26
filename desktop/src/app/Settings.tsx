// Settings modal with sidebar tabs.
import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  User, Palette, LayoutDashboard, RefreshCw, Archive, Plug, Bot, Keyboard, Info, Bell, MonitorSmartphone, Copy, Download, Upload, FolderOpen, RotateCcw, Trash2, LogOut, Camera, Plus, Check, Server,
} from 'lucide-react';
import type { BackupInfo, McpStatus, QuickAction, WidgetType } from '@monolith/shared';
import { defaultHome, newId } from '@monolith/shared';
import { bridge, isWeb } from '@/lib/bridge';
import { apiJson, changePassword, checkServer, logout, setServerUrl, updateProfile, DEFAULT_SERVER_URL } from '@/lib/api';
import { forceSync, useSyncStatus, useSyncStore } from '@/lib/sync';
import { setUi, updateSettings, useSession, useSettings, useUi } from '@/store';
import { Modal, confirm } from '@/ui/Modal';
import { Button, Kbd } from '@/ui/Button';
import { Switch } from '@/ui/Switch';
import { Avatar } from '@/ui/Avatar';
import { toast } from '@/ui/Toast';
import { copyText } from './actions';
import { bytes, relTime } from './format';
import { Lazy, lazyExport, loadGoogle, Mark, WordmarkText, type GoogleModule } from './external';
import { Row } from './SpaceView';
import { SHORTCUTS } from './Shell';
import { QUICK_ACTIONS, WIDGET_LABEL } from './Home';
import { WIDGETS } from './HomeWidgets';
import { AiToolsSection, DevicesTab, NotificationsTab } from './SettingsExtra';
import { AboutUpdates } from './UpdateChip';
import { CAN, IS_IOS, IS_MAC, keyCaps, OS, usePhone } from '@/lib/platform';

const TABS = [
  { id: 'account', label: 'Account', icon: User },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'home', label: 'Home', icon: LayoutDashboard },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'devices', label: 'Devices', icon: MonitorSmartphone },
  { id: 'sync', label: 'Sync & server', icon: RefreshCw },
  { id: 'backups', label: 'Backups', icon: Archive },
  { id: 'integrations', label: 'Integrations', icon: Plug },
  { id: 'mcp', label: 'AI & MCP', icon: Bot },
  { id: 'shortcuts', label: 'Shortcuts', icon: Keyboard },
  { id: 'about', label: 'About', icon: Info },
] as const;

/** The tabs this platform has: a phone has no local AI tools to set up and no keyboard shortcuts to list. (On the web, AI & MCP holds the server access tokens.) */
const tabsHere = () => TABS.filter((t) => (t.id !== 'mcp' || CAN.localAi || isWeb) && (t.id !== 'shortcuts' || CAN.shortcuts));

export function SettingsModal() {
  const open = useUi((u) => u.settingsOpen);
  const tab = useUi((u) => u.settingsTab);
  const close = () => setUi({ settingsOpen: false });
  const phone = usePhone();
  const tabs = tabsHere();
  const cur = tabs.find((t) => t.id === tab) ?? tabs[0]!;
  return (
    <Modal open={open} onClose={close} width={880} padded={false} className={`settings-modal${isWeb ? ' web-settings' : ''}`}>
      <div className="settings">
        {/* Phone: the title and the way out sit above the sections, which scroll sideways as chips. */}
        {phone && <div className="settings-head"><span>Settings</span><button className="settings-done" onClick={close}>Done</button></div>}
        <nav className="settings-nav">
          {!phone && <div className="settings-nav-title">Settings</div>}
          {tabs.map((t) => (
            <button key={t.id} className={`settings-tab ${cur.id === t.id ? 'active' : ''}`} onClick={() => setUi({ settingsTab: t.id })}>
              <t.icon size={15} strokeWidth={1.6} />{t.label}
            </button>
          ))}
        </nav>
        {/* Phone: each section gets a scroller of its own (the key), so it starts at the top, and
            nothing of the section before can stay on screen. iOS WebKit kept the old section's
            pixels below a shorter new one when both faded inside one scroller. */}
        <div className="settings-main" key={phone ? cur.id : 'main'}>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={cur.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.1 } }} transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}>
              <h2 className="settings-h">{cur.label}</h2>
              {cur.id === 'account' && <AccountTab />}
              {cur.id === 'appearance' && <AppearanceTab />}
              {cur.id === 'home' && <HomeTab />}
              {cur.id === 'notifications' && <NotificationsTab />}
              {cur.id === 'devices' && <DevicesTab />}
              {cur.id === 'sync' && <SyncTab />}
              {cur.id === 'backups' && <BackupsTab />}
              {cur.id === 'integrations' && <IntegrationsTab />}
              {cur.id === 'mcp' && <McpTab />}
              {cur.id === 'shortcuts' && <ShortcutsTab />}
              {cur.id === 'about' && <AboutTab />}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </Modal>
  );
}

// ── Account ─────────────────────────────────────────────────────────────────
function AccountTab() {
  const session = useSession();
  const [name, setName] = useState(session?.user.name ?? '');
  const [username, setUsername] = useState(session?.user.username ?? '');
  const [email, setEmail] = useState(session?.user.email ?? '');
  const [pw, setPw] = useState({ cur: '', next: '' });
  if (!session) return null;
  const u = session.user;
  const cloud = session.mode === 'cloud';
  const save = async () => { await updateProfile({ name, email, ...(cloud ? {} : { username }) }); toast.success('Profile saved'); };
  const avatar = async () => {
    const f = (await bridge.win.pickFile({ accept: ['image/*', '.png', '.jpg', '.jpeg', '.webp'] }))[0];
    if (!f) return;
    if (f.bytes.byteLength > 5 * 1024 * 1024) { toast.error('Profile pictures must be 5 MB or smaller'); return; }
    const a = await bridge.assets.put({ spaceId: `user:${u.id}`, name: f.name, mime: f.mime, bytes: f.bytes });
    await updateProfile({ avatarAssetId: a.id });
  };
  const dirty = name !== u.name || email !== u.email || (!cloud && username !== u.username);
  return (
    <div className="settings-rows">
      <div className="account-card">
        <button className="avatar-edit" onClick={() => void avatar()} aria-label="Change profile picture">
          <Avatar userId={u.id} name={u.name || u.username} assetId={u.avatarAssetId} size={64} />
          <span className="avatar-edit-overlay"><Camera size={16} /></span>
        </button>
        <div>
          <div className="account-name">{u.name || u.username}</div>
          <div className="account-sub">{cloud ? `@${u.username} · ${session.serverUrl}` : 'Local profile · this device only'}</div>
          {u.avatarAssetId && <button className="link-btn" onClick={() => void updateProfile({ avatarAssetId: null })}>Remove picture</button>}
        </div>
      </div>
      <div className="form-grid">
        <label><span className="mono-label">Name</span><input className="mono-input" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label><span className="mono-label">Username</span><input className="mono-input" value={username} disabled={cloud} onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_.]/g, ''))} /></label>
        <label className="span2"><span className="mono-label">Email</span><input className="mono-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
      </div>
      <div className="row-end"><Button variant="primary" size="sm" disabled={!dirty} onClick={() => void save()}>Save changes</Button></div>
      {cloud && (
        <>
          <div className="settings-sub">Password</div>
          <div className="form-grid">
            <label><span className="mono-label">Current password</span><input className="mono-input" type="password" value={pw.cur} onChange={(e) => setPw({ ...pw, cur: e.target.value })} /></label>
            <label><span className="mono-label">New password</span><input className="mono-input" type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></label>
          </div>
          <div className="row-end">
            <Button size="sm" variant="secondary" disabled={!pw.cur || pw.next.length < 8} onClick={async () => {
              try { await changePassword(pw.cur, pw.next); setPw({ cur: '', next: '' }); toast.success('Password changed'); } catch { toast.error('Current password is wrong'); }
            }}>Change password</Button>
          </div>
        </>
      )}
      <Row title="Sign out" body={cloud ? 'Unsynced changes stay on this device.' : 'Local spaces stay on this device.'}>
        <Button size="sm" variant="secondary" icon={LogOut} onClick={async () => { if (await confirm({ title: 'Sign out?', confirm: 'Sign out' })) { setUi({ settingsOpen: false }); await logout(); } }}>Sign out</Button>
      </Row>
    </div>
  );
}

// ── Appearance ──────────────────────────────────────────────────────────────
const ACCENTS = [
  { name: 'Light', v: '#ffffff' }, { name: 'Bone', v: '#ece6da' }, { name: 'Silver', v: '#c9ced6' }, { name: 'Ice', v: '#bcd7ff' },
  { name: 'Sage', v: '#c4dcc6' }, { name: 'Peach', v: '#f4cdb4' }, { name: 'Lilac', v: '#d6c8f5' },
];
function AppearanceTab() {
  const theme = useSettings()?.theme;
  if (!theme) return null;
  const set = (p: Partial<typeof theme>) => void updateSettings({ theme: { ...theme, ...p } });
  return (
    <div className="settings-rows">
      <Row title="Accent" body="Monolith is monochrome. The accent tints buttons, focus and selection.">
        <div className="accent-row">
          {ACCENTS.map((a) => (
            <button key={a.v} title={a.name} aria-label={a.name} className={`mono-swatch lg ${theme.accent === a.v ? 'active' : ''}`} style={{ background: a.v }} onClick={() => set({ accent: a.v })} />
          ))}
        </div>
      </Row>
      <Row title="Density" body="Compact fits more in the sidebar and lists.">
        <Segmented value={theme.density} options={[{ v: 'comfortable', l: 'Comfortable' }, { v: 'compact', l: 'Compact' }]} onChange={(density) => set({ density: density as 'compact' | 'comfortable' })} />
      </Row>
      <Row title="Reduce motion" body="Keeps fades, removes movement. Follows your system setting too.">
        <Switch checked={theme.reduceMotion} onChange={(reduceMotion) => set({ reduceMotion })} />
      </Row>
      <Row title="Launch animation" body="Play the full intro when Monolith opens. When off, a short version plays.">
        <Switch checked={theme.introEnabled} onChange={(introEnabled) => set({ introEnabled })} />
      </Row>
      <LowMemoryRow />
      <BackgroundRows />
    </div>
  );
}

/** Windows only (null elsewhere): software rendering, which frees the graphics memory WebView2 keeps in RAM. Applies on restart. */
function LowMemoryRow() {
  const [state, setState] = useState<{ enabled: boolean; active: boolean } | null>(null);
  useEffect(() => {
    if (bridge.kind !== 'tauri') return;
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke<{ enabled: boolean; active: boolean } | null>('perf_low_memory')).then(setState).catch(() => {});
  }, []);
  if (!state) return null;
  const pending = state.enabled !== state.active;
  const toggle = async (enabled: boolean) => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('perf_set_low_memory', { enabled });
      setState({ ...state, enabled });
    } catch { toast.error('Couldn’t save that setting'); }
  };
  return (
    <Row title="Low memory mode" body={pending
      ? 'Restart Monolith to apply.'
      : 'Draws without the graphics card, using about 350 MB less memory on laptops with built-in graphics. Animated banners become still gradients and scrolling is slightly less smooth.'}>
      {pending && <Button size="sm" variant="secondary" onClick={() => void import('@tauri-apps/plugin-process').then((m) => m.relaunch())}>Restart now</Button>}
      <Switch checked={state.enabled} onChange={(v) => void toggle(v)} />
    </Row>
  );
}

/** Desktop only: launch at sign-in (hidden) and keep running in the tray when closed. */
function BackgroundRows() {
  const [auto, setAuto] = useState<boolean | null>(null);
  const [tray, setTray] = useState<boolean | null>(null);
  useEffect(() => {
    if (bridge.kind !== 'tauri' || !CAN.background) return;
    void bridge.app.autostart.get().then(setAuto).catch(() => setAuto(false));
    void bridge.app.tray.get().then(setTray).catch(() => setTray(true));
  }, []);
  if (bridge.kind !== 'tauri' || !CAN.background) return null;
  return (
    <>
      <Row title="Launch at startup (in the background)" body="Starts hidden when you sign in to your computer, so sync, notifications and AI tools are ready.">
        <Switch checked={!!auto} disabled={auto === null} onChange={(on) => { setAuto(on); void bridge.app.autostart.set(on).catch((e) => { setAuto(!on); toast.error(`Couldn’t change startup: ${e}`); }); }} />
      </Row>
      <Row title={`Keep running in the ${OS.tray} when closed`} body={IS_MAC ? 'Closing the window keeps Monolith running in the menu bar. Quit from its menu bar icon or with ⌘Q.' : 'Closing the window hides Monolith to the tray. Quit from the tray icon.'}>
        <Switch checked={tray !== false} disabled={tray === null} onChange={(on) => { setTray(on); void bridge.app.tray.set(on); }} />
      </Row>
    </>
  );
}

function Segmented({ value, options, onChange }: { value: string; options: { v: string; l: string }[]; onChange: (v: string) => void }) {
  return (
    <div className="segmented">
      {options.map((o) => (
        <button key={o.v} className={value === o.v ? 'active' : ''} onClick={() => onChange(o.v)}>
          {value === o.v && <motion.span layoutId="seg-bg" className="segmented-bg" transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }} />}
          <span>{o.l}</span>
        </button>
      ))}
    </div>
  );
}

// ── Home ────────────────────────────────────────────────────────────────────
function HomeTab() {
  const s = useSettings();
  if (!s) return null;
  const home = s.home;
  const setHome = (p: Partial<typeof home>) => void updateSettings({ home: { ...home, ...p } });
  const present = new Set(home.widgets.map((w) => w.type));
  return (
    <div className="settings-rows">
      <Row title="Customize in place" body="Drag widgets, change the banner and edit the greeting right on Home.">
        <Button size="sm" variant="secondary" onClick={() => { setUi({ settingsOpen: false, homeEditing: true }); void import('@/store').then((m) => m.navigate({ name: 'home' })); }}>Edit home</Button>
      </Row>
      <div className="settings-sub">Widgets</div>
      {(Object.keys(WIDGETS) as WidgetType[]).map((t) => {
        const W = WIDGETS[t];
        return (
          <Row key={t} title={WIDGET_LABEL[t] ?? t}>
            <W.icon size={15} />
            <Switch checked={present.has(t)} onChange={(on) => setHome({ widgets: on ? [...home.widgets, { id: `w-${newId(8)}`, type: t, column: W.defaultColumn }] : home.widgets.filter((w) => w.type !== t) })} />
          </Row>
        );
      })}
      <div className="settings-sub">Quick actions</div>
      <div className="chip-row">
        {(Object.keys(QUICK_ACTIONS) as QuickAction[]).map((a) => {
          const on = home.quickActions.includes(a);
          const Q = QUICK_ACTIONS[a];
          return (
            <button key={a} className={`chip ${on ? 'on' : ''}`} onClick={() => setHome({ quickActions: on ? home.quickActions.filter((x) => x !== a) : [...home.quickActions, a] })}>
              <Q.icon size={14} /> {Q.label}{on && <Check size={12} />}
            </button>
          );
        })}
      </div>
      <Row title="Reset home" body="Restore the default banner, greeting, actions and widgets.">
        <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => setHome(defaultHome())}>Reset</Button>
      </Row>
    </div>
  );
}

// ── Sync ────────────────────────────────────────────────────────────────────
function SyncTab() {
  const session = useSession();
  const { state, pending, lastSyncAt } = useSyncStatus();
  const err = useSyncStore((s) => s.error);
  const [url, setUrl] = useState(session?.serverUrl ?? DEFAULT_SERVER_URL);
  const [check, setCheck] = useState<'idle' | 'checking' | 'ok' | 'fail'>('idle');
  const cloud = session?.mode === 'cloud';
  const test = async () => { setCheck('checking'); setCheck((await checkServer(url)) ? 'ok' : 'fail'); };
  return (
    <div className="settings-rows">
      <div className="sync-hero">
        <span className={`sync-dot s-${state}`} />
        <div>
          <div className="sync-hero-title">{cloud ? { synced: 'Everything is synced', syncing: 'Syncing…', offline: 'Offline', error: 'Sync paused', local: 'Not syncing' }[state] : 'Local profile'}</div>
          <div className="sync-hero-sub">
            {cloud ? `${pending} change${pending === 1 ? '' : 's'} waiting · ${lastSyncAt ? `last synced ${relTime(lastSyncAt)}` : 'not synced yet'}` : 'Your spaces live only on this device. Sign in to a server to sync cloud spaces.'}
          </div>
          {state === 'error' && err && <div className="form-err">{err}</div>}
        </div>
        {cloud && <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => void forceSync()}>Sync now</Button>}
      </div>
      <div className="settings-sub">Server</div>
      <div className="server-row">
        <Server size={15} />
        <input className="mono-input" value={url} onChange={(e) => { setUrl(e.target.value); setCheck('idle'); }} placeholder="https://monolith.example.com" spellCheck={false} autoCapitalize="none" autoCorrect="off" inputMode="url" />
        <Button size="sm" variant="secondary" loading={check === 'checking'} onClick={() => void test()}>{check === 'ok' ? 'Reachable' : check === 'fail' ? 'Unreachable' : 'Test'}</Button>
        {cloud && <Button size="sm" variant="primary" disabled={url === session?.serverUrl} onClick={async () => { await setServerUrl(url); if (!isWeb) { toast.success('Server updated'); void forceSync(); } }}>{isWeb ? 'Switch server' : 'Save'}</Button>}
      </div>
      {check === 'fail' && <div className="form-err">Couldn’t reach {url}/health. Check the address and that the server is running.</div>}
      {!cloud && <div className="form-note">To use a server, sign out and choose “Sign in” or “Create account”. Your local spaces stay put.</div>}
    </div>
  );
}

// ── Backups ─────────────────────────────────────────────────────────────────
function BackupsTab() {
  const [list, setList] = useState<BackupInfo[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [dir, setDir] = useState('');
  const load = async () => { setList((await bridge.backup.list()).sort((a, b) => b.createdAt - a.createdAt)); setDir(await bridge.backup.dir()); };
  useEffect(() => { void load(); }, []);
  const run = async (key: string, fn: () => Promise<unknown>) => { setBusy(key); try { await fn(); } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); void load(); } };
  return (
    <div className="settings-rows">
      <p className="settings-p">{isWeb ? 'Monolith backs up browser data every 30 minutes when records change. Export a copy to keep it outside this browser.' : 'Monolith backs up every space every 30 minutes when something changed, and when you quit. Assets are stored once and shared between backups.'}</p>
      <div className="backup-actions">
        <Button size="sm" variant="primary" icon={Plus} loading={busy === 'create'} onClick={() => void run('create', async () => { await bridge.backup.create('manual'); toast.success('Backup created'); })}>Back up now</Button>
        <Button size="sm" variant="secondary" icon={Download} loading={busy === 'export'} onClick={() => void run('export', async () => { const p = await bridge.backup.exportFile(); if (p) toast.success(`Exported to ${p}`); })}>{isWeb ? 'Download backup' : 'Export .monolith'}</Button>
        <Button size="sm" variant="secondary" icon={Upload} loading={busy === 'import'} onClick={() => void run('import', async () => {
          if (!(await confirm({ title: isWeb ? 'Import a Monolith web backup?' : 'Import a .monolith file?', body: 'Records in the file replace matching records here. A backup is made first.', confirm: 'Choose file' }))) return;
          const r = await bridge.backup.importFile(); if (r) toast.success(`Imported ${r.records} records and ${r.assets} files`);
        })}>Import</Button>
        {/* iOS and browsers keep an app's files to themselves: there is no folder to open, exports go through "Export". */}
        {!IS_IOS && !isWeb && <Button size="sm" variant="ghost" icon={FolderOpen} onClick={() => void bridge.win.openExternal(dir.startsWith('/') || /^[A-Z]:/i.test(dir) ? `file:///${dir.replace(/\\/g, '/')}` : dir)}>Open folder</Button>}
      </div>
      <div className="backup-list">
        {list === null && <div className="form-note">Loading…</div>}
        {list?.length === 0 && <div className="empty-state small"><div className="empty-title">No backups yet</div><div className="empty-body">The first automatic backup runs within 30 minutes.</div></div>}
        <AnimatePresence initial={false}>
          {list?.map((b) => (
            <motion.div key={b.id} className="backup" layout initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, height: 0 }}>
              <span className={`backup-kind k-${b.kind}`}>{b.kind === 'pre-restore' ? 'Pre-restore' : b.kind === 'auto' ? 'Auto' : 'Manual'}</span>
              <div className="backup-text">
                <div className="backup-date">{new Date(b.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</div>
                <div className="backup-sub">{bytes(b.bytes)} · {b.records.toLocaleString()} records · {b.assets} files · {b.spaceIds.length} scopes</div>
              </div>
              <Button size="sm" variant="ghost" icon={RotateCcw} loading={busy === b.id} onClick={() => void run(b.id, async () => {
                if (!(await confirm({ title: 'Restore this backup?', body: `Everything on this device goes back to ${new Date(b.createdAt).toLocaleString()}. A pre-restore backup is made first, so you can undo this.`, confirm: 'Restore', danger: true }))) return;
                const r = await bridge.backup.restore(b.id); toast.success(`Restored ${r.records} records`);
              })}>Restore</Button>
              {b.kind !== 'auto' && <button className="mono-iconbtn" aria-label="Delete backup" onClick={() => void run(`d-${b.id}`, async () => { if (await confirm({ title: 'Delete this backup?', confirm: 'Delete', danger: true })) await bridge.backup.delete(b.id); })}><Trash2 size={14} /></button>}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
      <div className="form-note">Location: <code>{dir}</code></div>
    </div>
  );
}

// ── Integrations ────────────────────────────────────────────────────────────
const GooglePanel = lazyExport<object>(loadGoogle, (m: GoogleModule) => m.GoogleCalendarPanel as never, () => <div className="form-note">Google Calendar integration isn’t available in this build yet.</div>);
const OneDrivePanel = lazyExport<object>(() => import('@/integrations/onedrive/Panel'), (m: { OneDrivePanel?: React.ComponentType }) => m.OneDrivePanel as never, () => null);
const CalendarFeedsPanel = lazyExport<object>(() => import('@/integrations/ics'), (m: { CalendarFeedsPanel?: React.ComponentType }) => m.CalendarFeedsPanel as never, () => null);
const GitHubPanel = lazyExport<object>(() => import('@/integrations/github/Panel'), (m: { GitHubPanel?: React.ComponentType }) => m.GitHubPanel as never, () => null);
const DiscordPanel = lazyExport<object>(() => import('@/integrations/discord/Panel'), (m: { DiscordPanel?: React.ComponentType }) => m.DiscordPanel as never, () => null);
function IntegrationsTab() {
  return (
    <div className="settings-rows">
      {(CAN.loopbackOAuth || isWeb) && <Lazy fallback={<div className="form-note">Loading…</div>}><GooglePanel /></Lazy>}
      <Lazy fallback={null}><CalendarFeedsPanel /></Lazy>
      {CAN.onedrive && <Lazy fallback={null}><OneDrivePanel /></Lazy>}
      <Lazy fallback={null}><GitHubPanel /></Lazy>
      {CAN.discord && <Lazy fallback={null}><DiscordPanel /></Lazy>}
      {IS_IOS && <p className="form-note">Google Calendar and OneDrive are connected from Monolith on a Mac or a Windows PC.</p>}
    </div>
  );
}

// ── MCP ─────────────────────────────────────────────────────────────────────
function McpTab() {
  const session = useSession();
  if (isWeb) return <div className="settings-rows">{session?.mode === 'cloud' ? <ServerTokens /> : <p className="settings-p">Sign in to connect AI tools to your cloud spaces.</p>}</div>;
  return <DesktopMcpTab />;
}

function DesktopMcpTab() {
  const [st, setSt] = useState<McpStatus | null>(null);
  const [toolCount, setToolCount] = useState<number | null>(null);
  const [test, setTest] = useState<{ state: 'idle' | 'running' | 'ok' | 'fail'; msg?: string }>({ state: 'idle' });
  const session = useSession();
  useEffect(() => {
    void bridge.mcp.status().then(setSt);
    void import('@/lib/mcp-host').then((m) => m.mcpToolDefs()).then((d) => setToolCount(d.length));
  }, []);
  const local = st?.enabled && st.url && st.token ? { url: st.url, token: st.token } : null;
  const desktopJson = local ? JSON.stringify({ mcpServers: { monolith: { type: 'http', url: local.url, headers: { Authorization: `Bearer ${local.token}` } } } }, null, 2) : '';
  const codeCmd = local ? `claude mcp add --transport http monolith ${local.url} --header "Authorization: Bearer ${local.token}"` : '';

  const runTest = async () => {
    setTest({ state: 'running' });
    const { testMcp } = await import('@/lib/mcp-host');
    const rt = await testMcp();
    if (!rt.ok) { setTest({ state: 'fail', msg: rt.message }); return; }
    if (local && bridge.kind === 'tauri') {
      try {
        const res = await fetch(local.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${local.token}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        });
        if (!res.ok) { setTest({ state: 'fail', msg: `The endpoint answered HTTP ${res.status}` }); return; }
        setTest({ state: 'ok', msg: `${rt.message}. Endpoint reachable at ${local.url}.` });
        return;
      } catch {
        setTest({ state: 'ok', msg: `${rt.message}. (Couldn’t reach the endpoint from the app window; external clients may still connect.)` });
        return;
      }
    }
    setTest({ state: 'ok', msg: rt.message });
  };

  return (
    <div className="settings-rows">
      <p className="settings-p">Let AI assistants like Claude do anything you can in Monolith (read, write, organize, share, back up) through the Model Context Protocol. Nothing is exposed until you turn it on.</p>
      <Row title="Local MCP server" body={bridge.kind === 'mock' ? 'Available in the desktop app.' : 'Runs on 127.0.0.1 and covers every space on this device.'}>
        <Switch checked={!!st?.enabled} disabled={bridge.kind === 'mock'} onChange={async (v) => setSt(await bridge.mcp.setEnabled(v))} />
      </Row>
      <Row title="Active tools" body="Tools available to connected assistants.">
        <span className="tool-count">{toolCount ?? '…'}</span>
      </Row>
      <Row title="Test connection" body={test.msg ?? 'Runs a read-only tool through the same path assistants use.'}>
        {test.state === 'ok' && <Check size={15} style={{ color: 'var(--ok)' }} />}
        <Button size="sm" variant="secondary" loading={test.state === 'running'} onClick={() => void runTest()}>{test.state === 'fail' ? 'Retry' : 'Test'}</Button>
      </Row>
      {test.state === 'fail' && <div className="form-err">{test.msg}</div>}
      {local && (
        <>
          <div className="kv"><span>URL</span><code>{local.url}</code><button className="mono-iconbtn" aria-label="Copy URL" onClick={() => void copyText(local.url, 'URL copied')}><Copy size={14} /></button></div>
          <div className="kv"><span>Token</span><code>{`${local.token.slice(0, 6)}••••••••${local.token.slice(-4)}`}</code><button className="mono-iconbtn" aria-label="Copy token" onClick={() => void copyText(local.token, 'Token copied')}><Copy size={14} /></button></div>
          <Snippet title="Claude Desktop" hint={<>Add to <code>claude_desktop_config.json</code>, then restart Claude.</>} text={desktopJson} />
          <Snippet title="Claude Code" hint="Run once in a terminal." text={codeCmd} />
        </>
      )}
      <AiToolsSection />
      {session?.mode === 'cloud' && <ServerTokens />}
    </div>
  );
}

function Snippet({ title, hint, text }: { title: string; hint: React.ReactNode; text: string }) {
  return (
    <>
      <div className="settings-sub">{title}</div>
      <p className="settings-p">{hint}</p>
      <div className="snippet-wrap">
        <pre className="code-snippet selectable">{text}</pre>
        <button className="mono-iconbtn snippet-copy" aria-label={`Copy ${title} config`} onClick={() => void copyText(text, `${title} config copied`)}><Copy size={14} /></button>
      </div>
    </>
  );
}

function ServerTokens() {
  const [tokens, setTokens] = useState<{ id: string; name: string; createdAt?: number; lastUsedAt?: number | null }[] | null>(null);
  const [name, setName] = useState('');
  const [fresh, setFresh] = useState<string | null>(null);
  const load = async () => { try { setTokens(await apiJson('/me/tokens')); } catch { setTokens([]); } };
  useEffect(() => { void load(); }, []);
  const session = useSession();
  return (
    <>
      <div className="settings-sub">Server access tokens</div>
      <p className="settings-p">For cloud spaces, point MCP clients at <code>{session?.serverUrl}/mcp</code> with a personal access token.</p>
      <div className="server-row">
        <input className="mono-input" placeholder="Token name, e.g. Claude on laptop" value={name} onChange={(e) => setName(e.target.value)} />
        <Button size="sm" variant="primary" disabled={!name.trim()} onClick={async () => {
          try { const r = await apiJson<{ id: string; token: string }>('/me/tokens', { method: 'POST', body: JSON.stringify({ name }) }); setFresh(r.token); setName(''); void load(); }
          catch { toast.error('Couldn’t create a token'); }
        }}>Create token</Button>
      </div>
      {fresh && (
        <div className="fresh-token">
          <div>Copy this token now. You won’t see it again.</div>
          <div className="kv"><code className="selectable">{fresh}</code><button className="mono-iconbtn" onClick={() => void copyText(fresh, 'Token copied')}><Copy size={14} /></button></div>
        </div>
      )}
      <Snippet
        title="Claude Desktop (cloud)" hint="Covers your cloud spaces from any device."
        text={JSON.stringify({ mcpServers: { monolith: { type: 'http', url: `${session?.serverUrl}/mcp`, headers: { Authorization: `Bearer ${fresh ?? '<personal access token>'}` } } } }, null, 2)}
      />
      <Snippet
        title="Claude Code (cloud)" hint="Run once in a terminal."
        text={`claude mcp add --transport http monolith ${session?.serverUrl}/mcp --header "Authorization: Bearer ${fresh ?? '<personal access token>'}"`}
      />
      {tokens?.map((t) => (
        <Row key={t.id} title={t.name} body={t.lastUsedAt ? `Last used ${relTime(t.lastUsedAt)}` : t.createdAt ? `Created ${relTime(t.createdAt)}` : undefined}>
          <Button size="sm" variant="ghost" icon={Trash2} onClick={async () => {
            if (!(await confirm({ title: `Revoke “${t.name}”?`, body: 'Clients using it lose access immediately.', confirm: 'Revoke', danger: true }))) return;
            try { await apiJson(`/me/tokens/${t.id}`, { method: 'DELETE' }); void load(); } catch { toast.error('Couldn’t revoke'); }
          }}>Revoke</Button>
        </Row>
      ))}
    </>
  );
}

// ── Shortcuts / About ───────────────────────────────────────────────────────
function ShortcutsTab() {
  return (
    <div className="shortcut-list">
      {SHORTCUTS.map((s) => (
        <div key={s.keys} className="shortcut"><span>{s.label}</span><span className="shortcut-keys">{keyCaps(s.keys).map((k, i) => <Kbd key={i}>{k}</Kbd>)}</span></div>
      ))}
      <div className="shortcut"><span>Slash commands in the editor</span><span className="shortcut-keys"><Kbd>/</Kbd></span></div>
    </div>
  );
}

function AboutTab() {
  const [v, setV] = useState('');
  const [plat, setPlat] = useState('');
  useEffect(() => { void bridge.app.version().then(setV); void bridge.app.platform().then(setPlat); }, []);
  return (
    <div className="about">
      <div className="about-lockup"><Mark size={34} glow /><span className="about-slash" /><WordmarkText size={32} /></div>
      <p>A quiet, local-first workspace.</p>
      <div className="about-meta">Version {v} · {isWeb ? 'Web app' : IS_IOS ? `${plat} · iOS app` : plat + (bridge.kind === 'tauri' ? ' · Desktop' : ' · Browser preview')}</div>
      {CAN.selfUpdate ? <AboutUpdates /> : IS_IOS && <div className="about-meta">Updates arrive through the App Store.</div>}
    </div>
  );
}
