// Where GitHub requests go:
// - 'native': the Rust proxy (desktop). The token stays in the OS keyring and never reaches JS.
// - 'web': browser dev with a pasted token (kept in the mock secrets store), straight to api.github.com (CORS-enabled).
// - 'fixtures': sample data for the browser preview / UI review (no network).
import { isTauri } from '@/lib/bridge';
import { bridge } from '@/lib/bridge';
import { activeWorkspace, scopedKey } from '@/lib/workspaceScope';

export interface GhRawRequest { method: string; path: string; headers?: Record<string, string>; body?: string }
export interface GhRawResponse { status: number; headers: Record<string, string>; body: string }
export type TransportMode = 'native' | 'web' | 'fixtures';

// Per workspace (Personal keeps the original keys). Native token keys are chosen in Rust via github_set_workspace.
export const tokenKey = () => scopedKey('github.token');
export const demoKey = () => scopedKey('github.demo');

/** Point the native token store at the active workspace's sign-in. */
export async function pointAtWorkspaceToken(): Promise<void> {
  webToken = undefined;
  if (isTauri) await invoke('github_set_workspace', { workspace: activeWorkspace() });
}

let mode: TransportMode = isTauri ? 'native' : 'web';
export const transportMode = () => mode;
export function setTransportMode(m: TransportMode) { mode = m; }

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const core = await import('@tauri-apps/api/core');
  return core.invoke<T>(cmd, args);
}

let webToken: string | null | undefined;
async function tokenForWeb(): Promise<string | null> {
  if (webToken === undefined) webToken = await bridge.secrets.get(tokenKey());
  return webToken;
}
export function forgetWebToken() { webToken = undefined; }

export async function rawRequest(req: GhRawRequest): Promise<GhRawResponse> {
  if (mode === 'fixtures') return (await import('./fixtures')).respond(req);
  if (mode === 'native') return invoke<GhRawResponse>('github_request', { req: { method: req.method, path: req.path, headers: req.headers ?? {}, body: req.body ?? null } });
  const token = await tokenForWeb();
  if (!token) throw new Error('Not signed in to GitHub.');
  const res = await fetch(req.path.startsWith('https://') ? req.path : `https://api.github.com${req.path}`, {
    method: req.method,
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(req.headers ?? {}), Authorization: `Bearer ${token}` },
    body: req.body,
    cache: 'no-store',
  });
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  return { status: res.status, headers, body: res.status === 304 ? '' : await res.text() };
}

/** Binary GET (job logs, raw files). */
export async function rawDownload(path: string): Promise<Uint8Array> {
  if (mode === 'fixtures') return (await import('./fixtures')).download(path);
  if (mode === 'native') return new Uint8Array(await invoke<ArrayBuffer>('github_download', { path }));
  const token = await tokenForWeb();
  const res = await fetch(`https://api.github.com${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`GitHub returned ${res.status}.`);
  return new Uint8Array(await res.arrayBuffer());
}

// ── Token management (never returns the token) ──────────────────────────────
export async function hasToken(): Promise<boolean> {
  if (mode === 'fixtures') return true;
  if (isTauri) return invoke<boolean>('github_has_token');
  return !!(await tokenForWeb());
}

export async function setToken(token: string): Promise<void> {
  const t = token.trim();
  if (isTauri) { await invoke('github_set_token', { token: t }); mode = 'native'; return; }
  if (!/^[A-Za-z0-9_.-]{20,512}$/.test(t)) throw new Error('That doesn’t look like a GitHub token.');
  await bridge.secrets.set(tokenKey(), t);
  webToken = t;
  mode = 'web';
}

export async function clearToken(): Promise<void> {
  if (isTauri) await invoke('github_sign_out');
  else await bridge.secrets.delete(tokenKey());
  webToken = undefined;
}

export const canUseCli = () => isTauri;
export async function cliAvailable(): Promise<boolean> {
  if (!isTauri) return false;
  try { return await invoke<boolean>('github_gh_available'); } catch { return false; }
}
export async function importFromCli(): Promise<void> {
  await invoke('github_import_gh');
  mode = 'native';
}

export interface DeviceStart { deviceCode: string; userCode: string; verificationUri: string; expiresIn: number; interval: number }
export interface DevicePoll { status: 'ok' | 'pending' | 'slow_down' | 'expired' | 'denied' | 'error'; interval?: number | null; message?: string | null }
export const deviceStart = (clientId: string, scope: string) => invoke<DeviceStart>('github_device_start', { clientId, scope });
export const devicePoll = (clientId: string, deviceCode: string) => invoke<DevicePoll>('github_device_poll', { clientId, deviceCode });
