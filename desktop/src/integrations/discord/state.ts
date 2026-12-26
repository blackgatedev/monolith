// Discord: eager-safe, tiny state read by the sidebar item, breadcrumb, Ctrl+Space search and the shell.
// The client (store, views, controller) is a lazy chunk: './controller', './client/*'.
import { create } from 'zustand';
import { bridge, isTauri } from '@/lib/bridge';
import { getState, navigate, selectActiveWorkspaceId, type Route } from '@/store';
import { onWorkspaceChange, scopedKey } from '@/lib/workspaceScope';

export interface DiscordPrefs { enabled: boolean; notify: boolean; background: boolean }
export interface DiscordTask { text: string; author: string; url: string }
/** One searchable server / channel / DM (built by the client from its in-memory state). */
export interface DiscordIndexItem { kind: 'guild' | 'channel' | 'voice' | 'dm'; id: string; guildId: string; title: string; crumbs: string[] }

export const DEFAULT_PREFS: DiscordPrefs = { enabled: true, notify: true, background: true };
// Showing Discord and being signed in are per workspace (each has its own Discord profile); notification prefs are per device.
const KV: Record<keyof DiscordPrefs, () => string> = { enabled: () => scopedKey('discord.enabled'), notify: () => 'discord.notify', background: () => 'discord.background' };
/** Set once the official app reached READY in this workspace's profile; cleared on log out / when it shows its login page. */
export const kvSignedIn = () => scopedKey('discord.signedIn');

interface DiscordState {
  prefs: DiscordPrefs;
  prefsLoaded: boolean;
  signedIn: boolean;
  /** The client chunk has been loaded this session. */
  clientLoaded: boolean;
  badge: { mentions: number; unread: boolean };
  crumb: string[];
  index: DiscordIndexItem[];
  task: DiscordTask | null;
}

export const useDiscord = create<DiscordState>(() => ({
  prefs: DEFAULT_PREFS, prefsLoaded: false, signedIn: false, clientLoaded: false,
  badge: { mentions: 0, unread: false }, crumb: ['Discord'], index: [], task: null,
}));

export async function dinvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const core = await import('@tauri-apps/api/core');
  return core.invoke<T>(cmd, args);
}

let prefsP: Promise<void> | null = null;
let watching = false;
/** Another workspace: close this workspace's Discord, forget its state, and load the next one's. */
async function switchDiscordWorkspace() {
  if (isTauri) {
    if (useDiscord.getState().clientLoaded) await (await import('./controller')).resetForWorkspace();
    else await dinvoke('discord_set_workspace', { workspace: selectActiveWorkspaceId(getState()) }).catch(() => {});
  }
  useDiscord.setState({ signedIn: false, badge: { mentions: 0, unread: false }, index: [], crumb: ['Discord'], task: null });
  prefsP = null;
  await loadDiscordPrefs();
}
/** One kv read per pref (deferred off the startup path by the sidebar). Starts the hidden Discord app in the
 *  background only when it was signed in before and "background notifications" is on. */
export function loadDiscordPrefs(): Promise<void> {
  if (!watching) { watching = true; onWorkspaceChange(() => { void switchDiscordWorkspace(); }); }
  prefsP ??= (async () => {
    const entries = await Promise.all((Object.keys(KV) as (keyof DiscordPrefs)[]).map(async (k) => [k, await bridge.kv.get(KV[k]()).catch(() => null)] as const));
    const prefs = { ...DEFAULT_PREFS };
    for (const [k, v] of entries) if (typeof v === 'boolean') prefs[k] = v;
    const signedIn = (await bridge.kv.get(kvSignedIn()).catch(() => null)) === true;
    useDiscord.setState({ prefs, prefsLoaded: true, signedIn });
    if (isTauri && prefs.enabled && prefs.background && signedIn) {
      const { featureAllowed } = await import('@/lib/features');
      if (featureAllowed('discord', selectActiveWorkspaceId(getState()))) void import('./controller').then((c) => c.startDiscord());
    }
  })();
  return prefsP;
}

export async function setDiscordPref<K extends keyof DiscordPrefs>(k: K, v: DiscordPrefs[K]) {
  useDiscord.setState((s) => ({ prefs: { ...s.prefs, [k]: v } }));
  await bridge.kv.set(KV[k](), v);
  if (k === 'enabled' && !v && getState().route.name === 'discord') leaveDiscord();
  if (isTauri && (k === 'enabled' || k === 'background') && !v && getState().route.name !== 'discord' && useDiscord.getState().clientLoaded) {
    void import('./controller').then((c) => c.stopDiscord());
  }
}

/** "← Monolith": the last non-Discord route. */
export function leaveDiscord() {
  const back = getState().back;
  let prev: Route = { name: 'home' };
  for (let i = back.length - 1; i >= 0; i--) {
    const r = back[i]!;
    if (r.name !== 'discord' && r.name !== 'settings') { prev = r; break; }
  }
  navigate(prev);
}

export function openDiscord() { navigate({ name: 'discord' }); }

export function selectBadge(s: DiscordState): { mentions: number; unread: boolean } {
  return s.badge;
}
