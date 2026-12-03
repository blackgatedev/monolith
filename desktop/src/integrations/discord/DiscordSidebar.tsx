// Discord mode of the main sidebar: "← Monolith", then DMs and servers (folders, unread dots, mention badges),
// drilling into a server's channels by category with threads and voice channels (who's in them). Voice is
// handled by the official app; joining, mute, deafen and disconnect drive its own controls.
import { memo, useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft, ChevronDown, ChevronLeft, Folder, Headphones, HeadphoneOff, MessageCircle, Mic, MicOff, PhoneOff, Settings, Video, MonitorUp, Eye,
} from 'lucide-react';
import { openSettings } from '@/store';
import { DiscordIcon } from './icon';
import { leaveDiscord, useDiscord } from './state';
import { startDiscord } from './controller';
import {
  dmList, dmName, dmUser, guildEntries, guildTree, guildUnread, isMuted, isUnread, mentionsOf, openChannel, openDms, openGuild, setReveal,
  toggleCollapsed, useDc, useDcEq, voiceDeafen, voiceLeave, voiceMute,
} from './client/store';
import { ChannelIcon } from './client/Main';
import { avatarUrl, displayName, guildIconUrl, channelIconUrl } from './client/media';
import { isVoice, type DChannel, type DFolder, type DVoiceState } from './client/types';
import './discord.css';

const EASE = [0.22, 1, 0.36, 1] as const;

export default function DiscordSidebar() {
  const enabled = useDiscord((s) => s.prefs.enabled);
  useEffect(() => { if (enabled) void startDiscord(); }, [enabled]);
  const pane = useDc((s) => s.pane);
  const ready = useDc((s) => s.ready);
  const status = useDc((s) => s.status);
  const depth = pane.kind === 'home' ? 0 : 1;
  return (
    <div className="dsb">
      <div className="dsb-top" data-tauri-drag-region>
        <button className="dsb-back" onClick={leaveDiscord} title="Back to Monolith"><ArrowLeft size={15} strokeWidth={1.7} /><span>Monolith</span></button>
      </div>
      <div className="dsb-brand">
        <span className="dsb-brand-mark"><DiscordIcon size={15} /></span>
        <span className="dsb-brand-name">Discord</span>
        {!ready && <span className="dsb-brand-sub">{status.needsLogin ? 'Sign in' : 'Connecting…'}</span>}
      </div>
      {!ready ? (
        <p className="dsb-note">{status.needsLogin ? 'Sign in on the right. Your servers and messages appear here once you’re in.' : 'Loading your servers…'}</p>
      ) : (
        <div className="dsb-panes">
          <AnimatePresence initial={false} mode="popLayout" custom={depth}>
            <motion.div key={pane.kind === 'guild' ? `g:${pane.id}` : pane.kind} className="dsb-pane" custom={depth}
              variants={{ enter: (d: number) => ({ x: d ? 36 : -36, opacity: 0 }), center: { x: 0, opacity: 1 }, exit: (d: number) => ({ x: d ? -36 : 36, opacity: 0 }) }}
              initial="enter" animate="center" exit="exit" transition={{ duration: 0.32, ease: EASE }}>
              {pane.kind === 'home' ? <HomePane /> : pane.kind === 'dms' ? <DmPane /> : <GuildPane id={pane.id} />}
            </motion.div>
          </AnimatePresence>
        </div>
      )}
      {ready && <Footer />}
    </div>
  );
}

function Badge({ n, unread }: { n: number; unread: boolean }) {
  if (n > 0) return <span className="dsb-badge">{n > 99 ? '99+' : n}</span>;
  if (unread) return <span className="dsb-dot" aria-label="Unread" />;
  return null;
}

function GuildIcon({ id, name, icon, size = 24 }: { id: string; name: string; icon?: string | null; size?: number }) {
  const src = guildIconUrl(id, icon, 64);
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  return <span className="dsb-av" style={{ width: size, height: size }}>{src ? <img src={src} alt="" draggable={false} loading="lazy" /> : <span>{initials}</span>}</span>;
}

function HomePane() {
  const entries = useDcEq(guildEntries, (a, b) => a.length === b.length && a.every((x, i) => JSON.stringify(x) === JSON.stringify(b[i])));
  const dmMentions = useDc((s) => Object.values(s.privates).reduce((n, c) => n + mentionsOf(s, c.id), 0));
  const unreadDms = useDcEq((s) => dmList(s).filter((c) => mentionsOf(s, c.id) > 0).slice(0, 4), (a, b) => a.map((c) => c.id).join() === b.map((c) => c.id).join());
  const selG = useDc((s) => s.sel.guildId);
  return (
    <div className="dsb-scroll">
      <button className={`dsb-row ${selG === '@me' ? 'active' : ''}`} onClick={openDms}>
        <span className="dsb-ico"><MessageCircle size={16} strokeWidth={1.6} /></span>
        <span className="dsb-label">Direct messages</span>
        <Badge n={dmMentions} unread={false} />
      </button>
      {unreadDms.map((c) => <DmRow key={c.id} c={c} />)}
      <div className="dsb-section">Servers</div>
      {entries.length === 0 && <p className="dsb-note sm">No servers yet.</p>}
      {entries.map((e) => e.kind === 'guild' ? <GuildRow key={e.id} id={e.id} /> : <FolderBlock key={`f:${e.folder.id}`} f={e.folder} />)}
    </div>
  );
}

const GuildRow = memo(function GuildRow({ id, nested }: { id: string; nested?: boolean }) {
  const g = useDc((s) => s.guilds[id]);
  const u = useDcEq((s) => guildUnread(s, id), (a, b) => a.unread === b.unread && a.mentions === b.mentions);
  const muted = useDc((s) => isMuted(s, id));
  const active = useDc((s) => s.sel.guildId === id);
  if (!g) return null;
  return (
    <button className={`dsb-row ${nested ? 'nested' : ''} ${active ? 'active' : ''} ${u.unread ? 'unread' : ''} ${muted ? 'muted' : ''}`} onClick={() => openGuild(id)} title={g.name}>
      <GuildIcon id={id} name={g.name} icon={g.icon} />
      <span className="dsb-label">{g.name}</span>
      <Badge n={u.mentions} unread={u.unread} />
    </button>
  );
});

function FolderBlock({ f }: { f: DFolder }) {
  const key = `folder:${f.id}`;
  const open = useDc((s) => !s.collapsed[key]);
  const agg = useDcEq((s) => f.guild_ids.reduce((a, id) => { const u = guildUnread(s, id); return { unread: a.unread || u.unread, mentions: a.mentions + u.mentions }; }, { unread: false, mentions: 0 }), (a, b) => a.unread === b.unread && a.mentions === b.mentions);
  const guilds = useDcEq((s) => f.guild_ids.map((id) => s.guilds[id]).filter(Boolean), (a, b) => a.length === b.length);
  return (
    <div className="dsb-folder">
      <button className="dsb-row" onClick={() => toggleCollapsed(key)} aria-expanded={open} title={f.name ?? 'Folder'}>
        <span className="dsb-folder-ico">{open ? <Folder size={15} strokeWidth={1.6} /> : <span className="dsb-folder-stack">{guilds.slice(0, 4).map((g) => <GuildIcon key={g!.id} id={g!.id} name={g!.name} icon={g!.icon} size={10} />)}</span>}</span>
        <span className="dsb-label">{f.name || guilds.map((g) => g!.name).slice(0, 2).join(', ')}</span>
        {!open && <Badge n={agg.mentions} unread={agg.unread} />}
        <ChevronDown size={12} strokeWidth={2} className={`dsb-chev ${open ? '' : 'collapsed'}`} />
      </button>
      {open && f.guild_ids.map((id) => <GuildRow key={id} id={id} nested />)}
    </div>
  );
}

function PaneBack() {
  return <button className="dsb-crumb" onClick={() => useDc.setState({ pane: { kind: 'home' } })} title="All servers"><ChevronLeft size={15} strokeWidth={1.7} /><span>Servers</span></button>;
}

function DmPane() {
  const list = useDcEq((s) => dmList(s), (a, b) => a.length === b.length && a.every((c, i) => c === b[i]));
  return (
    <div className="dsb-scroll">
      <PaneBack />
      <div className="dsb-pane-title"><MessageCircle size={15} strokeWidth={1.6} /><span>Direct messages</span></div>
      {list.length === 0 && <p className="dsb-note sm">Your conversations show up here.</p>}
      {list.slice(0, 300).map((c) => <DmRow key={c.id} c={c} />)}
    </div>
  );
}

const DmRow = memo(function DmRow({ c }: { c: DChannel }) {
  const name = useDc((s) => dmName(s, c));
  const user = useDc((s) => dmUser(s, c));
  const status = useDc((s) => (user ? s.presences[user.id] : undefined));
  const active = useDc((s) => s.sel.channelId === c.id);
  const unread = useDc((s) => isUnread(s, c));
  const m = useDc((s) => mentionsOf(s, c.id));
  const icon = user ? avatarUrl(user, 48) : channelIconUrl(c.id, c.icon);
  return (
    <button className={`dsb-row ${active ? 'active' : ''} ${unread || m ? 'unread' : ''}`} onClick={() => void openChannel('@me', c.id)} title={name}>
      <span className="dsb-av round" style={{ width: 24, height: 24 }}>
        {icon ? <img src={icon} alt="" loading="lazy" /> : <span>{name.slice(0, 1).toUpperCase()}</span>}
        {status && status !== 'offline' && <i className={`dst ${status === 'online' ? 'on' : status}`} />}
      </span>
      <span className="dsb-label">{name}</span>
      <Badge n={m} unread={false} />
    </button>
  );
});

function GuildPane({ id }: { id: string }) {
  const g = useDc((s) => s.guilds[id]);
  const tree = useDc((s) => guildTree(s, id));
  const collapsed = useDc((s) => s.collapsed);
  if (!g) return <div className="dsb-scroll"><PaneBack /><p className="dsb-note sm">This server isn’t available.</p></div>;
  return (
    <div className="dsb-scroll">
      <PaneBack />
      <div className="dsb-pane-title"><GuildIcon id={id} name={g.name} icon={g.icon} size={20} /><span>{g.name}</span></div>
      {!tree?.categories.length && <p className="dsb-note sm">No channels you can see.</p>}
      {tree?.categories.map((c) => {
        const key = c.cat?.id ?? `root:${id}`;
        const shut = !!collapsed[key];
        return (
          <div className="dsb-cat" key={key}>
            {c.cat && (
              <button className="dsb-cat-head" onClick={() => toggleCollapsed(key)} aria-expanded={!shut}>
                <ChevronDown size={12} strokeWidth={2} className={shut ? 'collapsed' : ''} /><span>{c.cat.name}</span>
              </button>
            )}
            {c.channels.map((ch) => <ChannelRow key={ch.id} ch={ch} gid={id} hidden={shut} threads={tree.threads[ch.id]} />)}
          </div>
        );
      })}
    </div>
  );
}

const ChannelRow = memo(function ChannelRow({ ch, gid, hidden, threads }: { ch: DChannel; gid: string; hidden: boolean; threads?: DChannel[] }) {
  const active = useDc((s) => s.sel.channelId === ch.id);
  const unread = useDc((s) => isUnread(s, ch));
  const muted = useDc((s) => isMuted(s, gid, ch.id));
  const m = useDc((s) => mentionsOf(s, ch.id));
  const voice = isVoice(ch.type);
  const inVoice = useDc((s) => s.status.voice?.channel_id === ch.id);
  // Collapsed categories still show the selected / unread channels, like Discord.
  if (hidden && !active && !(unread && !muted) && !m && !inVoice) return null;
  return (
    <>
      <button className={`dsb-ch ${active ? 'active' : ''} ${unread && !muted ? 'unread' : ''} ${muted ? 'muted' : ''} ${inVoice ? 'connected' : ''}`}
        onClick={() => void openChannel(gid, ch.id)} title={voice ? `Join ${ch.name}` : ch.name ?? ''}>
        <ChannelIcon ch={ch} size={15} />
        <span className="dsb-label">{ch.name}</span>
        <Badge n={m} unread={false} />
      </button>
      {voice && <VoiceMembers gid={gid} cid={ch.id} />}
      {!hidden && threads?.slice(0, 8).map((t) => <ThreadRow key={t.id} t={t} gid={gid} />)}
    </>
  );
});

function ThreadRow({ t, gid }: { t: DChannel; gid: string }) {
  const active = useDc((s) => s.sel.channelId === t.id);
  const unread = useDc((s) => isUnread(s, t));
  const m = useDc((s) => mentionsOf(s, t.id));
  return (
    <button className={`dsb-ch thread ${active ? 'active' : ''} ${unread ? 'unread' : ''}`} onClick={() => void openChannel(gid, t.id)} title={t.name ?? ''}>
      <span className="dsb-label">{t.name}</span><Badge n={m} unread={false} />
    </button>
  );
}

function VoiceMembers({ gid, cid }: { gid: string; cid: string }) {
  const states = useDcEq((s) => Object.values(s.voice).filter((v) => v.guild_id === gid && v.channel_id === cid), (a, b) => a.length === b.length && a.every((v, i) => v === b[i]));
  if (!states.length) return null;
  return <div className="dsb-voice">{states.map((v) => <VoiceUser key={v.user_id} v={v} gid={gid} />)}</div>;
}

function VoiceUser({ v, gid }: { v: DVoiceState; gid: string }) {
  const u = useDc((s) => s.users[v.user_id] ?? (s.me?.id === v.user_id ? s.me : undefined));
  const nick = useDc((s) => s.members[gid]?.[v.user_id]?.nick);
  return (
    <div className="dsb-voice-user">
      <span className="dsb-av round" style={{ width: 18, height: 18 }}><img src={avatarUrl(u ?? { id: v.user_id }, 36)} alt="" loading="lazy" /></span>
      <span className="dsb-label">{displayName(u, nick)}</span>
      {v.self_video && <Video size={12} strokeWidth={1.8} />}
      {v.self_stream && <MonitorUp size={12} strokeWidth={1.8} />}
      {(v.self_mute || v.mute) && <MicOff size={12} strokeWidth={1.8} className="off" />}
      {(v.self_deaf || v.deaf) && <HeadphoneOff size={12} strokeWidth={1.8} className="off" />}
    </div>
  );
}

function Footer() {
  const me = useDc((s) => s.me);
  const voice = useDc((s) => s.status.voice);
  const chName = useDc((s) => {
    const v = s.status.voice;
    if (!v?.channel_id || !v.guild_id) return '';
    const g = s.guilds[v.guild_id];
    return `${g?.channels.find((c) => c.id === v.channel_id)?.name ?? 'Voice'} / ${g?.name ?? ''}`;
  });
  return (
    <div className="dsb-foot">
      {voice?.channel_id && (
        <div className="dsb-call">
          <span className="dsb-call-dot" />
          <div className="dsb-call-text"><b>Voice connected</b><span>{chName}</span></div>
          <button className="dsb-iconbtn" onClick={() => setReveal('call')} title="Show call (video, screen share)"><Eye size={15} strokeWidth={1.7} /></button>
          <button className="dsb-iconbtn danger" onClick={() => void voiceLeave()} title="Disconnect"><PhoneOff size={15} strokeWidth={1.7} /></button>
        </div>
      )}
      {me && (
        <div className="dsb-me">
          <span className="dsb-av round" style={{ width: 26, height: 26 }}><img src={avatarUrl(me, 52)} alt="" /></span>
          <span className="dsb-me-name">{displayName(me)}</span>
          {voice?.channel_id && (
            <>
              <button className={`dsb-iconbtn ${voice.self_mute ? 'off' : ''}`} onClick={() => void voiceMute()} title={voice.self_mute ? 'Unmute' : 'Mute'}>
                {voice.self_mute ? <MicOff size={15} strokeWidth={1.7} /> : <Mic size={15} strokeWidth={1.7} />}
              </button>
              <button className={`dsb-iconbtn ${voice.self_deaf ? 'off' : ''}`} onClick={() => void voiceDeafen()} title={voice.self_deaf ? 'Undeafen' : 'Deafen'}>
                {voice.self_deaf ? <HeadphoneOff size={15} strokeWidth={1.7} /> : <Headphones size={15} strokeWidth={1.7} />}
              </button>
            </>
          )}
          <button className="dsb-iconbtn" onClick={() => openSettings('integrations')} title="Discord settings in Monolith"><Settings size={15} strokeWidth={1.7} /></button>
        </div>
      )}
    </div>
  );
}
