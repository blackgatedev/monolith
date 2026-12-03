// Discord webview controller (desktop). Loaded lazily with the Discord view/sidebar.
//
// * Placement: the native child webview sits over the `.dsc-stage` placeholder. Its rect (CSS px ×
//   devicePixelRatio = physical px, which also covers UI zoom) is re-sent on ResizeObserver, window
//   resize, DPI change, while the route transition settles, and by a cheap 500 ms check.
// * Visibility: shown only while the Discord route is open, the workspace allows it, nothing of
//   Monolith covers it, and it isn't popped out. Native child webviews always paint above the page, so
//   any Monolith overlay (palette, modal, menu, dialog) hides it until the overlay closes.
// * Leaving the route hides it (session, calls and notifications keep running) or unloads it when
//   "Keep Discord running in the background" is off.
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { isTauri, bridge } from '@/lib/bridge';
import { getState, navigate, selectActiveWorkspaceId, useStore } from '@/store';
import { featureAllowed } from '@/lib/features';
import { dinvoke, loadDiscordPrefs, useDiscord, type DSnapshot, type DiscordStatus, type DiscordTask } from './state';

interface Bounds { x: number; y: number; width: number; height: number }

const OVERLAY = [
  '.mono-modal-root', '.mono-popover', '.us-root', '.tg-root', '[role="dialog"]', '[role="menu"]', '[role="alertdialog"]',
].join(',');

let inited = false;
let stage: HTMLElement | null = null;
let ro: ResizeObserver | null = null;
let lastSent = '';
let shown = false;
let hiddenSent = false;
/** The page has finished its first load at least once: later visits show it immediately. */
let everLoaded = false;
let settleUntil = 0;
let raf = 0;
let poll = 0;
let overlayMo: MutationObserver | null = null;
let syncQueued = false;
/** One native call at a time: overlapping first opens would race to create the webview. */
let busy = false;
let again = false;

const routeOpen = () => getState().route.name === 'discord';
const featureOn = () => featureAllowed('discord', selectActiveWorkspaceId(getState()));

function measure(): Bounds | null {
  if (!stage || !stage.isConnected) return null;
  const r = stage.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return null;
  const d = window.devicePixelRatio || 1;
  return { x: r.left * d, y: r.top * d, width: r.width * d, height: r.height * d };
}

function wanted(): boolean {
  const s = useDiscord.getState();
  return routeOpen() && featureOn() && !!stage && !s.covered && !s.status.popped && s.prefs.enabled;
}

/** Reconcile native visibility/placement with the UI. Coalesced to one call per frame. */
export function sync() {
  if (!isTauri || syncQueued) return;
  syncQueued = true;
  requestAnimationFrame(() => { syncQueued = false; void runSync(); });
}

async function runSync() {
  if (busy) { again = true; return; }
  busy = true;
  try { await doSync(); } finally {
    busy = false;
    if (again) { again = false; sync(); }
  }
}

async function doSync() {
  const s = useDiscord.getState();
  if (wanted()) {
    const b = measure();
    if (!b) return;
    const key = `${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.width)},${Math.round(b.height)}`;
    const reveal = everLoaded || (s.status.created && !s.status.loading);
    hiddenSent = false;
    if (!reveal) {
      // First load: create/place it hidden; the view's loading state stays on top until it has painted.
      if (s.status.created && key === lastSent) return;
      lastSent = key;
      const st = await dinvoke<DiscordStatus>('discord_open', { bounds: b, show: false }).catch((e) => { console.error('[discord]', e); return null; });
      if (st) useDiscord.setState({ status: st });
      return;
    }
    if (!shown) {
      shown = true;
      everLoaded = true;
      lastSent = key;
      const st = await dinvoke<DiscordStatus>('discord_open', { bounds: b, show: true }).catch((e) => { console.error('[discord]', e); shown = false; return null; });
      if (st) useDiscord.setState({ status: st });
    } else if (key !== lastSent) {
      lastSent = key;
      void dinvoke('discord_bounds', { bounds: b }).catch(() => {});
    }
  } else if (s.status.created && !hiddenSent) {
    const unload = !routeOpen() && !s.prefs.keepAlive && !s.status.popped;
    shown = false;
    lastSent = '';
    hiddenSent = true;
    await dinvoke('discord_hide', { unload }).catch(() => {});
    if (unload) everLoaded = false;
  }
}

function settle(ms = 450) {
  settleUntil = performance.now() + ms;
  if (raf) return;
  const loop = () => {
    sync();
    raf = performance.now() < settleUntil ? requestAnimationFrame(loop) : 0;
  };
  raf = requestAnimationFrame(loop);
}

function checkOverlay() {
  const covered = routeOpen() && !!document.querySelector(OVERLAY);
  if (covered !== useDiscord.getState().covered) { useDiscord.setState({ covered }); sync(); }
}
let overlayQueued = false;
function queueOverlay() {
  if (overlayQueued) return;
  overlayQueued = true;
  requestAnimationFrame(() => { overlayQueued = false; checkOverlay(); });
}

function startWatching() {
  if (!overlayMo) {
    overlayMo = new MutationObserver(queueOverlay);
    overlayMo.observe(document.body, { childList: true, subtree: true });
  }
  if (!poll) poll = window.setInterval(() => { if (routeOpen()) sync(); }, 500);
  queueOverlay();
}
function stopWatching() {
  overlayMo?.disconnect();
  overlayMo = null;
  if (poll) { clearInterval(poll); poll = 0; }
  if (useDiscord.getState().covered) useDiscord.setState({ covered: false });
}

/** The view's placeholder element (null on unmount). */
export function attachStage(el: HTMLElement | null) {
  if (stage === el) return;
  ro?.disconnect();
  stage = el;
  if (el) {
    ro ??= new ResizeObserver(() => sync());
    ro.observe(el);
    startWatching();
    settle();
  }
  sync();
}

function applySnapshot(s: DSnapshot) {
  useDiscord.setState((st) => {
    const next: Partial<typeof st> = { snap: s };
    if (s.guildId === '@me' && s.dms.length) next.dms = s.dms;
    if (s.guildId && s.guildId !== '@me' && s.categories.length) next.channels = { ...st.channels, [s.guildId]: s.categories };
    // Follow navigation that happened inside Discord (links, notifications, keyboard).
    const prev = st.snap?.guildId ?? null;
    if (s.guildId !== prev) {
      if (s.guildId && s.guildId !== '@me') next.pane = { kind: 'guild', id: s.guildId };
      else if (s.guildId === '@me' && st.pane.kind === 'guild') next.pane = { kind: 'dms' };
    }
    return next;
  });
}

async function onNotification(n: { id: string; title: string; body: string; iconUrl: string | null }) {
  const { notificationPrefs, inQuietHours } = await import('@/store/notifications');
  const p = notificationPrefs();
  const win = getCurrentWebviewWindow();
  const focused = await win.isFocused().catch(() => false);
  const visible = await win.isVisible().catch(() => true);
  if (focused && visible && routeOpen() && !useDiscord.getState().covered) return; // already looking at Discord
  if (focused && visible) {
    if (!p.inApp) return;
    const { toast } = await import('@/ui/Toast');
    toast.notice({ title: n.title || 'Discord', body: n.body, actorName: null, avatarAssetId: null, agentLabel: 'Discord', accent: 'default', onClick: () => openNotification(n.id) });
    return;
  }
  if (!p.desktop || inQuietHours(p.quietHours)) return;
  await bridge.notify.show({
    id: n.id, title: n.title || 'Discord', body: n.body, avatarUrl: n.iconUrl, agentLabel: 'Discord',
    accent: 'default', actionLabel: 'Open', target: null, sound: p.sound, durationMs: 30_000,
  }, { respectFocus: p.respectFocusAssist }).catch(() => null);
}

export function openNotification(id: string) {
  navigate({ name: 'discord' });
  void dinvoke('discord_notification_clicked', { id }).catch(() => {});
}

/** Wire events once (first visit). Listeners stay for the session so the badge keeps updating. */
export function initDiscord() {
  if (inited || !isTauri) return;
  inited = true;
  void loadDiscordPrefs().then(sync);
  const w = getCurrentWebviewWindow();
  void w.listen<DiscordStatus>('discord://status', (e) => {
    const was = useDiscord.getState().status;
    useDiscord.setState({ status: e.payload });
    if (e.payload.created && !e.payload.loading) everLoaded = true;
    if (!e.payload.created) { shown = false; lastSent = ''; everLoaded = false; hiddenSent = false; }
    if (was.popped !== e.payload.popped) { shown = false; lastSent = ''; hiddenSent = false; }
    sync();
  });
  void w.listen<DSnapshot>('discord://snapshot', (e) => applySnapshot(e.payload));
  void w.listen<{ id: string; title: string; body: string; iconUrl: string | null }>('discord://notification', (e) => { void onNotification(e.payload); });
  void w.listen<DiscordTask>('discord://task', (e) => useDiscord.setState({ task: e.payload }));
  void dinvoke<DiscordStatus>('discord_status').then((st) => { useDiscord.setState({ status: st }); if (st.created && !st.loading) everLoaded = true; }).catch(() => {});
  // Route / workspace changes: hide immediately on leave (don't wait for the exit animation).
  useStore.subscribe((s, prev) => {
    if (s.route !== prev.route) {
      if (s.route.name === 'discord') { startWatching(); settle(); } else if (prev.route.name === 'discord') stopWatching();
      sync();
    } else if (s.version !== prev.version && routeOpen()) sync();
    if (s.ui.sidebarOpen !== prev.ui.sidebarOpen || s.ui.focusMode !== prev.ui.focusMode || s.ui.sidebarWidth !== prev.ui.sidebarWidth) settle(500);
  });
  window.addEventListener('resize', () => settle(200));
  const dpr = () => {
    const mq = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mq.addEventListener('change', () => { settle(200); dpr(); }, { once: true });
  };
  dpr();
}

// ── Commands used by the views ─────────────────────────────────────────────
export const discordNav = (guild: string, channel?: string | null) => dinvoke('discord_nav', { guild, channel: channel ?? null }).catch((e) => console.warn('[discord] nav', e));
export const discordControl = (name: string, extra: { index?: number; label?: string; id?: string } = {}) =>
  dinvoke('discord_control', { name, index: extra.index ?? null, label: extra.label ?? null, id: extra.id ?? null }).catch((e) => console.warn('[discord] control', e));
export const discordAction = (action: 'back' | 'forward' | 'reload' | 'home' | 'external' | 'focus' | 'devtools') => dinvoke('discord_action', { action }).catch((e) => console.warn('[discord] action', e));
export async function discordPopout() { const st = await dinvoke<DiscordStatus>('discord_popout').catch(() => null); if (st) useDiscord.setState({ status: st }); }
export async function discordPopin() { const st = await dinvoke<DiscordStatus>('discord_popin').catch(() => null); if (st) useDiscord.setState({ status: st }); shown = false; sync(); }
export async function discordLogout() {
  await dinvoke('discord_logout');
  useDiscord.setState({ snap: null, dms: [], channels: {}, pane: { kind: 'home' } });
}
