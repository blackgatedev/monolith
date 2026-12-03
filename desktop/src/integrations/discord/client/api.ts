// Bridge to the Rust core: snapshot / cached messages / actions (desktop), or a local simulation over the
// fixtures (browser preview), which goes through the same reducer.
import { isTauri } from '@/lib/bridge';
import { dinvoke } from '../state';
import type { DAction, DMessage, DSnapshot } from './types';

export async function snapshot(): Promise<DSnapshot> {
  if (isTauri) return dinvoke<DSnapshot>('discord_snapshot');
  return (await import('./fixtures')).fixtureSnapshot();
}

export async function cachedMessages(channelId: string): Promise<DMessage[]> {
  if (isTauri) return dinvoke<DMessage[]>('discord_messages', { channelId });
  return (await import('./fixtures')).fixtureMessages(channelId);
}

/** Perform an action by driving the official app (resolves once Discord confirmed it). */
export async function act(action: DAction): Promise<void> {
  if (isTauri) { await dinvoke('discord_act', { action }); return; }
  await (await import('./fixtures')).simulate(action);
}

/** Hand files to the app's composer (it uploads them with the next send). */
export async function attachFiles(guildId: string, channelId: string, files: File[]): Promise<void> {
  if (!isTauri) return;
  const bufs = await Promise.all(files.map((f) => f.arrayBuffer()));
  const total = bufs.reduce((n, b) => n + b.byteLength, 0);
  const body = new Uint8Array(total);
  let off = 0;
  for (const b of bufs) { body.set(new Uint8Array(b), off); off += b.byteLength; }
  const meta = { guildId, channelId, files: files.map((f, i) => ({ name: f.name || 'file', size: bufs[i]!.byteLength })) };
  const core = await import('@tauri-apps/api/core');
  await core.invoke('discord_attach', body, { headers: { 'x-discord-meta': encodeURIComponent(JSON.stringify(meta)) } });
}
