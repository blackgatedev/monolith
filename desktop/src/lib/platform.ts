// What differs between the Windows and macOS apps, known synchronously so the first paint is right.
// The interface is the same on both. Only three things change on a Mac:
//   1. the window: macOS draws its own close/minimize/zoom buttons at the top left, so the custom
//      Windows buttons are not rendered and the top-left corner keeps clear of them (MAC_WINDOW);
//   2. shortcut hints show the Mac modifier symbols (keys());
//   3. a few words name the Mac equivalent (OS.tray → "menu bar", OS.fileManager → "Finder").
// Every shortcut handler already accepts Ctrl or ⌘, so this file is about what is shown, not what works.

const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';

/** A Mac keyboard and Mac vocabulary (also true for the browser dev build opened on a Mac). */
export const IS_MAC = /Macintosh|Mac OS X/.test(ua);

const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
// Dev only: `?macwindow` previews the macOS window layout in a browser.
const forced = import.meta.env.DEV && typeof location !== 'undefined' && new URLSearchParams(location.search).has('macwindow');

/** The native macOS window with traffic lights overlaying the top-left corner of the page. */
export const MAC_WINDOW = (IS_MAC && inTauri) || forced;

const MAC_MOD: Record<string, string> = { Ctrl: '⌘', Shift: '⇧', Alt: '⌥' };
const MAC_ORDER = ['⌃', '⌥', '⇧', '⌘'];

/**
 * A shortcut hint written the Windows way ("Ctrl Shift H", "Alt+↑", "Previous (Ctrl+↑)") as this
 * platform's keyboard shows it. On macOS: "⇧⌘H", "⌥↑", "Previous (⌘↑)".
 * Search stays on Control ("⌃ Space"): ⌘Space belongs to Spotlight and never reaches the app.
 */
export function keys(hint: string): string {
  if (!IS_MAC) return hint;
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
  if (!IS_MAC) return parts;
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
export const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl';

/** Names of system things that are called differently on a Mac. */
export const OS = {
  /** Where the background icon lives. */
  tray: IS_MAC ? 'menu bar' : 'tray',
  fileManager: IS_MAC ? 'Finder' : 'File Explorer',
  /** The system's "do not disturb" feature. */
  focus: IS_MAC ? 'Focus' : 'Focus Assist',
  computer: IS_MAC ? 'Mac' : 'PC',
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
