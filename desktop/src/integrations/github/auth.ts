// GitHub sign-in state. Small and eager-safe (the sidebar, search and settings read it); the heavy view is lazy.
import { create } from 'zustand';
import { bridge, isTauri } from '@/lib/bridge';
import { onWorkspaceChange, scopedKey } from '@/lib/workspaceScope';
import {
  clearToken, deviceStart, devicePoll, hasToken, importFromCli, setToken, setTransportMode, transportMode, demoKey, forgetWebToken, pointAtWorkspaceToken,
} from './transport';

/** OAuth App client ID for the device flow (public; no secret). Empty = the "Sign in with GitHub" button is hidden. */
export const GITHUB_CLIENT_ID: string = (import.meta.env.VITE_GITHUB_CLIENT_ID as string | undefined)?.trim() ?? '';
export const GITHUB_SCOPES = 'repo read:org notifications workflow';
const kvViewer = () => scopedKey('github.viewer');

export interface GhViewer { login: string; name: string | null; avatarUrl: string }
export interface DeviceFlow { userCode: string; verificationUri: string; expiresAt: number }

interface AuthState {
  status: 'unknown' | 'signedOut' | 'signedIn';
  demo: boolean;
  viewer: GhViewer | null;
  scopes: string[] | null;
  device: DeviceFlow | null;
  error: string | null;
}

export const useGhAuth = create<AuthState>(() => ({ status: 'unknown', demo: false, viewer: null, scopes: null, device: null, error: null }));
const set = useGhAuth.setState;

let initP: Promise<void> | null = null;
let watching = false;
/** Reads the stored sign-in once per workspace (cheap: a keyring lookup + cached viewer). */
export function initGitHubAuth(): Promise<void> {
  if (!watching) {
    watching = true;
    // Each workspace has its own GitHub account: drop this one's state and read the next one's.
    onWorkspaceChange(() => {
      if (!initP) return;
      initP = null;
      void import('./client').then(({ clearCache }) => clearCache());
      if (deviceAbort) deviceAbort.cancelled = true;
      setTransportMode(isTauri ? 'native' : 'web');
      set({ status: 'unknown', demo: false, viewer: null, scopes: null, device: null, error: null });
      void initGitHubAuth();
    });
  }
  return (initP ??= (async () => {
    try {
      await pointAtWorkspaceToken();
      if (!isTauri && (await bridge.kv.get<boolean>(demoKey()))) { setTransportMode('fixtures'); await afterSignIn(true); return; }
      const cached = await bridge.kv.get<GhViewer>(kvViewer());
      if (!(await hasToken())) { set({ status: 'signedOut', viewer: null }); return; }
      set({ status: 'signedIn', viewer: cached ?? null });
      void refreshViewer();
    } catch (e) {
      console.warn('[github] auth init failed', e instanceof Error ? e.message : e);
      set({ status: 'signedOut' });
    }
  })());
}

async function refreshViewer(): Promise<boolean> {
  const { api } = await import('./api');
  const { lastScopes } = await import('./client');
  try {
    const r = await api.viewer();
    const viewer: GhViewer = { login: r.data.login, name: r.data.name ?? null, avatarUrl: r.data.avatar_url };
    const raw = r.headers['x-oauth-scopes'];
    set({ status: 'signedIn', viewer, scopes: raw !== undefined ? raw.split(',').map((s) => s.trim()).filter(Boolean) : lastScopes, error: null });
    if (transportMode() !== 'fixtures') await bridge.kv.set(kvViewer(), viewer);
    return true;
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status === 401) { await signOutGitHub(); set({ error: 'Your GitHub sign-in expired. Sign in again.' }); }
    return false;
  }
}

async function afterSignIn(demo = false) {
  set({ status: 'signedIn', demo, error: null, device: null });
  const ok = await refreshViewer();
  if (!ok && !demo) throw new Error(useGhAuth.getState().error ?? 'Couldn’t verify the GitHub token.');
}

export async function signInWithToken(token: string) {
  await setToken(token);
  try { await afterSignIn(); } catch (e) { await clearToken(); set({ status: 'signedOut' }); throw e; }
}

export async function signInWithCli() {
  await importFromCli();
  try { await afterSignIn(); } catch (e) { await clearToken(); set({ status: 'signedOut' }); throw e; }
}

/** Browser preview only: sample data, no network. */
export async function startDemo() {
  setTransportMode('fixtures');
  await bridge.kv.set(demoKey(), true);
  await afterSignIn(true);
}

let deviceAbort: { cancelled: boolean } | null = null;
/** OAuth device flow: shows a code, opens github.com/login/device, polls until approved. */
export async function signInWithDevice(): Promise<void> {
  if (!GITHUB_CLIENT_ID) throw new Error('GitHub sign-in isn’t configured in this build.');
  if (deviceAbort) deviceAbort.cancelled = true;
  const ctl = { cancelled: false };
  deviceAbort = ctl;
  const start = await deviceStart(GITHUB_CLIENT_ID, GITHUB_SCOPES);
  set({ device: { userCode: start.userCode, verificationUri: start.verificationUri, expiresAt: Date.now() + start.expiresIn * 1000 }, error: null });
  try { await navigator.clipboard.writeText(start.userCode); } catch { /* clipboard optional */ }
  void bridge.win.openExternal(start.verificationUri);
  let interval = Math.max(5, start.interval) * 1000;
  const deadline = Date.now() + start.expiresIn * 1000;
  while (!ctl.cancelled && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, interval));
    if (ctl.cancelled) return;
    const p = await devicePoll(GITHUB_CLIENT_ID, start.deviceCode);
    if (p.status === 'ok') { setTransportMode('native'); await afterSignIn(); return; }
    if (p.status === 'slow_down') interval = (p.interval ?? interval / 1000 + 5) * 1000;
    else if (p.status !== 'pending') { set({ device: null }); throw new Error(p.message ?? 'GitHub sign-in failed.'); }
  }
  set({ device: null });
  if (!ctl.cancelled) throw new Error('The code expired. Start again.');
}
export function cancelDevice() { if (deviceAbort) deviceAbort.cancelled = true; set({ device: null }); }

export async function signOutGitHub() {
  if (transportMode() === 'fixtures') { await bridge.kv.set(demoKey(), false); setTransportMode(isTauri ? 'native' : 'web'); }
  else await clearToken();
  forgetWebToken();
  await bridge.kv.set(kvViewer(), null);
  const { clearCache } = await import('./client');
  clearCache();
  set({ status: 'signedOut', viewer: null, scopes: null, demo: false });
}
