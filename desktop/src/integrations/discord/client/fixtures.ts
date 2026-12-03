// Browser-preview fixtures: a full client (servers, folders, channels, DMs, voice, and messages that use every
// markdown and embed type), plus a simulation of the official app's responses to actions. Fictional data only.
import type { DAction, DChannel, DGuild, DMessage, DSnapshot, DUser } from './types';

const EPOCH = 1420070400000n;
let seq = 0;
const sf = (ms: number) => (((BigInt(Math.floor(ms)) - EPOCH) << 22n) + BigInt(++seq % 4096)).toString();
const NOW = Date.now();
const ago = (min: number) => NOW - min * 60_000;

const svg = (w: number, h: number, a: string, b: string, label: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/><text x="50%" y="52%" fill="rgba(255,255,255,.75)" font-family="Geist, sans-serif" font-size="${Math.round(h / 9)}" text-anchor="middle">${label}</text></svg>`)}`;

export const ME: DUser = { id: '100000000000000001', username: 'john', global_name: 'John', avatar: null, discriminator: '0' };
const JANE: DUser = { id: '100000000000000002', username: 'jane', global_name: 'Jane', avatar: null, discriminator: '0' };
const ALEX: DUser = { id: '100000000000000003', username: 'alex.dev', global_name: 'Alex', avatar: null, discriminator: '0' };
const SAM: DUser = { id: '100000000000000004', username: 'sam', global_name: 'Sam', avatar: null, discriminator: '0' };
const BOT: DUser = { id: '100000000000000005', username: 'Builder', avatar: null, discriminator: '0', bot: true };
const USERS = [ME, JANE, ALEX, SAM, BOT];

const G1 = '200000000000000001', G2 = '200000000000000002', G3 = '200000000000000003', G4 = '200000000000000004';
const C = {
  info: '300000000000000001', general: '300000000000000002', design: '300000000000000003', dev: '300000000000000004', releases: '300000000000000005',
  lounge: '300000000000000006', standup: '300000000000000007', catText: '300000000000000008', catVoice: '300000000000000009', thread: '300000000000000010',
  secret: '300000000000000011', forum: '300000000000000012',
  g2general: '300000000000000020', g3general: '300000000000000030', g4general: '300000000000000040',
  dmJane: '400000000000000001', dmAlex: '400000000000000002', group: '400000000000000003',
};
const ROLE_MOD = '500000000000000001', ROLE_DESIGN = '500000000000000002';

function ch(id: string, type: number, name: string, position: number, parent: string | null, extra: Partial<DChannel> = {}): DChannel {
  return { id, type, name, position, parent_id: parent, guild_id: G1, ...extra };
}

let MSGS: Record<string, DMessage[]> | null = null;

function msg(cid: string, author: DUser, min: number, content: string, extra: Partial<DMessage> = {}): DMessage {
  return { id: sf(ago(min)), channel_id: cid, guild_id: cid.startsWith('4') ? undefined : G1, type: 0, content, timestamp: new Date(ago(min)).toISOString(), author, mentions: [], ...extra };
}

function buildMessages(): Record<string, DMessage[]> {
  const g: DMessage[] = [];
  const day = 60 * 26;
  g.push(msg(C.general, JANE, day + 40, '', { type: 7 }));
  g.push(msg(C.general, ALEX, day + 30, 'Morning! Did anyone try the new **release build** yet?'));
  g.push(msg(C.general, ALEX, day + 29, 'It feels *much* faster on my machine.'));
  g.push(msg(C.general, SAM, day + 12, 'Yes, startup is __noticeably__ quicker. ~~Old splash~~ is gone too.'));
  g.push(msg(C.general, JANE, 220, '# Release notes\n## Highlights\n- Native **Discord** client\n- Faster sync\n  - fewer round trips\n1. Install\n2. Restart\n-# Ships with v0.3'));
  g.push(msg(C.general, ALEX, 214, 'Here is the fix:\n```rust\nfn main() {\n    let answer = 42; // the answer\n    println!("{answer}");\n}\n```\nand the TS side `const ok = true;`'));
  const quoteTarget = msg(C.general, SAM, 200, '> Ship small, ship often\nAgreed with this one. ||Friday deploys are fine||');
  g.push(quoteTarget);
  g.push(msg(C.general, JANE, 190, 'Ping <@100000000000000001> and <@&500000000000000002> — notes are in <#300000000000000003>. Meeting <t:' + Math.floor((NOW + 3_600_000) / 1000) + ':R> (<t:' + Math.floor((NOW + 3_600_000) / 1000) + ':F>).', { mentions: [ME], mention_roles: [ROLE_DESIGN] }));
  g.push(msg(C.general, ME, 185, 'On it 👍 see [the spec](https://example.com/spec) or <https://example.com/raw>', {
    reactions: [{ emoji: { name: '👍' }, count: 3, me: true }, { emoji: { name: '🎉' }, count: 1, me: false }, { emoji: { id: '600000000000000001', name: 'blobwave' }, count: 2, me: false }],
  }));
  g.push(msg(C.general, ALEX, 180, 'Replying to that', { type: 19, message_reference: { message_id: quoteTarget.id }, referenced_message: quoteTarget }));
  g.push(msg(C.general, JANE, 170, '😄🎉🚀'));
  g.push(msg(C.general, SAM, 160, 'Mockups attached', {
    attachments: [
      { id: '1', filename: 'dashboard.png', size: 482113, url: svg(1200, 750, '#1d1d22', '#3a3a46', 'dashboard.png'), content_type: 'image/png', width: 1200, height: 750 },
      { id: '2', filename: 'notes-v2.pdf', size: 1832211, url: 'https://cdn.discordapp.com/attachments/0/0/notes-v2.pdf', content_type: 'application/pdf' },
    ],
  }));
  g.push(msg(C.general, BOT, 150, '', {
    embeds: [{
      type: 'rich', title: 'Build #128 passed', url: 'https://example.com/builds/128', color: 0x43b581,
      description: 'All **312** checks green. Duration `4m 12s`.\nRun by <@100000000000000003>.',
      author: { name: 'Builder CI', icon_url: svg(64, 64, '#2b2b33', '#55555f', 'CI') },
      thumbnail: { url: svg(160, 160, '#22332a', '#3f6b51', '✓'), width: 160, height: 160 },
      fields: [{ name: 'Branch', value: '`main`', inline: true }, { name: 'Commit', value: '[a1379a4](https://example.com/c/a1379a4)', inline: true }, { name: 'Notes', value: 'Release candidate, ready for QA.' }],
      footer: { text: 'Builder', icon_url: svg(32, 32, '#2b2b33', '#55555f', 'B') }, timestamp: new Date(ago(150)).toISOString(),
    }],
  }));
  g.push(msg(C.general, ALEX, 140, 'https://example.com/blog/local-first', {
    embeds: [{ type: 'article', title: 'Local-first software', url: 'https://example.com/blog/local-first', description: 'You own your data, in spite of the cloud. A long read about sync, CRDTs and offline-first design.', provider: { name: 'Example Blog' }, thumbnail: { url: svg(400, 220, '#2a2236', '#5a4a7a', 'article'), width: 400, height: 220 }, color: 0x8888aa }],
  }));
  g.push(msg(C.general, JANE, 130, '', { embeds: [{ type: 'image', url: 'https://example.com/img', thumbnail: { url: svg(640, 400, '#332222', '#7a4a4a', 'image embed'), width: 640, height: 400 } }] }));
  g.push(msg(C.general, SAM, 120, '', { embeds: [{ type: 'video', title: 'Demo walkthrough', url: 'https://example.com/video', provider: { name: 'ExampleTube' }, thumbnail: { url: svg(640, 360, '#1f2a33', '#3c5a70', ''), width: 640, height: 360 } }] }));
  g.push(msg(C.general, ALEX, 30, 'Sticker time', { sticker_items: [{ id: '700000000000000001', name: 'Wave', format_type: 1 }] }));
  g.push(msg(C.general, SAM, 12, '', { type: 6 }));
  g.push(msg(C.general, JANE, 6, 'Welcome aboard @everyone — say hi in the thread!', { mention_everyone: true, edited_timestamp: new Date(ago(5)).toISOString() }));
  g.push(msg(C.general, ALEX, 2, 'New message since you last looked :)'));

  const d: DMessage[] = [
    msg(C.dmJane, JANE, 300, 'Hey! Are we still on for tomorrow?'),
    msg(C.dmJane, ME, 295, 'Yes — 10am works.'),
    msg(C.dmJane, JANE, 4, 'Great, I’ll bring the prototype 🙌'),
  ];
  const dev: DMessage[] = [msg(C.dev, ALEX, 60, 'PR is up, reviews welcome.'), msg(C.dev, SAM, 45, 'Looking now.')];
  return { [C.general]: g, [C.dmJane]: d, [C.dev]: dev, [C.design]: [msg(C.design, JANE, 500, 'Notes doc: https://example.com/notes')] };
}

function guilds(): DGuild[] {
  const g1: DGuild = {
    id: G1, name: 'Monolith Lab', icon: null, owner_id: JANE.id, member_count: 42,
    roles: [
      { id: G1, name: '@everyone', permissions: String((1 << 10) | (1 << 11) | (1 << 20)), position: 0 },
      { id: ROLE_MOD, name: 'Mod', color: 0xe0a458, position: 2, hoist: true, permissions: '0' },
      { id: ROLE_DESIGN, name: 'Design', color: 0x7aa2f7, position: 1, permissions: '0' },
    ],
    emojis: [{ id: '600000000000000001', name: 'blobwave' }, { id: '600000000000000002', name: 'shipit', animated: true }],
    channels: [
      ch(C.info, 0, 'welcome', 0, null, { topic: 'Start here: rules and links' }),
      ch(C.catText, 4, 'Text channels', 1, null),
      ch(C.general, 0, 'general', 0, C.catText, { topic: 'Everything **Monolith** — be kind. Docs: https://example.com/docs', last_message_id: undefined }),
      ch(C.design, 0, 'design', 1, C.catText, { topic: 'Mockups, critique and inspiration' }),
      ch(C.dev, 0, 'dev', 2, C.catText),
      ch(C.releases, 5, 'releases', 3, C.catText),
      ch(C.forum, 15, 'ideas', 4, C.catText),
      ch(C.secret, 0, 'mods-only', 5, C.catText, { permission_overwrites: [{ id: G1, type: 0, allow: '0', deny: String(1 << 10) }] }),
      ch(C.catVoice, 4, 'Voice', 2, null),
      ch(C.lounge, 2, 'Lounge', 0, C.catVoice),
      ch(C.standup, 2, 'Standup', 1, C.catVoice),
    ],
    threads: [ch(C.thread, 11, 'Say hi 👋', 0, C.general, { last_message_id: sf(ago(20)) })],
  };
  const simple = (id: string, name: string, cid: string): DGuild => ({
    id, name, icon: null, owner_id: SAM.id, member_count: 1200, large: true, roles: [{ id, name: '@everyone', permissions: String(1 << 10 | 1 << 11), position: 0 }], emojis: [], threads: [],
    channels: [{ id: cid, type: 0, name: 'general', position: 0, guild_id: id, last_message_id: sf(ago(3)) }],
  });
  return [g1, simple(G2, 'Design Club', C.g2general), simple(G3, 'Rust Crew', C.g3general), simple(G4, 'Weekend Hikers', C.g4general)];
}

export function fixtureSnapshot(): DSnapshot {
  MSGS ??= buildMessages();
  const gs = guilds();
  const lastOf = (cid: string) => MSGS![cid]?.at(-1)?.id ?? null;
  for (const c of gs[0]!.channels) { const l = lastOf(c.id); if (l) c.last_message_id = l; }
  const privates: DChannel[] = [
    { id: C.dmJane, type: 1, recipient_ids: [JANE.id], last_message_id: lastOf(C.dmJane) },
    { id: C.dmAlex, type: 1, recipient_ids: [ALEX.id], last_message_id: sf(ago(900)) },
    { id: C.group, type: 3, name: 'Weekend plans', recipient_ids: [JANE.id, SAM.id], last_message_id: sf(ago(2000)) },
  ];
  const general = MSGS[C.general]!;
  return {
    ready: true, user: ME, users: USERS, guilds: gs,
    self_members: { [G1]: { roles: [ROLE_DESIGN] } },
    private_channels: privates,
    read_state: [
      { id: C.general, last_message_id: general[general.length - 3]!.id, mention_count: 1 },
      { id: C.dmJane, last_message_id: MSGS[C.dmJane]![1]!.id, mention_count: 1 },
      { id: C.dmAlex, last_message_id: privates[1]!.last_message_id, mention_count: 0 },
      { id: C.group, last_message_id: privates[2]!.last_message_id, mention_count: 0 },
      { id: C.dev, last_message_id: MSGS[C.dev]![1]!.id, mention_count: 0 },
      { id: C.design, last_message_id: MSGS[C.design]![0]!.id, mention_count: 0 },
      { id: C.g2general, last_message_id: '1', mention_count: 0 },
      { id: C.g3general, last_message_id: '1', mention_count: 2 },
      { id: C.thread, last_message_id: '1', mention_count: 0 },
    ],
    user_guild_settings: [{ guild_id: G4, muted: true, channel_overrides: [] }],
    folders: { folders: [{ id: null, name: null, color: null, guild_ids: [G1] }, { id: 7, name: 'Hobbies', color: null, guild_ids: [G3, G4] }, { id: null, name: null, color: null, guild_ids: [G2] }], positions: [] },
    voice_states: [
      { guild_id: G1, channel_id: C.lounge, user_id: SAM.id, self_mute: true },
      { guild_id: G1, channel_id: C.lounge, user_id: ALEX.id, self_deaf: false, self_video: true },
    ],
    presences: [{ user_id: JANE.id, status: 'online' }, { user_id: ALEX.id, status: 'idle' }, { user_id: SAM.id, status: 'dnd' }],
  };
}

export async function fixtureMessages(cid: string): Promise<DMessage[]> {
  MSGS ??= buildMessages();
  return MSGS[cid]?.slice() ?? [];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let olderServed: Record<string, number> = {};

/** The official app's reaction to an action, simulated as forwarded events. */
export async function simulate(a: DAction): Promise<void> {
  const st = await import('./store');
  const { apply, useDc } = st;
  const s = useDc.getState();
  await sleep(120 + Math.random() * 180);
  switch (a.kind) {
    case 'navigate': {
      if (!a.channelId) return;
      const list = await fixtureMessages(a.channelId);
      if (a.messageId) { apply('MESSAGES', { channel_id: a.channelId, around: a.messageId, messages: list }); return; }
      if (!s.msgs[a.channelId]?.loaded || !list.length) apply('MESSAGES', { channel_id: a.channelId, messages: list });
      const last = list.at(-1)?.id;
      if (last) setTimeout(() => apply('MESSAGE_ACK', { channel_id: a.channelId!, message_id: last, mention_count: 0 }), 1500);
      if (a.channelId === C.general) {
        setTimeout(() => apply('TYPING_START', { channel_id: C.general, guild_id: G1, user_id: JANE.id }), 2500);
        setTimeout(() => apply('TYPING_START', { channel_id: C.general, guild_id: G1, user_id: SAM.id }), 3200);
      }
      return;
    }
    case 'send': {
      const m: DMessage = { id: sf(Date.now()), channel_id: a.channelId, guild_id: a.guildId === '@me' ? undefined : a.guildId, type: a.replyTo ? 19 : 0, content: a.text, timestamp: new Date().toISOString(), author: ME, mentions: [] };
      if (a.replyTo) { const ref = s.msgs[a.channelId]?.list.find((x) => x.id === a.replyTo); m.message_reference = { message_id: a.replyTo }; m.referenced_message = ref ?? null; }
      MSGS![a.channelId] = [...(MSGS![a.channelId] ?? []), m];
      apply('MESSAGE_CREATE', m as never);
      return;
    }
    case 'edit': apply('MESSAGE_UPDATE', { id: a.messageId, channel_id: a.channelId, content: a.text, edited_timestamp: new Date().toISOString() }); return;
    case 'delete': apply('MESSAGE_DELETE', { id: a.messageId, channel_id: a.channelId }); return;
    case 'react': {
      const m = s.msgs[a.channelId]?.list.find((x) => x.id === a.messageId);
      const r = m?.reactions?.find((x) => (x.emoji.name ?? '') === a.emoji);
      const emoji = r?.emoji ?? { name: a.emoji };
      apply(r?.me ? 'MESSAGE_REACTION_REMOVE' : 'MESSAGE_REACTION_ADD', { channel_id: a.channelId, message_id: a.messageId, user_id: ME.id, emoji });
      return;
    }
    case 'loadOlder': {
      const list = s.msgs[a.channelId]?.list ?? [];
      const oldest = list.find((x) => !x.pending)?.id;
      const n = olderServed[a.channelId] ?? 0;
      olderServed = { ...olderServed, [a.channelId]: n + 1 };
      const base = oldest ? Number((BigInt(oldest) >> 22n) + EPOCH) : Date.now();
      const people = [JANE, ALEX, SAM];
      const page: DMessage[] = n >= 2 ? [] : Array.from({ length: n === 1 ? 18 : 50 }, (_, i) => {
        const t = base - (i + 1) * 9 * 60_000;
        return { id: sf(t), channel_id: a.channelId, type: 0, content: `Earlier message ${n * 50 + i + 1}`, timestamp: new Date(t).toISOString(), author: people[i % 3]! };
      });
      apply('MESSAGES', { channel_id: a.channelId, before: oldest ?? '0', messages: page });
      return;
    }
    case 'pins': apply('PINS', { channel_id: a.channelId, messages: (await fixtureMessages(a.channelId)).filter((m) => m.content).slice(4, 6) }); return;
    case 'search': {
      const q = a.query.toLowerCase();
      const hits = Object.values(MSGS ?? {}).flat().filter((m) => m.content.toLowerCase().includes(q));
      apply('SEARCH', { scope_id: a.guildId, total: hits.length, messages: hits.slice(0, 25) });
      return;
    }
    case 'voiceJoin': apply('VOICE_STATE_UPDATE', { guild_id: a.guildId, channel_id: a.channelId, user_id: ME.id, self_mute: false, self_deaf: false }); setVoice({ guild_id: a.guildId, channel_id: a.channelId, user_id: ME.id }); return;
    case 'voiceMute': case 'voiceDeafen': {
      const v = s.status.voice;
      if (!v) return;
      const next = { ...v, ...(a.kind === 'voiceMute' ? { self_mute: !v.self_mute } : { self_deaf: !v.self_deaf }) };
      apply('VOICE_STATE_UPDATE', next as never);
      setVoice(next);
      return;
    }
    case 'voiceLeave': {
      const v = s.status.voice;
      if (v) apply('VOICE_STATE_UPDATE', { ...v, channel_id: null } as never);
      setVoice(null);
      return;
    }
    case 'draft': return;
  }
  function setVoice(v: DSnapshot['voice_states'][number] | null) {
    useDc.setState({ status: { ...useDc.getState().status, voice: v } });
  }
}
