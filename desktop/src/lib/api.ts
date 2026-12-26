// Server REST client + session lifecycle (shell agent). Signatures per CONTRACT.md.
import type { AuthRes, DeviceActivity, DeviceInfo, JoinRequest, LoginReq, RegisterReq, Session, SpaceRecord, User, WorkspaceInvite, WorkspaceMember, WorkspaceRecord, WorkspaceRole } from '@monolith/shared';
import { newId } from '@monolith/shared';
import { bridge, isWeb } from '@/lib/bridge';
import { getState, setSession } from '@/store';
import { IS_IPAD } from './platform';

export const DEFAULT_SERVER_URL: string =
  (import.meta.env?.VITE_SERVER_URL as string | undefined)?.replace(/\/$/, '') ||
  (isWeb && import.meta.env.PROD ? (import.meta.env.BASE_URL === '/' ? location.origin : '') : 'http://localhost:8787');

const REFRESH_KEY = 'refreshToken';
/** Refresh this long before the access token expires. */
const REFRESH_SKEW = 60_000;

export class ApiError extends Error {
  constructor(public code: string, public status = 0, message?: string) {
    super(message ?? code);
  }
}

const trim = (u: string) => u.trim().replace(/\/+$/, '');

async function json<T>(res: Response): Promise<T> {
  let body: unknown = null;
  try { body = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    const code = (body && typeof body === 'object' && 'error' in body && typeof (body as { error: unknown }).error === 'string')
      ? (body as { error: string }).error : `http_${res.status}`;
    throw new ApiError(code, res.status);
  }
  return body as T;
}

async function post<T>(url: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  } catch {
    throw new ApiError('network', 0, 'Can’t reach the server');
  }
  return json<T>(res);
}

/**
 * Access-token expiry on THIS device's clock. `AuthRes.expiresAt` is server time: with a client clock
 * 15+ min fast every call refreshed (and hit the refresh rate limit); with one slow, expired tokens were
 * sent, and the WS 4401 that followed signed the user out. The JWT's lifetime (exp - iat) is skew-free.
 */
function localExpiry(a: AuthRes): number {
  try {
    const b64 = a.accessToken.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const p = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as { exp?: unknown; iat?: unknown };
    if (typeof p.exp === 'number' && typeof p.iat === 'number' && p.exp > p.iat) return Date.now() + (p.exp - p.iat) * 1000;
  } catch { /* not a JWT we can read */ }
  return a.expiresAt;
}

async function adopt(serverUrl: string, a: AuthRes): Promise<Session> {
  await bridge.secrets.set(REFRESH_KEY, a.refreshToken);
  const session: Session = { mode: 'cloud', user: a.user, serverUrl, accessToken: a.accessToken, expiresAt: localExpiry(a) };
  await setSession(session);
  scheduleRefresh(session);
  return session;
}

/** Device descriptor sent with login/register so other devices can offer handoff. */
export async function deviceDescriptor() {
  const [name, platform, appVersion] = await Promise.all([
    bridge.app.deviceName().catch(() => 'This device'),
    bridge.app.platform().catch(() => 'web' as const),
    bridge.app.version().catch(() => '0.0.0'),
  ]);
  // iOS does not tell apps the device's own name; the core says "iPhone", and the webview knows an iPad.
  return { name: IS_IPAD && name === 'iPhone' ? 'iPad' : name, platform, appVersion };
}

export async function register(serverUrl: string, req: RegisterReq): Promise<Session> {
  const url = trim(serverUrl);
  return adopt(url, await post<AuthRes>(`${url}/auth/register`, { ...req, device: await deviceDescriptor() }));
}

export async function login(serverUrl: string, req: LoginReq): Promise<Session> {
  const url = trim(serverUrl);
  return adopt(url, await post<AuthRes>(`${url}/auth/login`, { ...req, device: await deviceDescriptor() }));
}

export async function createLocalProfile(p: { name: string; username: string; email: string }): Promise<Session> {
  const user: User = {
    id: newId(), username: p.username || p.name.toLowerCase().replace(/[^a-z0-9_.]/g, '') || 'me',
    email: p.email, name: p.name || p.username, avatarAssetId: null, createdAt: Date.now(),
  };
  const session: Session = { mode: 'local', user, serverUrl: null, accessToken: null, expiresAt: null };
  await bridge.kv.set('profile.firstRun', true);
  await setSession(session);
  return session;
}

export async function logout(): Promise<void> {
  const s = getState().session;
  if (refreshTimer) clearTimeout(refreshTimer);
  try {
    const sync = await import('@/lib/sync');
    if (isWeb) {
      await sync.stopWebSync();
      const { clearWebGoogleAccess } = await import('@/integrations/google/auth');
      clearWebGoogleAccess();
    } else sync.stopSync();
  } catch { /* sync not loaded */ }
  if (s?.mode === 'cloud' && s.serverUrl) {
    const rt = await bridge.secrets.get(REFRESH_KEY);
    if (rt) void post(`${s.serverUrl}/auth/logout`, { refreshToken: rt }).catch(() => {});
  }
  await bridge.secrets.delete(REFRESH_KEY);
  await setSession(null);
}

// ── Token refresh ───────────────────────────────────────────────────────────
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let inflight: Promise<Session | null> | null = null;

function scheduleRefresh(s: Session) {
  if (refreshTimer) clearTimeout(refreshTimer);
  if (s.mode !== 'cloud' || !s.expiresAt) return;
  const delay = Math.max(5_000, s.expiresAt - Date.now() - REFRESH_SKEW);
  refreshTimer = setTimeout(() => { void refreshSession().catch(() => {}); }, delay);
}

/** Exchange the stored refresh token for a new access token. Resolves null when signed out / revoked. */
export function refreshSession(): Promise<Session | null> {
  if (inflight) return inflight;
  inflight = (async () => {
    const s = getState().session;
    if (!s || s.mode !== 'cloud' || !s.serverUrl) return null;
    const rt = await bridge.secrets.get(REFRESH_KEY);
    if (!rt) throw new ApiError('no_refresh_token', 401);
    try {
      const a = await post<AuthRes>(`${s.serverUrl}/auth/refresh`, { refreshToken: rt });
      // Signed out (or switched account) while the request was in flight: don't resurrect the session.
      const now = getState().session;
      if (now?.mode !== 'cloud' || now.user.id !== s.user.id) return null;
      return await adopt(s.serverUrl, a);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'network') { // retry later, keep session
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => { void refreshSession().catch(() => {}); }, 15_000);
      }
      throw e;
    }
  })().finally(() => { inflight = null; });
  return inflight;
}

/** A valid access token, refreshing first when it's about to expire. */
export async function getAccessToken(): Promise<string | null> {
  const s = getState().session;
  if (!s || s.mode !== 'cloud') return null;
  if (!s.accessToken || (s.expiresAt && s.expiresAt - Date.now() < REFRESH_SKEW / 2)) {
    const n = await refreshSession();
    return n?.accessToken ?? null;
  }
  return s.accessToken;
}

/** Call once at boot: resumes the refresh schedule for a persisted cloud session. */
export function resumeSession() {
  const s = getState().session;
  if (s?.mode === 'cloud') scheduleRefresh(s);
}

/** fetch() against the session's server with auth. Retries once after a 401 with a refreshed token. */
export async function authedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const s = getState().session;
  if (!s || s.mode !== 'cloud' || !s.serverUrl) throw new ApiError('not_cloud', 0);
  const url = /^https?:/.test(path) ? path : `${s.serverUrl}${path.startsWith('/') ? '' : '/'}${path}`;
  const go = async (token: string | null) => {
    const headers = new Headers(init.headers);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    try {
      return await fetch(url, { ...init, headers });
    } catch {
      throw new ApiError('network', 0, 'Can’t reach the server');
    }
  };
  const sent = await getAccessToken();
  let res = await go(sent);
  if (res.status === 401) {
    // Another request may already have refreshed while this one was in flight: reuse its token instead
    // of rotating again (refreshes are single-flighted in refreshSession, too).
    const cur = getState().session;
    const fresh = cur?.mode === 'cloud' && cur.accessToken && cur.accessToken !== sent
      ? cur.accessToken
      : (await refreshSession().catch(() => null))?.accessToken;
    if (fresh) res = await go(fresh);
  }
  return res;
}

/** authedFetch + JSON decode + error mapping. */
export async function apiJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  return json<T>(await authedFetch(path, init));
}

export async function checkServer(url: string): Promise<boolean> {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 2500);
    const r = await fetch(trim(url) + '/health', { signal: ctl.signal });
    clearTimeout(t);
    return r.ok;
  } catch {
    return false;
  }
}

/** Update the server URL used by a cloud session (Settings → Sync & Server). */
export async function setServerUrl(url: string) {
  const s = getState().session;
  if (!s) return;
  if (isWeb && s.serverUrl !== trim(url)) {
    localStorage.setItem('monolith.serverUrl', trim(url));
    await logout();
    return;
  }
  await setSession({ ...s, serverUrl: trim(url) });
}

/** PATCH /me for cloud, local profile edit otherwise. */
export async function updateProfile(patch: Partial<Pick<User, 'name' | 'email' | 'avatarAssetId' | 'username'>>) {
  const s = getState().session;
  if (!s) return;
  let user: User = { ...s.user, ...patch };
  if (s.mode === 'cloud') {
    const { username: _u, ...serverPatch } = patch;
    try { user = await apiJson<User>('/me', { method: 'PATCH', body: JSON.stringify(serverPatch) }); } catch { /* keep optimistic */ }
  }
  await setSession({ ...getState().session!, user });
}

export async function changePassword(current: string, next: string) {
  await apiJson('/me/password', { method: 'POST', body: JSON.stringify({ current, next }) });
}

// ── Workspaces ──────────────────────────────────────────────────────────────
const J = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body ?? {}) });
export const workspacesApi = {
  list: () => apiJson<{ workspaces: WorkspaceRecord[]; roles: Record<string, WorkspaceRole> }>('/workspaces'),
  create: (record: WorkspaceRecord) => apiJson<WorkspaceRecord>('/workspaces', J({ record })),
  delete: (id: string) => apiJson<{ ok: true }>(`/workspaces/${id}`, { method: 'DELETE' }),
  transfer: (id: string, userId: string) => apiJson<{ ok: true }>(`/workspaces/${id}/transfer`, J({ userId })),
  join: (inviteCode: string, message?: string) => apiJson<{ status: 'pending' | 'joined'; workspaceId: string }>('/workspaces/join', J({ inviteCode: inviteCode.trim().toUpperCase(), message })),
  leave: (id: string) => apiJson<{ ok: true }>(`/workspaces/${id}/leave`, J({})),
  members: (id: string) => apiJson<WorkspaceMember[]>(`/workspaces/${id}/members`),
  setRole: (id: string, userId: string, role: WorkspaceRole) => apiJson<WorkspaceMember>(`/workspaces/${id}/members/${userId}`, { method: 'PATCH', body: JSON.stringify({ role }) }),
  removeMember: (id: string, userId: string) => apiJson<{ ok: true }>(`/workspaces/${id}/members/${userId}`, { method: 'DELETE' }),
  requests: (id: string) => apiJson<(JoinRequest & { workspaceId: string })[]>(`/workspaces/${id}/requests`),
  approve: (id: string, userId: string, role?: WorkspaceRole) => apiJson<WorkspaceMember>(`/workspaces/${id}/requests/${userId}/approve`, J(role ? { role } : {})),
  deny: (id: string, userId: string) => apiJson<{ ok: true }>(`/workspaces/${id}/requests/${userId}/deny`, J({})),
  rotateInvite: (id: string) => apiJson<{ inviteCode: string }>(`/workspaces/${id}/invite/rotate`, J({})),
  invite: (id: string, login: string, role: WorkspaceRole) => apiJson<WorkspaceInvite>(`/workspaces/${id}/invites`, J({ login, role })),
  myInvites: () => apiJson<WorkspaceInvite[]>('/me/invites'),
  respondInvite: (inviteId: string, accept: boolean) => apiJson<{ ok: true; workspaceId: string }>(`/me/invites/${inviteId}/${accept ? 'accept' : 'decline'}`, J({})),
  spaces: (id: string) => apiJson<{ spaces: SpaceRecord[]; memberOf: string[] }>(`/workspaces/${id}/spaces`),
  /** Ask to join a restricted space (or join an open one). */
  requestSpaceAccess: (spaceId: string, message?: string) => apiJson<{ status: 'pending' | 'joined' }>(`/spaces/${spaceId}/request-access`, J({ message })),
};

// ── Devices ─────────────────────────────────────────────────────────────────
export const devicesApi = {
  list: () => apiJson<DeviceInfo[]>('/me/devices'),
  rename: (id: string, name: string) => apiJson<DeviceInfo>(`/me/devices/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  signOut: (id: string) => apiJson<{ ok: true }>(`/me/devices/${id}`, { method: 'DELETE' }),
  activity: () => apiJson<DeviceActivity[]>('/me/activity'),
};
