// Notification center state + delivery (custom desktop popup, focused or not; in-app toast as the fallback).
import { create } from 'zustand';
import type { AppNotification, ID, NotificationKind, NotificationPrefs } from '@monolith/shared';
import { newId } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { getState, selectSettings } from './index';
import { CAN } from '@/lib/platform';

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  desktop: true, inApp: true, sound: false, respectFocusAssist: true,
  quietHours: { enabled: false, start: '22:00', end: '08:00' },
  kinds: {}, aiActivity: 'assignedToMe',
};

export function notificationPrefs(): NotificationPrefs {
  const p = selectSettings(getState())?.notifications;
  return { ...DEFAULT_NOTIFICATION_PREFS, ...p, quietHours: { ...DEFAULT_NOTIFICATION_PREFS.quietHours, ...p?.quietHours }, kinds: { ...p?.kinds } };
}

interface NState { items: AppNotification[]; unread: number; loaded: boolean }
export const useNotifications = create<NState>(() => ({ items: [], unread: 0, loaded: false }));

const countUnread = (items: AppNotification[]) => items.reduce((n, x) => n + (x.readAt ? 0 : 1), 0);

/** Merge a server page of notifications (newest first). */
export function setNotifications(items: AppNotification[], unread?: number) {
  useNotifications.setState((s) => {
    const map = new Map(s.items.map((x) => [x.id, x]));
    for (const x of items) map.set(x.id, x);
    const all = [...map.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 300);
    return { items: all, unread: unread ?? countUnread(all), loaded: true };
  });
}

/** A new notification arrived (WS, or generated locally). Adds it and delivers it per prefs. */
export function pushNotification(n: AppNotification, opts: { deliver?: boolean } = {}) {
  if (useNotifications.getState().items.some((x) => x.id === n.id)) return;
  useNotifications.setState((s) => {
    const items = [n, ...s.items].slice(0, 300);
    return { items, unread: s.unread + (n.readAt ? 0 : 1) };
  });
  if (opts.deliver !== false) void deliver(n);
}

/** Build + push a locally generated notification (local-only spaces). */
export function localNotification(n: Omit<AppNotification, 'id' | 'createdAt' | 'readAt' | 'userId'>) {
  const full: AppNotification = { ...n, id: `local-${newId()}`, userId: getState().session?.user.id ?? 'local', createdAt: Date.now(), readAt: null };
  pushNotification(full);
  return full;
}

export async function markRead(ids: ID[] | 'all') {
  const now = Date.now();
  useNotifications.setState((s) => {
    const items = s.items.map((x) => (!x.readAt && (ids === 'all' || ids.includes(x.id)) ? { ...x, readAt: now } : x));
    return { items, unread: countUnread(items) };
  });
  if (getState().session?.mode !== 'cloud') return;
  const serverIds = ids === 'all' ? undefined : ids.filter((id) => !id.startsWith('local-'));
  if (serverIds && !serverIds.length) return;
  try {
    const { apiJson } = await import('@/lib/api');
    await apiJson('/notifications/read', { method: 'POST', body: JSON.stringify(ids === 'all' ? { all: true } : { ids: serverIds }) });
  } catch { /* retried implicitly on next load */ }
}

export function removeNotification(id: ID) {
  useNotifications.setState((s) => { const items = s.items.filter((x) => x.id !== id); return { items, unread: countUnread(items) }; });
}

export async function loadNotifications() {
  if (getState().session?.mode !== 'cloud') { useNotifications.setState({ loaded: true }); return; }
  try {
    const { apiJson } = await import('@/lib/api');
    const r = await apiJson<{ items: AppNotification[]; unread: number }>('/notifications?limit=100');
    const localUnread = useNotifications.getState().items.filter((x) => x.id.startsWith('local-') && !x.readAt).length;
    setNotifications(r.items, r.unread + localUnread);
  } catch { useNotifications.setState({ loaded: true }); }
}

// ── Delivery ────────────────────────────────────────────────────────────────
export const KIND_GROUP: Record<NotificationKind, 'ai' | 'tasks' | 'mentions' | 'requests' | 'games'> = {
  'roblox.insight': 'games', 'roblox.digest': 'games', 'roblox.sales': 'games', 'roblox.milestone': 'games',
  'ai.started': 'ai', 'ai.finished': 'ai', 'ai.needsInput': 'ai',
  'task.assigned': 'tasks', 'task.statusChanged': 'tasks', 'task.dueSoon': 'tasks',
  mention: 'mentions',
  'space.joinRequest': 'requests', 'space.approved': 'requests', 'workspace.joinRequest': 'requests', 'workspace.invite': 'requests', 'workspace.approved': 'requests',
};

export function inQuietHours(q: NotificationPrefs['quietHours'], d = new Date()): boolean {
  if (!q.enabled) return false;
  const toMin = (s: string) => { const [h, m] = s.split(':').map(Number); return (h ?? 0) * 60 + (m ?? 0); };
  const now = d.getHours() * 60 + d.getMinutes();
  const a = toMin(q.start), b = toMin(q.end);
  return a <= b ? now >= a && now < b : now >= a || now < b;
}

function accentFor(kind: NotificationKind): 'default' | 'ai' | 'success' | 'warning' | 'danger' {
  if (kind.startsWith('ai.')) return 'ai';
  if (kind.endsWith('approved') || kind === 'roblox.milestone' || kind === 'roblox.sales') return 'success';
  if (kind === 'roblox.insight') return 'warning';
  return 'default';
}

const POPUP_BURST = 3, POPUP_WINDOW_MS = 10_000;
const popupTimes: number[] = [];

async function deliver(n: AppNotification) {
  const p = notificationPrefs();
  if (p.kinds[n.kind] === false) return;
  if (n.kind.startsWith('ai.') && p.aiActivity === 'off' && n.kind !== 'ai.needsInput') return;
  // The desktop popup shows whether or not Monolith is focused. The in-app toast is only the fallback
  // when desktop popups are off, in quiet hours, or in the browser mock.
  const focused = typeof document !== 'undefined' && document.hasFocus() && document.visibilityState === 'visible';
  const browserPopup = bridge.kind === 'web' && typeof Notification !== 'undefined' &&
    Notification.permission === 'granted' && !!navigator.serviceWorker?.controller && !(focused && p.respectFocusAssist);
  const popup = ((bridge.kind === 'tauri' && CAN.desktopPopups) || browserPopup) && p.desktop && !inQuietHours(p.quietHours);
  if (!popup) {
    if (!p.inApp || !focused) return;
    const { toast } = await import('@/ui/Toast');
    toast.notice({
      title: n.title, body: n.body, actorName: n.actor?.name ?? null, actorId: n.actor?.userId ?? null, avatarAssetId: n.actor?.avatarAssetId ?? null,
      agentLabel: n.actor?.agent ? agentLabelOf(n.actor.agent) : null, accent: accentFor(n.kind),
      onClick: () => { void openNotificationTarget(n); },
    });
    return;
  }
  // Burst guard: each popup is a native window op on the UI thread. A burst (WS replay after reconnect,
  // an agent finishing many tasks) shows at most POPUP_BURST popups per window; the rest wait in the Inbox.
  const t = Date.now();
  while (popupTimes.length && t - popupTimes[0]! > POPUP_WINDOW_MS) popupTimes.shift();
  if (popupTimes.length >= POPUP_BURST) return;
  popupTimes.push(t);
  const avatarUrl = await popupAvatar(n.actor);
  await bridge.notify.show({
    id: n.id, title: n.title, body: n.body, avatarUrl, agentLabel: n.actor?.agent ? agentLabelOf(n.actor.agent) : null,
    accent: accentFor(n.kind), actionLabel: n.target?.pageId || n.target?.robloxGameId ? 'Open' : null, target: n.target, sound: p.sound, durationMs: 30_000,
  }, { respectFocus: p.respectFocusAssist }).catch(() => null);
}

const POPUP_AVATAR_MAX = 1_500_000;
function imageMime(b: Uint8Array): string {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x47 && b[1] === 0x49) return 'image/gif';
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
  if (b[0] === 0x3c) return 'image/svg+xml';
  return 'image/png';
}
/**
 * The actor's picture for a native popup window. Popups are separate webviews, so the image is inlined as a
 * data URI: the actor's current picture (people cache; the notification may carry an old one), fetched from the
 * server first when its bytes aren't on this device yet. Null = the popup shows its glyph.
 */
async function popupAvatar(actor: AppNotification['actor']): Promise<string | null> {
  if (!actor) return null;
  let id = actor.avatarAssetId;
  try {
    const { resolvePerson } = await import('@/database/people');
    const live = resolvePerson(actor.userId);
    if (live && live.avatarAssetId !== undefined) id = live.avatarAssetId;
  } catch { /* snapshot */ }
  if (!id) return null;
  try {
    const { ensureAsset } = await import('@/lib/assetFetch');
    await ensureAsset(id);
    const bytes = await bridge.assets.read(id);
    if (!bytes?.length) return null;
    if (bytes.length > POPUP_AVATAR_MAX) return bridge.assets.url(id);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${imageMime(bytes)};base64,${btoa(bin)}`;
  } catch {
    return bridge.assets.url(id);
  }
}

export function agentLabelOf(a: string): string {
  return ({ 'claude-code': 'Claude Code', codex: 'Codex', cursor: 'Cursor', 'gemini-cli': 'Gemini CLI', 'claude-desktop': 'Claude Desktop' } as Record<string, string>)[a] ?? 'AI';
}

export async function openNotificationTarget(n: Pick<AppNotification, 'id' | 'target' | 'kind'>) {
  const { navigate, switchWorkspace } = await import('./index');
  void markRead([n.id]);
  const t = n.target;
  if (!t) { navigate({ name: 'inbox' }); return; }
  if (t.robloxGameId) {
    const { useRoblox } = await import('@/integrations/roblox/store');
    // Open the game in the workspace it belongs to.
    const [{ rbx }, { workspaceOfScope }] = await Promise.all([import('@/integrations/roblox/api'), import('@/lib/features')]);
    const g = (await rbx.games().catch(() => null))?.games.find((x) => x.id === t.robloxGameId);
    if (g) switchWorkspace(workspaceOfScope(g.scope), { silent: true });
    useRoblox.setState({ gameId: t.robloxGameId, focusInsight: t.robloxInsightId ?? null, overview: null });
    navigate({ name: 'roblox', insight: t.robloxInsightId });
    return;
  }
  if (t.workspaceId && n.kind.startsWith('workspace.')) { navigate({ name: 'workspace', id: t.workspaceId, tab: n.kind === 'workspace.joinRequest' ? 'requests' : 'overview' }); return; }
  if (t.pageId) {
    const rec = getState().records.get(t.pageId);
    const sp = rec ? getState().records.get(rec.spaceId) : undefined;
    if (sp?.type === 'space') switchWorkspace(sp.workspaceId ?? null, { silent: true });
    navigate({ name: 'page', id: t.pageId });
    return;
  }
  if (t.spaceId) { navigate({ name: 'space', id: t.spaceId, tab: n.kind === 'space.joinRequest' ? 'requests' : undefined }); return; }
  navigate({ name: 'inbox' });
}

/** Wire desktop popup clicks to navigation. Call once from the shell. */
export function listenNotifyClicks() {
  return bridge.notify.onClick((e) => {
    if (e.id.startsWith('discord-')) {
      if (bridge.kind !== 'web') void import('@/integrations/discord/controller').then((m) => m.openNotification(e.id));
      return;
    }
    void openNotificationTarget({ id: e.id, target: e.target, kind: 'mention' });
  });
}

export type TestSample = 'ai' | 'task' | 'roblox';

/** Send a sample through the same channel real notifications use: the desktop popup, or the in-app notice
 *  when the popup can't show. `roblox` uses the given game's name and icon when there is one. */
export async function sendTestNotification(sample: TestSample = 'ai', game?: { name: string; iconUrl?: string | null }) {
  const s = getState().session;
  const first = (s?.user.name ?? 'Your').split(' ')[0];
  const spec = {
    ai: { title: `${first}’s Claude Code finished`, body: 'Fix login loop → Implemented · untested · 14m', agentLabel: 'Claude Code', accent: 'ai' as const, iconUrl: null },
    task: { title: 'Fix login loop was assigned to you', body: 'Bugs · due tomorrow · high priority', agentLabel: null, accent: 'default' as const, iconUrl: null },
    roblox: { title: `${game?.name ?? 'Your game'}: players are up 115% this week`, body: 'But they’re not staying as long. Open Monolith to see why and what to do.', agentLabel: null, accent: 'warning' as const, iconUrl: game?.iconUrl ?? null },
  }[sample];
  const id = `local-test-${Date.now()}`;
  const p = notificationPrefs();
  const { toast } = await import('@/ui/Toast');
  if (bridge.kind !== 'mock' && CAN.desktopPopups && p.desktop) {
    const r = await bridge.notify.show({ id, title: spec.title, body: spec.body, agentLabel: spec.agentLabel, iconUrl: spec.iconUrl, accent: spec.accent, sound: p.sound, durationMs: 30_000 }, { respectFocus: false }).catch(() => ({ shown: false }));
    if (r.shown) return;
    toast('The desktop popup was suppressed');
  }
  toast.notice({ title: spec.title, body: spec.body, actorName: sample === 'ai' ? s?.user.name ?? 'You' : null, actorId: sample === 'ai' ? s?.user.id ?? null : null,
    avatarAssetId: sample === 'ai' ? s?.user.avatarAssetId ?? null : null, agentLabel: spec.agentLabel, accent: spec.accent });
}
