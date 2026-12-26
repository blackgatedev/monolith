// Devices & handoff: one device per refresh-token family; latest activity per device.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DeviceActivity, DeviceInfo } from '@monolith/shared';
import { authenticate, uid } from './auth.ts';
import { all, get, run } from './db.ts';
import { notFound, parse } from './http.ts';
import { closeSid, onlineSids, sendToUser } from './hub.ts';

const PLATFORMS = new Set<DeviceInfo['platform']>(['windows', 'macos', 'linux', 'ios', 'web']);
const DAY = 24 * 3600_000;

export const DeviceSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    platform: z.string().max(20).optional(),
    appVersion: z.string().max(40).optional(),
  })
  .optional();
export type DeviceInput = z.infer<typeof DeviceSchema>;

interface DeviceRow {
  id: string; user_id: string; name: string; platform: DeviceInfo['platform']; app_version: string;
  created_at: number; last_seen_at: number; last_activity: string | null;
}

/** Called when a session (refresh family) is created at login/register. */
export function registerDevice(userId: string, familyId: string, d: DeviceInput) {
  const now = Date.now();
  const platform = PLATFORMS.has(d?.platform as DeviceInfo['platform']) ? d!.platform! : 'web';
  run(
    `INSERT INTO devices (id, user_id, name, platform, app_version, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO NOTHING`,
    familyId, userId, d?.name ?? 'Unknown device', platform, d?.appVersion ?? '', now, now,
  );
}

export function touchDevice(familyId: string | null) {
  if (familyId) run(`UPDATE devices SET last_seen_at = ? WHERE id = ?`, Date.now(), familyId);
}

/** Session ended (logout / revoke / reuse detected): forget the device and drop its sockets. */
export function forgetDevice(userId: string, familyId: string) {
  run(`DELETE FROM devices WHERE id = ? AND user_id = ?`, familyId, userId);
  closeSid(userId, familyId, 4401, 'revoked');
}

const toInfo = (r: DeviceRow, online: Set<string>, current: string | null): DeviceInfo => ({
  id: r.id, name: r.name, platform: r.platform, appVersion: r.app_version, createdAt: Number(r.created_at),
  lastSeenAt: online.has(r.id) ? Date.now() : Number(r.last_seen_at), online: online.has(r.id), current: r.id === current,
});

function activities(userId: string): DeviceActivity[] {
  return all<DeviceRow>(`SELECT * FROM devices WHERE user_id = ? AND last_activity IS NOT NULL`, userId)
    .map((r) => JSON.parse(r.last_activity!) as DeviceActivity)
    .filter((a) => Date.now() - a.at < DAY)
    .sort((a, b) => b.at - a.at);
}

const RouteSchema = z.union([
  z.object({ name: z.literal('home') }),
  z.object({ name: z.literal('inbox') }),
  z.object({ name: z.enum(['page', 'space', 'workspace']), id: z.string().max(128) }),
]).nullable();
const ActivitySchema = z.object({
  route: RouteSchema,
  pageTitle: z.string().max(300).nullable().optional(),
  pageIcon: z.unknown().optional(),
  workspaceId: z.string().max(128).nullable().optional(),
  scrollRatio: z.number().min(0).max(1).optional(),
  selection: z.object({ from: z.number().int().min(0), to: z.number().int().min(0) }).nullable().optional(),
  viewId: z.string().max(128).nullable().optional(),
  editing: z.boolean().optional(),
  focused: z.boolean().optional(),
});

export const deviceService = {
  list(userId: string, currentSid: string | null): DeviceInfo[] {
    const online = onlineSids(userId);
    return all<DeviceRow>(`SELECT * FROM devices WHERE user_id = ? ORDER BY last_seen_at DESC`, userId).map((r) => toInfo(r, online, currentSid));
  },
  rename(userId: string, id: string, name: string, currentSid: string | null): DeviceInfo {
    const res = run(`UPDATE devices SET name = ? WHERE id = ? AND user_id = ?`, name, id, userId);
    if (Number(res.changes) === 0) throw notFound();
    return toInfo(get<DeviceRow>(`SELECT * FROM devices WHERE id = ?`, id)!, onlineSids(userId), currentSid);
  },
  activity: activities,

  /** Record a device's latest activity and fan it out to the same user's OTHER devices only. */
  report(userId: string, sid: string | null, raw: unknown) {
    if (!sid) return;
    const dev = get<DeviceRow>(`SELECT * FROM devices WHERE id = ? AND user_id = ?`, sid, userId);
    if (!dev) return;
    const r = ActivitySchema.safeParse(raw);
    if (!r.success) return;
    const a = r.data;
    const activity: DeviceActivity = {
      deviceId: sid, deviceName: dev.name, platform: dev.platform,
      route: a.route, pageTitle: a.pageTitle ?? null, pageIcon: (a.pageIcon ?? null) as DeviceActivity['pageIcon'],
      workspaceId: a.workspaceId ?? null, scrollRatio: a.scrollRatio ?? 0, selection: a.selection ?? null,
      viewId: a.viewId ?? null, editing: a.editing ?? false, focused: a.focused ?? false, at: Date.now(),
    };
    run(`UPDATE devices SET last_activity = ?, last_seen_at = ? WHERE id = ?`, JSON.stringify(activity), activity.at, sid);
    sendToUser(userId, { t: 'devices', activities: activities(userId) }, sid);
  },
  snapshotMsg(userId: string) {
    return { t: 'devices' as const, activities: activities(userId) };
  },
};

export function pruneDevices() {
  run(`DELETE FROM devices WHERE last_seen_at < ?`, Date.now() - 61 * DAY);
}

export async function deviceRoutes(app: FastifyInstance, revoke: (userId: string, familyId: string) => void) {
  app.register(async (r) => {
    r.addHook('preHandler', async (req) => {
      await authenticate(req);
    });
    r.get('/me/devices', async (req) => deviceService.list(uid(req), req.principal!.sid));
    r.patch<{ Params: { id: string } }>('/me/devices/:id', async (req) => {
      const { name } = parse(z.object({ name: z.string().trim().min(1).max(80) }), req.body);
      return deviceService.rename(uid(req), req.params.id, name, req.principal!.sid);
    });
    r.delete<{ Params: { id: string } }>('/me/devices/:id', async (req) => {
      if (!get(`SELECT 1 FROM devices WHERE id = ? AND user_id = ?`, req.params.id, uid(req))) throw notFound();
      revoke(uid(req), req.params.id);
      return { ok: true };
    });
    r.get('/me/activity', async (req) => deviceService.activity(uid(req)));
  });
}
