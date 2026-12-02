// Tour engine: scene runner (pause / step / skip / watchdog), fake cursor, typing, hover, camera,
// spotlight and callout annotations. Everything visual is transform/opacity driven; the overlay
// (DemoTour.tsx) renders from `useTour`.
import { create } from 'zustand';

export interface Caption { title: string; body: string; key: number }
export interface Rect { x: number; y: number; w: number; h: number }
export type Side = 'top' | 'bottom' | 'left' | 'right';
export interface Note { id: number; rect: Rect; label: string; sub?: string; side: Side }

export interface TourState {
  running: boolean;
  /** overlay is fading out */
  closing: boolean;
  scene: number;
  total: number;
  paused: boolean;
  caption: Caption | null;
  welcome: string | null;
  outro: boolean;
  keycap: string | null;
  cursor: { visible: boolean; mode: 'arrow' | 'text' };
  spot: Rect | null;
  notes: Note[];
  /** caption lifted above bottom-center cards */
  raised: boolean;
  /** estimated ms of the current scene (progress hairline) */
  sceneEst: number;
}

export const useTour = create<TourState>(() => ({
  running: false, closing: false, scene: 0, total: 1, paused: false, caption: null, welcome: null, outro: false, keycap: null,
  cursor: { visible: false, mode: 'arrow' }, spot: null, notes: [], raised: false, sceneEst: 8000,
}));
const setT = (p: Partial<TourState>) => useTour.setState(p);

export const reduced = () =>
  (typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches) || document.documentElement.dataset.reduceMotion === 'true';

// ── Abort / pause-aware time ────────────────────────────────────────────────
// The clock is wall time minus paused time. (An earlier version advanced a virtual clock by at most
// 100 ms per timer tick; when WebView2 throttled timers to ~1/s, or rAF stopped because the window was
// occluded, the tour crawled ~10–600× slower while its input shield swallowed clicks: a "freeze".)
export class TourAbort extends Error { constructor() { super('tour-abort'); } }
export class BeatTimeout extends Error { constructor() { super('beat-timeout'); } }
let token = 0;
export const currentToken = () => token;
export const bumpToken = () => ++token;

let pausedTotal = 0;
let pausedAt: number | null = null;
useTour.subscribe((s, p) => {
  if (s.paused === p.paused) return;
  const now = performance.now();
  if (s.paused) pausedAt = now;
  else if (pausedAt !== null) { pausedTotal += now - pausedAt; pausedAt = null; }
});
export function now() {
  const t = performance.now();
  return t - pausedTotal - (pausedAt !== null ? t - pausedAt : 0);
}
let sceneStart = 0;
export function sceneProgress() { return Math.min(0.985, (now() - sceneStart) / Math.max(1, useTour.getState().sceneEst)); }
export function markSceneStart(est: number) { sceneStart = now(); setT({ sceneEst: est }); }

// Beat watchdog: helpers throw once the enclosing beat's deadline passes, so no beat can hang.
let beatDeadline = Infinity;
function check(tk: number) {
  if (tk !== token) throw new TourAbort();
  if (performance.now() > beatDeadline && !useTour.getState().paused) throw new BeatTimeout();
}

/** Next frame, but never longer than ~1 frame of wall time (rAF stalls in hidden/occluded windows). */
export const frame = () => new Promise<void>((r) => {
  let done = false;
  const fin = () => { if (!done) { done = true; r(); } };
  requestAnimationFrame(fin);
  setTimeout(fin, 34);
});

export async function wait(ms: number) {
  const tk = token;
  const end = now() + ms;
  for (;;) {
    check(tk);
    const left = end - now();
    if (left <= 0) return;
    await new Promise((r) => setTimeout(r, Math.min(50, Math.max(4, left))));
  }
}

/** Wait until `fn` returns truthy (or timeout); returns the value or null. */
export async function until<T>(fn: () => T | null | undefined | false, timeout = 1500): Promise<T | null> {
  const tk = token;
  const end = now() + timeout;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (now() >= end) return null;
    await new Promise((r) => setTimeout(r, 40));
    check(tk);
  }
}

/**
 * Run one beat with a watchdog (default 8 s of unpaused time). A beat that times out or throws is
 * skipped and the scene carries on; only a real abort (skip/step) propagates.
 */
export async function beat(name: string, fn: () => Promise<unknown>, timeout = 8000) {
  const prev = beatDeadline;
  let pauseAcc = 0;
  const startPaused = pausedTotal;
  beatDeadline = performance.now() + timeout;
  // extend the deadline by any time spent paused
  const ext = setInterval(() => { const d = pausedTotal - startPaused - pauseAcc; if (d > 0) { pauseAcc += d; beatDeadline += d; } }, 200);
  try {
    await fn();
  } catch (e) {
    if (e instanceof TourAbort) throw e;
    console.warn(`[tour] beat "${name}" ${e instanceof BeatTimeout ? 'timed out' : 'failed'}; skipping`, e instanceof BeatTimeout ? '' : e);
  } finally {
    clearInterval(ext);
    beatDeadline = prev;
  }
}

// ── Element lookup (missing selector → beat skipped, never thrown) ─────────
export type Sel = string | Element | (() => Element | null | undefined) | Sel[];
function visible(el: Element | null | undefined): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement) || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1;
}
export function q(sel: Sel): HTMLElement | null {
  if (Array.isArray(sel)) { for (const s of sel) { const e = q(s); if (e) return e; } return null; }
  if (sel instanceof Element) return visible(sel) ? sel : null;
  if (typeof sel === 'function') { const e = sel(); return visible(e) ? e : null; }
  for (const e of document.querySelectorAll(sel)) if (visible(e)) return e;
  return null;
}
export const byText = (selector: string, text: string | RegExp) => () =>
  [...document.querySelectorAll(selector)].find((e) => visible(e) && (typeof text === 'string' ? (e.textContent ?? '').trim().includes(text) : text.test(e.textContent ?? ''))) as HTMLElement | undefined;
/** Deepest visible element under `root` whose text equals `text`. */
export const exactText = (root: string, text: string) => () => {
  let best: HTMLElement | undefined;
  for (const r of document.querySelectorAll(root)) for (const e of r.querySelectorAll('*')) if ((e.textContent ?? '').trim() === text && visible(e)) best = e as HTMLElement;
  return best;
};
export const find = (sel: Sel, timeout = 1600) => until(() => q(sel), timeout);

// ── Cursor ──────────────────────────────────────────────────────────────────
let cursorEl: HTMLElement | null = null;
let rippleHost: HTMLElement | null = null;
const pos = { x: 0, y: 0 };
export function registerCursor(el: HTMLElement | null, ripples: HTMLElement | null) {
  cursorEl = el; rippleHost = ripples;
  if (el) place();
}
function place() { if (cursorEl) cursorEl.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`; }

/** Zero velocity + acceleration at both ends: glides, never overshoots. */
const smoother = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

function centerOf(el: HTMLElement, anchor = { x: 0.5, y: 0.5 }) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width * anchor.x, y: r.top + r.height * anchor.y };
}

export const cursor = {
  show(x?: number, y?: number) {
    if (x !== undefined && y !== undefined) { pos.x = x; pos.y = y; place(); }
    setT({ cursor: { ...useTour.getState().cursor, visible: true } });
  },
  hide() { setT({ cursor: { ...useTour.getState().cursor, visible: false } }); },
  mode(mode: 'arrow' | 'text') { setT({ cursor: { ...useTour.getState().cursor, mode } }); },
  get pos() { return { ...pos }; },
  /** Glide to an element (tracked live, so camera moves are followed) or a point. Returns the element, or null when missing. */
  async moveTo(target: Sel | { x: number; y: number }, opts: { anchor?: { x: number; y: number }; speed?: number; timeout?: number } = {}): Promise<HTMLElement | null> {
    const tk = token;
    let el: HTMLElement | null = null;
    if (typeof target === 'object' && !Array.isArray(target) && !(target instanceof Element) && 'x' in target) { /* point */ } else {
      el = await find(target as Sel, opts.timeout ?? 1600);
      if (!el) return null;
    }
    let last: { x: number; y: number } = { ...pos };
    const goal = (): { x: number; y: number } => (el ? (el.isConnected ? centerOf(el, opts.anchor) : last) : (target as { x: number; y: number }));
    last = goal();
    this.show();
    const from = { ...pos };
    const dist = Math.hypot(last.x - from.x, last.y - from.y);
    if (reduced() || dist < 2 || document.hidden) { pos.x = last.x; pos.y = last.y; place(); return el; }
    const dur = Math.min(1250, Math.max(520, 380 + dist * 0.6)) / (opts.speed ?? 1);
    const nx = -(last.y - from.y) / (dist || 1), ny = (last.x - from.x) / (dist || 1);
    const bend = Math.min(80, dist * 0.12);
    const start = now();
    for (;;) {
      await frame();
      check(tk);
      const t = Math.min(1, (now() - start) / dur);
      last = goal();
      const e = smoother(t);
      const cx = (from.x + last.x) / 2 + nx * bend, cy = (from.y + last.y) / 2 + ny * bend;
      const a = (1 - e) * (1 - e), b = 2 * (1 - e) * e, c = e * e;
      pos.x = a * from.x + b * cx + c * last.x;
      pos.y = a * from.y + b * cy + c * last.y;
      place();
      if (t >= 1) break;
    }
    return el;
  },
  /** Press + ripple, then a real click on the element. */
  async click(el?: HTMLElement | null, opts: { real?: boolean } = {}) {
    cursorEl?.classList.add('press');
    ripple();
    await wait(120);
    cursorEl?.classList.remove('press');
    if (el && opts.real !== false && el.isConnected) {
      if ((el as HTMLButtonElement).disabled) return false;
      el.click();
    }
    await wait(140);
    return true;
  },
};

function ripple() {
  if (!rippleHost) return;
  const r = document.createElement('span');
  r.className = 'tour-ripple';
  r.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
  rippleHost.appendChild(r);
  setTimeout(() => r.remove(), 700);
}

/** Click on whatever matches; returns the element (or null if missing). */
export async function clickOn(sel: Sel, opts: { anchor?: { x: number; y: number }; real?: boolean } = {}) {
  const el = await cursor.moveTo(sel, { anchor: opts.anchor });
  if (!el) return null;
  await wait(120);
  await cursor.click(el, { real: opts.real });
  return el;
}

/** Synthetic hover (React derives onPointerEnter/Leave from pointerover/out). */
export function hover(el: HTMLElement, on = true) {
  const rel = { bubbles: true, cancelable: true, relatedTarget: document.body };
  if (on) {
    el.dispatchEvent(new PointerEvent('pointerover', rel));
    el.dispatchEvent(new MouseEvent('mouseover', rel));
  } else {
    el.dispatchEvent(new PointerEvent('pointerout', rel));
    el.dispatchEvent(new MouseEvent('mouseout', rel));
    document.body.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: el }));
  }
}

// ── Typing ──────────────────────────────────────────────────────────────────
function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
export async function type(sel: Sel, text: string, opts: { cps?: number; clear?: boolean } = {}) {
  const el = (await find(sel)) as HTMLInputElement | null;
  if (!el) return null;
  cursor.mode('text');
  el.focus({ preventScroll: true });
  if (opts.clear !== false) setNativeValue(el, '');
  const cps = opts.cps ?? 9;
  let cur = '';
  try {
    for (const ch of text) {
      cur += ch;
      setNativeValue(el, cur);
      await wait((1000 / cps) * (ch === ' ' ? 1.6 : 0.75 + Math.random() * 0.5));
    }
  } finally { cursor.mode('arrow'); }
  return el;
}

// ── Camera (gentle zoom/pan on the shell root) ─────────────────────────────
const CAMERA_EASE = 'cubic-bezier(0.65, 0, 0.35, 1)';
const MAX_ZOOM = 1.4;
let cam = { s: 1, x: 0, y: 0 };
let camTimer: ReturnType<typeof setTimeout> | null = null;
function shell() { return document.querySelector<HTMLElement>('.shell'); }
export const camera = {
  /** Zoom toward an element (max 1.4× for small UI; 1.05–1.12 for regions). Waits for the move to settle. */
  async focus(sel: Sel, scale = 1.08, opts: { dur?: number; anchor?: { x: number; y: number } } = {}) {
    const root = shell();
    const el = q(sel);
    if (!root || !el || reduced()) return;
    const s = Math.min(MAX_ZOOM, Math.max(1, scale));
    const r = el.getBoundingClientRect();
    const lx = (r.left + r.width * (opts.anchor?.x ?? 0.5) - cam.x) / cam.s;
    const ly = (r.top + r.height * (opts.anchor?.y ?? 0.5) - cam.y) / cam.s;
    const W = innerWidth, H = innerHeight;
    const x = Math.min(0, Math.max(W - W * s, W / 2 - lx * s));
    const y = Math.min(0, Math.max(H - H * s, H / 2 - ly * s));
    await this.set({ s, x, y }, opts.dur ?? Math.round(820 + (s - 1) * 900));
  },
  async reset(dur = 820) { await this.set({ s: 1, x: 0, y: 0 }, dur); },
  async set(next: typeof cam, dur: number) {
    const root = shell();
    if (!root) return;
    if (next.s === cam.s && next.x === cam.x && next.y === cam.y) return;
    cam = next;
    root.style.transformOrigin = '0 0';
    // will-change only while moving: once settled the browser re-rasterizes, so zoomed text stays crisp
    root.style.willChange = 'transform';
    root.style.transition = reduced() ? 'none' : `transform ${dur}ms ${CAMERA_EASE}`;
    root.style.transform = next.s === 1 && !next.x && !next.y ? '' : `translate3d(${next.x}px, ${next.y}px, 0) scale(${next.s})`;
    if (camTimer) clearTimeout(camTimer);
    camTimer = setTimeout(() => { root.style.willChange = ''; }, dur + 60);
    if (!reduced()) await wait(dur + 40);
  },
  /** Drop all camera styles (tour end). */
  clear() {
    const root = shell();
    cam = { s: 1, x: 0, y: 0 };
    if (!root) return;
    root.style.transition = 'transform 500ms cubic-bezier(0.22, 1, 0.36, 1)';
    root.style.transform = '';
    setTimeout(() => { root.style.transition = ''; root.style.willChange = ''; root.style.transformOrigin = ''; }, 520);
  },
};

// ── Spotlight / annotations / captions / keycaps ────────────────────────────
function rectOf(sel: Sel, pad: number): Rect | null {
  const el = q(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left - pad, y: r.top - pad, w: r.width + pad * 2, h: r.height + pad * 2 };
}
export function spot(sel: Sel | null, pad = 10) { setT({ spot: sel ? rectOf(sel, pad) : null }); }

let noteId = 0;
/** Glass label with a leader line pointing at the element. Returns false when the target is missing. */
export function note(sel: Sel, label: string, opts: { sub?: string; side?: Side; keep?: boolean } = {}) {
  const rect = rectOf(sel, 4);
  if (!rect) return false;
  const side: Side = opts.side ?? (rect.y > 150 ? 'top' : 'bottom');
  const n: Note = { id: ++noteId, rect, label, sub: opts.sub, side };
  setT({ notes: opts.keep ? [...useTour.getState().notes, n] : [n] });
  return true;
}
export function clearNotes() { setT({ notes: [] }); }
/** Spotlight + annotate one feature, hold, then clear. */
export async function feature(sel: Sel, label: string, opts: { sub?: string; side?: Side; hold?: number; pad?: number } = {}) {
  if (!q(sel)) return false;
  spot(sel, opts.pad ?? 8);
  await wait(260);
  note(sel, label, opts);
  await wait(opts.hold ?? 3000);
  clearNotes();
  return true;
}

let capKey = 0;
export function caption(title: string, body: string) { setT({ caption: { title, body, key: ++capKey } }); }
export function keycap(k: string | null) { setT({ keycap: k }); }
export function raise(on: boolean) { setT({ raised: on }); }

/** Synthetic Escape to close popovers/menus (the tour's own Esc handler ignores untrusted events). */
export function escape() {
  const ev = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true });
  (document.activeElement ?? document.body).dispatchEvent(ev);
}

export { setT as setTour };
