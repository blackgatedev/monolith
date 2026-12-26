// What differs between the Windows, macOS and iOS apps, known synchronously so the first paint is right.
// The interface is the same everywhere. What changes:
//   macOS  1. the window: macOS draws its own close/minimize/zoom buttons at the top left, so the
//             custom Windows buttons are not rendered and that corner keeps clear of them (MAC_WINDOW);
//          2. shortcut hints show the Mac modifier symbols (keys());
//          3. a few words name the Mac equivalent (OS.tray → "menu bar", OS.fileManager → "Finder");
//          4. there is no Discord panel (CAN.discord).
//   iOS    1. no window at all: the page fills the screen and keeps clear of the notch and the home
//             indicator (safe areas, styles/mobile.css);
//          2. touch instead of a pointer: nothing depends on hover, menus open as sheets from the
//             bottom, a long press stands in for the right click (lib/touch.ts);
//          3. on a phone-sized screen the layout is the phone layout: the sidebar is a drawer and a
//             tab bar sits at the bottom (PHONE / usePhone(), html[data-phone]);
//          4. what a phone cannot have is not offered: tray, launch at sign-in, the self-updater,
//             the Discord panel, OneDrive folders, the local MCP endpoint and AI-tool setup (CAN).
//   Web    the browser build (`--mode web`, isWeb in lib/bridge.ts) has its own phone layout in
//          styles/web-mobile.css, so none of the iOS app's touch and phone behaviour applies there,
//          also not in Safari on an iPhone. CAN leaves out what a browser cannot do.
// Every shortcut handler already accepts Ctrl or ⌘, so this file is about what is shown, not what works.
import { useSyncExternalStore } from 'react';

const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
const hasWindow = typeof window !== 'undefined';
const params = hasWindow && typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
// (`import.meta.env` is Vite's: under plain Node, where the unit tests run, there is none.)
const dev = !!import.meta.env?.DEV;
const web = import.meta.env?.MODE === 'web';

/**
 * The iOS app (iPhone or iPad). An iPad may introduce itself as a Mac, so touch points decide there.
 * Dev only: `?ios` previews it in a desktop browser (with `?safe=59,34` for a notch and home bar).
 */
export const IS_IOS = !web && (/iPhone|iPad|iPod/.test(ua)
  || (/Macintosh/.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1)
  || (dev && params.has('ios')));

/** An iPad: the desktop layout fits, with touch. */
export const IS_IPAD = IS_IOS && !/iPhone|iPod/.test(ua) && (/iPad|Macintosh/.test(ua));

/** A Mac keyboard and Mac vocabulary (also true for the browser dev build opened on a Mac). */
export const IS_MAC = /Macintosh|Mac OS X/.test(ua) && !IS_IOS;

/** Apple's modifier symbols: on a Mac, and on an iPad with a keyboard attached. */
const APPLE_KEYS = IS_MAC || IS_IOS;

const inTauri = hasWindow && '__TAURI_INTERNALS__' in window;
// Dev only: `?macwindow` previews the macOS window layout in a browser.
const forced = dev && params.has('macwindow');

/** The native macOS window with traffic lights overlaying the top-left corner of the page. */
export const MAC_WINDOW = (IS_MAC && inTauri) || forced;

/**
 * The finger is the pointer: no hover, bigger targets, long press for context menus.
 * Only the iOS app for now. A Windows PC with a touchscreen keeps the desktop behaviour it has, mouse
 * and all: its on-screen keyboard and touch gestures in WebView2 have not been tried with this.
 * Dev only: `?touch` turns it on in a desktop browser.
 */
export const IS_TOUCH = IS_IOS || (!web && dev && params.has('touch'));

/**
 * What this platform can do. A phone has no tray, no launch at sign-in, no second webview and no
 * local AI tools; the interface leaves those out instead of showing controls that cannot work.
 */
export const CAN = {
  /** Tray / menu bar icon, close-to-tray, launch at sign-in, quitting from inside the app. */
  background: !IS_IOS && !web,
  /** The self-updater (the App Store updates the iOS app, a reload the web app). */
  selfUpdate: !IS_IOS && !web,
  /** Notifications outside the app: always-on-top popup cards, on the web the browser's own. */
  desktopPopups: !IS_IOS,
  /** The Discord panel (Discord's own app in a second webview): the Windows app only. */
  discord: !IS_IOS && !IS_MAC && !web,
  /** OneDrive and SharePoint folders synced to this computer. */
  onedrive: !IS_IOS && !web,
  /** The local MCP endpoint, the skill and the hooks for AI tools on this computer. */
  localAi: !IS_IOS && !web,
  /** Sign-in through the system browser with a loopback redirect (Google Calendar). */
  loopbackOAuth: !IS_IOS && !web,
  /** Export a page straight to PDF. */
  pdfExport: !IS_IOS,
  /** Import a whole folder (an Obsidian vault). */
  folderImport: !IS_IOS,
  /** Global keyboard shortcuts are worth showing. */
  shortcuts: !IS_IOS || IS_IPAD,
} as const;

const MAC_MOD: Record<string, string> = { Ctrl: '⌘', Shift: '⇧', Alt: '⌥' };
const MAC_ORDER = ['⌃', '⌥', '⇧', '⌘'];

/**
 * A shortcut hint written the Windows way ("Ctrl Shift H", "Alt+↑", "Previous (Ctrl+↑)") as this
 * platform's keyboard shows it. On macOS: "⇧⌘H", "⌥↑", "Previous (⌘↑)".
 * Search stays on Control ("⌃ Space"): ⌘Space belongs to Spotlight and never reaches the app.
 */
export function keys(hint: string): string {
  if (!APPLE_KEYS) return hint;
  return hint.replace(/((?:\b(?:Ctrl|Shift|Alt)\b[ +]*)+)([^\s/,;)]*)/g, (_all, mods: string, key: string) => {
    const names = mods.match(/Ctrl|Shift|Alt/g) ?? [];
    const syms = names.map((n) => (n === 'Ctrl' && key === 'Space' ? '⌃' : MAC_MOD[n]!));
    syms.sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b));
    return syms.join('') + (key.length > 1 ? ' ' : '') + key;
  });
}

/** A hint as separate key caps: "Ctrl Shift H" → ["Ctrl", "Shift", "H"], on macOS ["⇧", "⌘", "H"]. */
export function keyCaps(hint: string): string[] {
  const parts = hint.split(' ').filter(Boolean);
  if (!APPLE_KEYS) return parts;
  const space = parts.includes('Space');
  const out: string[] = [];
  let run: string[] = [];
  const flush = () => { run.sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b)); out.push(...run); run = []; };
  for (const p of parts) {
    if (p === 'Ctrl' || p === 'Shift' || p === 'Alt') run.push(p === 'Ctrl' && space ? '⌃' : MAC_MOD[p]!);
    else { flush(); out.push(p); }
  }
  flush();
  return out;
}

/** The modifier of app shortcuts, on its own (for split <kbd> hints). */
export const MOD_KEY = APPLE_KEYS ? '⌘' : 'Ctrl';

/** Names of system things that are called differently on each platform. */
export const OS = {
  /** Where the background icon lives. */
  tray: IS_MAC ? 'menu bar' : 'tray',
  fileManager: IS_IOS ? 'Files' : IS_MAC ? 'Finder' : 'File Explorer',
  /** The system's "do not disturb" feature. */
  focus: IS_MAC || IS_IOS ? 'Focus' : 'Focus Assist',
  computer: IS_IPAD ? 'iPad' : IS_IOS ? 'iPhone' : IS_MAC ? 'Mac' : 'PC',
} as const;

/**
 * Marks <html> so CSS can keep the top-left corner clear of the traffic lights:
 * `data-mac-window="normal"` while they are showing, `"fullscreen"` while macOS hides them.
 * Called once from main.tsx; does nothing on Windows.
 */
export function installMacWindow(): void {
  if (!MAC_WINDOW || typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.macWindow = 'normal';
  if (!inTauri) return;
  void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => {
    const win = getCurrentWindow();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const check = () => {
      timer = null;
      void win.isFullscreen().then((full) => { root.dataset.macWindow = full ? 'fullscreen' : 'normal'; }).catch(() => {});
    };
    check();
    // Resize events arrive in bursts; one IPC round-trip after they settle is enough.
    void win.onResized(() => { if (timer) clearTimeout(timer); timer = setTimeout(check, 120); });
  }).catch(() => {});
}

// ── Phone layout ─────────────────────────────────────────────────────────────
// The phone layout is a matter of room, not of device: an iPhone always has it, an iPad gets it in
// a narrow split view, and a narrow desktop window gets it too (which is also how it is previewed
// in the browser dev build). Height counts as well: a phone on its side is still a phone.

/** Below this width (CSS px) the sidebar no longer fits beside the content. */
export const PHONE_MAX_WIDTH = 760;
const PHONE_QUERY = `(max-width: ${PHONE_MAX_WIDTH - 1}px), (max-height: 480px) and (pointer: coarse)`;
const phoneMql = !web && hasWindow && window.matchMedia ? window.matchMedia(PHONE_QUERY) : null;

/** Whether the phone layout applies right now (not reactive: use usePhone() in components). */
export function isPhone(): boolean {
  return !!phoneMql?.matches;
}

function subscribePhone(cb: () => void): () => void {
  phoneMql?.addEventListener('change', cb);
  return () => phoneMql?.removeEventListener('change', cb);
}

/** True while the phone layout applies. Follows rotation, split view and window resizing. */
export function usePhone(): boolean {
  return useSyncExternalStore(subscribePhone, isPhone, () => false);
}

/**
 * Marks <html> for styles/mobile.css before the first paint:
 * `data-ios` in the iOS app, `data-touch` when the finger is the pointer, `data-phone` while the
 * phone layout applies. Called once from main.tsx. On a desktop with a wide window it sets nothing.
 */
export function installPlatform(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (IS_IOS) {
    root.dataset.ios = IS_IPAD ? 'ipad' : 'iphone';
    // An app does not zoom: focusing a field or a double tap would otherwise scale the whole interface.
    document.querySelector('meta[name="viewport"]')?.setAttribute('content', 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover');
  }
  if (IS_TOUCH) root.dataset.touch = '';
  const sync = () => { if (isPhone()) root.dataset.phone = ''; else delete root.dataset.phone; };
  sync();
  subscribePhone(sync);
  // Dev only: `?safe=59,34` stands in for a notch and a home indicator in a desktop browser.
  const safe = dev ? params.get('safe') : null;
  if (safe) {
    const [top = '0', bottom = '0'] = safe.split(',');
    root.style.setProperty('--safe-top', `${Number(top) || 0}px`);
    root.style.setProperty('--safe-bottom', `${Number(bottom) || 0}px`);
  }
}
