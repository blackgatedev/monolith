// The client's main area: channel header (name, topic, pins, members, search, show in Discord), the message
// list, the composer and a right panel (members / pins / search results). Drag-drop files anywhere.
import { memo, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUpRight, AtSign, Hash, Megaphone, MessagesSquare, Pin, Search, Upload, Users, Volume2, X, Loader2, MessageCircle } from 'lucide-react';
import { Markdown } from './Markdown';
import { MessageList } from './MessageList';
import { Composer, addFiles } from './Composer';
import { Avatar, Embed } from './Message';
import { avatarUrl, displayName } from './media';
import { toPlain, parseMarkdown } from './mdparse';
import {
  channelById, dmName, dmUser, jumpTo, openPins, roleColor, searchMessages, setPanel, setReveal, useDc, type MLItem,
} from './store';
import { CH, isThread, isVoice, type DChannel, type DMessage, type DUser } from './types';
import { keys } from '@/lib/platform';

const EASE = [0.22, 1, 0.36, 1] as const;

export const Main = memo(function Main() {
  const sel = useDc((s) => s.sel);
  const panel = useDc((s) => s.panel);
  const ch = useDc((s) => (s.sel.channelId ? channelById(s.sel.channelId) : undefined));
  const [drag, setDrag] = useState(false);
  if (!sel.channelId || !ch) return <NoChannel />;
  return (
    <div className="dcl-main"
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDrag(false); }}
      onDrop={(e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); }}>
      <Header ch={ch} />
      <div className="dcl-split">
        <div className="dcl-chat">
          <MessageList key={ch.id} cid={ch.id} gid={sel.guildId} />
          <Composer cid={ch.id} gid={sel.guildId} />
        </div>
        <AnimatePresence initial={false}>
          {panel && (
            <motion.aside key={panel} className="dcl-panel" initial={{ opacity: 0, transform: 'translateX(12px)' }} animate={{ opacity: 1, transform: 'translateX(0px)' }} exit={{ opacity: 0 }} transition={{ duration: 0.2, ease: EASE }}>
              {panel === 'members' ? <Members ch={ch} /> : panel === 'pins' ? <Pins cid={ch.id} /> : <Results />}
            </motion.aside>
          )}
        </AnimatePresence>
      </div>
      <AnimatePresence>
        {drag && (
          <motion.div className="dcl-drop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }}>
            <Upload size={28} strokeWidth={1.4} /><b>Drop to attach</b><span>Up to 10 files, sent with your next message</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

function NoChannel() {
  const pane = useDc((s) => s.pane);
  return (
    <div className="dcl-main"><div className="dcl-empty">
      <span className="dsc-mark big"><MessageCircle size={26} strokeWidth={1.4} /></span>
      <h2>{pane.kind === 'guild' ? 'Pick a channel' : 'Pick a conversation'}</h2>
      <p>Your servers and direct messages are in the sidebar. {keys('Ctrl+Space')} finds any of them.</p>
    </div></div>
  );
}

export function ChannelIcon({ ch, size = 16 }: { ch: DChannel; size?: number }) {
  if (ch.type === CH.DM) return <AtSign size={size} strokeWidth={1.7} />;
  if (ch.type === CH.GROUP_DM) return <Users size={size} strokeWidth={1.7} />;
  if (isVoice(ch.type)) return <Volume2 size={size} strokeWidth={1.7} />;
  if (ch.type === CH.NEWS) return <Megaphone size={size} strokeWidth={1.7} />;
  if (ch.type === CH.FORUM || ch.type === CH.MEDIA || isThread(ch.type)) return <MessagesSquare size={size} strokeWidth={1.7} />;
  return <Hash size={size} strokeWidth={1.7} />;
}

function Header({ ch }: { ch: DChannel }) {
  const name = useDc((s) => (ch.guild_id ? ch.name ?? '' : dmName(s, ch)));
  const user = useDc((s) => dmUser(s, ch));
  const panel = useDc((s) => s.panel);
  const [q, setQ] = useState('');
  return (
    <header className="dsc-head">
      <div className="dsc-title">
        {user ? <Avatar user={user} size={22} /> : <ChannelIcon ch={ch} />}
        <h1>{name}</h1>
        {ch.topic && <span className="dsc-topic" title={toPlain(parseMarkdown(ch.topic))}><Markdown text={ch.topic.split('\n')[0]!} inline guildId={ch.guild_id} /></span>}
      </div>
      <div className="dsc-tools">
        <button className={`dsc-iconbtn ${panel === 'pins' ? 'on' : ''}`} title="Pinned messages" aria-pressed={panel === 'pins'} onClick={() => (panel === 'pins' ? setPanel(null) : void openPins())}><Pin size={16} strokeWidth={1.6} /></button>
        <button className={`dsc-iconbtn ${panel === 'members' ? 'on' : ''}`} title={ch.guild_id ? 'Member list' : 'Members'} aria-pressed={panel === 'members'} onClick={() => setPanel('members')}><Users size={16} strokeWidth={1.6} /></button>
        <form className="dsc-search" onSubmit={(e) => { e.preventDefault(); void searchMessages(q); }}>
          <Search size={13} strokeWidth={1.7} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search messages" />
          {q && <button type="button" className="dsc-search-x" onClick={() => { setQ(''); if (panel === 'search') setPanel(null); }} aria-label="Clear"><X size={11} /></button>}
        </form>
        <span className="dsc-sep" />
        <button className="dsc-iconbtn" title="Show in Discord" onClick={() => setReveal('manual')}><ArrowUpRight size={16} strokeWidth={1.6} /></button>
      </div>
    </header>
  );
}

// ── Right panels ───────────────────────────────────────────────────────────

const STATUS_CLS: Record<string, string> = { online: 'on', idle: 'idle', dnd: 'dnd' };

function Members({ ch }: { ch: DChannel }) {
  const gid = ch.guild_id;
  const list = useDc((s) => (gid ? s.memberLists[gid] : undefined));
  const large = useDc((s) => (gid ? (s.guilds[gid]?.member_count ?? 0) > 1000 : false));
  const recent = useDc((s) => s.msgs[ch.id]?.list);
  const dmIds = ch.recipient_ids;
  const groups = useMemo(() => {
    // Small servers: the app's lazy member list (first 100). Large ones, and DMs: people in recent messages.
    if (gid && list && !large && list.items.some(Boolean)) {
      const out: { title: string; users: { user: DUser; nick?: string | null; roles?: string[]; status?: string }[] }[] = [];
      for (const it of list.items as (MLItem | null)[]) {
        if (!it) continue;
        if ('group' in it) out.push({ title: it.group.id === 'online' ? 'Online' : it.group.id === 'offline' ? 'Offline' : roleName(gid, it.group.id), users: [] });
        else if (it.member.user) (out[out.length - 1] ?? (out[out.length] = { title: 'Members', users: [] })).users.push({ user: it.member.user, nick: it.member.nick, roles: it.member.roles, status: it.member.presence?.status });
      }
      return out.filter((g) => g.users.length);
    }
    const s = useDc.getState();
    const seen = new Map<string, DUser>();
    for (const id of dmIds ?? []) { const u = s.users[id]; if (u) seen.set(id, u); }
    if (s.me && !gid) seen.set(s.me.id, s.me);
    for (const m of [...(recent ?? [])].reverse()) if (!seen.has(m.author.id)) seen.set(m.author.id, m.author);
    return [{ title: gid ? 'In this conversation' : 'Members', users: [...seen.values()].slice(0, 80).map((u) => ({ user: u, nick: gid ? s.members[gid]?.[u.id]?.nick : null, roles: gid ? s.members[gid]?.[u.id]?.roles : undefined, status: s.presences[u.id] })) }];
  }, [gid, list, large, recent, dmIds]);
  return (
    <div className="dpn">
      <div className="dpn-head"><Users size={14} strokeWidth={1.7} /><span>Members</span><button className="dsc-iconbtn sm" onClick={() => setPanel(null)} aria-label="Close"><X size={13} /></button></div>
      <div className="dpn-scroll">
        {groups.map((g) => (
          <section key={g.title}>
            <h4>{g.title} — {g.users.length}</h4>
            {g.users.map((u) => <MemberRow key={u.user.id} u={u} gid={gid} />)}
          </section>
        ))}
        {large && <p className="dpn-note">Large server: showing people from recent messages.</p>}
      </div>
    </div>
  );
}
function roleName(gid: string, id: string) { return useDc.getState().guilds[gid]?.roles.find((r) => r.id === id)?.name ?? 'Members'; }

function MemberRow({ u, gid }: { u: { user: DUser; nick?: string | null; roles?: string[]; status?: string }; gid?: string }) {
  const color = useDc((s) => roleColor(s, gid, u.roles));
  const status = useDc((s) => u.status ?? s.presences[u.user.id]);
  return (
    <div className={`dpn-member ${status && status !== 'offline' ? '' : 'off'}`}>
      <span className="dpn-av"><img src={avatarUrl(u.user, 64)} alt="" loading="lazy" /><i className={`dst ${STATUS_CLS[status ?? ''] ?? ''}`} /></span>
      <span className="dpn-name" style={color ? { ['--role' as string]: `#${color.toString(16).padStart(6, '0')}` } : undefined} data-role={color ? '' : undefined}>{displayName(u.user, u.nick)}</span>
      {u.user.bot && <span className="dm-tag">BOT</span>}
    </div>
  );
}

function Pins({ cid }: { cid: string }) {
  const pins = useDc((s) => s.pins[cid]);
  return (
    <div className="dpn">
      <div className="dpn-head"><Pin size={14} strokeWidth={1.7} /><span>Pinned messages</span><button className="dsc-iconbtn sm" onClick={() => setPanel(null)} aria-label="Close"><X size={13} /></button></div>
      <div className="dpn-scroll">
        {pins === 'loading' || pins === undefined ? <div className="dpn-note"><Loader2 size={14} className="dsc-spin" /> Loading pins…</div>
          : Array.isArray(pins) ? (pins.length ? pins.map((m) => <MiniMessage key={m.id} m={m} />) : <p className="dpn-note">No pinned messages in this channel yet.</p>)
            : <p className="dpn-note">{pins.error}. <button className="dpn-link" onClick={() => setReveal('error')}>Open in Discord</button></p>}
      </div>
    </div>
  );
}

function Results() {
  const search = useDc((s) => s.search);
  return (
    <div className="dpn">
      <div className="dpn-head"><Search size={14} strokeWidth={1.7} /><span>{search?.loading ? 'Searching…' : `${search?.total ?? 0} results`}</span><button className="dsc-iconbtn sm" onClick={() => setPanel(null)} aria-label="Close"><X size={13} /></button></div>
      <div className="dpn-scroll">
        {search?.loading && <div className="dpn-note"><Loader2 size={14} className="dsc-spin" /> Discord is searching “{search.query}”…</div>}
        {search?.error && <p className="dpn-note">{search.error}. <button className="dpn-link" onClick={() => setReveal('error')}>Open in Discord</button></p>}
        {search && !search.loading && !search.error && !search.results.length && <p className="dpn-note">Nothing found for “{search.query}”.</p>}
        {search?.results.map((m) => <MiniMessage key={m.id} m={m} />)}
      </div>
    </div>
  );
}

function MiniMessage({ m }: { m: DMessage }) {
  const gid = useDc((s) => s.sel.guildId);
  const name = useDc((s) => displayName(s.users[m.author.id] ?? m.author, m.member?.nick ?? s.members[gid]?.[m.author.id]?.nick));
  return (
    <button className="dpn-msg" onClick={() => void jumpTo(gid, m.channel_id, m.id)} title="Jump to message">
      <div className="dpn-msg-head"><Avatar user={m.author} size={20} /><b>{name}</b><time>{new Date(m.timestamp).toLocaleDateString()}</time></div>
      {m.content && <div className="dpn-msg-body"><Markdown text={m.content} guildId={gid} jumbo={false} /></div>}
      {!m.content && m.embeds?.[0] && <Embed e={m.embeds[0]} gid={gid} />}
      {!m.content && !m.embeds?.length && !!m.attachments?.length && <div className="dpn-msg-body"><i>{m.attachments.length} attachment{m.attachments.length > 1 ? 's' : ''}</i></div>}
    </button>
  );
}
