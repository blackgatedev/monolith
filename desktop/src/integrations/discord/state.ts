// Discord panel state. Eager-safe and tiny: the sidebar item, breadcrumb and search read from here.
// The heavy parts (webview controller, views) live in './controller' and the lazy views.
import { create } from 'zustand';
import { bridge, isTauri } from '@/lib/bridge';
import { getState, navigate, type Route } from '@/store';

export interface DiscordStatus { created: boolean; popped: boolean; loading: boolean; url: string; title: string; unread: boolean; mentions: number }
export interface DGuild { id: string; name: string; icon: string | null; unread: boolean; mentions: number; dm: boolean }
export interface DDm { id: string; name: string; icon: string | null; unread: boolean; mentions: number }
export interface DVoiceUser { name: string; avatar: string | null }
export type DChannelKind = 'text' | 'voice' | 'stage' | 'forum' | 'announce' | 'thread';
export interface DChannel { id: string; name: string; kind: DChannelKind; unread: boolean; mentions: number; muted: boolean; voice: DVoiceUser[] }
export interface DCategory { id: string; name: string; collapsed: boolean; channels: DChannel[] }
export interface DHeaderButton { index: number; label: string; pressed: boolean }
export interface DSnapshot {
  v: 1; loggedIn: boolean; hooks: boolean; compact: boolean; path: string;
  guildId: string | null; channelId: string | null;
  guilds: DGuild[]; dms: DDm[]; guild: { id: string; name: string } | null; categories: DCategory[];
  header: { name: string; topic: string; buttons: DHeaderButton[]; search: boolean };
  me: { name: string; avatar: string | null; muted: boolean; deafened: boolean } | null;
  voice: { connected: boolean; label: string; canDisconnect: boolean } | null;
}
export interface DiscordPrefs { enabled: boolean; keepAlive: boolean; notify: boolean; theme: boolean; layout: 'monolith' | 'classic' }
export interface DiscordTask { text: string; author: string; url: string }
/** Discord sidebar drill-down: servers list, DM list, or one server's channels. */
export type DiscordPane = { kind: 'home' } | { kind: 'dms' } | { kind: 'guild'; id: string };

export const DEFAULT_PREFS: DiscordPrefs = { enabled: true, keepAlive: true, notify: true, theme: true, layout: 'monolith' };
const KV: Record<keyof DiscordPrefs, string> = {
  enabled: 'discord.enabled', keepAlive: 'discord.keepAlive', notify: 'discord.notify', theme: 'discord.theme', layout: 'discord.layout',
};

interface DiscordState {
  status: DiscordStatus;
  snap: DSnapshot | null;
  /** Last DM list seen (Discord only renders DMs while its Home is open). */
  dms: DDm[];
  /** Last channel list per server (only the open server's channels are rendered by Discord). */
  channels: Record<string, DCategory[]>;
  pane: DiscordPane;
  prefs: DiscordPrefs;
  prefsLoaded: boolean;
  /** A Monolith overlay (palette, modal, menu) is covering the panel area. */
  covered: boolean;
  task: DiscordTask | null;
  hintDismissed: boolean;
}

export const useDiscord = create<DiscordState>(() => ({
  status: { created: false, popped: false, loading: false, url: '', title: '', unread: false, mentions: 0 },
  snap: null, dms: [], channels: {}, pane: { kind: 'home' },
  prefs: DEFAULT_PREFS, prefsLoaded: false, covered: false, task: null, hintDismissed: false,
}));

export async function dinvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const core = await import('@tauri-apps/api/core');
  return core.invoke<T>(cmd, args);
}

let prefsP: Promise<void> | null = null;
export function loadDiscordPrefs(): Promise<void> {
  prefsP ??= (async () => {
    const entries = await Promise.all((Object.keys(KV) as (keyof DiscordPrefs)[]).map(async (k) => [k, await bridge.kv.get(KV[k]).catch(() => null)] as const));
    const prefs = { ...DEFAULT_PREFS };
    for (const [k, v] of entries) {
      if (k === 'layout') prefs.layout = v === 'classic' ? 'classic' : 'monolith';
      else if (typeof v === 'boolean') (prefs as Record<string, unknown>)[k] = v;
    }
    useDiscord.setState({ prefs, prefsLoaded: true });
  })();
  return prefsP;
}

export async function setDiscordPref<K extends keyof DiscordPrefs>(k: K, v: DiscordPrefs[K]) {
  useDiscord.setState((s) => ({ prefs: { ...s.prefs, [k]: v } }));
  await bridge.kv.set(KV[k], v);
  if (isTauri && (k === 'theme' || k === 'layout')) await dinvoke('discord_config').catch(() => {});
  if (k === 'enabled' && !v && getState().route.name === 'discord') leaveDiscord();
}

/** "Back to Monolith": the last non-Discord route (Discord keeps running per the setting). */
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

/** Mention count for badges (title-based, with the snapshot as a fallback). */
export function selectBadge(s: DiscordState): { mentions: number; unread: boolean } {
  const m = s.status.mentions || (s.snap?.guilds.reduce((n, g) => n + g.mentions, 0) ?? 0);
  return { mentions: m, unread: s.status.unread || m > 0 };
}
