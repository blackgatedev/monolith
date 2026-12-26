// Sidebar: brand, primary nav, pinned, spaces with page trees, user menu. Resizable + collapsible.
// Phone layout: the same content as a drawer that slides in over the page (opened from the tab bar's
// "Browse" or by a swipe from the left edge, closed by a tap outside, a swipe back or by going somewhere).
import { lazy, memo, Suspense, useCallback, useEffect, useId, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Home as HomeIcon, Inbox as InboxIcon, Search, Plus, ChevronDown, Settings, Archive, LogOut, UserPlus, PanelLeftClose, Pin, PinOff, KeyRound, Compass, Cloud, Lock, MoreHorizontal, ArrowUp, ArrowDown, Table2, Plane, Gamepad2 } from 'lucide-react';
import type { WorkspaceFeature } from '@monolith/shared';
import { FEATURE_DISABLED_HINT, useFeature } from '@/lib/features';
import { toast } from '@/ui/Toast';
import { navigate, openSettings, setUi, toggleSidebar, useActiveWorkspaceId, useRoute, useSession, useSettings, useStore, useUi, usePage, useWorkspaceSpaces, getState, selectSettings, updateSettings } from '@/store';
import { logout } from '@/lib/api';
import { IconView } from '@/ui/IconView';
import { Avatar } from '@/ui/Avatar';
import { Tooltip } from '@/ui/Tooltip';
import { useMenu, type MenuItem } from '@/ui/Popover';
import { useContextMenu } from '@/ui/ContextMenu';
import { beginReorder, moveInList, reorderKey, stepInList, useReorderRow } from '@/ui/reorder';
import { pageMenuItems } from './PageMenu';
import { togglePin } from './actions';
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
import { CAN, IS_TOUCH, usePhone } from '@/lib/platform';
import { useEdgeSwipe } from './PhoneNav';

const DiscordSidebar = lazy(() => import('@/integrations/discord/DiscordSidebar'));

const MIN_W = 220, MAX_W = 360;
const EASE = [0.22, 1, 0.36, 1] as const;

export function Sidebar() {
  return usePhone() ? <Drawer /> : <DesktopSidebar />;
}

function DesktopSidebar() {
  const open = useUi((u) => u.sidebarOpen);
  const focus = useUi((u) => u.focusMode);
  const width = useUi((u) => u.sidebarWidth);
  const [dragW, setDragW] = useState<number | null>(null);
  const w = dragW ?? width;
  const shown = open && !focus;

  return (
    <motion.aside
      className="sidebar"
      data-open={shown || undefined}
      initial={false}
      animate={{ width: shown ? w : 0 }}
      transition={dragW !== null ? { duration: 0 } : { duration: 0.32, ease: EASE }}
    >
      <motion.div
        className="sb-inner" style={{ width: w }}
        variants={{ hidden: { opacity: 0, x: -18 }, shown: { opacity: 1, x: 0, transition: { duration: 0.56, ease: EASE } } }}
      >
        <SidebarBody />
      </motion.div>
      {shown && <ResizeHandle width={width} onDrag={setDragW} />}
    </motion.aside>
  );
}

/** What the sidebar holds, in both of its forms. */
function SidebarBody({ drawer }: { drawer?: boolean }) {
  // Discord mode: the whole sidebar swaps to Discord's navigation while the Discord route is open.
  const discordRoute = useRoute().name === 'discord';
  const discordAllowed = useFeature('discord');
  const discordEnabled = useDiscord((s) => s.prefs.enabled);
  const discordMode = CAN.discord && discordRoute && discordAllowed && discordEnabled;
  return (
    <AnimatePresence initial={false} mode="popLayout">
      {discordMode ? (
        <motion.div key="discord" className="sb-mode" initial={{ x: 48, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 48, opacity: 0 }} transition={{ duration: 0.32, ease: EASE }}>
          <Suspense fallback={null}><DiscordSidebar /></Suspense>
        </motion.div>
      ) : (
        <motion.div key="monolith" className="sb-mode" initial={{ x: -48, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: -48, opacity: 0 }} transition={{ duration: 0.32, ease: EASE }}>
          <div className="sb-top" data-tauri-drag-region>
            <WorkspaceSwitcher />
            {!drawer && (
              <Tooltip content="Hide sidebar" shortcut="Ctrl \">
                <button className="mono-iconbtn sb-collapse" onClick={toggleSidebar} aria-label="Hide sidebar"><PanelLeftClose size={16} strokeWidth={1.6} /></button>
              </Tooltip>
            )}
          </div>
          <PrimaryNav drawer={drawer} />
          <WorkspaceScoped>
            <PinnedSection />
            <SpacesSection />
          </WorkspaceScoped>
          <UserFooter />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/**
 * The sidebar's phone form. It stays mounted while closed (the page tree keeps its scroll position and
 * open folders) but is inert there, so nothing in it can be focused or tapped through the page.
 */
function Drawer() {
  const open = useUi((u) => u.drawerOpen);
  const close = useCallback(() => setUi({ drawerOpen: false }), []);
  const aside = useRef<HTMLElement>(null);
  // Going anywhere closes it: the drawer is how you get somewhere, not a place to stay.
  const routeKey = useStore((s) => JSON.stringify(s.route));
  const overlays = useUi((u) => u.searchOpen || u.settingsOpen);
  useEffect(() => { setUi({ drawerOpen: false }); }, [routeKey, overlays]);
  useEffect(() => () => setUi({ drawerOpen: false }), []);
  useEffect(() => {
    const el = aside.current;
    if (!el) return;
    if (open) el.removeAttribute('inert'); else el.setAttribute('inert', '');
  }, [open]);
  useEdgeSwipe();

  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.div
            key="scrim" className="drawer-scrim" aria-hidden
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.2 } }} transition={{ duration: 0.24 }}
            onClick={close}
          />
        )}
      </AnimatePresence>
      <motion.aside
        ref={aside}
        className="sidebar drawer"
        data-open={open || undefined}
        aria-hidden={!open}
        initial={false}
        animate={{ x: open ? '0%' : '-104%' }}
        transition={{ duration: open ? 0.36 : 0.26, ease: EASE }}
        drag={open ? 'x' : false} dragDirectionLock dragConstraints={{ left: 0, right: 0 }} dragElastic={{ left: 0.9, right: 0 }}
        onDragEnd={(_, info) => { if (info.offset.x < -64 || info.velocity.x < -480) close(); }}
      >
        <div className="sb-inner"><SidebarBody drawer /></div>
      </motion.aside>
    </>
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

const PrimaryNav = memo(function PrimaryNav({ drawer }: { drawer?: boolean }) {
  const route = useRoute();
  const count = useStore((s) => inboxCount(s.records));
  const unread = useNotifications((s) => s.unread);
  return (
    <nav className="sb-nav">
      {/* The drawer sits beside a tab bar that already has Home, Inbox and Search. */}
      {!drawer && <NavItem icon={HomeIcon} label="Home" active={route.name === 'home'} onClick={() => navigate({ name: 'home' })} />}
      {!drawer && <NavItem icon={InboxIcon} label="Inbox" active={route.name === 'inbox'} onClick={() => navigate({ name: 'inbox' })} badge={unread + count || undefined} />}
      {!drawer && <SearchTrigger />}
      <MoreNav />
    </nav>
  );
});

function MoreNav() {
  const route = useRoute();
  const oneDriveOpen = useOneDrive((s) => s.browserOpen);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hovered || pinned;
  const close = () => { setHovered(false); setPinned(false); };

  return (
    <div className="sb-more" data-open={open}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHovered(true); }}
      onPointerLeave={(e) => {
        if (e.currentTarget.querySelector('.sb-more-panel :focus-visible')) setPinned(true);
        setHovered(false);
      }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) close(); }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        e.stopPropagation();
        trigger.current?.focus();
        close();
      }}
    >
      <NavItem ref={trigger} icon={MoreHorizontal} label="More" active={!open && (oneDriveOpen || route.name === 'github' || route.name === 'gowild' || route.name === 'roblox')}
        aria-expanded={open} aria-controls={id} hint={<ChevronDown className="sb-more-chevron" size={14} />}
        onClick={() => { if (pinned) close(); else setPinned(true); }} />
      <div id={id} className="sb-more-panel" inert={!open} onClick={(e) => {
        if (!(e.target instanceof Element) || !e.target.closest('button:not([aria-disabled="true"])')) return;
        if (e.currentTarget.contains(document.activeElement)) trigger.current?.focus();
        close();
      }}>
        <div className="sb-more-items">
          {CAN.onedrive && <OneDriveNav />}
          <GatedNavItem feature="github" icon={GithubIcon} label="GitHub" active={route.name === 'github'} onClick={() => navigate({ name: 'github', path: '' })} />
          {CAN.discord && <DiscordNav />}
          <NavItem icon={Plane} label="GoWild" active={route.name === 'gowild'} onClick={() => navigate({ name: 'gowild' })} />
          <GatedNavItem feature="roblox" icon={Gamepad2} label="Roblox" active={route.name === 'roblox'} onClick={() => navigate({ name: 'roblox' })} />
        </div>
      </div>
    </div>
  );
}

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
  const on = useFeature('onedrive');
  if (!on) return <GatedNavItem feature="onedrive" icon={Cloud} label="OneDrive" onClick={() => {}} />;
  // The tooltip wraps the nav button itself (no wrapper element), so the row is laid out and highlighted
  // exactly like every other primary-nav item.
  return (
    <Tooltip content="Open files from OneDrive and SharePoint" side="right">
      <NavItem icon={Cloud} label="OneDrive" active={open} onClick={() => openOneDriveBrowser()} />
    </Tooltip>
  );
}

/**
 * A primary-nav item for an integration the active workspace can switch off (WorkspaceRecord.features).
 * Off: stays visible, dimmed with a lock and "Disabled by your workspace admin", instead of vanishing.
 */
export function GatedNavItem({ feature, ...p }: { feature: WorkspaceFeature } & NavItemProps) {
  const on = useFeature(feature);
  if (on) return <NavItem {...p} />;
  return (
    <Tooltip content={FEATURE_DISABLED_HINT} side="right">
      <NavItem {...p} off active={false} aria-disabled hint={<Lock size={12} className="sb-item-lock" aria-label={FEATURE_DISABLED_HINT} />}
        onClick={() => toast(`${p.label} is turned off in this workspace. ${FEATURE_DISABLED_HINT}.`)} />
    </Tooltip>
  );
}

type NavItemProps = {
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; label: string; active?: boolean; onClick: () => void; badge?: number; hint?: React.ReactNode;
  /** Dimmed (feature switched off by the workspace). Same geometry and highlight as every other item. */
  off?: boolean;
  ref?: React.Ref<HTMLButtonElement>;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'className' | 'children'>;

/** The one primary-nav row. Every sidebar nav entry (built-in or integration) renders through this. */
function NavItem({ icon: I, label, active, onClick, badge, hint, off, ref, ...rest }: NavItemProps) {
  return (
    <button {...rest} ref={ref} className={`sb-item${active ? ' active' : ''}${off ? ' off' : ''}`} aria-current={active ? 'page' : undefined} onClick={onClick}>
      <I size={17} strokeWidth={1.6} />
      <span className="sb-item-label">{label}</span>
      {badge !== undefined && <span className="sb-badge">{badge > 99 ? '99+' : badge}</span>}
      {hint}
    </button>
  );
}

/** Pinned page ids that can be shown (live, not templates), in the user's order. */
function useVisiblePins(): string[] {
  const pinned = useSettings()?.pinned;
  const key = useStore((s) => (pinned ?? []).filter((id) => { const r = s.records.get(id); return r?.type === 'page' && !r.deleted && !r.isTemplate; }).join('\n'));
  return key ? key.split('\n') : [];
}

/** Reorder pins: `next` is the full pinned list (hidden ids keep their slots). */
function savePins(next: string[]) {
  const cur = selectSettings(getState())?.pinned;
  if (cur && cur.join('\n') === next.join('\n')) return;
  void updateSettings({ pinned: next });
}

function PinnedSection() {
  const visible = useVisiblePins();
  if (!visible.length) return null;
  return (
    <section className="sb-section" aria-label="Pinned">
      <div className="sb-section-head"><span>Pinned</span></div>
      <div role="list">
        {visible.map((id) => <PinnedRow key={id} id={id} visible={visible} />)}
      </div>
    </section>
  );
}

const PinnedRow = memo(function PinnedRow({ id, visible }: { id: string; visible: string[] }) {
  const page = usePage(id);
  const active = useStore((s) => s.route.name === 'page' && s.route.id === id);
  const drag = useReorderRow('pins', id);
  const menu = useMenu();
  const cm = useContextMenu();
  const more = useRef<HTMLButtonElement>(null);
  if (!page || page.deleted || page.isTemplate) return null;
  const all = () => selectSettings(getState())?.pinned ?? [];
  const items = (): MenuItem[] => [
    { id: 'unpin', label: 'Unpin', icon: PinOff, onSelect: () => togglePin(id) },
    ...(visible.length > 1 ? [
      { id: 'up', label: 'Move up', icon: ArrowUp, hint: 'Alt ↑', disabled: visible[0] === id, onSelect: () => { const n = stepInList(all(), visible, id, -1); if (n) savePins(n); } },
      { id: 'down', label: 'Move down', icon: ArrowDown, hint: 'Alt ↓', disabled: visible[visible.length - 1] === id, onSelect: () => { const n = stepInList(all(), visible, id, 1); if (n) savePins(n); } },
    ] : []),
    ...pageMenuItems(page).filter((x) => x.id !== 'pin' && x.id !== 'full' && x.id !== 'font').map((x, i) => (i === 0 ? { ...x, separatorBefore: true } : x)),
  ];
  return (
    <motion.div layout="position" transition={{ duration: 0.2, ease: EASE }} role="listitem">
      <div
        className={`sb-row pin-row ${active ? 'active' : ''} ${drag}`}
        data-reorder-group="pins" data-reorder-id={id}
        role="link" tabIndex={0} aria-current={active ? 'page' : undefined}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        style={{ paddingLeft: 12, ['--indent' as string]: '12px' }}
        onPointerDown={(e) => beginReorder(e, { group: 'pins', id, onDrop: (d, t, pos) => savePins(moveInList(all(), d, t, pos)) })}
        onClick={() => navigate({ name: 'page', id })}
        onKeyDown={(e) => {
          if (reorderKey(e, 'pins', id, (dir) => { const n = stepInList(all(), visible, id, dir); if (n) savePins(n); })) return;
          if (e.key === 'Enter') navigate({ name: 'page', id });
          else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); togglePin(id); }
        }}
        onContextMenu={cm.onContextMenu}
      >
        <span className="sb-row-icon"><IconView icon={page.icon} size={16} fallback={page.kind === 'database' ? Table2 : Pin} /></span>
        <span className="sb-row-title">{page.title || 'Untitled'}</span>
        <span className="sb-row-actions">
          <Tooltip content="Unpin">
            <button className="mono-iconbtn xs" aria-label={`Unpin ${page.title || 'Untitled'}`} onClick={(e) => { e.stopPropagation(); togglePin(id); }}><PinOff size={13} /></button>
          </Tooltip>
          <button ref={more} className="mono-iconbtn xs" aria-label="Pin options" onClick={(e) => { e.stopPropagation(); more.current && menu.open(more.current); }}><MoreHorizontal size={14} /></button>
        </span>
      </div>
      {menu.isOpen && menu.render(items())}
      {cm.isOpen && cm.render(items())}
    </motion.div>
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
  const phone = usePhone();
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
        ...(IS_TOUCH || phone ? [] : [{ id: 'tour', label: 'Watch the tour', icon: Compass, onSelect: () => void import('@/onboarding').then((m) => m.startDemoTour()) }]),
        { id: 'out', label: 'Sign out', icon: LogOut, separatorBefore: true, onSelect: () => void onSignOut() },
      ], 'top-start')}
    </div>
  );
}
