// The Discord client's in-memory state, fed by what the official app receives (forwarded by the Rust core as
// `discord://event`, or a snapshot on mount). User actions go through `act()`, which drives the real app.
import { create } from 'zustand';
import { useRef } from 'react';
import { useDiscord, type DiscordIndexItem } from '../state';
import { act, attachFiles, cachedMessages, snapshot } from './api';
import { channelPermissions, basePermissions, can, P } from './perms';
import { displayName, nowSnowflake, sfCmp } from './media';
import {
  CH, isTextLike, isThread, isVoice,
  type DChannel, type DFolder, type DGuild, type DGuildSettings, type DMember, type DMessage, type DReadState, type DSnapshot, type DUser,
  type DVoiceState, type DiscordStatus, type DAction, type DReactionEmoji,
} from './types';

export const MAX_MESSAGES = 300;
export const MAX_CHANNELS = 30;
export const PAGE = 50;

export interface ChanMsgs { list: DMessage[]; loaded: boolean; hasMore: boolean; loadingOlder: boolean; jumpedTo: string | null; atPresent: boolean }
export type MLItem = { group: { id: string; count?: number } } | { member: { user?: DUser; nick?: string | null; roles?: string[]; presence?: { status?: string } } };
export interface MemberList { listId: string; items: (MLItem | null)[]; memberCount?: number; onlineCount?: number }
export type Pane = { kind: 'home' } | { kind: 'dms' } | { kind: 'guild'; id: string };
export type Panel = null | 'members' | 'pins' | 'search';
export type Reveal = null | 'login' | 'manual' | 'call' | 'error';

export interface DcState {
  status: DiscordStatus;
  ready: boolean;
  me: DUser | null;
  users: Record<string, DUser>;
  guilds: Record<string, DGuild>;
  guildOrder: string[];
  folders: DFolder[] | null;
  positions: string[];
  selfMembers: Record<string, DMember>;
  members: Record<string, Record<string, DMember>>;
  privates: Record<string, DChannel>;
  reads: Record<string, DReadState>;
  settings: Record<string, DGuildSettings>;
  voice: Record<string, DVoiceState>;
  presences: Record<string, string>;
  msgs: Record<string, ChanMsgs>;
  lru: string[];
  typing: Record<string, Record<string, number>>;
  memberLists: Record<string, MemberList>;
  pins: Record<string, DMessage[] | 'loading' | { error: string }>;
  search: { query: string; loading: boolean; results: DMessage[]; total: number; error?: string } | null;
  sel: { guildId: string; channelId: string | null };
  pane: Pane;
  panel: Panel;
  reply: { channelId: string; message: DMessage } | null;
  editing: string | null;
  lightbox: { src: string; alt: string; href: string } | null;
  newSince: Record<string, string | null>;
  collapsed: Record<string, boolean>;
  reveal: Reveal;
  actionError: { text: string; at: number } | null;
  preview: boolean;
}

const EMPTY_STATUS: DiscordStatus = { created: false, visible: false, loggedIn: false, needsLogin: false, path: '', unread: false, mentions: 0, voice: null };

export const useDc = create<DcState>(() => ({
  status: EMPTY_STATUS, ready: false, me: null, users: {}, guilds: {}, guildOrder: [], folders: null, positions: [], selfMembers: {}, members: {},
  privates: {}, reads: {}, settings: {}, voice: {}, presences: {}, msgs: {}, lru: [], typing: {}, memberLists: {}, pins: {}, search: null,
  sel: { guildId: '@me', channelId: null }, pane: { kind: 'home' }, panel: null, reply: null, editing: null, lightbox: null, newSince: {},
  collapsed: {}, reveal: null, actionError: null, preview: false,
}));

/** `useDc` with a custom equality (zustand v5 hooks take none): returns the previous value while `eq` holds. */
export function useDcEq<T>(sel: (s: DcState) => T, eq: (a: T, b: T) => boolean): T {
  const prev = useRef<{ v: T } | null>(null);
  return useDc((s) => {
    const next = sel(s);
    if (prev.current && eq(prev.current.v, next)) return prev.current.v;
    prev.current = { v: next };
    return next;
  });
}

const get = () => useDc.getState();
const set = useDc.setState;

// ── Hydration & reducer ────────────────────────────────────────────────────

export function hydrate(snap: DSnapshot) {
  if (!snap.ready) return;
  const guilds: Record<string, DGuild> = {};
  for (const g of snap.guilds) guilds[g.id] = normGuild(g);
  const users: Record<string, DUser> = {};
  for (const u of snap.users) users[u.id] = u;
  const privates: Record<string, DChannel> = {};
  for (const c of snap.private_channels) privates[c.id] = c;
  const reads: Record<string, DReadState> = {};
  for (const r of snap.read_state) reads[r.id] = r;
  const settings: Record<string, DGuildSettings> = {};
  for (const s of snap.user_guild_settings) settings[s.guild_id ?? '@me'] = s;
  const voice: Record<string, DVoiceState> = {};
  for (const v of snap.voice_states) if (v.guild_id && v.channel_id) voice[`${v.guild_id}:${v.user_id}`] = v;
  const presences: Record<string, string> = {};
  for (const p of snap.presences) presences[p.user_id] = p.status;
  set({
    ready: true, me: snap.user, users, guilds, guildOrder: snap.guilds.map((g) => g.id), folders: snap.folders?.folders ?? null, positions: snap.folders?.positions ?? [],
    selfMembers: snap.self_members ?? {}, privates, reads, settings, voice, presences,
  });
  scheduleDerived();
}

function normGuild(g: DGuild): DGuild {
  return { ...g, channels: g.channels ?? [], threads: g.threads ?? [], roles: g.roles ?? [], emojis: g.emojis ?? [] };
}

type AnyD = Record<string, unknown> & { id?: string; channel_id?: string; guild_id?: string };

function updGuild(gid: string | undefined, f: (g: DGuild) => DGuild) {
  if (!gid) return;
  const g = get().guilds[gid];
  if (g) set({ guilds: { ...get().guilds, [gid]: f(g) } });
}

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i < 0) return [...list, item];
  const next = list.slice();
  next[i] = { ...list[i]!, ...item };
  return next;
}

function findChannel(s: DcState, id: string): DChannel | undefined {
  const p = s.privates[id];
  if (p) return p;
  for (const gid of s.guildOrder) {
    const g = s.guilds[gid];
    const c = g?.channels.find((x) => x.id === id) ?? g?.threads.find((x) => x.id === id);
    if (c) return c;
  }
  return undefined;
}
export const channelById = (id: string | null | undefined) => (id ? findChannel(get(), id) : undefined);

function setChannelLast(c: string, gid: string | undefined, mid: string) {
  const s = get();
  if (s.privates[c]) { set({ privates: { ...s.privates, [c]: { ...s.privates[c]!, last_message_id: mid } } }); return; }
  updGuild(gid, (g) => ({
    ...g,
    channels: g.channels.map((x) => (x.id === c ? { ...x, last_message_id: mid } : x)),
    threads: g.threads.map((x) => (x.id === c ? { ...x, last_message_id: mid } : x)),
  }));
}

function updMsgs(c: string, f: (m: ChanMsgs) => ChanMsgs) {
  const s = get();
  const cur = s.msgs[c] ?? { list: [], loaded: false, hasMore: true, loadingOlder: false, jumpedTo: null, atPresent: true };
  const next = f(cur);
  let list = next.list;
  if (list.length > MAX_MESSAGES) {
    // Keep the window the user is looking at: drop from the far end.
    list = next.atPresent ? list.slice(list.length - MAX_MESSAGES) : list.slice(0, MAX_MESSAGES);
    next.hasMore = next.atPresent ? true : next.hasMore;
  }
  const lru = [c, ...s.lru.filter((x) => x !== c)];
  const msgs = { ...s.msgs, [c]: { ...next, list } };
  while (lru.length > MAX_CHANNELS) {
    const old = lru.pop()!;
    if (old !== s.sel.channelId) delete msgs[old];
  }
  set({ msgs, lru });
}

function mergeSorted(a: DMessage[], b: DMessage[]): DMessage[] {
  const map = new Map<string, DMessage>();
  for (const m of a) map.set(m.id, m);
  for (const m of b) map.set(m.id, { ...map.get(m.id), ...m });
  const real = [...map.values()].filter((m) => !m.pending && !m.failed).sort((x, y) => sfCmp(x.id, y.id));
  const local = a.filter((m) => m.pending || m.failed);
  return [...real, ...local];
}

function rememberMember(gid: string | undefined, uid: string | undefined, m: DMember | undefined) {
  if (!gid || !uid || !m) return;
  const s = get();
  const g = s.members[gid] ?? {};
  const prev = g[uid];
  if (prev && prev.nick === m.nick && prev.roles?.length === m.roles?.length) return;
  set({ members: { ...s.members, [gid]: { ...g, [uid]: { ...prev, ...m } } } });
}

function rememberUser(u: DUser | undefined) {
  if (!u?.id) return;
  const prev = get().users[u.id];
  if (prev && prev.avatar === u.avatar && prev.global_name === u.global_name && prev.username === u.username) return;
  set({ users: { ...get().users, [u.id]: { ...prev, ...u } } });
}

/** Apply one forwarded event. Exported for the browser preview and tests. */
export function apply(t: string, d: AnyD) {
  const s = get();
  switch (t) {
    case 'READY': void refreshSnapshot(); return;
    case 'READY_SUPPLEMENTAL': {
      const voice = { ...s.voice };
      for (const g of (d.guilds as { id: string; voice_states?: DVoiceState[] }[]) ?? []) for (const v of g.voice_states ?? []) if (v.channel_id) voice[`${g.id}:${v.user_id}`] = { ...v, guild_id: g.id };
      const presences = { ...s.presences };
      for (const p of (d.presences as { user_id: string; status: string }[]) ?? []) presences[p.user_id] = p.status;
      set({ voice, presences });
      return;
    }
    case 'GUILD_CREATE': {
      const g = normGuild(d as unknown as DGuild);
      set({ guilds: { ...s.guilds, [g.id]: g }, guildOrder: s.guildOrder.includes(g.id) ? s.guildOrder : [g.id, ...s.guildOrder] });
      break;
    }
    case 'GUILD_UPDATE': updGuild(d.id, (g) => ({ ...g, name: (d.name as string) ?? g.name, icon: (d.icon as string | null) ?? g.icon, owner_id: (d.owner_id as string) ?? g.owner_id })); break;
    case 'GUILD_DELETE': {
      if (d.unavailable) { updGuild(d.id, (g) => ({ ...g, unavailable: true })); break; }
      const guilds = { ...s.guilds };
      delete guilds[d.id!];
      set({ guilds, guildOrder: s.guildOrder.filter((x) => x !== d.id), pane: s.pane.kind === 'guild' && s.pane.id === d.id ? { kind: 'home' } : s.pane });
      break;
    }
    case 'GUILD_ROLE_CREATE': case 'GUILD_ROLE_UPDATE': updGuild(d.guild_id, (g) => ({ ...g, roles: upsert(g.roles, d.role as DGuild['roles'][number]) })); break;
    case 'GUILD_ROLE_DELETE': updGuild(d.guild_id, (g) => ({ ...g, roles: g.roles.filter((r) => r.id !== d.role_id) })); break;
    case 'GUILD_EMOJIS_UPDATE': updGuild(d.guild_id, (g) => ({ ...g, emojis: (d.emojis as DGuild['emojis']) ?? [] })); break;
    case 'GUILD_MEMBER_UPDATE': {
      const u = d.user as DUser | undefined;
      if (u?.id && u.id === s.me?.id && d.guild_id) set({ selfMembers: { ...s.selfMembers, [d.guild_id]: { ...s.selfMembers[d.guild_id], nick: d.nick as string, roles: d.roles as string[] } } });
      rememberUser(u);
      rememberMember(d.guild_id, u?.id, d as DMember);
      break;
    }
    case 'CHANNEL_CREATE': case 'CHANNEL_UPDATE': case 'THREAD_CREATE': case 'THREAD_UPDATE': {
      const c = d as unknown as DChannel;
      if (c.guild_id && s.guilds[c.guild_id]) {
        const key = isThread(c.type) ? 'threads' : 'channels';
        updGuild(c.guild_id, (g) => ({ ...g, [key]: upsert(g[key], c) }));
      } else if (c.type === CH.DM || c.type === CH.GROUP_DM) {
        const rec = c as DChannel & { recipients?: DUser[] };
        for (const u of rec.recipients ?? []) rememberUser(u);
        const ids = rec.recipient_ids ?? rec.recipients?.map((u) => u.id);
        set({ privates: { ...get().privates, [c.id]: { ...get().privates[c.id], ...c, recipient_ids: ids } } });
      }
      break;
    }
    case 'CHANNEL_DELETE': case 'THREAD_DELETE': {
      if (d.guild_id) updGuild(d.guild_id, (g) => ({ ...g, channels: g.channels.filter((x) => x.id !== d.id), threads: g.threads.filter((x) => x.id !== d.id) }));
      else { const p = { ...s.privates }; delete p[d.id!]; set({ privates: p }); }
      if (s.sel.channelId === d.id) set({ sel: { ...s.sel, channelId: null } });
      break;
    }
    case 'THREAD_LIST_SYNC': for (const th of (d.threads as DChannel[]) ?? []) apply('THREAD_UPDATE', { ...th, guild_id: d.guild_id } as unknown as AnyD); break;
    case 'MESSAGE_CREATE': onMessageCreate(d as unknown as DMessage); break;
    case 'MESSAGE_UPDATE': {
      const c = d.channel_id!;
      if (!s.msgs[c]) break;
      updMsgs(c, (m) => ({ ...m, list: m.list.map((x) => (x.id === d.id ? { ...x, ...(d as unknown as DMessage) } : x)) }));
      break;
    }
    case 'MESSAGE_DELETE': if (s.msgs[d.channel_id!]) updMsgs(d.channel_id!, (m) => ({ ...m, list: m.list.filter((x) => x.id !== d.id) })); break;
    case 'MESSAGE_DELETE_BULK': {
      const ids = new Set((d.ids as string[]) ?? []);
      if (s.msgs[d.channel_id!]) updMsgs(d.channel_id!, (m) => ({ ...m, list: m.list.filter((x) => !ids.has(x.id)) }));
      break;
    }
    case 'MESSAGE_REACTION_ADD': case 'MESSAGE_REACTION_REMOVE': case 'MESSAGE_REACTION_REMOVE_ALL': case 'MESSAGE_REACTION_REMOVE_EMOJI':
      onReaction(t, d); break;
    case 'MESSAGES': onPage(d as { channel_id: string; before?: string | null; after?: string | null; around?: string | null; messages: DMessage[] }); break;
    case 'PINS': set({ pins: { ...s.pins, [d.channel_id!]: (d.messages as DMessage[]) ?? [] } }); break;
    case 'SEARCH': set({ search: { query: s.search?.query ?? '', loading: false, results: (d.messages as DMessage[]) ?? [], total: Number(d.total ?? 0) } }); break;
    case 'MESSAGE_ACK': {
      const c = d.channel_id!;
      set({ reads: { ...s.reads, [c]: { id: c, last_message_id: d.message_id as string, mention_count: Number(d.mention_count ?? 0) } } });
      break;
    }
    case 'CHANNEL_UNREAD_UPDATE': break;
    case 'USER_GUILD_SETTINGS_UPDATE': set({ settings: { ...s.settings, [(d.guild_id as string) ?? '@me']: d as DGuildSettings } }); break;
    case 'USER_SETTINGS_PROTO_UPDATE': { const f = d.folders as { folders: DFolder[]; positions: string[] } | null; if (f) set({ folders: f.folders, positions: f.positions }); break; }
    case 'TYPING_START': {
      const c = d.channel_id!, u = d.user_id as string;
      if (!c || !u || u === s.me?.id) break;
      const m = d.member as DMember & { user?: DUser } | undefined;
      if (m?.user) rememberUser(m.user);
      rememberMember(d.guild_id, u, m);
      set({ typing: { ...s.typing, [c]: { ...s.typing[c], [u]: Date.now() + 10_000 } } });
      startTypingSweep();
      break;
    }
    case 'VOICE_STATE_UPDATE': {
      const v = d as unknown as DVoiceState;
      if (!v.guild_id) break;
      const voice = { ...s.voice };
      if (v.channel_id) voice[`${v.guild_id}:${v.user_id}`] = v; else delete voice[`${v.guild_id}:${v.user_id}`];
      set({ voice });
      break;
    }
    case 'PRESENCE_UPDATE': if (d.user_id) set({ presences: { ...s.presences, [d.user_id as string]: d.status as string } }); break;
    case 'USER_UPDATE': if (d.id === s.me?.id) set({ me: { ...s.me!, ...(d as unknown as DUser) } }); rememberUser(d as unknown as DUser); break;
    case 'CHANNEL_RECIPIENT_ADD': case 'CHANNEL_RECIPIENT_REMOVE': {
      const c = s.privates[d.channel_id!];
      const u = d.user as DUser | undefined;
      if (!c || !u) break;
      rememberUser(u);
      const ids = (c.recipient_ids ?? []).filter((x) => x !== u.id);
      if (t === 'CHANNEL_RECIPIENT_ADD') ids.push(u.id);
      set({ privates: { ...get().privates, [c.id]: { ...c, recipient_ids: ids } } });
      break;
    }
    case 'GUILD_MEMBER_LIST_UPDATE': onMemberList(d); break;
    case 'PROFILE': break;
    default: return;
  }
  scheduleDerived();
}

function onMessageCreate(m: DMessage) {
  const s = get();
  const c = m.channel_id;
  rememberUser(m.author);
  rememberMember(m.guild_id, m.author?.id, m.member);
  setChannelLast(c, m.guild_id, m.id);
  const mine = !!s.me && m.author?.id === s.me.id;
  if (mine) set({ reads: { ...get().reads, [c]: { id: c, last_message_id: m.id, mention_count: 0 } } });
  if (s.typing[c]?.[m.author?.id]) {
    const t = { ...s.typing[c] };
    delete t[m.author.id];
    set({ typing: { ...get().typing, [c]: t } });
  }
  const ch = s.msgs[c];
  if (!ch) return;
  updMsgs(c, (cur) => {
    let list = cur.list;
    if (mine) {
      // Replace the optimistic copy (same content, oldest first).
      const norm = (x: string) => x.replace(/\s+/g, ' ').trim();
      const i = list.findIndex((x) => x.pending && norm(x.content) === norm(m.content));
      const j = i >= 0 ? i : list.findIndex((x) => x.pending);
      if (j >= 0) list = list.filter((_, k) => k !== j);
    }
    if (!cur.atPresent) return { ...cur, list };
    if (list.some((x) => x.id === m.id)) return { ...cur, list };
    return { ...cur, list: mergeSorted(list, [m]) };
  });
}

function onReaction(t: string, d: AnyD) {
  const c = d.channel_id!;
  if (!get().msgs[c]) return;
  const meId = get().me?.id;
  const e = (d.emoji ?? {}) as DReactionEmoji;
  const key = e.id ?? e.name ?? '';
  const mine = !!meId && d.user_id === meId;
  updMsgs(c, (cur) => ({
    ...cur,
    list: cur.list.map((m) => {
      if (m.id !== d.message_id) return m;
      if (t === 'MESSAGE_REACTION_REMOVE_ALL') return { ...m, reactions: [] };
      let rs = (m.reactions ?? []).slice();
      const i = rs.findIndex((r) => (r.emoji.id ?? r.emoji.name ?? '') === key);
      if (t === 'MESSAGE_REACTION_REMOVE_EMOJI') return { ...m, reactions: rs.filter((_, k) => k !== i) };
      if (t === 'MESSAGE_REACTION_ADD') {
        if (i >= 0) rs[i] = { ...rs[i]!, count: rs[i]!.count + 1, me: rs[i]!.me || mine };
        else rs.push({ emoji: e, count: 1, me: mine });
      } else if (i >= 0) {
        const n = rs[i]!.count - 1;
        rs = n <= 0 ? rs.filter((_, k) => k !== i) : rs.map((r, k) => (k === i ? { ...r, count: n, me: mine ? false : r.me } : r));
      }
      return { ...m, reactions: rs };
    }),
  }));
}

function onPage(d: { channel_id: string; before?: string | null; after?: string | null; around?: string | null; messages: DMessage[] }) {
  for (const m of d.messages) { rememberUser(m.author); rememberMember(m.guild_id ?? findChannel(get(), d.channel_id)?.guild_id, m.author?.id, m.member); }
  updMsgs(d.channel_id, (cur) => {
    if (d.around) return { list: mergeSorted([], d.messages), loaded: true, hasMore: true, loadingOlder: false, jumpedTo: d.around, atPresent: false };
    if (d.before) return { ...cur, list: mergeSorted(cur.list, d.messages), loaded: true, loadingOlder: false, hasMore: d.messages.length >= PAGE };
    if (d.after) return { ...cur, list: mergeSorted(cur.list, d.messages), loaded: true, atPresent: d.messages.length < PAGE };
    // Latest page: back to present.
    const base = cur.atPresent ? cur.list : [];
    return { ...cur, list: mergeSorted(base, d.messages), loaded: true, atPresent: true, jumpedTo: null, hasMore: cur.list.length > d.messages.length ? cur.hasMore : d.messages.length >= PAGE };
  });
}

function onMemberList(d: AnyD) {
  const gid = d.guild_id!;
  const s = get();
  const listId = String(d.id ?? 'everyone');
  const prev = s.memberLists[gid];
  let items = prev && prev.listId === listId ? prev.items.slice() : [];
  const remember = (it: MLItem | null | undefined) => {
    if (it && 'member' in it && it.member.user) { rememberUser(it.member.user); rememberMember(gid, it.member.user.id, it.member); }
  };
  for (const op of (d.ops as { op: string; range?: [number, number]; index?: number; items?: MLItem[]; item?: MLItem }[]) ?? []) {
    switch (op.op) {
      case 'SYNC': { const [a] = op.range ?? [0, 0]; (op.items ?? []).forEach((it, k) => { items[a + k] = it; remember(it); }); break; }
      case 'INSERT': if (op.index != null && op.item) { items.splice(op.index, 0, op.item); remember(op.item); } break;
      case 'UPDATE': if (op.index != null && op.item) { items[op.index] = op.item; remember(op.item); } break;
      case 'DELETE': if (op.index != null) items.splice(op.index, 1); break;
      case 'INVALIDATE': { const [a, b] = op.range ?? [0, -1]; for (let k = a; k <= b; k++) items[k] = null; break; }
    }
  }
  if (items.length > 400) items = items.slice(0, 400);
  set({ memberLists: { ...get().memberLists, [gid]: { listId, items, memberCount: d.member_count as number, onlineCount: d.online_count as number } } });
}

let typingTimer = 0;
function startTypingSweep() {
  if (typingTimer) return;
  typingTimer = window.setInterval(() => {
    const now = Date.now();
    const cur = get().typing;
    let changed = false, any = false;
    const next: DcState['typing'] = {};
    for (const [c, users] of Object.entries(cur)) {
      const kept: Record<string, number> = {};
      for (const [u, exp] of Object.entries(users)) { if (exp > now) { kept[u] = exp; any = true; } else changed = true; }
      next[c] = kept;
    }
    if (changed) set({ typing: next });
    if (!any) { clearInterval(typingTimer); typingTimer = 0; }
  }, 1000);
}

export async function refreshSnapshot() {
  const snap = await snapshot().catch(() => null);
  if (snap) hydrate(snap);
}

// ── Selectors ──────────────────────────────────────────────────────────────

export function isUnread(s: DcState, ch: DChannel): boolean {
  if (!ch.last_message_id) return false;
  const rs = s.reads[ch.id];
  if (!rs) return false;
  return sfCmp(ch.last_message_id, rs.last_message_id) > 0;
}
export const mentionsOf = (s: DcState, id: string) => s.reads[id]?.mention_count ?? 0;

export function isMuted(s: DcState, gid: string | undefined, cid?: string): boolean {
  const gs = s.settings[gid ?? '@me'];
  if (!gs) return false;
  if (cid) {
    const o = gs.channel_overrides?.find((x) => x.channel_id === cid);
    if (o?.muted) return true;
    const ch = findChannel(s, cid);
    if (ch?.parent_id && gs.channel_overrides?.find((x) => x.channel_id === ch.parent_id)?.muted) return true;
  }
  return !!gs.muted && !!gid && gid !== '@me';
}

export interface Category { cat: DChannel | null; channels: DChannel[] }
export interface GuildTree { categories: Category[]; threads: Record<string, DChannel[]>; perms: (ch: DChannel) => bigint }

const treeCache = new WeakMap<DGuild, { key: string; tree: GuildTree }>();
export function guildTree(s: DcState, gid: string): GuildTree | null {
  const g = s.guilds[gid];
  if (!g || !s.me) return null;
  const roles = s.selfMembers[gid]?.roles ?? [];
  const key = `${s.me.id}:${roles.join(',')}`;
  const hit = treeCache.get(g);
  if (hit && hit.key === key) return hit.tree;
  const base = basePermissions(g, s.me.id, roles);
  const permCache = new Map<string, bigint>();
  const perms = (ch: DChannel) => {
    let p = permCache.get(ch.id);
    if (p === undefined) { p = channelPermissions(g, ch, s.me!.id, roles, base); permCache.set(ch.id, p); }
    return p;
  };
  const visible = (ch: DChannel) => can(perms(ch), P.VIEW);
  const order = (a: DChannel, b: DChannel) => (isVoice(a.type) ? 1 : 0) - (isVoice(b.type) ? 1 : 0) || (a.position ?? 0) - (b.position ?? 0) || sfCmp(a.id, b.id);
  const cats = g.channels.filter((c) => c.type === CH.CATEGORY).sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || sfCmp(a.id, b.id));
  const kids = g.channels.filter((c) => c.type !== CH.CATEGORY && c.type !== CH.DIRECTORY && visible(c));
  const categories: Category[] = [{ cat: null, channels: kids.filter((c) => !c.parent_id || !cats.some((k) => k.id === c.parent_id)).sort(order) }];
  for (const cat of cats) {
    const chs = kids.filter((c) => c.parent_id === cat.id).sort(order);
    if (chs.length) categories.push({ cat, channels: chs });
  }
  const threads: Record<string, DChannel[]> = {};
  for (const t of g.threads) {
    if (t.thread_metadata?.archived || !t.parent_id) continue;
    (threads[t.parent_id] ??= []).push(t);
  }
  for (const list of Object.values(threads)) list.sort((a, b) => sfCmp(b.last_message_id ?? b.id, a.last_message_id ?? a.id));
  const tree = { categories: categories.filter((c) => c.channels.length), threads, perms };
  treeCache.set(g, { key, tree });
  return tree;
}

export function guildUnread(s: DcState, gid: string): { unread: boolean; mentions: number } {
  const tree = guildTree(s, gid);
  if (!tree) return { unread: false, mentions: 0 };
  const gMuted = isMuted(s, gid);
  let unread = false, mentions = 0;
  const visit = (ch: DChannel) => {
    mentions += mentionsOf(s, ch.id);
    if (!unread && !gMuted && isTextLike(ch.type) && !isMuted(s, gid, ch.id) && isUnread(s, ch)) unread = true;
  };
  for (const c of tree.categories) for (const ch of c.channels) { visit(ch); for (const th of tree.threads[ch.id] ?? []) visit(th); }
  return { unread, mentions };
}

export function dmList(s: DcState): DChannel[] {
  return Object.values(s.privates).sort((a, b) => sfCmp(b.last_message_id ?? b.id, a.last_message_id ?? a.id));
}

export function dmName(s: DcState, c: DChannel): string {
  if (c.name) return c.name;
  const names = (c.recipient_ids ?? []).map((id) => displayName(s.users[id])).filter(Boolean);
  return names.join(', ') || 'Direct message';
}
export const dmUser = (s: DcState, c: DChannel) => (c.type === CH.DM ? s.users[c.recipient_ids?.[0] ?? ''] : undefined);

export function channelLabel(s: DcState, cid: string | null): string {
  if (!cid) return '';
  const ch = findChannel(s, cid);
  if (!ch) return '';
  return ch.type === CH.DM || ch.type === CH.GROUP_DM ? dmName(s, ch) : ch.name ?? '';
}

export function memberOf(s: DcState, gid: string | undefined, uid: string): DMember | undefined {
  return gid ? s.members[gid]?.[uid] ?? (uid === s.me?.id ? s.selfMembers[gid] : undefined) : undefined;
}

/** Highest coloured role of a member (for name colour). */
export function roleColor(s: DcState, gid: string | undefined, roles: string[] | undefined): number | null {
  const g = gid ? s.guilds[gid] : undefined;
  if (!g || !roles?.length) return null;
  let best: { pos: number; color: number } | null = null;
  for (const r of g.roles) {
    const c = r.colors?.primary_color ?? r.color ?? 0;
    if (!c || !roles.includes(r.id)) continue;
    if (!best || (r.position ?? 0) > best.pos) best = { pos: r.position ?? 0, color: c };
  }
  return best?.color ?? null;
}

/** Guild list in the user's order, with folders. */
export type GuildEntry = { kind: 'guild'; id: string } | { kind: 'folder'; folder: DFolder };
export function guildEntries(s: DcState): GuildEntry[] {
  const known = new Set(s.guildOrder.filter((g) => s.guilds[g]));
  const out: GuildEntry[] = [];
  const placed = new Set<string>();
  if (s.folders?.length) {
    for (const f of s.folders) {
      const ids = f.guild_ids.filter((g) => known.has(g));
      ids.forEach((g) => placed.add(g));
      if (!ids.length) continue;
      if (f.id == null && ids.length === 1) out.push({ kind: 'guild', id: ids[0]! });
      else if (f.id == null) ids.forEach((g) => out.push({ kind: 'guild', id: g }));
      else out.push({ kind: 'folder', folder: { ...f, guild_ids: ids } });
    }
  } else if (s.positions.length) {
    for (const g of s.positions) if (known.has(g)) { out.push({ kind: 'guild', id: g }); placed.add(g); }
  }
  const rest = [...known].filter((g) => !placed.has(g)).map((id) => ({ kind: 'guild' as const, id }));
  return [...rest, ...out];
}

// ── Derived (badge, crumb, search index) → eager state ─────────────────────

let derivedQueued = 0;
export function scheduleDerived() {
  if (derivedQueued) return;
  derivedQueued = window.setTimeout(() => { derivedQueued = 0; computeDerived(); }, 200);
}

function computeDerived() {
  const s = get();
  if (!s.ready) return;
  let mentions = 0, unread = false;
  for (const c of Object.values(s.privates)) {
    const m = mentionsOf(s, c.id);
    mentions += m;
    if (m > 0 || (!isMuted(s, '@me', c.id) && isUnread(s, c) && c.type === CH.DM)) unread = true;
  }
  const index: DiscordIndexItem[] = [];
  for (const gid of s.guildOrder) {
    const g = s.guilds[gid];
    if (!g) continue;
    const u = guildUnread(s, gid);
    mentions += u.mentions;
    if (u.unread) unread = true;
    index.push({ kind: 'guild', id: gid, guildId: gid, title: g.name, crumbs: ['Discord server'] });
    const tree = guildTree(s, gid);
    for (const c of tree?.categories ?? []) for (const ch of c.channels) {
      const voice = isVoice(ch.type);
      index.push({ kind: voice ? 'voice' : 'channel', id: ch.id, guildId: gid, title: voice ? ch.name ?? '' : `#${ch.name ?? ''}`, crumbs: ['Discord', g.name] });
    }
  }
  for (const c of dmList(s).slice(0, 200)) index.push({ kind: 'dm', id: c.id, guildId: '@me', title: dmName(s, c), crumbs: ['Discord', 'Direct message'] });
  const sel = s.sel;
  const crumb = ['Discord'];
  if (sel.guildId === '@me') { crumb.push('Direct messages'); if (sel.channelId) crumb.push(channelLabel(s, sel.channelId)); }
  else {
    const g = s.guilds[sel.guildId];
    if (g) crumb.push(g.name);
    const ch = sel.channelId ? findChannel(s, sel.channelId) : undefined;
    if (ch) crumb.push(isVoice(ch.type) ? ch.name ?? '' : `#${ch.name ?? ''}`);
  }
  const prev = useDiscord.getState();
  useDiscord.setState({
    badge: prev.badge.mentions === mentions && prev.badge.unread === unread ? prev.badge : { mentions, unread },
    crumb: prev.crumb.join('\u0000') === crumb.join('\u0000') ? prev.crumb : crumb,
    index,
  });
}

// ── User actions ───────────────────────────────────────────────────────────

function fail(e: unknown) {
  const text = typeof e === 'string' ? e : e instanceof Error ? e.message : 'Something went wrong in Discord';
  set({ actionError: { text, at: Date.now() } });
}

async function run(a: DAction): Promise<boolean> {
  try { await act(a); return true; } catch (e) { fail(e); return false; }
}

export function openGuild(gid: string) {
  set({ pane: { kind: 'guild', id: gid } });
  const tree = guildTree(get(), gid);
  // Last channel viewed in this guild, else the first readable text channel.
  const last = lastByGuild[gid];
  const first = tree?.categories.flatMap((c) => c.channels).find((c) => isTextLike(c.type) && c.type !== CH.FORUM && c.type !== CH.MEDIA);
  const target = (last && findChannel(get(), last)) ? last : first?.id;
  if (target) void openChannel(gid, target);
  else { set({ sel: { guildId: gid, channelId: null } }); void run({ kind: 'navigate', guildId: gid }); }
}

const lastByGuild: Record<string, string> = {};

export async function openChannel(gid: string, cid: string, messageId?: string | null) {
  const s = get();
  const ch = findChannel(s, cid);
  if (ch && isVoice(ch.type)) { await joinVoice(gid, cid); return; }
  lastByGuild[gid] = cid;
  const rs = s.reads[cid];
  const unread = ch && isUnread(s, ch);
  set({
    sel: { guildId: gid, channelId: cid },
    pane: gid === '@me' ? (s.pane.kind === 'home' ? s.pane : { kind: 'dms' }) : { kind: 'guild', id: gid },
    reply: s.reply?.channelId === cid ? s.reply : null, editing: null,
    newSince: { ...s.newSince, [cid]: unread ? rs?.last_message_id ?? null : null },
    pins: { ...s.pins }, search: s.panel === 'search' ? s.search : null,
  });
  if (!get().msgs[cid]?.loaded) {
    const cached = await cachedMessages(cid).catch(() => [] as DMessage[]);
    if (cached.length) onPage({ channel_id: cid, messages: cached });
  }
  scheduleDerived();
  await run({ kind: 'navigate', guildId: gid, channelId: cid, messageId: messageId ?? null });
}

export function openDms() { set({ pane: { kind: 'dms' } }); }

export async function loadOlder(cid: string) {
  const s = get();
  const m = s.msgs[cid];
  if (!m || m.loadingOlder || !m.hasMore) return;
  updMsgs(cid, (x) => ({ ...x, loadingOlder: true }));
  const ok = await run({ kind: 'loadOlder', guildId: s.sel.guildId, channelId: cid });
  if (!ok) updMsgs(cid, (x) => ({ ...x, loadingOlder: false }));
}

export async function jumpTo(gid: string, cid: string, mid: string) {
  if (get().sel.channelId !== cid) await openChannel(gid, cid, mid);
  else await run({ kind: 'navigate', guildId: gid, channelId: cid, messageId: mid });
}

export async function jumpToPresent(cid: string) {
  const cached = await cachedMessages(cid).catch(() => [] as DMessage[]);
  updMsgs(cid, (x) => ({ ...x, list: mergeSorted([], cached), atPresent: true, jumpedTo: null, hasMore: true }));
  await run({ kind: 'navigate', guildId: get().sel.guildId, channelId: cid });
}

let pendingN = 0;
export async function sendMessage(text: string, files: File[] = []) {
  const s = get();
  const cid = s.sel.channelId, gid = s.sel.guildId;
  if (!cid || !s.me || (!text.trim() && !files.length)) return;
  const reply = s.reply?.channelId === cid ? s.reply.message : null;
  const local: DMessage = {
    id: `pending-${++pendingN}-${nowSnowflake()}`, channel_id: cid, type: reply ? 19 : 0, content: text, timestamp: new Date().toISOString(), author: s.me, pending: true,
    attachments: files.map((f, i) => ({ id: `local-${i}`, filename: f.name, size: f.size, url: '' })),
    referenced_message: reply ?? undefined, message_reference: reply ? { message_id: reply.id, channel_id: cid } : undefined,
  };
  set({ reply: null });
  updMsgs(cid, (m) => ({ ...m, list: [...m.list, local] }));
  try {
    if (files.length) await attachFiles(gid, cid, files);
    await act({ kind: 'send', guildId: gid, channelId: cid, text, replyTo: reply?.id ?? null });
  } catch (e) {
    const msg = typeof e === 'string' ? e : e instanceof Error ? e.message : 'Not sent';
    updMsgs(cid, (m) => ({ ...m, list: m.list.map((x) => (x.id === local.id ? { ...x, pending: false, failed: msg } : x)) }));
  }
}

export function dropFailed(cid: string, id: string) {
  updMsgs(cid, (m) => ({ ...m, list: m.list.filter((x) => x.id !== id) }));
}

export const sendDraft = (text: string) => {
  const { sel } = get();
  if (!sel.channelId) return;
  void act({ kind: 'draft', guildId: sel.guildId, channelId: sel.channelId, text }).catch(() => {});
};

export async function editMessage(m: DMessage, text: string) {
  set({ editing: null });
  if (text.trim() === m.content.trim()) return;
  updMsgs(m.channel_id, (x) => ({ ...x, list: x.list.map((y) => (y.id === m.id ? { ...y, content: text, edited_timestamp: new Date().toISOString() } : y)) }));
  const ok = await run({ kind: 'edit', guildId: get().sel.guildId, channelId: m.channel_id, messageId: m.id, text });
  if (!ok) updMsgs(m.channel_id, (x) => ({ ...x, list: x.list.map((y) => (y.id === m.id ? m : y)) }));
}

export async function deleteMessage(m: DMessage) {
  await run({ kind: 'delete', guildId: get().sel.guildId, channelId: m.channel_id, messageId: m.id });
}

export async function toggleReaction(m: DMessage, emoji: DReactionEmoji, searchName?: string) {
  const key = emoji.id ? emoji.name ?? '' : emoji.name ?? '';
  if (!key) return;
  await run({ kind: 'react', guildId: get().sel.guildId, channelId: m.channel_id, messageId: m.id, emoji: key, name: searchName ?? (emoji.id ? emoji.name : null) });
}

export async function openPins() {
  const { sel } = get();
  if (!sel.channelId) return;
  set({ panel: 'pins', pins: { ...get().pins, [sel.channelId]: 'loading' } });
  const ok = await run({ kind: 'pins', guildId: sel.guildId, channelId: sel.channelId });
  if (!ok) set({ pins: { ...get().pins, [sel.channelId]: { error: 'Couldn’t load pins' } } });
}

export async function searchMessages(query: string) {
  const { sel } = get();
  if (!sel.channelId || !query.trim()) return;
  set({ panel: 'search', search: { query, loading: true, results: [], total: 0 } });
  const ok = await run({ kind: 'search', guildId: sel.guildId, channelId: sel.channelId, query: query.trim() });
  if (!ok) set({ search: { query, loading: false, results: [], total: 0, error: 'Search didn’t complete' } });
}

export async function joinVoice(gid: string, cid: string) {
  await run({ kind: 'voiceJoin', guildId: gid, channelId: cid });
}
export const voiceMute = () => run({ kind: 'voiceMute' });
export const voiceDeafen = () => run({ kind: 'voiceDeafen' });
export const voiceLeave = () => run({ kind: 'voiceLeave' });

export function setPanel(p: Panel) { set({ panel: get().panel === p ? null : p }); }
export function startReply(m: DMessage) { set({ reply: { channelId: m.channel_id, message: m }, editing: null }); }
export function setReveal(r: Reveal) { set({ reveal: r }); }
export function toggleCollapsed(id: string) { set({ collapsed: { ...get().collapsed, [id]: !get().collapsed[id] } }); }
