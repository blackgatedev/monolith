import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RbxGame, RbxInsight, RbxPush, Availability } from '@monolith/shared';
import { config } from '../config.ts';
import { all, db, get, run } from '../db.ts';
import { workspaceRoleOf, wsAtLeast, readersOf } from '../access.ts';
import { featureAllows } from '../features.ts';
import { notFound, forbidden } from '../http.ts';
import { sendToUser } from '../hub.ts';
db.exec(`
CREATE TABLE IF NOT EXISTS rb_games(id TEXT PRIMARY KEY,data TEXT NOT NULL,secret TEXT NOT NULL,due INTEGER,daily INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS rb_points(game TEXT REFERENCES rb_games ON DELETE CASCADE,m TEXT,g TEXT,k TEXT,t INTEGER,v REAL,s TEXT,PRIMARY KEY(game,m,g,k,t)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS rb_range ON rb_points(game,m,g,t);
CREATE TABLE IF NOT EXISTS rb_state(game TEXT REFERENCES rb_games ON DELETE CASCADE,k TEXT,data TEXT,PRIMARY KEY(game,k));
CREATE TABLE IF NOT EXISTS rb_insights(game TEXT REFERENCES rb_games ON DELETE CASCADE,id TEXT PRIMARY KEY,fingerprint TEXT,data TEXT,UNIQUE(game,fingerprint));
CREATE TABLE IF NOT EXISTS rb_prices(game TEXT REFERENCES rb_games ON DELETE CASCADE,k TEXT,t INTEGER,data TEXT,PRIMARY KEY(game,k,t));
`);
function key() {
  let secret = process.env.ROBLOX_SECRET;
  if (secret === undefined) {
    const path = join(config.dataDir, 'roblox-secret');
    if (!existsSync(path)) writeFileSync(path, randomBytes(48).toString('base64url'), { mode: 0o600, flag: 'wx' });
    secret = readFileSync(path, 'utf8').trim();
  }
  if (secret.length < 32) throw Error('Roblox secret configuration invalid');
  return createHash('sha256').update(secret).digest();
}
export function seal(id: string, value: string) {
  const iv = randomBytes(12),
    c = createCipheriv('aes-256-gcm', key(), iv);
  c.setAAD(Buffer.from(id));
  return Buffer.concat([iv, c.update(value), c.final(), c.getAuthTag()]).toString('base64');
}
export function unseal(id: string, value: string) {
  const b = Buffer.from(value, 'base64'),
    c = createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
  c.setAAD(Buffer.from(id));
  c.setAuthTag(b.subarray(-16));
  return Buffer.concat([c.update(b.subarray(12, -16)), c.final()]).toString();
}
export type Row = { id: string; data: string; secret: string; daily: number };
export const row = (id: string) => get<Row>('SELECT * FROM rb_games WHERE id=?', id);
export const decode = (r: { data: string }): RbxGame => JSON.parse(r.data);
export function visible(u: string, g: RbxGame) {
  if (g.scope.startsWith('user:')) return g.createdBy === u && g.scope === 'user:' + u;
  const ws = g.scope.slice(3);
  return !!workspaceRoleOf(u, ws) && featureAllows(u, ws, 'roblox');
}
export function game(u: string, id: string, manage = false) {
  const r = row(id);
  if (!r) throw notFound();
  const g = decode(r);
  if (!visible(u, g)) throw notFound();
  g.canManage =
    g.createdBy === u || (g.scope.startsWith('ws:') && wsAtLeast(workspaceRoleOf(u, g.scope.slice(3)), 'admin'));
  if (manage && !g.canManage) throw forbidden();
  return g;
}
export const games = (u: string) =>
  all<Row>('SELECT id,data FROM rb_games')
    .filter((r) => visible(u, decode(r)))
    .map((r) => game(u, r.id));
export const audience = (g: RbxGame) => [...readersOf(g.scope)].filter((u) => visible(u, g));
export function push(g: RbxGame, insights = false) {
  const msg: RbxPush = insights
    ? { t: 'roblox', kind: 'insights', gameId: g.id }
    : { t: 'roblox', kind: 'sync', gameId: g.id, sync: g.sync };
  for (const u of audience(g)) sendToUser(u, msg);
}
export function save(g: RbxGame) {
  run('UPDATE rb_games SET data=?,due=? WHERE id=?', JSON.stringify(g), g.sync.nextSyncAt, g.id);
}
export function state<T>(id: string, k: string, fallback: T): T {
  const r = get<Row>('SELECT data FROM rb_state WHERE game=? AND k=?', id, k);
  return r ? JSON.parse(r.data) : fallback;
}
export function put(id: string, k: string, v: unknown) {
  run('INSERT OR REPLACE INTO rb_state VALUES(?,?,?)', id, k, JSON.stringify(v));
}
export type Report = { availability: Availability; delay: number; through: number | null; checked: number };
export const tag = (m: string, g: string, dims: string[]) => [m, g, ...dims.slice().sort()].join(':');
export function insights(id: string, open = true): RbxInsight[] {
  return all<Row>('SELECT data FROM rb_insights WHERE game=?', id)
    .map((r): RbxInsight => JSON.parse(r.data))
    .map((i) => {
      if (i.status === 'snoozed' && i.snoozedUntil && i.snoozedUntil <= Date.now()) i.status = 'open';
      return i;
    })
    .filter((i) => !open || i.status === 'open')
    .sort((a, b) => b.priority - a.priority);
}
export function persist(i: RbxInsight) {
  run(
    'INSERT INTO rb_insights VALUES(?,?,?,?) ON CONFLICT(game,fingerprint) DO UPDATE SET data=excluded.data',
    i.gameId,
    i.id,
    i.fingerprint,
    JSON.stringify(i),
  );
}
