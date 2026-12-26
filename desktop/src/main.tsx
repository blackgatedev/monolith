import { createRoot } from 'react-dom/client';
import './styles/global.css';
import './styles/web-mobile.css';
import { installMacWindow, installPlatform } from './lib/platform';
import { installTouch } from './lib/touch';

// Everything loads dynamically so one broken module shows an error instead of a white screen.
const q = new URLSearchParams(location.search);
const web = import.meta.env.MODE === 'web';
if (web) document.documentElement.dataset.monolithWeb = '';

// macOS: keep the top-left corner clear of the native window buttons (not in the popup cards).
// iOS and narrow windows: mark <html> for the phone layout and touch (styles/mobile.css).
if (!q.has('notify')) { installMacWindow(); installPlatform(); installTouch(); }

function showError(where: string, e: unknown) {
  console.error(`[monolith] failed to load ${where}`, e);
  const el = document.createElement('pre');
  el.style.cssText = 'position:fixed;inset:auto 16px 16px 16px;z-index:2147483647;margin:0;padding:14px 16px;background:#1a0d0d;color:#ffb4b4;border:1px solid #5a2323;border-radius:10px;font:12px/1.5 ui-monospace,monospace;white-space:pre-wrap;max-height:40vh;overflow:auto';
  el.textContent = `Failed to load ${where}.\n${e instanceof Error ? e.message : String(e)}`;
  document.body.appendChild(el);
}

// Preview harnesses exist only in dev builds; `?notify` (the desktop popup window) is permanent.
const devHarness = !web && import.meta.env.DEV
  ? (q.has('intro') || q.has('auth') || q.has('banners') ? 'intro' : q.has('db') ? 'db' : q.has('editor') ? 'editor' : q.has('search') ? 'search' : q.has('templates') ? 'templates' : q.has('tour') ? 'tour' : q.has('github') ? 'github' : q.has('discord') ? 'discord' : q.has('gowild') ? 'gowild' : q.has('roblox') ? 'roblox' : null)
  : null;
const harness = !web && q.has('notify') ? 'notify' : devHarness;

function mountApp() {
  if (web && import.meta.env.PROD && 'serviceWorker' in navigator) {
    void navigator.serviceWorker.register(import.meta.env.BASE_URL + 'offline.js').catch((e) => console.warn('[monolith] offline shell unavailable', e));
  }
  return Promise.all([import('./app/App'), import('./app/ErrorBoundary')])
    .then(([{ App }, { ErrorBoundary }]) => createRoot(document.getElementById('root')!).render(<ErrorBoundary><App /></ErrorBoundary>));
}

if (!harness) {
  if (web && navigator.locks) {
    // One tab owns the local replica and the rotating login session for this origin.
    const root = document.getElementById('root')!;
    root.textContent = 'Opening Monolith…';
    void navigator.locks.request('monolith-web', { ifAvailable: true }, async (lock) => {
      if (!lock) {
        root.textContent = 'Monolith is open in another tab. Close the other tab, then reload this page.';
        return;
      }
      await mountApp();
      await new Promise<void>(() => {}); // The browser releases the lock when the page closes.
    }).catch((e) => showError('app', e));
  } else {
    void mountApp().catch((e) => showError('app', e));
  }
}

// ── TEMP preview harnesses (?intro | ?auth | ?banners | ?db). Remove before ship. ──
if (import.meta.env.DEV && harness === 'intro') import('./intro/Harness').then((m) => m.mountIntroHarness()).catch((e) => showError('intro harness', e));
if (import.meta.env.DEV && harness === 'db') import('./database/__playground').then((m) => m.mountDbHarness()).catch((e) => showError('db harness', e));

// ── editor agent: TEMP harness (?editor | ?editor=stress). Remove before ship. ──
if (import.meta.env.DEV && harness === 'editor') import('./editor/__playground').then((m) => m.mountEditorHarness()).catch((e) => showError('editor harness', e));

// ── search agent: TEMP harness (?search | ?search=<query> | &stress). Remove before ship. ──
if (import.meta.env.DEV && harness === 'search') import('./search/Harness').then((m) => m.mountSearchHarness()).catch((e) => showError('search harness', e));

// ── core agent: transparent desktop-notification popup window (?notify). Permanent, not a harness. ──
// ── demo tour agent: TEMP harness (?tour | &scene=N | &manual). Remove before ship. ──
if (import.meta.env.DEV && harness === 'tour') import('./onboarding/Harness').then((m) => m.mountTourHarness()).catch((e) => showError('tour harness', e));

// ── github agent: TEMP harness (?github | &path=owner/repo/pull/42/files). Remove before ship. ──
if (import.meta.env.DEV && harness === 'github') import('./integrations/github/Harness').then((m) => m.mountGitHubHarness()).catch((e) => showError('github harness', e));

// ── TEMP harness (?gowild | &demo). Remove before ship. ──
if (import.meta.env.DEV && harness === 'gowild') import('./integrations/gowild/Harness').then((m) => m.mountGoWildHarness()).catch((e) => showError('gowild harness', e));

// ── TEMP harness (?roblox | &showcase | &connect). Sample data in the browser. Remove before ship. ──
if (import.meta.env.DEV && harness === 'roblox') import('./integrations/roblox/Harness').then((m) => m.mountRobloxHarness()).catch((e) => showError('roblox harness', e));

if (harness === 'notify') import('./notify').then((m) => m.mountNotify()).catch((e) => showError('notify', e));

// ── templates agent: TEMP harness (?templates | &cat=career | &closed). Remove before ship. ──
if (import.meta.env.DEV && harness === 'templates') import('./templates/Harness').then((m) => m.mountTemplatesHarness()).catch((e) => showError('templates harness', e));

// ── discord agent: TEMP harness (?discord | &ch=<channelId> | &pane=home | &panel=members). Remove before ship. ──
if (import.meta.env.DEV && harness === 'discord') import('./integrations/discord/Harness').then((m) => m.mountDiscordHarness()).catch((e) => showError('discord harness', e));
