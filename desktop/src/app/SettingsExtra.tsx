// Settings tabs added in wave 2: Notifications, Devices, and Connected AI tools.
import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { BellRing, ChevronRight, Pencil, Check, LogOut, Download, RotateCw, Trash2, Terminal, Code2, MousePointer2, Monitor, Bot } from 'lucide-react';
import type { AiAgentKind, AiHookSettings, AiToolStatus, DeviceInfo, NotificationKind, NotificationPrefs } from '@monolith/shared';
import { bridge, isWeb } from '@/lib/bridge';
import { devicesApi } from '@/lib/api';
import { updateSettings, useSession, useSettings } from '@/store';
import { DEFAULT_NOTIFICATION_PREFS, sendTestNotification } from '@/store/notifications';
import { useDevices } from '@/store/devices';
import { Button } from '@/ui/Button';
import { Switch } from '@/ui/Switch';
import { IconView } from '@/ui/IconView';
import { confirm } from '@/ui/Modal';
import { toast } from '@/ui/Toast';
import { Row } from './SpaceView';
import { relTime } from './format';
import { CAN, IS_MAC } from '@/lib/platform';
import { DeviceGlyph } from './Handoff';
import { autoInstallEnabled, installTools, setAutoInstall } from './aiTools';

// ── Notifications ───────────────────────────────────────────────────────────
const KIND_GROUPS: { title: string; items: { kind: NotificationKind; label: string }[] }[] = [
  { title: 'AI', items: [
    { kind: 'ai.started', label: 'An agent starts work' }, { kind: 'ai.finished', label: 'An agent finishes' }, { kind: 'ai.needsInput', label: 'An agent needs your input' },
  ] },
  { title: 'Tasks', items: [
    { kind: 'task.assigned', label: 'Assigned to you' }, { kind: 'task.statusChanged', label: 'Status changes on tasks you created, reported or are assigned' }, { kind: 'task.dueSoon', label: 'Due soon' },
  ] },
  { title: 'Mentions', items: [{ kind: 'mention', label: 'Someone mentions you' }] },
  { title: 'Games', items: [
    { kind: 'roblox.insight', label: 'Something important changed in a Roblox game' }, { kind: 'roblox.digest', label: 'Daily Roblox game digest' },
    { kind: 'roblox.sales', label: 'Hourly Roblox sales above your threshold' }, { kind: 'roblox.milestone', label: 'Roblox records and milestones' },
  ] },
  { title: 'Requests', items: [
    { kind: 'space.joinRequest', label: 'Requests to join your spaces' }, { kind: 'workspace.joinRequest', label: 'Requests to join your workspaces' },
    { kind: 'workspace.invite', label: 'Workspace invitations' }, { kind: 'space.approved', label: 'You were approved' },
  ] },
];

export function NotificationsTab() {
  const raw = useSettings()?.notifications;
  const p: NotificationPrefs = { ...DEFAULT_NOTIFICATION_PREFS, ...raw, quietHours: { ...DEFAULT_NOTIFICATION_PREFS.quietHours, ...raw?.quietHours }, kinds: { ...raw?.kinds } };
  const set = (patch: Partial<NotificationPrefs>) => void updateSettings({ notifications: { ...p, ...patch } });
  const [open, setOpen] = useState<string | null>('AI');
  return (
    <div className="settings-rows">
      <Row title="Test notifications" body="Send a sample to check how notifications look and that they reach you.">
        <div className="test-notify">
          {(['ai', 'task', 'roblox'] as const).map((k) => (
            <Button key={k} size="sm" variant="secondary" icon={k === 'ai' ? BellRing : undefined} onClick={() => void sendTestNotification(k)}>{{ ai: 'AI agent', task: 'Task', roblox: 'Roblox' }[k]}</Button>
          ))}
        </div>
      </Row>
      {/* A phone shows notices inside the app while it is open: no popups, so nothing to chime with or to hold back. */}
      {CAN.desktopPopups && (
        <Row title={isWeb ? 'Browser notifications' : 'Desktop popups'} body={isWeb ? 'Show system notifications while Monolith is open.' : 'Monolith-styled popups in the corner of your screen, even while you’re in the app.'}>
          <Switch checked={p.desktop && (!isWeb || (typeof Notification !== 'undefined' && Notification.permission === 'granted'))} onChange={async (desktop) => {
            if (desktop && isWeb && (typeof Notification === 'undefined' || await Notification.requestPermission() !== 'granted')) {
              toast.error('Allow notifications for this site in your browser settings.');
              return;
            }
            set({ desktop });
          }} />
        </Row>
      )}
      <Row title="In-app notifications" body={CAN.desktopPopups ? 'A notice inside Monolith when desktop popups are off or muted by quiet hours.' : 'A notice inside Monolith while the app is open. Everything also waits in your Inbox.'}>
        <Switch checked={p.inApp} onChange={(inApp) => set({ inApp })} />
      </Row>
      {CAN.desktopPopups && !isWeb && (
        <Row title="Sound" body="A soft chime with desktop popups.">
          <Switch checked={p.sound} onChange={(sound) => set({ sound })} />
        </Row>
      )}
      {CAN.desktopPopups && (
        <Row title={isWeb ? 'Show notifications in the app when focused' : 'Respect Focus and fullscreen'} body={isWeb ? 'Use an in-app notice while this tab is active.' : IS_MAC ? 'Stay quiet while a Focus (Do Not Disturb) is on, or an app is fullscreen or presenting.' : 'Stay quiet while Windows Focus / Do Not Disturb is on, or an app is fullscreen or presenting.'}>
          <Switch checked={p.respectFocusAssist} onChange={(respectFocusAssist) => set({ respectFocusAssist })} />
        </Row>
      )}
      {CAN.desktopPopups && <Row title="Quiet hours" body={p.quietHours.enabled ? `No desktop popups from ${p.quietHours.start} to ${p.quietHours.end}.` : 'Pause desktop popups every night.'}>
        <AnimatePresence initial={false}>
          {p.quietHours.enabled && (
            <motion.span className="time-range" initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 8 }}>
              <input type="time" className="mono-input time-input" value={p.quietHours.start} onChange={(e) => set({ quietHours: { ...p.quietHours, start: e.target.value } })} />
              <span>to</span>
              <input type="time" className="mono-input time-input" value={p.quietHours.end} onChange={(e) => set({ quietHours: { ...p.quietHours, end: e.target.value } })} />
            </motion.span>
          )}
        </AnimatePresence>
        <Switch checked={p.quietHours.enabled} onChange={(enabled) => set({ quietHours: { ...p.quietHours, enabled } })} />
      </Row>}
      <Row title="AI activity" body="Which agents notify you when they start or finish.">
        <div className="segmented">
          {(['mine', 'assignedToMe', 'everyone', 'off'] as const).map((v) => (
            <button key={v} className={p.aiActivity === v ? 'active' : ''} onClick={() => set({ aiActivity: v })}>
              {p.aiActivity === v && <motion.span layoutId="ai-scope" className="segmented-bg" transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }} />}
              <span>{{ mine: 'Mine', assignedToMe: 'My tasks', everyone: 'Everyone', off: 'Off' }[v]}</span>
            </button>
          ))}
        </div>
      </Row>
      <div className="settings-sub">What notifies you</div>
      {KIND_GROUPS.map((g) => {
        const on = g.items.filter((i) => p.kinds[i.kind] !== false).length;
        return (
          <div key={g.title} className="kind-group">
            <button className="kind-group-head" onClick={() => setOpen(open === g.title ? null : g.title)}>
              <ChevronRight size={13} style={{ transform: open === g.title ? 'rotate(90deg)' : undefined, transition: 'transform 200ms var(--ease-out)' }} />
              <span>{g.title}</span><span className="kind-group-count">{on} of {g.items.length}</span>
            </button>
            <AnimatePresence initial={false}>
              {open === g.title && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }} style={{ overflow: 'hidden' }}>
                  {g.items.map((i) => (
                    <div key={i.kind} className="kind-row"><span>{i.label}</span><Switch checked={p.kinds[i.kind] !== false} onChange={(v) => set({ kinds: { ...p.kinds, [i.kind]: v } })} /></div>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        );
      })}
    </div>
  );
}

// ── Devices ─────────────────────────────────────────────────────────────────
export function DevicesTab() {
  const cloud = useSession()?.mode === 'cloud';
  const [list, setList] = useState<DeviceInfo[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState('');
  const activities = useDevices((s) => s.activities);
  const load = () => devicesApi.list().then(setList).catch(() => setList([]));
  useEffect(() => { if (cloud) void load(); }, [cloud]);
  if (!cloud) return <div className="settings-rows"><p className="settings-p">Devices appear once you sign in to a server. A local profile lives only on this computer.</p></div>;
  const save = async (d: DeviceInfo) => {
    setEditing(null);
    if (!name.trim() || name === d.name) return;
    setList((l) => l?.map((x) => (x.id === d.id ? { ...x, name: name.trim() } : x)) ?? null);
    try { await devicesApi.rename(d.id, name.trim()); } catch { toast.error('Couldn’t rename the device'); void load(); }
  };
  const signOut = async (d: DeviceInfo) => {
    if (!(await confirm({ title: `Sign out ${d.name}?`, body: 'It stops syncing right away. Unsynced changes on that device stay there until you sign in again.', confirm: 'Sign out device', danger: true }))) return;
    try { await devicesApi.signOut(d.id); setList((l) => l?.filter((x) => x.id !== d.id) ?? null); toast.success(`${d.name} was signed out`); }
    catch { toast.error('Couldn’t sign out that device'); }
  };
  const sorted = [...(list ?? [])].sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeenAt - a.lastSeenAt);
  return (
    <div className="settings-rows">
      <p className="settings-p">Your notes follow you. Cloud spaces sync the moment you switch devices, and Monolith offers to pick up where you left off.</p>
      {list === null && <div className="form-note">Loading…</div>}
      {sorted.map((d) => {
        const act = activities.find((a) => a.deviceId === d.id);
        return (
          <div key={d.id} className="device-row">
            <span className="device-glyph"><DeviceGlyph platform={d.platform} name={d.name} size={18} />{d.online && <span className="online-dot abs" />}</span>
            <div className="device-text">
              <div className="device-name">
                {editing === d.id
                  ? <input className="device-name-input" autoFocus value={name} onChange={(e) => setName(e.target.value)} onBlur={() => void save(d)} onKeyDown={(e) => { if (e.key === 'Enter') void save(d); if (e.key === 'Escape') setEditing(null); }} />
                  : <>{d.name}<button className="mono-iconbtn xs" aria-label="Rename device" onClick={() => { setEditing(d.id); setName(d.name); }}><Pencil size={12} /></button></>}
                {d.current && <span className="badge current">This device</span>}
              </div>
              <div className="device-sub">
                {d.online ? 'Online now' : `Last seen ${relTime(d.lastSeenAt)}`} · {d.platform === 'web' ? 'Browser' : d.platform[0]!.toUpperCase() + d.platform.slice(1)} · v{d.appVersion}
              </div>
              {act?.route?.name === 'page' && !d.current && (
                <div className="device-open"><IconView icon={act.pageIcon} size={12} fallback={null} />Open: {act.pageTitle || 'Untitled'}{act.editing ? ' · editing' : ''}</div>
              )}
            </div>
            {!d.current && <Button size="sm" variant="ghost" icon={LogOut} onClick={() => void signOut(d)}>Sign out</Button>}
          </div>
        );
      })}
    </div>
  );
}

// ── Connected AI tools ──────────────────────────────────────────────────────
const TOOL_ICON: Record<AiAgentKind, React.ComponentType<{ size?: number; strokeWidth?: number }>> = {
  'claude-code': Terminal, codex: Code2, cursor: MousePointer2, 'gemini-cli': Terminal, 'claude-desktop': Monitor, other: Bot,
};

export function AiToolsSection() {
  const [tools, setTools] = useState<AiToolStatus[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [auto, setAuto] = useState(true);
  const [paths, setPaths] = useState<string | null>(null);
  const [hooks, setHooks] = useState<AiHookSettings | null>(null);
  const desktop = bridge.kind === 'tauri' && CAN.localAi;
  useEffect(() => {
    if (!desktop) { setTools([]); return; }
    void bridge.aiTools.detect().then(setTools).catch(() => setTools([]));
    void autoInstallEnabled().then(setAuto);
    void bridge.aiTools.hooksGet().then(setHooks).catch(() => setHooks(null));
  }, [desktop]);
  const saveHooks = async (next: AiHookSettings) => {
    const prev = hooks;
    setHooks(next);
    try {
      // Hooks reach the app through the local endpoint.
      if (next.enabled && !(await bridge.mcp.status()).enabled) await bridge.mcp.setEnabled(true);
      setTools(await bridge.aiTools.hooksSet(next));
    } catch (e) { setHooks(prev); toast.error(e instanceof Error ? e.message : String(e)); }
  };
  const run = async (tool: AiAgentKind, op: 'install' | 'remove') => {
    setBusy(tool);
    try {
      const res = op === 'install' ? await installTools([tool]) : await bridge.aiTools.uninstall([tool]);
      setTools((cur) => cur?.map((t) => res.find((r) => r.tool === t.tool) ?? t) ?? res);
      const r = res.find((x) => x.tool === tool);
      if (r?.error) toast.error(r.error);
      else toast.success(op === 'install' ? `Monolith is available in ${r?.label ?? tool}` : `Removed from ${r?.label ?? tool}`);
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };
  return (
    <>
      <div className="settings-sub">Connected AI tools</div>
      {!desktop && <p className="settings-p">Install into Claude Code, Codex, Cursor and others from the desktop app.</p>}
      {desktop && (
        <>
          <Row title="Auto-install for new AI tools" body="When Monolith finds a supported AI tool, it adds its skill and MCP connection automatically.">
            <Switch checked={auto} onChange={(v) => { setAuto(v); void setAutoInstall(v); }} />
          </Row>
          {hooks && (
            <>
              <Row title="Share what AI agents are working on" body="Shows when Claude Code, Codex or Gemini CLI is working, automatically and without using tokens. Updates as you prompt them.">
                <Switch checked={hooks.enabled} onChange={(v) => void saveHooks({ ...hooks, enabled: v })} />
              </Row>
              {hooks.enabled && (
                <Row title="What to show" body={hooks.share === 'summary' ? 'A short summary of your prompt. Links, emails, paths and anything secret-looking are removed.' : 'Only the project name, e.g. "Working in my-repo".'}>
                  <div className="segmented">
                    {([['summary', 'Prompt summary'], ['repo', 'Project only']] as const).map(([v, l]) => (
                      <button key={v} className={hooks.share === v ? 'active' : ''} onClick={() => void saveHooks({ ...hooks, share: v })}>
                        {hooks.share === v && <motion.span layoutId="hook-share-bg" className="segmented-bg" transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }} />}
                        <span>{l}</span>
                      </button>
                    ))}
                  </div>
                </Row>
              )}
            </>
          )}
          <div className="tool-list">
            {tools === null && <div className="form-note">Looking for AI tools…</div>}
            {tools?.map((t) => {
              const I = TOOL_ICON[t.tool] ?? Bot;
              return (
                <div key={t.tool} className={`tool-row ${t.detected ? '' : 'missing'}`}>
                  <span className="tool-icon"><I size={16} /></span>
                  <div className="tool-text">
                    <div className="tool-name">{t.label}
                      {t.installed ? <span className="tool-state ok"><Check size={11} /> Connected{t.skillVersion ? ` · skill ${t.skillVersion}` : ''}</span>
                        : t.detected ? <span className="tool-state">Detected</span> : <span className="tool-state dim">Not found</span>}
                    </div>
                    {t.installed && t.hooks === 'conflict' && <div className="form-note">{t.hooksNote ?? 'Automatic presence is off for this tool because of one of your settings.'}</div>}
                    {t.error && <div className="form-err">{t.error}</div>}
                    {t.configPaths.length > 0 && (
                      <button className="tool-paths-toggle" onClick={() => setPaths(paths === t.tool ? null : t.tool)}>
                        <ChevronRight size={12} style={{ transform: paths === t.tool ? 'rotate(90deg)' : undefined, transition: 'transform 200ms var(--ease-out)' }} /> Config files
                      </button>
                    )}
                    <AnimatePresence initial={false}>
                      {paths === t.tool && (
                        <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden' }}>
                          {t.configPaths.map((p) => <code key={p} className="tool-path selectable">{p}</code>)}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                  {t.installed ? (
                    <>
                      <Button size="sm" variant="ghost" icon={RotateCw} loading={busy === t.tool} onClick={() => void run(t.tool, 'install')}>Update</Button>
                      <button className="mono-iconbtn" aria-label={`Remove from ${t.label}`} onClick={() => void run(t.tool, 'remove')}><Trash2 size={14} /></button>
                    </>
                  ) : (
                    <Button size="sm" variant={t.detected ? 'primary' : 'secondary'} icon={Download} disabled={!t.detected} loading={busy === t.tool} onClick={() => void run(t.tool, 'install')}>Install</Button>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}
