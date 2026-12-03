// 40px custom titlebar: history, breadcrumb, sync pill, + New, window controls.
import { memo, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { relTime } from './format';
import { ArrowLeft, ArrowRight, Plus, PanelLeft, Minus, Square, X, Copy, ChevronRight, Cloud, CloudOff, RefreshCw, AlertTriangle, HardDrive, Check } from 'lucide-react';
import type { PageRecord } from '@monolith/shared';
import { bridge, isTauri } from '@/lib/bridge';
import { forceSync, useSyncStatus, useSyncStore } from '@/lib/sync';
import { goBack, goForward, navigate, openSettings, selectAncestors, toggleSidebar, useRoute, useStore, useUi, usePage, useSpace } from '@/store';
import { IconView } from '@/ui/IconView';
import { Tooltip } from '@/ui/Tooltip';
import { AvatarStack } from '@/ui/Avatar';
import { useShallow } from 'zustand/react/shallow';
import { openNew } from './actions';
import { PageMenuButton } from './PageMenu';
import { AiPill } from './ai/AiActivity';
import { DevicesButton } from './Handoff';
import { UpdateChip } from './UpdateChip';
import { useDiscord } from '@/integrations/discord/state';
import { DiscordIcon } from '@/integrations/discord/icon';

export function Titlebar() {
  const sidebarOpen = useUi((u) => u.sidebarOpen);
  const canBack = useStore((s) => s.back.length > 0);
  const canFwd = useStore((s) => s.forward.length > 0);
  const route = useRoute();

  const onDouble = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, a, input')) return;
    void bridge.win.toggleMaximize();
  };

  return (
    <header className="titlebar" data-tauri-drag-region onDoubleClick={onDouble}>
      <div className="tb-left">
        {!sidebarOpen && (
          <Tooltip content="Show sidebar" shortcut="Ctrl \"><button className="mono-iconbtn" onClick={toggleSidebar} aria-label="Show sidebar"><PanelLeft size={16} strokeWidth={1.6} /></button></Tooltip>
        )}
        <Tooltip content="Back" shortcut="Ctrl ["><button className="mono-iconbtn tb-nav" disabled={!canBack} onClick={goBack} aria-label="Back"><ArrowLeft size={16} strokeWidth={1.6} /></button></Tooltip>
        <Tooltip content="Forward" shortcut="Ctrl ]"><button className="mono-iconbtn tb-nav" disabled={!canFwd} onClick={goForward} aria-label="Forward"><ArrowRight size={16} strokeWidth={1.6} /></button></Tooltip>
        <Breadcrumb />
      </div>
      <div className="tb-drag" data-tauri-drag-region />
      <div className="tb-right">
        {route.name === 'page' && <Presence pageId={route.id} />}
        <AiPill />
        <DevicesButton />
        <UpdateChip />
        <SyncPill />
        {route.name === 'page' && <PageMenuButton id={route.id} />}
        <Tooltip content="New page" shortcut="Ctrl N">
          <button className="tb-new" onClick={() => void openNew()}><Plus size={15} strokeWidth={1.8} /><span>New</span></button>
        </Tooltip>
        {isTauri && <WindowControls />}
      </div>
    </header>
  );
}

const Breadcrumb = memo(function Breadcrumb() {
  const route = useRoute();
  if (route.name === 'page') return <PageCrumb id={route.id} />;
  if (route.name === 'space') return <SpaceCrumb id={route.id} />;
  if (route.name === 'workspace') return <WsCrumb id={route.id} />;
  if (route.name === 'discord') return <DiscordCrumb />;
  const label = route.name === 'home' ? 'Home' : route.name === 'inbox' ? 'Inbox' : route.name === 'github' ? 'GitHub' : 'Settings';
  return <nav className="crumbs"><span className="crumb current">{label}</span></nav>;
});

/** Discord › Server › #channel (from the page snapshot). */
function DiscordCrumb() {
  const snap = useDiscord((d) => d.snap);
  const dms = useDiscord((d) => d.dms);
  const cats = useDiscord((d) => (d.snap?.guildId ? d.channels[d.snap.guildId] : undefined));
  const parts: string[] = ['Discord'];
  if (snap?.loggedIn && snap.guildId) {
    if (snap.guildId === '@me') {
      parts.push('Direct messages');
      const dm = snap.channelId ? dms.find((d) => d.id === snap.channelId) : null;
      if (dm) parts.push(dm.name);
    } else {
      const g = snap.guilds.find((x) => x.id === snap.guildId);
      if (g) parts.push(g.name);
      const list = snap.categories.length ? snap.categories : cats ?? [];
      const ch = snap.channelId ? list.flatMap((c) => c.channels).find((c) => c.id === snap.channelId) : null;
      if (ch) parts.push(ch.kind === 'voice' || ch.kind === 'stage' ? ch.name : `#${ch.name}`);
    }
  }
  return (
    <nav className="crumbs">
      {parts.map((p, i) => (
        <span key={i} className="crumb-wrap">
          <span className={`crumb ${i === parts.length - 1 ? 'current' : ''}`}>{i === 0 && <DiscordIcon size={13} />}{p}</span>
          {i < parts.length - 1 && <ChevronRight size={12} className="crumb-sep" />}
        </span>
      ))}
    </nav>
  );
}

function WsCrumb({ id }: { id: string }) {
  const ws = useStore((s) => s.records.get(id));
  return <nav className="crumbs"><span className="crumb current"><IconView icon={ws?.type === 'workspace' ? ws.icon : null} size={14} fallback={null} />{ws?.type === 'workspace' ? ws.name : 'Workspace'}<span className="crumb muted">Settings</span></span></nav>;
}

function SpaceCrumb({ id }: { id: string }) {
  const space = useSpace(id);
  return <nav className="crumbs"><span className="crumb current"><IconView icon={space?.icon} size={14} />{space?.name ?? 'Space'}</span></nav>;
}

function PageCrumb({ id }: { id: string }) {
  const page = usePage(id);
  const ancestors = useStore(useShallow((s) => selectAncestors(s, id)));
  const space = useSpace(page?.spaceId);
  if (!page) return null;
  const mid: PageRecord[] = ancestors.length > 2 ? [ancestors[0]!, ancestors[ancestors.length - 1]!] : ancestors;
  return (
    <nav className="crumbs">
      {space && (
        <>
          <button className="crumb" onClick={() => navigate({ name: 'space', id: space.id })}><IconView icon={space.icon} size={14} fallback={null} />{space.name}</button>
          <ChevronRight size={12} className="crumb-sep" />
        </>
      )}
      {mid.map((a, i) => (
        <span key={a.id} className="crumb-wrap">
          {ancestors.length > 2 && i === 1 && <><span className="crumb muted">…</span><ChevronRight size={12} className="crumb-sep" /></>}
          <button className="crumb" onClick={() => navigate({ name: 'page', id: a.id })}><IconView icon={a.icon} size={14} fallback={null} />{a.title || 'Untitled'}</button>
          <ChevronRight size={12} className="crumb-sep" />
        </span>
      ))}
      <span className="crumb current"><IconView icon={page.icon} size={14} fallback={null} />{page.title || 'Untitled'}</span>
    </nav>
  );
}

function Presence({ pageId }: { pageId: string }) {
  const me = useStore((s) => s.session?.user.id);
  const users = useSyncStore(useShallow((s) => Object.values(s.presence).flat().filter((u) => u.pageId === pageId && u.userId !== me)));
  if (!users.length) return null;
  return <Tooltip content={`${users.map((u) => u.name).join(', ')} viewing`}><span className="tb-presence"><AvatarStack users={users.map((u) => ({ id: u.userId, name: u.name }))} size={20} /></span></Tooltip>;
}

function SyncPill() {
  const { state, pending, lastSyncAt } = useSyncStatus();
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 15_000); return () => clearInterval(t); }, []);
  const ago = lastSyncAt ? (Date.now() - lastSyncAt < 60_000 ? 'just now' : relTime(lastSyncAt).replace(' ago', '')) : '';
  const map = {
    synced: { I: Check, label: ago ? `Synced · ${ago}` : 'Synced', tip: 'Everything on this device is on your other devices too' },
    syncing: { I: RefreshCw, label: pending ? `Syncing ${pending}…` : 'Syncing…', tip: 'Sending and receiving changes' },
    offline: { I: CloudOff, label: pending ? `Offline · ${pending} pending` : 'Offline', tip: 'Changes are saved here and will sync when you’re back online' },
    error: { I: AlertTriangle, label: 'Sync issue', tip: 'Click to retry. Your changes are safe on this device.' },
    local: { I: HardDrive, label: 'On this device', tip: 'Local profile: nothing leaves this computer' },
  } as const;
  const m = map[state];
  return (
    <Tooltip content={m.tip}>
      <button
        data-tour="sync-pill"
        className={`sync-pill s-${state}`}
        onClick={() => (state === 'local' ? openSettings('sync') : state === 'synced' ? openSettings('sync') : void forceSync())}
      >
        {state === 'synced' ? <Cloud size={13} strokeWidth={1.8} /> : <m.I size={13} strokeWidth={1.8} className={state === 'syncing' ? 'mono-spin' : ''} />}
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span key={m.label} initial={{ opacity: 0, y: 5, filter: 'blur(2px)' }} animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }} exit={{ opacity: 0, y: -5, filter: 'blur(2px)', transition: { duration: 0.12 } }} transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}>{m.label}</motion.span>
        </AnimatePresence>
      </button>
    </Tooltip>
  );
}

function WindowControls() {
  const [max, setMax] = useState(false);
  useEffect(() => {
    // Resize events arrive per WM_SIZE (dozens/s while dragging); each isMaximized() is an IPC
    // round-trip on the native UI thread, so ask once after the resize settles.
    let t: ReturnType<typeof setTimeout> | null = null;
    let dead = false;
    const check = () => { t = null; void bridge.win.isMaximized().then((m) => { if (!dead) setMax(m); }).catch(() => {}); };
    check();
    const off = bridge.win.onResize(() => { if (t) clearTimeout(t); t = setTimeout(check, 150); });
    return () => { dead = true; if (t) clearTimeout(t); off(); };
  }, []);
  return (
    <div className="winctl">
      <button className="winbtn" onClick={() => void bridge.win.minimize()} aria-label="Minimize"><Minus size={15} strokeWidth={1.2} /></button>
      <button className="winbtn" onClick={() => void bridge.win.toggleMaximize()} aria-label={max ? 'Restore' : 'Maximize'}>
        {max ? <Copy size={12} strokeWidth={1.2} style={{ transform: 'scaleX(-1)' }} /> : <Square size={12} strokeWidth={1.2} />}
      </button>
      <button className="winbtn close" onClick={() => void bridge.win.close()} aria-label="Close"><X size={16} strokeWidth={1.2} /></button>
    </div>
  );
}
