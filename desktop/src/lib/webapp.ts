// The web app: the browser build (`npm run build:webapp`) opened from a phone's home screen.
// It is the same interface on the same local-first store the browser dev build uses (IndexedDB,
// lib/bridge.mock.ts), syncing with the server like every other client. Unlike the iOS app it
// needs no signing, so nothing about it expires. Two things make it behave like an installed app:
// its files are kept for starts without a connection (webapp/sw.js), and the browser is asked not
// to clear its data when storage runs short.

/** Called once from main.tsx. Does nothing in the desktop and iOS apps or in dev. */
export function installWebApp(): void {
  if (import.meta.env.MODE !== 'webapp' || typeof navigator === 'undefined') return;
  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('[webapp] cannot keep the app for offline starts', e));
    });
  }
  void navigator.storage?.persist?.().catch(() => false);
}
