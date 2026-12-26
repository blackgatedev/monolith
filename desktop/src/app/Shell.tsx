// The app shell: sidebar + titlebar + routed content, global shortcuts, and app-wide modals.
import { installAppFocus } from '@/lib/appFocus';
import { bridge, isWeb } from '@/lib/bridge';
import { lazy, Suspense, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { goBack, goForward, navigate, openSettings, setUi, toggleSidebar, useRoute, useSession, useUi, getState } from '@/store';
import { startSync, stopSync } from '@/lib/sync';
import { startMcpHost, stopMcpHost } from '@/lib/mcp-host';
import { Sidebar } from './Sidebar';
import { DragGhost } from './PageTree';
import { Titlebar } from './Titlebar';
import { Home } from './Home';
import { PageView } from './PageView';
import { Inbox } from './Inbox';
import { UniversalSearch, installRevealListener } from '@/search';
import { CreateSpaceModal, JoinSpaceModal } from './SpaceModals';
import { BrowseSpacesModal, CreateWorkspaceModal, JoinWorkspaceModal } from './workspace/WorkspaceModals';
import { ContinueCard } from './Handoff';
import { listenNotifyClicks } from '@/store/notifications';
import { runAutoInstall } from './aiTools';
import { selectWorkspaces, switchWorkspace } from '@/store';
import { openNew } from './actions';
import { useTemplatesUi } from '@/templates/store';
import { IcsImportHost } from '@/integrations/ics/ImportDialog';
import { loadGoogle } from './external';
import { OneDriveHost } from '@/integrations/onedrive/Host';
import { FeatureGate } from './FeatureGate';
import { installMarkdownDrop } from './dropImport';
import { useDiscord } from '@/integrations/discord/state';
import { CAN, usePhone } from '@/lib/platform';
import { PhoneTabs } from './PhoneNav';

const SpaceView = lazy(() => import('./SpaceView').then((m) => ({ default: m.SpaceView })));
const SettingsModal = lazy(() => import('./Settings').then((m) => ({ default: m.SettingsModal })));
const WorkspaceView = lazy(() => import('./workspace/WorkspaceView').then((m) => ({ default: m.WorkspaceView })));
const GitHubView = lazy(() => import('@/integrations/github/GitHubView'));
const DiscordView = lazy(() => import('@/integrations/discord/DiscordView'));
const DiscordHost = lazy(() => import('@/integrations/discord/DiscordHost'));
const GoWildView = lazy(() => import('@/integrations/gowild/GoWildView'));
const RobloxView = lazy(() => import('@/integrations/roblox/RobloxView'));

export const EASE = [0.22, 1, 0.36, 1] as const;

export function Shell({ entering }: { entering?: boolean }) {
  const session = useSession();
  const settingsOpen = useUi((u) => u.settingsOpen);
  const focusMode = useUi((u) => u.focusMode);
  const phone = usePhone();
  const sidebarOpen = useUi((u) => u.sidebarOpen);

  // background services
  useEffect(() => {
    if (session?.mode === 'cloud') startSync(); else stopSync();
    return () => stopSync();
  }, [session?.mode, session?.user.id]);
  // The MCP host answers AI tools on this computer (and, signed in, the server's): not on a phone.
  useEffect(() => { if (!CAN.localAi) return; startMcpHost(); return () => stopMcpHost(); }, []);
  useEffect(() => listenNotifyClicks(), []);
  useEffect(() => { installRevealListener(); installAppFocus(); }, []);
  useEffect(() => installMarkdownDrop(), []);
  useEffect(() => { if (session && CAN.localAi) void runAutoInstall(); }, [session?.user.id, session?.mode, session?.serverUrl]);
  useEffect(() => {
    if (!session) return;
    void loadGoogle().then((m) => { try { void m?.startGoogleSync?.(); } catch (e) { console.error(e); } });
    void import('@/integrations/ics').then((m) => m.startIcsSync()).catch((e) => console.error('[ics]', e));
    if (CAN.onedrive) void import('@/integrations/onedrive/engine').then((m) => m.startOneDriveSync()).catch((e) => console.error('[onedrive]', e));
  }, [session?.user.id]);
  useEffect(() => {
    if (!isWeb || !session) return;
    let dirty = true;
    const off = bridge.db.onChange(() => { dirty = true; });
    const timer = setInterval(() => {
      if (!dirty) return;
      dirty = false;
      void bridge.backup.create('auto').catch(() => { dirty = true; });
    }, 30 * 60_000);
    return () => { off(); clearInterval(timer); };
  }, [session?.user.id, session?.serverUrl]);

  useShortcuts();

  return (
    <motion.div
      className={`shell ${isWeb ? 'web-shell' : ''} ${focusMode ? 'focus-mode' : ''}`}
      initial="hidden" animate="shown"
      variants={{ hidden: {}, shown: { transition: { staggerChildren: 0.06, delayChildren: entering ? 0.12 : 0.02 } } }}
    >
      <Sidebar />
      {isWeb && sidebarOpen && !focusMode && <button className="web-sidebar-scrim" aria-label="Close navigation" onClick={toggleSidebar} />}
      <motion.main
        className="main"
        variants={{ hidden: { opacity: 0 }, shown: { opacity: 1, transition: { duration: 0.4 } } }}
      >
        <Titlebar />
        <div
          className="content"
          onScrollCapture={(e) => {
            const main = e.currentTarget.parentElement;
            const scrolled = String((e.target as HTMLElement).scrollTop > 4);
            if (main && main.dataset.scrolled !== scrolled) main.dataset.scrolled = scrolled;
          }}
        ><Routed /></div>
        {phone && <PhoneTabs />}
      </motion.main>
      <DragGhost />
      <UniversalSearch />
      <TemplateHost />
      <IcsImportHost />
      <CreateSpaceModal />
      <JoinSpaceModal />
      <CreateWorkspaceModal />
      <JoinWorkspaceModal />
      <BrowseSpacesModal />
      <ContinueCard />
      {CAN.onedrive && <OneDriveHost />}
      {CAN.discord && <DiscordHostSlot />}
      {settingsOpen && <Suspense fallback={null}><SettingsModal /></Suspense>}
    </motion.div>
  );
}

function Routed() {
  const route = useRoute();
  const session = useSession();
  const sessionKey = JSON.stringify([session?.mode, session?.serverUrl, session?.user.id]);
  const key = route.name === 'page' ? `page:${route.id}` : route.name === 'space' ? `space:${route.id}` : route.name === 'workspace' ? `ws:${route.id}` : route.name;
  useEffect(() => { document.querySelector<HTMLElement>('.main')?.setAttribute('data-scrolled', 'false'); }, [key]);
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.div
        key={key}
        className="route"
        initial={{ opacity: 0, transform: 'translateY(8px)' }}
        animate={{ opacity: 1, transform: 'translateY(0px)' }}
        exit={{ opacity: 0, transition: { duration: 0.14 } }}
        transition={{ duration: 0.32, ease: EASE }}
      >
        {route.name === 'home' && <Home />}
        {route.name === 'page' && <PageView id={route.id} />}
        {route.name === 'inbox' && <Inbox />}
        {route.name === 'space' && <Suspense fallback={null}><SpaceView id={route.id} tab={route.tab} /></Suspense>}
        {route.name === 'settings' && <SettingsRedirect tab={route.tab} />}
        {route.name === 'workspace' && <Suspense fallback={null}><WorkspaceView id={route.id} tab={route.tab} /></Suspense>}
        {route.name === 'github' && <FeatureGate feature="github" title="GitHub"><Suspense fallback={null}><GitHubView /></Suspense></FeatureGate>}
        {route.name === 'discord' && CAN.discord && <Suspense fallback={null}><DiscordView /></Suspense>}
        {route.name === 'gowild' && <Suspense fallback={null}><GoWildView key={sessionKey} /></Suspense>}
        {route.name === 'roblox' && <FeatureGate feature="roblox" title="Roblox analytics"><Suspense fallback={null}><RobloxView key={sessionKey} insight={route.insight} /></Suspense></FeatureGate>}
      </motion.div>
    </AnimatePresence>
  );
}

/** Discord's app-level pieces (task dialog) load only once the panel has been opened this session. */
function DiscordHostSlot() {
  const active = useDiscord((s) => s.clientLoaded || !!s.task);
  return active ? <Suspense fallback={null}><DiscordHost /></Suspense> : null;
}

function SettingsRedirect({ tab }: { tab?: string }) {
  useEffect(() => { openSettings(tab); goBack(); }, [tab]);
  return null;
}

export const SHORTCUTS: { keys: string; label: string }[] = [
  { keys: 'Ctrl Space', label: 'Search and commands' },
  { keys: 'Ctrl P', label: 'Quick open a page' },
  { keys: 'Ctrl N', label: 'New page' },
  { keys: 'Ctrl \\', label: 'Toggle sidebar' },
  { keys: 'Ctrl [', label: 'Back' },
  { keys: 'Ctrl ]', label: 'Forward' },
  { keys: 'Ctrl ,', label: 'Settings' },
  { keys: 'Ctrl Shift H', label: 'Go home' },
  { keys: 'Ctrl Shift I', label: 'Open inbox' },
  { keys: 'Ctrl Shift L', label: 'Focus mode (hide all chrome)' },
  { keys: 'Ctrl 1…9', label: 'Switch workspace (1 = Personal)' },
  { keys: 'Alt ← / Alt →', label: 'Back / forward' },
];

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (e.altKey && !mod && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const t = e.target as HTMLElement;
        if (t.closest('input, textarea, [contenteditable="true"]')) return;
        e.preventDefault(); (e.key === 'ArrowLeft' ? goBack : goForward)(); return;
      }
      if (!mod) return;
      const ui = getState().ui;
      if (!e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key) && !ui.searchOpen) {
        const n = Number(e.key);
        const list = selectWorkspaces(getState());
        if (n === 1) { e.preventDefault(); switchWorkspace(null); }
        else if (list[n - 2]) { e.preventDefault(); switchWorkspace(list[n - 2]!.id); }
        return;
      }
      if ((e.code === 'Space' || e.key === ' ') && !e.shiftKey && !e.altKey) { e.preventDefault(); setUi({ searchOpen: !ui.searchOpen, paletteMode: 'all' }); }
      else if (k === 'p' && !e.shiftKey) { e.preventDefault(); setUi({ searchOpen: !ui.searchOpen, paletteMode: 'pages' }); }
      else if (k === 'n' && !e.shiftKey) { e.preventDefault(); void openNew(); }
      else if (e.key === '\\') { e.preventDefault(); toggleSidebar(); }
      else if (e.key === '[') { e.preventDefault(); goBack(); }
      else if (e.key === ']') { e.preventDefault(); goForward(); }
      else if (e.key === ',') { e.preventDefault(); openSettings(); }
      else if (e.shiftKey && k === 'h') { e.preventDefault(); navigate({ name: 'home' }); }
      else if (e.shiftKey && k === 'i') { e.preventDefault(); navigate({ name: 'inbox' }); }
      else if (e.shiftKey && k === 'l') { e.preventDefault(); setUi({ focusMode: !ui.focusMode }); }
    };
    // mouse back/forward buttons
    const onMouse = (e: MouseEvent) => { if (e.button === 3) { e.preventDefault(); goBack(); } else if (e.button === 4) { e.preventDefault(); goForward(); } };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mouseup', onMouse);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mouseup', onMouse); };
  }, []);
}

// The gallery (templates, KaTeX, MCP tool data) loads the first time it's opened, not at startup.
const TemplateGallery = lazy(() => import('@/templates/TemplateGallery').then((m) => ({ default: m.TemplateGallery })));
function TemplateHost() {
  const open = useTemplatesUi((t) => !!t.gallery || !!t.saving);
  const [seen, setSeen] = useState(false);
  useEffect(() => { if (open) setSeen(true); }, [open]);
  return seen || open ? <Suspense fallback={null}><TemplateGallery /></Suspense> : null;
}
