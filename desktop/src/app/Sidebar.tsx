// Sidebar: brand, primary nav, pinned, spaces with page trees, user menu. Resizable + collapsible.
import { lazy, memo, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Home as HomeIcon, Inbox as InboxIcon, Search, Plus, ChevronDown, Settings, Archive, LogOut, UserPlus, PanelLeftClose, Pin, KeyRound, Compass, Cloud, Lock } from 'lucide-react';
import type { WorkspaceFeature } from '@monolith/shared';
import { FEATURE_DISABLED_HINT, useFeature } from '@/lib/features';
import { toast } from '@/ui/Toast';
import { navigate, openSettings, setUi, toggleSidebar, useActiveWorkspaceId, useRoute, useSession, useSettings, useStore, useUi, usePage, useWorkspaceSpaces, getState } from '@/store';
import { logout } from '@/lib/api';
import { IconView } from '@/ui/IconView';
import { Avatar } from '@/ui/Avatar';
import { Tooltip } from '@/ui/Tooltip';
import { useMenu } from '@/ui/Popover';
import { Kbd } from '@/ui/Button';
import { WorkspaceSwitcher, WorkspaceScoped } from './workspace/WorkspaceSwitcher';
import { SearchTrigger } from '@/search';
import { useNotifications } from '@/store/notifications';
import { SpaceNode } from './PageTree';
import { inboxCount } from './tasks';
import { confirm } from '@/ui/Modal';
import { openOneDriveBrowser, useOneDrive } from '@/integrations/onedrive/state';
import { GithubIcon } from '@/integrations/github/icon';
import { DiscordIcon } from '@/integrations/discord/icon';
import { loadDiscordPrefs, selectBadge, useDiscord } from '@/integrations/discord/state';

const DiscordSidebar = lazy(() => import('@/integrations/discord/DiscordSidebar'));

const MIN_W = 220, MAX_W = 360;
const EASE = [0.22, 1, 0.36, 1] as const;

export function Sidebar() {
  const open = useUi((u) => u.sidebarOpen);
  const focus = useUi((u) => u.focusMode);
  const width = useUi((u) => u.sidebarWidth);
  const [dragW, setDragW] = useState<number | null>(null);
  const w = dragW ?? width;
  const shown = open && !focus;
  // Discord mode: the whole sidebar swaps to Discord's navigation while the Discord route is open.
  const discordRoute = useRoute().name === 'discord';
  const discordAllowed = useFeature('discord');
  const discordEnabled = useDiscord((s) => s.prefs.enabled);
  const discordMode = discordRoute && discordAllowed && discordEnabled;

  return (
    <motion.aside
      className="sidebar"
      initial={false}
      animate={{ width: shown ? w : 0 }}
      transition={dragW !== null ? { duration: 0 } : { duration: 0.32, ease: EASE }}
    >
      <motion.div
        className="sb-inner" style={{ width: w }}
        variants={{ hidden: { opacity: 0, x: -18 }, shown: { opacity: 1, x: 0, transition: { duration: 0.56, ease: EASE } } }}
      >
        <AnimatePresence initial={false} mode="popLayout">
          {discordMode ? (
            <motion.div key="discord" className="sb-mode" initial={{ x: 48, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 48, opacity: 0 }} transition={{ duration: 0.32, ease: EASE }}>
              <Suspense fallback={null}><DiscordSidebar /></Suspense>
            </motion.div>
          ) : (
            <motion.div key="monolith" className="sb-mode" initial={{ x: -48, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: -48, opacity: 0 }} transition={{ duration: 0.32, ease: EASE }}>
              <div className="sb-top" data-tauri-drag-region>
                <WorkspaceSwitcher />
                <Tooltip content="Hide sidebar" shortcut="Ctrl \">
                  <button className="mono-iconbtn sb-collapse" onClick={toggleSidebar} aria-label="Hide sidebar"><PanelLeftClose size={16} strokeWidth={1.6} /></button>
                </Tooltip>
              </div>
              <PrimaryNav />
              <WorkspaceScoped>
                <PinnedSection />
                <SpacesSection />
              </WorkspaceScoped>
              <UserFooter />
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
      {shown && <ResizeHandle width={width} onDrag={setDragW} />}
    </motion.aside>
  );
}

function ResizeHandle({ width, onDrag }: { width: number; onDrag: (w: number | null) => void }) {
  const onPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
    let last = width;
    const move = (ev: PointerEvent) => { last = Math.min(MAX_W, Math.max(MIN_W, width + ev.clientX - startX)); onDrag(last); };
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing');
      setUi({ sidebarWidth: last }); onDrag(null);
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
  };
  return <div className="sb-resize" onPointerDown={onPointerDown} onDoubleClick={() => setUi({ sidebarWidth: 264 })} title="Drag to resize" />;
}

const PrimaryNav = memo(function PrimaryNav() {
  const route = useRoute();
  const count = useStore((s) => inboxCount(s.records));
  const unread = useNotifications((s) => s.unread);
  return (
    <nav className="sb-nav">
      <NavItem icon={HomeIcon} label="Home" active={route.name === 'home'} onClick={() => navigate({ name: 'home' })} />
      <NavItem icon={InboxIcon} label="Inbox" active={route.name === 'inbox'} onClick={() => navigate({ name: 'inbox' })} badge={unread + count || undefined} />
      <SearchTrigger />
      <OneDriveNav />
      <GatedNavItem feature="github" icon={GithubIcon} label="GitHub" active={route.name === 'github'} onClick={() => navigate({ name: 'github', path: '' })} />
      <DiscordNav />
    </nav>
  );
});

function DiscordNav() {
  const enabled = useDiscord((s) => s.prefs.enabled);
  const { mentions, unread } = useDiscord(useShallowBadge);
  // Prefs are one kv read; deferred so they never sit on the startup path.
  useEffect(() => { const t = setTimeout(() => void loadDiscordPrefs(), 400); return () => clearTimeout(t); }, []);
  if (!enabled) return null;
  return (
    <GatedNavItem feature="discord" icon={DiscordIcon} label="Discord" onClick={() => navigate({ name: 'discord' })}
      badge={mentions || undefined} hint={!mentions && unread ? <span className="sb-discord-dot" aria-label="Unread" /> : undefined} />
  );
}
let badgeCache = { mentions: 0, unread: false };
function useShallowBadge(s: Parameters<typeof selectBadge>[0]) {
  const b = selectBadge(s);
  if (b.mentions !== badgeCache.mentions || b.unread !== badgeCache.unread) badgeCache = b;
  return badgeCache;
}

function OneDriveNav() {
  const open = useOneDrive((s) => s.browserOpen);
  if (!useFeature('onedrive')) return <GatedNavItem feature="onedrive" icon={Cloud} label="OneDrive" onClick={() => {}} />;
  return (
    <Tooltip content="Open files from OneDrive and SharePoint" side="right">
      <span><NavItem icon={Cloud} label="OneDrive" active={open} onClick={() => openOneDriveBrowser()} /></span>
    </Tooltip>
  );
}

/**
 * A primary-nav item for an integration the active workspace can switch off (WorkspaceRecord.features).
 * Off: stays visible, dimmed with a lock and "Disabled by your workspace admin", instead of vanishing.
 */
export function GatedNavItem({ feature, ...p }: { feature: WorkspaceFeature } & React.ComponentProps<typeof NavItem>) {
  const on = useFeature(feature);
  if (on) return <NavItem {...p} />;
  return (
    <Tooltip content={FEATURE_DISABLED_HINT} side="right">
      <span className="sb-item-off">
        <NavItem {...p} active={false} hint={<Lock size={12} className="sb-item-lock" aria-label={FEATURE_DISABLED_HINT} />}
          onClick={() => toast(`${p.label} is turned off in this workspace. ${FEATURE_DISABLED_HINT}.`)} />
      </span>
    </Tooltip>
  );
}

function NavItem({ icon: I, label, active, onClick, badge, hint }: {
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; label: string; active?: boolean; onClick: () => void; badge?: number; hint?: React.ReactNode;
}) {
  return (
    <button className={`sb-item ${active ? 'active' : ''}`} onClick={onClick}>
      <I size={17} strokeWidth={1.6} />
      <span className="sb-item-label">{label}</span>
      {badge !== undefined && <span className="sb-badge">{badge > 99 ? '99+' : badge}</span>}
      {hint}
    </button>
  );
}

function PinnedSection() {
  const pinned = useSettings()?.pinned;
  if (!pinned?.length) return null;
  return (
    <section className="sb-section">
      <div className="sb-section-head"><span>Pinned</span></div>
      {pinned.map((id) => <PinnedRow key={id} id={id} />)}
    </section>
  );
}

const PinnedRow = memo(function PinnedRow({ id }: { id: string }) {
  const page = usePage(id);
  const active = useStore((s) => s.route.name === 'page' && s.route.id === id);
  if (!page || page.deleted || page.isTemplate) return null;
  return (
    <button className={`sb-row ${active ? 'active' : ''}`} style={{ paddingLeft: 12 }} onClick={() => navigate({ name: 'page', id })}>
      <span className="sb-row-icon"><IconView icon={page.icon} size={16} fallback={Pin} /></span>
      <span className="sb-row-title">{page.title || 'Untitled'}</span>
    </button>
  );
});

function SpacesSection() {
  const ws = useActiveWorkspaceId();
  const spaces = useWorkspaceSpaces(ws);
  const menu = useMenu();
  const plus = useRef<HTMLButtonElement>(null);
  const cloud = useSession()?.mode === 'cloud';
  return (
    <section className="sb-section">
      <div className="sb-section-head">
        <span>Spaces</span>
        <Tooltip content="New space">
          <button ref={plus} className="mono-iconbtn sb-section-btn" aria-label="New space" onClick={() => plus.current && menu.open(plus.current)}><Plus size={15} strokeWidth={1.7} /></button>
        </Tooltip>
      </div>
      {spaces.map((s) => <SpaceNode key={s.id} id={s.id} />)}
      {!spaces.length && (
        <button className="sb-empty" onClick={() => setUi({ createSpaceOpen: true })}>
          <Plus size={14} strokeWidth={1.7} /> Create your first space
        </button>
      )}
      {menu.render([
        { id: 'new', label: 'Create a space', icon: Plus, onSelect: () => setUi({ createSpaceOpen: true }) },
        ...(ws ? [{ id: 'browse', label: 'Browse spaces', icon: Compass, onSelect: () => setUi({ browseSpacesOpen: true }) }] : []),
        { id: 'join', label: 'Join with invite code', icon: KeyRound, disabled: !cloud, hint: cloud ? undefined : 'Cloud only', onSelect: () => setUi({ joinSpaceOpen: true }) },
      ])}
      {ws && <button className="sb-row sb-browse" onClick={() => setUi({ browseSpacesOpen: true })} style={{ paddingLeft: 10 }}><span className="sb-row-icon"><Compass size={15} /></span><span className="sb-row-title">Browse spaces</span></button>}
    </section>
  );
}

function UserFooter() {
  const session = useSession();
  const menu = useMenu();
  const btn = useRef<HTMLButtonElement>(null);
  const onSignOut = useCallback(async () => {
    const local = getState().session?.mode === 'local';
    const ok = await confirm({
      title: 'Sign out?',
      body: local ? 'Your local spaces stay on this device and come back when you continue offline again.' : 'Unsynced changes stay on this device and sync next time you sign in.',
      confirm: 'Sign out',
    });
    if (ok) await logout();
  }, []);
  if (!session) return null;
  const u = session.user;
  return (
    <div className="sb-footer">
      <button ref={btn} className="sb-user" onClick={() => btn.current && menu.open(btn.current)}>
        <Avatar userId={u.id} name={u.name || u.username} assetId={u.avatarAssetId} size={28} />
        <span className="sb-user-text">
          <span className="sb-user-name">{u.name || u.username}</span>
        </span>
        <ChevronDown size={15} strokeWidth={1.6} className="sb-user-chev" />
      </button>
      {menu.render([
        { id: 'who', label: session.mode === 'cloud' ? `@${u.username}` : 'Local profile', disabled: true, section: u.email || undefined },
        { id: 'settings', label: 'Settings', icon: Settings, hint: 'Ctrl ,', separatorBefore: true, onSelect: () => openSettings('account') },
        { id: 'backups', label: 'Backups', icon: Archive, onSelect: () => openSettings('backups') },
        { id: 'join', label: 'Join a space', icon: UserPlus, disabled: session.mode !== 'cloud', onSelect: () => setUi({ joinSpaceOpen: true }) },
        { id: 'tour', label: 'Watch the tour', icon: Compass, onSelect: () => void import('@/onboarding').then((m) => m.startDemoTour()) },
        { id: 'out', label: 'Sign out', icon: LogOut, separatorBefore: true, onSelect: () => void onSignOut() },
      ], 'top-start')}
    </div>
  );
}
