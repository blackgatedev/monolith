import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import pkg from '../package.json' with { type: 'json' };

function int(v: string | undefined, d: number): number {
  const n = v ? Number.parseInt(v, 10) : NaN;
  return Number.isFinite(n) ? n : d;
}

const DATA_DIR = path.resolve(process.env.DATA_DIR ?? 'data');
mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(path.join(DATA_DIR, 'assets'), { recursive: true });
mkdirSync(path.join(DATA_DIR, 'backups'), { recursive: true });
mkdirSync(path.join(DATA_DIR, 'tmp'), { recursive: true });

/** JWT secret: env wins, otherwise generated once and persisted (0600) in DATA_DIR. */
function loadJwtSecret(): string {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 32) return process.env.JWT_SECRET;
  if (process.env.JWT_SECRET) throw new Error('JWT_SECRET must be at least 32 characters');
  const file = path.join(DATA_DIR, 'jwt-secret');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const secret = randomBytes(48).toString('base64url');
  writeFileSync(file, secret + '\n', { mode: 0o600 });
  return secret;
}

const port = int(process.env.PORT, 8787);

export const config = {
  version: (pkg as { version: string }).version,
  port,
  host: process.env.HOST ?? '0.0.0.0',
  dataDir: DATA_DIR,
  dbPath: path.join(DATA_DIR, 'monolith.db'),
  assetsDir: path.join(DATA_DIR, 'assets'),
  backupsDir: path.join(DATA_DIR, 'backups'),
  tmpDir: path.join(DATA_DIR, 'tmp'),
  jwtSecret: new TextEncoder().encode(loadJwtSecret()),
  publicUrl: process.env.PUBLIC_URL ?? `http://localhost:${port}`,
  webDir: process.env.WEB_DIR ? path.resolve(process.env.WEB_DIR) : null,
  maxUploadBytes: int(process.env.MAX_UPLOAD_MB, 50) * 1024 * 1024,
  /** Comma-separated list, or "*" (default) to reflect any origin. Auth is bearer-only (no cookies). */
  corsOrigins: (process.env.CORS_ORIGINS ?? '*').split(',').map((s) => s.trim()).filter(Boolean),
  /** Behind Caddy on the same host the default trusts loopback for X-Forwarded-For. */
  trustProxy: process.env.TRUST_PROXY ?? 'loopback',
  logLevel: process.env.LOG_LEVEL ?? 'info',
  backupKeep: int(process.env.BACKUP_KEEP, 7),
  /** Local hour (0-23) for the nightly SQLite backup. */
  backupHour: int(process.env.BACKUP_HOUR, 3),
  accessTtlSec: 15 * 60,
  refreshTtlMs: 60 * 24 * 3600 * 1000,
};
export type Config = typeof config;
