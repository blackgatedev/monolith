// Devices & handoff: my other devices' activity, my own activity reporting, and the Continue card.
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { ClientWsMsg, DeviceActivity, ID, PageRecord } from '@monolith/shared';
import { getState, navigate, selectActiveWorkspaceId, useStore } from './index';

interface DevState {
  activities: DeviceActivity[];
  currentDeviceId: ID | null;
  /** Activity offered in the Continue card. */
  offer: DeviceActivity | null;
  dismissed: Record<string, true>; // `${deviceId}:${at}`
}
export const useDevices = create<DevState>(() => ({ activities: [], currentDeviceId: null, offer: null, dismissed: {} }));

export function setActivities(list: DeviceActivity[]) {
  useDevices.setState({ activities: list });
}
export function setCurrentDeviceId(id: ID | null) { useDevices.setState({ currentDeviceId: id }); }

/** My other devices' latest activity (newest first). Stable shallow array. */
export function useDeviceActivities(): DeviceActivity[] {
  return useDevices(useShallow((s) => s.activities.filter((a) => a.deviceId !== s.currentDeviceId).sort((a, b) => b.at - a.at)));
}

/** My other devices' activities (newest first). */
export function otherActivities(): DeviceActivity[] {
  const { activities, currentDeviceId } = useDevices.getState();
  return activities.filter((a) => a.deviceId !== currentDeviceId).sort((a, b) => b.at - a.at);
}

// ── Local interaction tracking ──────────────────────────────────────────────
let lastInteraction = Date.now();
let lastTyped = 0;
if (typeof window !== 'undefined') {
  const mark = () => { lastInteraction = Date.now(); };
  window.addEventListener('pointerdown', mark, true);
  window.addEventListener('keydown', (e) => { mark(); if (!e.ctrlKey && !e.metaKey && e.key.length === 1) lastTyped = Date.now(); }, true);
  window.addEventListener('wheel', mark, { capture: true, passive: true });
}

// ── Editor + scroll handoff hooks (DOM based: TipTap exposes `editor` on its root element) ──
interface TiptapLike { state: { selection: { from: number; to: number }; doc: { content: { size: number } } }; commands: { setTextSelection(r: { from: number; to: number }): boolean; focus(pos?: unknown, opts?: unknown): boolean; scrollIntoView(): boolean } }
function editorEl(): (HTMLElement & { editor?: TiptapLike }) | null {
  return document.querySelector('.route:last-child .ProseMirror') ?? document.querySelector('.ProseMirror');
}
function mainScroller(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.route:last-child .scroll') ?? document.querySelector<HTMLElement>('.content .scroll');
}
export function getScrollRatio(): number {
  const el = mainScroller();
  if (!el) return 0;
  const max = el.scrollHeight - el.clientHeight;
  return max > 0 ? Math.min(1, Math.max(0, el.scrollTop / max)) : 0;
}
export function getEditorSelection(): { from: number; to: number } | null {
  const ed = editorEl()?.editor;
  if (!ed) return null;
  const { from, to } = ed.state.selection;
  return { from, to };
}
/** Restore scroll + selection after navigating (waits for the page/editor to mount). */
export function restoreHandoff(a: Pick<DeviceActivity, 'scrollRatio' | 'selection'>) {
  let tries = 0;
  const go = () => {
    const el = mainScroller();
    const ed = editorEl()?.editor;
    if ((!el || (a.selection && !ed)) && tries++ < 30) { setTimeout(go, 100); return; }
    if (el) { const max = el.scrollHeight - el.clientHeight; el.scrollTo({ top: max * a.scrollRatio, behavior: 'smooth' }); }
    if (ed && a.selection) {
      const size = ed.state.doc.content.size;
      const from = Math.min(a.selection.from, size), to = Math.min(a.selection.to, size);
      try { ed.commands.setTextSelection({ from, to }); ed.commands.focus(undefined, { scrollIntoView: false }); } catch { /* doc changed */ }
    }
  };
  setTimeout(go, 120);
}

export function continueFrom(a: DeviceActivity) {
  useDevices.setState({ offer: null, dismissed: { ...useDevices.getState().dismissed, [`${a.deviceId}:${a.at}`]: true } });
  if (!a.route) return;
  if (a.route.name === 'page') navigate({ name: 'page', id: a.route.id });
  else if (a.route.name === 'space') navigate({ name: 'space', id: a.route.id });
  else if (a.route.name === 'workspace') navigate({ name: 'workspace', id: a.route.id });
  else navigate({ name: a.route.name });
  if (a.route.name === 'page') restoreHandoff(a);
}
export function dismissOffer() {
  const o = useDevices.getState().offer;
  if (!o) return;
  useDevices.setState({ offer: null, dismissed: { ...useDevices.getState().dismissed, [`${o.deviceId}:${o.at}`]: true } });
}

/** On focus/resume: offer the freshest page another device of mine had open after my last interaction. */
export function maybeOfferContinue() {
  const now = Date.now();
  const { dismissed } = useDevices.getState();
  const route = getState().route;
  const cand = otherActivities().find((a) =>
    a.route?.name === 'page' && a.at > lastInteraction && now - a.at < 30 * 60_000 && !dismissed[`${a.deviceId}:${a.at}`]
    && !(route.name === 'page' && route.id === (a.route as { id: ID }).id) && getState().records.has((a.route as { id: ID }).id));
  if (cand) useDevices.setState({ offer: cand });
}

// ── Reporter ────────────────────────────────────────────────────────────────
/** Sends my activity: on route change, focus change, every 15 s while focused, and 1 s after scrolling stops. */
export function startActivityReporter(send: (m: ClientWsMsg) => boolean): () => void {
  let last = 0;
  let pending: ReturnType<typeof setTimeout> | null = null;
  const build = (): DeviceActivity => {
    const s = getState();
    const r = s.route;
    const focused = document.hasFocus();
    const page = r.name === 'page' ? (s.records.get(r.id) as PageRecord | undefined) : undefined;
    const route: DeviceActivity['route'] = r.name === 'settings' ? { name: 'home' } : (r.name === 'space' || r.name === 'page' || r.name === 'workspace') ? { name: r.name, id: r.id } as DeviceActivity['route'] : { name: r.name } as DeviceActivity['route'];
    return {
      deviceId: useDevices.getState().currentDeviceId ?? '', deviceName: '', platform: 'web',
      route, pageTitle: page ? page.title || 'Untitled' : null, pageIcon: page?.icon ?? null,
      workspaceId: selectActiveWorkspaceId(s), scrollRatio: getScrollRatio(),
      selection: r.name === 'page' ? getEditorSelection() : null,
      viewId: page?.kind === 'database' ? page.database?.activeViewId ?? null : null,
      editing: Date.now() - lastTyped < 30_000, focused, at: Date.now(),
    };
  };
  const report = () => {
    if (pending) { clearTimeout(pending); pending = null; }
    last = Date.now();
    send({ t: 'activity', activity: build() } as ClientWsMsg);
  };
  const soon = (ms: number) => {
    if (pending) clearTimeout(pending);
    pending = setTimeout(report, Math.max(ms, 1000 - (Date.now() - last)));
  };
  const unsubRoute = useStore.subscribe((s, p) => { if (s.route !== p.route) soon(400); });
  const onFocus = () => { soon(0); setTimeout(maybeOfferContinue, 600); };
  const onBlur = () => report();
  const onScroll = () => soon(1000);
  const iv = setInterval(() => { if (document.hasFocus()) report(); }, 15_000);
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  const offPower = (async () => {
    const { bridge } = await import('@/lib/bridge');
    return bridge.app.onPower((e) => { if (e === 'resume' || e === 'unlock') setTimeout(maybeOfferContinue, 1500); });
  })();
  // learn which device I am
  void (async () => {
    try {
      const { devicesApi } = await import('@/lib/api');
      const list = await devicesApi.list();
      setCurrentDeviceId(list.find((d) => d.current)?.id ?? null);
      if (!useDevices.getState().activities.length) setActivities(await devicesApi.activity());
      setTimeout(maybeOfferContinue, 1200);
    } catch { /* server without devices */ }
  })();
  return () => {
    unsubRoute(); clearInterval(iv); if (pending) clearTimeout(pending);
    window.removeEventListener('focus', onFocus); window.removeEventListener('blur', onBlur);
    document.removeEventListener('scroll', onScroll, { capture: true });
    void offPower.then((f) => f());
  };
}
