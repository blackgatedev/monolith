import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import type { AuthRes, User } from '@monolith/shared';
import { newId } from './ids.ts';
import { config } from './config.ts';
import { all, get, run, tx } from './db.ts';
import { DeviceSchema, deviceRoutes, forgetDevice, registerDevice, touchDevice, type DeviceInput } from './devices.ts';
import { bad, conflict, notFound, parse, unauthorized } from './http.ts';
import { emitProfileChange } from './profile-events.ts';

// ── Password hashing: scrypt N=2^15 r=8 p=1, 16-byte salt ──────────────────
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEYLEN = 64;

function scryptAsync(pw: string, salt: Buffer, opts: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(pw.normalize('NFKC'), salt, KEYLEN, { ...opts, maxmem: SCRYPT.maxmem }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(pw, salt, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, keyB64] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scryptAsync(pw, Buffer.from(saltB64, 'base64'), { N: +n, r: +r, p: +p });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

// A dummy hash so unknown-user logins take the same time as wrong-password ones.
let dummyHash: Promise<string> | null = null;
const getDummyHash = () => (dummyHash ??= hashPassword(randomBytes(16).toString('hex')));

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const opaque = (bytes = 32) => randomBytes(bytes).toString('base64url');

// ── Users ───────────────────────────────────────────────────────────────────
export interface UserRow {
  id: string;
  username: string;
  email: string;
  name: string;
  password_hash: string;
  avatar_asset_id: string | null;
  created_at: number;
}
export const toUser = (r: UserRow): User => ({
  id: r.id,
  username: r.username,
  email: r.email,
  name: r.name,
  avatarAssetId: r.avatar_asset_id,
  createdAt: Number(r.created_at),
});
export const getUserRow = (id: string) => get<UserRow>(`SELECT * FROM users WHERE id = ?`, id);
export function publicUser(id: string) {
  const r = getUserRow(id);
  return r ? { id: r.id, username: r.username, name: r.name, avatarAssetId: r.avatar_asset_id } : undefined;
}

// ── Tokens ──────────────────────────────────────────────────────────────────
/** How long a rotated refresh token may be presented again without tripping reuse detection. */
const REUSE_GRACE_MS = Number(process.env.REFRESH_REUSE_GRACE_MS ?? 30_000);

export async function signAccess(userId: string, sid: string): Promise<{ token: string; expiresAt: number }> {
  const exp = Math.floor(Date.now() / 1000) + config.accessTtlSec;
  const token = await new SignJWT({ sid })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setIssuer('monolith')
    .setAudience('monolith')
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(config.jwtSecret);
  return { token, expiresAt: exp * 1000 };
}

export interface Principal {
  userId: string;
  /** Refresh-token family (session) for JWTs; null for PATs. */
  sid: string | null;
  via: 'jwt' | 'pat';
  /** PAT id (MCP clients). */
  tokenId?: string;
}

/** A JWT stays valid only while its session (refresh family) still has a live refresh token. */
export function sessionAlive(familyId: string | null): boolean {
  if (!familyId) return true;
  return !!get(`SELECT 1 FROM refresh_tokens WHERE family_id = ? AND revoked_at IS NULL AND expires_at > ? LIMIT 1`, familyId, Date.now());
}

export async function verifyAccess(token: string): Promise<Principal | null> {
  try {
    const { payload } = await jwtVerify(token, config.jwtSecret, {
      issuer: 'monolith',
      audience: 'monolith',
      algorithms: ['HS256'],
    });
    if (typeof payload.sub !== 'string') return null;
    return { userId: payload.sub, sid: typeof payload.sid === 'string' ? payload.sid : null, via: 'jwt' };
  } catch {
    return null;
  }
}

export const PAT_PREFIX = 'mono_pat_';
export function verifyPat(token: string): Principal | null {
  if (!token.startsWith(PAT_PREFIX)) return null;
  const row = get<{ id: string; user_id: string }>(
    `SELECT id, user_id FROM personal_tokens WHERE token_hash = ?`,
    sha256(token),
  );
  if (!row) return null;
  run(`UPDATE personal_tokens SET last_used_at = ? WHERE id = ?`, Date.now(), row.id);
  return { userId: row.user_id, sid: null, via: 'pat', tokenId: row.id };
}

function issueRefresh(userId: string, familyId: string): string {
  const token = opaque(32);
  const now = Date.now();
  run(
    `INSERT INTO refresh_tokens (id, user_id, family_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
    newId(),
    userId,
    familyId,
    sha256(token),
    now,
    now + config.refreshTtlMs,
  );
  return token;
}

async function authResponse(user: UserRow, familyId: string, refreshToken: string): Promise<AuthRes> {
  const { token, expiresAt } = await signAccess(user.id, familyId);
  return { user: toUser(user), accessToken: token, refreshToken, expiresAt };
}

async function newSession(user: UserRow, device: DeviceInput): Promise<AuthRes> {
  const family = newId();
  const refresh = tx(() => {
    registerDevice(user.id, family, device);
    return issueRefresh(user.id, family);
  });
  return authResponse(user, family, refresh);
}

/** Revoke a session family everywhere: refresh tokens, device row, live sockets (4401). */
export function revokeFamily(userId: string, familyId: string) {
  run(`UPDATE refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL`, Date.now(), familyId);
  forgetDevice(userId, familyId);
}

// ── Request auth helpers ────────────────────────────────────────────────────
declare module 'fastify' {
  interface FastifyRequest {
    principal?: Principal;
  }
}

export function bearer(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  if (h && /^Bearer\s+/i.test(h)) return h.replace(/^Bearer\s+/i, '').trim();
  return null;
}

/** Resolves JWT (and optionally PAT) into a principal; throws 401. */
export async function authenticate(req: FastifyRequest, opts: { allowPat?: boolean; allowQuery?: boolean } = {}) {
  let token = bearer(req);
  if (!token && opts.allowQuery) {
    const t = (req.query as Record<string, unknown> | undefined)?.token;
    if (typeof t === 'string') token = t;
  }
  if (!token) throw unauthorized();
  const p = token.startsWith(PAT_PREFIX) ? (opts.allowPat ? verifyPat(token) : null) : await verifyAccess(token);
  if (!p || !getUserRow(p.userId) || !sessionAlive(p.sid)) throw unauthorized('invalid_token');
  req.principal = p;
  return p;
}
export const uid = (req: FastifyRequest) => req.principal!.userId;

// ── Validation ──────────────────────────────────────────────────────────────
const username = z.string().trim().toLowerCase().regex(/^[a-z0-9_.]{3,32}$/, 'username must match [a-z0-9_.]{3,32}');
const email = z.string().trim().toLowerCase().pipe(z.email()).refine((s) => s.length <= 254);
const password = z.string().min(8, 'password must be at least 8 characters').max(1024);
const name = z.string().trim().min(1).max(100);

const RegisterSchema = z.object({ username, email, name, password, device: DeviceSchema });
const LoginSchema = z.object({ login: z.string().trim().toLowerCase().min(1).max(254), password: z.string().max(1024), device: DeviceSchema });
const RefreshSchema = z.object({ refreshToken: z.string().min(10).max(200) });
const PatchMeSchema = z
  .object({ name: name.optional(), email: email.optional(), avatarAssetId: z.string().max(64).nullable().optional() })
  .strict();
const PasswordSchema = z.object({ current: z.string().max(1024), next: password });
const TokenSchema = z.object({ name: z.string().trim().min(1).max(100) });

// ── Profile service (REST PATCH /me and MCP) ───────────────────────────────
export function getProfile(me: string): User {
  const row = getUserRow(me);
  if (!row) throw notFound();
  return toUser(row);
}

export function updateProfile(me: string, patch: unknown): User {
  const b = parse(PatchMeSchema, patch);
  if (b.email !== undefined) {
    const other = get<{ id: string }>(`SELECT id FROM users WHERE email = ?`, b.email);
    if (other && other.id !== me) throw conflict('email_taken');
  }
  const cur = getUserRow(me);
  if (!cur) throw notFound();
  run(
    `UPDATE users SET name = ?, email = ?, avatar_asset_id = ?, updated_at = ? WHERE id = ?`,
    b.name ?? cur.name,
    b.email ?? cur.email,
    b.avatarAssetId !== undefined ? b.avatarAssetId : cur.avatar_asset_id,
    Date.now(),
    me,
  );
  const next = getUserRow(me)!;
  if (next.name !== cur.name || next.avatar_asset_id !== cur.avatar_asset_id) {
    // the hub fans this out to the user's devices and coworkers
    emitProfileChange({ id: next.id, username: next.username, name: next.name, avatarAssetId: next.avatar_asset_id });
  }
  return toUser(next);
}

// ── Routes ──────────────────────────────────────────────────────────────────
export async function authRoutes(app: FastifyInstance) {
  const strict = { config: { rateLimit: { max: Number(process.env.AUTH_RATE_MAX) || 10, timeWindow: '1 minute' } } };
  const loose = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

  app.post('/auth/register', strict, async (req) => {
    const b = parse(RegisterSchema, req.body);
    if (get(`SELECT 1 FROM users WHERE username = ?`, b.username)) throw conflict('username_taken');
    if (get(`SELECT 1 FROM users WHERE email = ?`, b.email)) throw conflict('email_taken');
    const hash = await hashPassword(b.password);
    const now = Date.now();
    const id = newId();
    try {
      run(
        `INSERT INTO users (id, username, email, name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        id, b.username, b.email, b.name, hash, now, now,
      );
    } catch {
      throw conflict('username_taken'); // lost a race on the unique index
    }
    return newSession(getUserRow(id)!, b.device);
  });

  app.post('/auth/login', strict, async (req) => {
    const b = parse(LoginSchema, req.body);
    const row = get<UserRow>(`SELECT * FROM users WHERE username = ? OR email = ?`, b.login, b.login);
    if (!row) {
      await verifyPassword(b.password, await getDummyHash());
      throw unauthorized('invalid_credentials');
    }
    if (!(await verifyPassword(b.password, row.password_hash))) throw unauthorized('invalid_credentials');
    return newSession(row, b.device);
  });

  app.post('/auth/refresh', loose, async (req) => {
    const b = parse(RefreshSchema, req.body);
    const row = get<{ id: string; user_id: string; family_id: string; expires_at: number; revoked_at: number | null; replaced_by: string | null }>(
      `SELECT id, user_id, family_id, expires_at, revoked_at, replaced_by FROM refresh_tokens WHERE token_hash = ?`,
      sha256(b.refreshToken),
    );
    if (!row) throw unauthorized('invalid_token');
    // A just-rotated token presented again within the grace window is a benign race (two concurrent
    // refreshes, or the rotation response was lost / the app quit before storing it), not theft.
    // Issue another token in the same family; the earlier replacement stays valid too.
    const benignReuse = row.revoked_at !== null && row.replaced_by !== null
      && Date.now() - Number(row.revoked_at) < REUSE_GRACE_MS && sessionAlive(row.family_id);
    if (row.revoked_at !== null && !benignReuse) {
      // Reuse of a rotated token: assume theft, kill the whole session family.
      revokeFamily(row.user_id, row.family_id);
      req.log.warn({ userId: row.user_id, family: row.family_id }, 'refresh token reuse detected');
      throw unauthorized('token_reused');
    }
    if (Number(row.expires_at) < Date.now()) throw unauthorized('token_expired');
    const user = getUserRow(row.user_id);
    if (!user) throw unauthorized('invalid_token');
    const next = tx(() => {
      const token = issueRefresh(user.id, row.family_id);
      if (!benignReuse) run(`UPDATE refresh_tokens SET revoked_at = ?, replaced_by = ? WHERE id = ?`, Date.now(), sha256(token), row.id);
      touchDevice(row.family_id);
      return token;
    });
    return authResponse(user, row.family_id, next);
  });

  app.post('/auth/logout', loose, async (req) => {
    const b = parse(RefreshSchema, req.body);
    const row = get<{ family_id: string; user_id: string }>(`SELECT family_id, user_id FROM refresh_tokens WHERE token_hash = ?`, sha256(b.refreshToken));
    if (row) revokeFamily(row.user_id, row.family_id);
    return { ok: true };
  });

  await deviceRoutes(app, revokeFamily);

  // ── /me ─────────────────────────────────────────────────────────────────
  app.register(async (r) => {
    r.addHook('preHandler', async (req) => {
      await authenticate(req);
    });

    r.get('/me', async (req) => getProfile(uid(req)));

    r.patch('/me', async (req) => updateProfile(uid(req), req.body));

    r.post('/me/password', strict, async (req) => {
      const b = parse(PasswordSchema, req.body);
      const me = getUserRow(uid(req))!;
      if (!(await verifyPassword(b.current, me.password_hash))) throw unauthorized('invalid_credentials');
      const hash = await hashPassword(b.next);
      const sid = req.principal!.sid;
      tx(() => {
        run(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`, hash, Date.now(), me.id);
        // Sign out every other session (device); keep the one that made the change.
        const others = all<{ family_id: string }>(
          `SELECT DISTINCT family_id FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL AND family_id != ?`, me.id, sid ?? '',
        );
        for (const o of others) revokeFamily(me.id, o.family_id);
      });
      return { ok: true };
    });

    // Personal access tokens (for MCP clients).
    r.post('/me/tokens', async (req) => {
      const b = parse(TokenSchema, req.body);
      const me = uid(req);
      const count = get<{ n: number }>(`SELECT COUNT(*) AS n FROM personal_tokens WHERE user_id = ?`, me)!;
      if (Number(count.n) >= 50) throw bad('too_many_tokens');
      const token = PAT_PREFIX + opaque(32);
      const id = newId();
      run(
        `INSERT INTO personal_tokens (id, user_id, name, token_hash, prefix, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        id, me, b.name, sha256(token), token.slice(0, PAT_PREFIX.length + 4), Date.now(),
      );
      return { id, token };
    });

    r.get('/me/tokens', async (req) =>
      all<{ id: string; name: string; prefix: string; created_at: number; last_used_at: number | null }>(
        `SELECT id, name, prefix, created_at, last_used_at FROM personal_tokens WHERE user_id = ? ORDER BY created_at DESC`,
        uid(req),
      ).map((t) => ({
        id: t.id,
        name: t.name,
        prefix: t.prefix,
        createdAt: Number(t.created_at),
        lastUsedAt: t.last_used_at === null ? null : Number(t.last_used_at),
      })),
    );

    r.delete<{ Params: { id: string } }>('/me/tokens/:id', async (req) => {
      const res = run(`DELETE FROM personal_tokens WHERE id = ? AND user_id = ?`, req.params.id, uid(req));
      if (Number(res.changes) === 0) throw notFound();
      return { ok: true };
    });

    r.get<{ Querystring: { q?: string } }>('/users/search', async (req) => {
      const qs = (req.query.q ?? '').trim().toLowerCase();
      if (!qs) return [];
      const like = '%' + qs.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
      return all<{ id: string; username: string; name: string; avatar_asset_id: string | null }>(
        `SELECT DISTINCT u.id, u.username, u.name, u.avatar_asset_id FROM users u
           JOIN members m2 ON m2.user_id = u.id
           JOIN members m1 ON m1.space_id = m2.space_id AND m1.user_id = ?
           JOIN spaces s ON s.id = m1.space_id AND s.deleted = 0
          WHERE (u.username LIKE ? ESCAPE '\\' OR lower(u.name) LIKE ? ESCAPE '\\')
          ORDER BY u.username LIMIT 20`,
        uid(req), like, like,
      ).map((u) => ({ id: u.id, username: u.username, name: u.name, avatarAssetId: u.avatar_asset_id }));
    });
  });
}

export function pruneAuth() {
  const now = Date.now();
  run(`DELETE FROM refresh_tokens WHERE expires_at < ?`, now);
  // Keep revoked tokens for a while so reuse is still detected, then drop them.
  run(`DELETE FROM refresh_tokens WHERE revoked_at IS NOT NULL AND revoked_at < ?`, now - config.refreshTtlMs);
}
