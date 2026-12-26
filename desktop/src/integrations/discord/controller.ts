// Discord controller (lazy): starts the hidden official app, wires the Rust events into the client store,
// places the real webview when it must be visible (login, challenges, "show in Discord", calls), and routes
// Discord's own notifications through Monolith's popups.
//
// Placement: native child webviews paint above the page, so while revealed the webview covers the
// `.dsc-stage` element exactly (CSS px × devicePixelRatio), and any Monolith overlay (palette, modal, menu)
// moves it back offscreen until the overlay closes.
import { isTauri, bridge } from '@/lib/bridge';
import { getState, navigate, useStore } from '@/store';
import { dinvoke, kvSignedIn, useDiscord } from './state';
import { activeWorkspace } from '@/lib/workspaceScope';
import { apply, hydrate, refreshSnapshot, scheduleDerived, useDc } from './client/store';
import type { DiscordStatus } from './client/types';

interface Bounds { x: number; y: number; width: number; height: number }

const OVERLAY = ['.mono-modal-root', '.mono-popover', '.us-root', '.tg-root', '[role="dialog"]', '[role="menu"]', '[role="alertdialog"]'].join(',');

let wired = false;
let started: Promise<void> | null = null;

/** Start (idempotent): desktop → the hidden app; browser → fixtures. */
export function startDiscord(): Promise<void> {
  useDiscord.setState({ clientLoaded: true });
  started ??= (async () => {
    if (!isTauri) {
      const { fixtureSnapshot } = await import('./client/fixtures');
      useDc.setState({ preview: true, status: { created: true, visible: false, loggedIn: true, needsLogin: false, path: '', unread: false, mentions: 0, voice: null } });
      hydrate(fixtureSnapshot());
      return;
    }
    wire();
    await dinvoke('discord_set_workspace', { workspace: activeWorkspace() }).catch((e) => console.warn('[discord] workspace', e));
    const st = await dinvoke<DiscordStatus>('discord_start').catch((e) => { console.warn('[discord] start', e); return null; });
    if (st) onStatus(st);
    if (st?.loggedIn) await refreshSnapshot();
  })();
  return started;
}

export async function stopDiscord() {
  if (!isTauri) return;
  await dinvoke('discord_stop').catch(() => {});
  started = null;
  useDc.setState({ ready: false });
}

function onStatus(st: DiscordStatus) {
  const prev = useDc.getState().status;
  useDc.setState({ status: st });
  if (st.loggedIn && !prev.loggedIn) {
    void refreshSnapshot();
    if (!useDiscord.getState().signedIn) { useDiscord.setState({ signedIn: true }); void bridge.kv.set(kvSignedIn(), true); }
    const r = useDc.getState().reveal;
    if (r === 'login') useDc.setState({ reveal: null });
  }
  if (st.needsLogin && !prev.needsLogin) {
    useDc.setState({ reveal: 'login', ready: false });
    if (useDiscord.getState().signedIn) { useDiscord.setState({ signedIn: false, badge: { mentions: 0, unread: false } }); void bridge.kv.set(kvSignedIn(), false); }
  }
  // Before READY the title is the only unread signal.
  if (!useDc.getState().ready) useDiscord.setState({ badge: { mentions: st.mentions, unread: st.unread } });
  sync();
}

function wire() {
  if (wired) return;
  wired = true;
  void (async () => {
    const { getCurrentWebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    const w = getCurrentWebviewWindow();
    void w.listen<DiscordStatus>('discord://status', (e) => onStatus(e.payload));
    void w.listen<{ t: string; d: Record<string, unknown> }>('discord://event', (e) => apply(e.payload.t, e.payload.d));
    void w.listen<{ guildId: string; channelId: string | null }>('discord://route', (e) => followRoute(e.payload.guildId, e.payload.channelId));
    void w.listen<{ id: string; title: string; body: string; iconUrl: string | null }>('discord://notification', (e) => { void onNotification(e.payload); });
  })();
  useStore.subscribe((s, prev) => {
    if (s.route !== prev.route) { if (s.route.name === 'discord') startWatching(); else stopWatching(); sync(); }
    if (s.ui.sidebarOpen !== prev.ui.sidebarOpen || s.ui.focusMode !== prev.ui.focusMode || s.ui.sidebarWidth !== prev.ui.sidebarWidth) settle(500);
  });
  useDc.subscribe((s, prev) => { if (s.reveal !== prev.reveal) { sync(); settle(); } });
  window.addEventListener('resize', () => settle(200));
}

/** The app navigated by itself (notification click, link): follow it. */
function followRoute(guildId: string, channelId: string | null) {
  const s = useDc.getState();
  if (s.sel.guildId === guildId && s.sel.channelId === channelId) return;
  if (!channelId) return;
  useDc.setState({ sel: { guildId, channelId }, pane: guildId === '@me' ? { kind: 'dms' } : { kind: 'guild', id: guildId } });
  scheduleDerived();
}

// ── Notifications (Discord's own, already filtered by the user's Discord settings) ──

async function onNotification(n: { id: string; title: string; body: string; iconUrl: string | null }) {
  const { notificationPrefs, inQuietHours } = await import('@/store/notifications');
  const p = notificationPrefs();
  const { getCurrentWebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  const win = getCurrentWebviewWindow();
  // Desktop popup whether or not Monolith is focused (Discord itself doesn't notify for the channel being
  // viewed). The in-app toast is only the fallback when popups are off or in quiet hours.
  const popup = p.desktop && !inQuietHours(p.quietHours);
  if (!popup) {
    const focused = await win.isFocused().catch(() => false);
    const visible = await win.isVisible().catch(() => true);
    if (!p.inApp || !focused || !visible) return;
    const { toast } = await import('@/ui/Toast');
    toast.notice({ title: n.title || 'Discord', body: n.body, actorName: null, avatarAssetId: null, agentLabel: 'Discord', accent: 'default', onClick: () => openNotification(n.id) });
    return;
  }
  // The app plays its own notification sound.
  await bridge.notify.show({
    id: n.id, title: n.title || 'Discord', body: n.body, avatarUrl: n.iconUrl, agentLabel: 'Discord',
    accent: 'default', actionLabel: 'Open', target: null, sound: false, durationMs: 30_000,
  }, { respectFocus: p.respectFocusAssist }).catch(() => null);
}

export function openNotification(id: string) {
  navigate({ name: 'discord' });
  void dinvoke('discord_notification_clicked', { id }).catch(() => {});
}

// ── Placement of the real webview while revealed ───────────────────────────

let stage: HTMLElement | null = null;
let ro: ResizeObserver | null = null;
let lastSent = '';
let shown = false;
let covered = false;
let queued = false;
let busy = false, again = false;
let raf = 0, settleUntil = 0;
let mo: MutationObserver | null = null;

function measure(): Bounds | null {
  if (!stage?.isConnected) return null;
  const r = stage.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return null;
  const d = window.devicePixelRatio || 1;
  return { x: r.left * d, y: r.top * d, width: r.width * d, height: r.height * d };
}

const wanted = () => getState().route.name === 'discord' && !!stage && !!useDc.getState().reveal && !covered;

export function sync() {
  if (!isTauri || queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; void run(); });
}

async function run() {
  if (busy) { again = true; return; }
  busy = true;
  try {
    if (wanted()) {
      const b = measure();
      if (!b) return;
      const key = `${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.width)},${Math.round(b.height)}`;
      if (!shown || key !== lastSent) {
        lastSent = key; shown = true;
        await dinvoke('discord_show', { bounds: b }).catch((e) => { console.warn('[discord] show', e); shown = false; });
      }
    } else if (shown) {
      shown = false; lastSent = '';
      await dinvoke('discord_hide').catch(() => {});
    }
  } finally {
    busy = false;
    if (again) { again = false; sync(); }
  }
}

function settle(ms = 450) {
  settleUntil = performance.now() + ms;
  if (raf) return;
  const loop = () => { sync(); raf = performance.now() < settleUntil ? requestAnimationFrame(loop) : 0; };
  raf = requestAnimationFrame(loop);
}

function checkOverlay() {
  const c = !!document.querySelector(OVERLAY);
  if (c !== covered) { covered = c; sync(); }
}
function startWatching() {
  if (mo) return;
  let q = false;
  mo = new MutationObserver(() => { if (q) return; q = true; requestAnimationFrame(() => { q = false; checkOverlay(); }); });
  mo.observe(document.body, { childList: true, subtree: true });
  checkOverlay();
}
function stopWatching() { mo?.disconnect(); mo = null; covered = false; }

/** The view's stage element (null on unmount). */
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

export async function discordLogout() {
  if (isTauri) await dinvoke('discord_logout');
  started = null;
  await bridge.kv.set(kvSignedIn(), false);
  useDiscord.setState({ signedIn: false, badge: { mentions: 0, unread: false }, index: [], crumb: ['Discord'] });
  useDc.setState({ ready: false, me: null, guilds: {}, guildOrder: [], privates: {}, msgs: {}, reads: {}, reveal: null, pane: { kind: 'home' }, sel: { guildId: '@me', channelId: null } });
}

/** The active workspace changed: its Discord profile is a different account, so drop everything from this one. */
export async function resetForWorkspace() {
  started = null;
  if (isTauri) await dinvoke('discord_set_workspace', { workspace: activeWorkspace() }).catch(() => {});
  useDc.setState({ ready: false, me: null, guilds: {}, guildOrder: [], privates: {}, msgs: {}, reads: {}, reveal: null, pane: { kind: 'home' }, sel: { guildId: '@me', channelId: null } });
}

export const openDevtools = () => dinvoke('discord_devtools').catch(() => {});
