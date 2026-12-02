import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { AI_TTL_MS } from './ai.ts';
import { pruneAuth } from './auth.ts';
import { pruneDevices } from './devices.ts';
import { pruneNotifications } from './notify.ts';
import { config } from './config.ts';
import { currentSeq, db, dbSizeBytes } from './db.ts';
import { connCount } from './hub.ts';
import { pruneMids } from './records.ts';

const startedAt = Date.now();

export async function opsRoutes(app: FastifyInstance) {
  app.get('/health', { config: { rateLimit: false } }, async () => ({
    ok: true,
    name: 'monolith',
    version: config.version,
    node: process.version,
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    dbSizeBytes: dbSizeBytes(),
    seq: currentSeq(),
    connections: connCount(),
    aiPresenceTtlMs: AI_TTL_MS,
  }));
}

const pad = (n: number) => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Online backup via VACUUM INTO (consistent, compacted copy); keeps the newest N. */
export async function backupNow(log: FastifyBaseLogger): Promise<string> {
  const file = path.join(config.backupsDir, `monolith-${stamp()}.db`);
  await rm(file, { force: true });
  const t0 = Date.now();
  db.prepare('VACUUM INTO ?').run(file);
  const size = (await stat(file)).size;
  log.info({ file, size, ms: Date.now() - t0 }, 'sqlite backup written');
  const files = (await readdir(config.backupsDir)).filter((f) => /^monolith-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
  for (const old of files.slice(0, Math.max(0, files.length - config.backupKeep))) {
    await rm(path.join(config.backupsDir, old), { force: true });
    log.info({ file: old }, 'old backup removed');
  }
  return file;
}

async function latestBackupAge(): Promise<number> {
  const files = (await readdir(config.backupsDir)).filter((f) => f.endsWith('.db')).sort();
  const last = files.at(-1);
  if (!last) return Infinity;
  return Date.now() - (await stat(path.join(config.backupsDir, last))).mtimeMs;
}

function msUntilHour(hour: number) {
  const now = new Date();
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

const timers: NodeJS.Timeout[] = [];

export function startMaintenance(log: FastifyBaseLogger) {
  const hourly = () => {
    try {
      db.exec('PRAGMA optimize');
      pruneMids();
      pruneAuth();
      pruneDevices();
      pruneNotifications();
      db.exec('PRAGMA wal_checkpoint(PASSIVE)');
    } catch (e) {
      log.error({ err: e }, 'hourly maintenance failed');
    }
  };
  timers.push(setInterval(hourly, 3600_000));

  const nightly = async () => {
    try {
      await backupNow(log);
    } catch (e) {
      log.error({ err: e }, 'nightly backup failed');
    }
  };
  const schedule = () => {
    const t = setTimeout(async () => {
      await nightly();
      schedule();
    }, msUntilHour(config.backupHour));
    timers.push(t);
  };
  schedule();

  // If the server was down at backup time, catch up shortly after boot.
  timers.push(
    setTimeout(async () => {
      if ((await latestBackupAge()) > 26 * 3600_000) await nightly();
    }, 60_000),
  );
  for (const t of timers) t.unref();
}

export function stopMaintenance() {
  for (const t of timers) clearTimeout(t);
  timers.length = 0;
}
