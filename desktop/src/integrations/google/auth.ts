// Google OAuth for installed apps: loopback redirect + PKCE (RFC 7636).
// Refresh token → OS keyring (bridge.secrets). Access token → memory; metadata → kv.
import { bridge, isWeb } from '@/lib/bridge';
import { scopedKey } from '@/lib/workspaceScope';
import { getState } from '@/store';
import { requestGoogleToken, revokeGoogleToken } from './auth.web';

export const SCOPE = 'https://www.googleapis.com/auth/calendar';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

// Each workspace has its own Google sign-in (Personal keeps the original keys).
const KEYS = {
  client: 'google.client', // kv: { clientId }
  token: 'google.token', // kv: { expiresAt, scope, connectedAt }
  state: 'google.state', // kv: SyncState
  refresh: 'google.refreshToken', // secret
  secret: 'google.clientSecret', // secret (desktop clients still require it at the token endpoint)
} as const;
export const K: Readonly<Record<keyof typeof KEYS, string>> = new Proxy(KEYS, { get: (t, k: keyof typeof KEYS) => scopedKey(t[k]) });

/** Forget the cached access token (the active workspace changed). */
export function resetAccess() { access = null; }

export interface ClientConfig { clientId: string; clientSecret: string | null; fromEnv: boolean }

export async function getClient(): Promise<ClientConfig> {
  const saved = await bridge.kv.get<{ clientId?: string }>(K.client);
  const envId = (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) ?? '';
  if (isWeb) return { clientId: saved?.clientId || envId, clientSecret: null, fromEnv: !saved?.clientId && !!envId };
  const envSecret = (import.meta.env.VITE_GOOGLE_CLIENT_SECRET as string | undefined) ?? null;
  const secret = (await bridge.secrets.get(K.secret).catch(() => null)) ?? envSecret;
  const clientId = saved?.clientId?.trim() || envId;
  return { clientId, clientSecret: secret || null, fromEnv: !saved?.clientId && !!envId };
}

export async function saveClient(clientId: string, clientSecret: string) {
  await bridge.kv.set(K.client, { clientId: clientId.trim() });
  if (clientSecret.trim()) await bridge.secrets.set(K.secret, clientSecret.trim());
  else await bridge.secrets.delete(K.secret).catch(() => {});
}

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function randomString(n = 48) { return b64url(crypto.getRandomValues(new Uint8Array(n))); }
async function challengeOf(verifier: string) { return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))); }

type AccessToken = { token: string; expiresAt: number };
let access: AccessToken | null = null;
const webAccess = new Map<string, AccessToken>();
const webKey = () => JSON.stringify([getState().session?.serverUrl, getState().session?.user.id, K.token]);
export function clearWebGoogleAccess() { webAccess.clear(); }

interface TokenResponse { access_token: string; expires_in: number; refresh_token?: string; scope?: string; error?: string; error_description?: string }

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  const json = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || json.error) throw new AuthError(json.error_description || json.error || `Token request failed (${res.status})`, json.error === 'invalid_grant');
  return json;
}

export class AuthError extends Error { constructor(msg: string, readonly revoked = false) { super(msg); } }

/** Full interactive sign-in. Resolves once tokens are stored. */
export async function connect(webClientId?: string): Promise<void> {
  if (isWeb) {
    const key = webKey();
    const clientId = webClientId?.trim();
    if (!clientId) throw new AuthError('Add your web OAuth client ID first.');
    const token = await requestGoogleToken(clientId, SCOPE);
    if (key !== webKey()) throw new AuthError('The active workspace changed. Connect again.');
    webAccess.set(key, token);
    await saveClient(clientId, '');
    return;
  }
  const { clientId, clientSecret } = await getClient();
  if (!clientId) throw new AuthError('Add your OAuth client ID first.');
  const verifier = randomString(48);
  const challenge = await challengeOf(verifier);
  const state = randomString(16);
  const { code, redirectUri } = await bridge.oauth.loopback((redirect) => `${AUTH_URL}?${new URLSearchParams({
    client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: SCOPE, code_challenge: challenge,
    code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent', state, include_granted_scopes: 'true',
  })}`);
  const tok = await tokenRequest({
    code, client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}), code_verifier: verifier,
    grant_type: 'authorization_code', redirect_uri: redirectUri,
  });
  if (!tok.refresh_token) throw new AuthError('Google did not return a refresh token. Remove Monolith from your Google account permissions and try again.');
  await bridge.secrets.set(K.refresh, tok.refresh_token);
  access = { token: tok.access_token, expiresAt: Date.now() + tok.expires_in * 1000 };
  await bridge.kv.set(K.token, { expiresAt: access.expiresAt, scope: tok.scope ?? SCOPE, connectedAt: Date.now() });
}

export async function isConnected(): Promise<boolean> {
  if (isWeb) return (webAccess.get(webKey())?.expiresAt ?? 0) > Date.now();
  return !!(await bridge.secrets.get(K.refresh).catch(() => null));
}

/** Valid access token (refreshes when within 60 s of expiry). */
export async function getAccessToken(force = false): Promise<string> {
  if (isWeb) {
    const key = webKey();
    const current = webAccess.get(key);
    if (!force && current && current.expiresAt > Date.now()) return current.token;
    webAccess.delete(key);
    throw new AuthError('Reconnect Google Calendar to resume sync.', true);
  }
  if (!force && access && access.expiresAt - 60_000 > Date.now()) return access.token;
  const refresh = await bridge.secrets.get(K.refresh);
  if (!refresh) throw new AuthError('Not connected', true);
  const { clientId, clientSecret } = await getClient();
  const tok = await tokenRequest({ refresh_token: refresh, client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}), grant_type: 'refresh_token' });
  access = { token: tok.access_token, expiresAt: Date.now() + tok.expires_in * 1000 };
  if (tok.refresh_token) await bridge.secrets.set(K.refresh, tok.refresh_token);
  const meta = (await bridge.kv.get<Record<string, unknown>>(K.token)) ?? {};
  await bridge.kv.set(K.token, { ...meta, expiresAt: access.expiresAt });
  return access.token;
}

export async function disconnect(): Promise<void> {
  if (isWeb) {
    const key = webKey();
    const token = webAccess.get(key);
    if (token) revokeGoogleToken(token.token);
    webAccess.delete(key);
    return;
  }
  const refresh = await bridge.secrets.get(K.refresh).catch(() => null);
  if (refresh) fetch(`${REVOKE_URL}?token=${encodeURIComponent(refresh)}`, { method: 'POST' }).catch(() => {});
  access = null;
  await bridge.secrets.delete(K.refresh).catch(() => {});
  await bridge.kv.set(K.token, null);
}
