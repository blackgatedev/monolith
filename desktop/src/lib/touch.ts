// Touch plumbing for the iOS app (and any touch screen): the long press that stands in for a right
// click, and the on-screen keyboard. Installed once from main.tsx; does nothing with a mouse.
//
//   html[data-keyboard]   while the on-screen keyboard is up
//   --vvh                 height of what is actually visible (the screen minus the keyboard)
//   --kb                  how much of the page's bottom the keyboard covers
import { IS_IOS, IS_TOUCH } from './platform';

const LONG_PRESS_MS = 480;
const MOVE_TOLERANCE = 10;

/** Places where a long press already means something to the system (text selection, the caret loupe). */
const NATIVE_PRESS = 'input, textarea, select, [contenteditable="true"], .ProseMirror, [data-native-press]';

function selectable(el: Element): boolean {
  const s = getComputedStyle(el) as CSSStyleDeclaration & { webkitUserSelect?: string };
  const v = s.userSelect || s.webkitUserSelect || 'auto';
  return v !== 'none';
}

/**
 * WebKit on iOS sends no `contextmenu` event, so every right-click menu in the app would be out of
 * reach. A finger held still for about half a second dispatches one at that point; the handlers that
 * already exist (`onContextMenu`) open their menu, which on a phone is a sheet.
 */
function installLongPress(): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let target: Element | null = null;
  let x = 0, y = 0;
  /** When a long press last opened something: the finger lifting must not also tap what is under it. */
  let openedAt = 0;
  let firedAt = 0;

  const cancel = () => { if (timer) clearTimeout(timer); timer = null; target = null; };

  document.addEventListener('pointerdown', (e) => {
    cancel();
    if (e.pointerType !== 'touch' || !e.isPrimary) return;
    const t = e.target instanceof Element ? e.target : null;
    if (!t || t.closest(NATIVE_PRESS) || selectable(t)) return;
    target = t; x = e.clientX; y = e.clientY;
    timer = setTimeout(() => {
      timer = null;
      const el = target;
      target = null;
      if (!el?.isConnected) return;
      firedAt = Date.now();
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 2, buttons: 2 });
      // dispatchEvent is false when a handler took it (they all call preventDefault).
      if (!el.dispatchEvent(ev)) openedAt = Date.now();
    }, LONG_PRESS_MS);
  }, { capture: true, passive: true });

  document.addEventListener('pointermove', (e) => {
    if (timer && e.pointerType === 'touch' && Math.hypot(e.clientX - x, e.clientY - y) > MOVE_TOLERANCE) cancel();
  }, { capture: true, passive: true });
  for (const type of ['pointerup', 'pointercancel'] as const) document.addEventListener(type, cancel, { capture: true, passive: true });
  // A list that starts scrolling under the finger is a scroll, not a press.
  document.addEventListener('scroll', cancel, { capture: true, passive: true });

  window.addEventListener('click', (e) => {
    if (!openedAt || Date.now() - openedAt > 900) return;
    openedAt = 0;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  // Browsers that do send their own contextmenu after a long press (Chromium): one is enough.
  window.addEventListener('contextmenu', (e) => {
    if (e.isTrusted && Date.now() - firedAt < 1500) { e.preventDefault(); e.stopPropagation(); }
  }, true);
}

/**
 * The on-screen keyboard does not resize the page on iOS: it covers its bottom and the browser pans
 * the whole page up to keep the caret in view, top bar included. Instead the shell is sized to what
 * is visible (`--vvh`), so the bar stays put and the editor scrolls inside itself.
 */
function installKeyboard(): void {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  const orientation = () => (window.innerWidth > window.innerHeight ? 'landscape' : 'portrait');
  let facing = orientation();
  let tallest = vv.height;
  let frame = 0;

  const apply = () => {
    frame = 0;
    if (orientation() !== facing) { facing = orientation(); tallest = vv.height; }
    tallest = Math.max(tallest, vv.height);
    // (A pinch-zoomed page also has a smaller visual viewport: that is not a keyboard.)
    const open = vv.scale <= 1.01 && tallest - vv.height > 120;
    const covered = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    root.style.setProperty('--vvh', `${Math.round(vv.height)}px`);
    root.style.setProperty('--kb', `${open ? covered : 0}px`);
    if (open) root.dataset.keyboard = ''; else delete root.dataset.keyboard;
    // Undo the pan: nothing in this app scrolls at the document level.
    if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
    if (open) {
      // Keep the caret in view inside its own scroller once the room above the keyboard is known.
      const a = document.activeElement;
      if (a instanceof HTMLElement && a.matches('input, textarea')) a.scrollIntoView({ block: 'nearest' });
    }
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(apply); };
  vv.addEventListener('resize', schedule);
  vv.addEventListener('scroll', schedule);
  window.addEventListener('orientationchange', schedule);
  // The keyboard leaves a moment after focus does.
  window.addEventListener('focusout', () => { setTimeout(schedule, 80); setTimeout(schedule, 360); });
  apply();
}

/** Dismiss the on-screen keyboard. */
export function hideKeyboard(): void {
  const a = document.activeElement;
  if (a instanceof HTMLElement) a.blur();
}

export function installTouch(): void {
  if (!IS_TOUCH || typeof document === 'undefined') return;
  installLongPress();
  installKeyboard();
  if (IS_IOS) {
    // Pinching zooms the whole page in a WKWebView unless told otherwise; the layout is fixed.
    for (const type of ['gesturestart', 'gesturechange'] as const) document.addEventListener(type, (e) => e.preventDefault());
    installBackgroundBackup();
  }
}

const BACKUP_EVERY_MS = 30 * 60 * 1000;
const BACKUP_KEY = 'mono.iosBackupAt';

/**
 * iOS suspends an app soon after it leaves the screen and may end it without notice, so the desktop
 * app's "backup on exit" never comes. Going to the background is the moment that stands in for it
 * (sync and open pages already flush on the same event). At most one per half hour, like the timer.
 */
function installBackgroundBackup(): void {
  if (!('__TAURI_INTERNALS__' in window)) return;
  // Only the native app has the backup command (the web app's data is in the browser).
  if (!('__TAURI_INTERNALS__' in window)) return;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    let last = 0;
    try { last = Number(localStorage.getItem(BACKUP_KEY)) || 0; } catch { /* storage unavailable */ }
    if (Date.now() - last < BACKUP_EVERY_MS) return;
    try { localStorage.setItem(BACKUP_KEY, String(Date.now())); } catch { /* ignore */ }
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke('backup_auto')).catch((e) => console.warn('[backup] background backup failed', e));
  });
}
