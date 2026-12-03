// Channel visibility from roles and permission overwrites (the client hides channels the user can't see).
import type { DChannel, DGuild } from './types';

export const P = { ADMIN: 1n << 3n, VIEW: 1n << 10n, SEND: 1n << 11n, CONNECT: 1n << 20n, SEND_IN_THREADS: 1n << 38n } as const;

const big = (s: string | undefined | null) => { try { return BigInt(s ?? '0'); } catch { return 0n; } };

export function basePermissions(g: DGuild, meId: string, roles: string[]): bigint {
  if (g.owner_id === meId) return ~0n;
  const byId = new Map(g.roles.map((r) => [r.id, r]));
  let p = big(byId.get(g.id)?.permissions);
  for (const r of roles) p |= big(byId.get(r)?.permissions);
  return p & P.ADMIN ? ~0n : p;
}

export function channelPermissions(g: DGuild, ch: DChannel, meId: string, roles: string[], base = basePermissions(g, meId, roles)): bigint {
  if (base === ~0n) return base;
  let p = base;
  const ows = ch.permission_overwrites ?? [];
  const everyone = ows.find((o) => o.id === g.id);
  if (everyone) { p &= ~big(everyone.deny); p |= big(everyone.allow); }
  let allow = 0n, deny = 0n;
  for (const o of ows) if (String(o.type) === '0' && roles.includes(o.id)) { allow |= big(o.allow); deny |= big(o.deny); }
  p &= ~deny; p |= allow;
  const mine = ows.find((o) => String(o.type) === '1' && o.id === meId);
  if (mine) { p &= ~big(mine.deny); p |= big(mine.allow); }
  return p;
}

export const can = (perms: bigint, bit: bigint) => (perms & bit) === bit;
