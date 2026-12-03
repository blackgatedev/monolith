// Discord mode of the main sidebar: "← Monolith", then DMs and servers, drilling into a server's channels
// (grouped by category, voice members listed). Data comes from the page snapshot; clicks are sent to
// Discord, which navigates itself. Native `title` tooltips only: React tooltips would render under the
// native webview next to the sidebar.
import { memo, useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft, ChevronDown, ChevronLeft, Hash, Headphones, HeadphoneOff, Megaphone, MessageCircle, MessagesSquare, Mic, MicOff, PhoneOff,
  Settings, Volume2, PanelsTopLeft,
} from 'lucide-react';
import { isTauri } from '@/lib/bridge';
import { DiscordIcon } from './icon';
import { leaveDiscord, useDiscord, type DCategory, type DChannel, type DGuild, type DiscordPane } from './state';
import { discordControl, discordNav, initDiscord } from './controller';
import './discord.css';

const EASE = [0.22, 1, 0.36, 1] as const;

export default function DiscordSidebar() {
  useEffect(() => { initDiscord(); }, []);
  const pane = useDiscord((s) => s.pane);
  const snap = useDiscord((s) => s.snap);
  const status = useDiscord((s) => s.status);
  const loggedIn = !!snap?.loggedIn;
  const compact = !!snap?.compact;
  const depth = pane.kind === 'home' ? 0 : 1;

  return (
    <div className="dsb">
      <div className="dsb-top" data-tauri-drag-region>
        <button className="dsb-back" onClick={leaveDiscord} title="Back to Monolith">
          <ArrowLeft size={15} strokeWidth={1.7} /><span>Monolith</span>
        </button>
      </div>
      <div className="dsb-brand">
        <span className="dsb-brand-mark"><DiscordIcon size={15} /></span>
        <span className="dsb-brand-name">Discord</span>
        {status.loading && <span className="dsb-brand-sub">Connecting…</span>}
      </div>
      {!isTauri ? (
        <p className="dsb-note">Discord runs in the desktop app.</p>
      ) : !loggedIn ? (
        <p className="dsb-note">{status.created && !status.loading ? 'Sign in on the right. Your servers and messages appear here once you’re in.' : 'Loading Discord…'}</p>
      ) : !compact ? (
        <div className="dsb-note">
          <PanelsTopLeft size={14} strokeWidth={1.6} />
          <span>{snap?.hooks === false ? 'Discord’s own navigation is shown on the right (the compact layout couldn’t attach after a Discord update).' : 'Classic layout: Discord’s own navigation is shown on the right.'}</span>
        </div>
      ) : (
        <div className="dsb-panes">
          <AnimatePresence initial={false} mode="popLayout" custom={depth}>
            <motion.div
              key={pane.kind === 'guild' ? `g:${pane.id}` : pane.kind}
              className="dsb-pane" custom={depth}
              variants={{
                enter: (d: number) => ({ x: d ? 36 : -36, opacity: 0 }),
                center: { x: 0, opacity: 1 },
                exit: (d: number) => ({ x: d ? -36 : 36, opacity: 0 }),
              }}
              initial="enter" animate="center" exit="exit" transition={{ duration: 0.32, ease: EASE }}
            >
              {pane.kind === 'home' ? <HomePane /> : pane.kind === 'dms' ? <DmPane /> : <GuildPane id={pane.id} />}
            </motion.div>
          </AnimatePresence>
        </div>
      )}
      {loggedIn && compact && <Footer />}
    </div>
  );
}

const setPane = (pane: DiscordPane) => useDiscord.setState({ pane });

function Avatar({ src, name, size = 22, round }: { src: string | null; name: string; size?: number; round?: boolean }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  return (
    <span className={`dsb-av ${round ? 'round' : ''}`} style={{ width: size, height: size }}>
      {src ? <img src={src} alt="" draggable={false} loading="lazy" /> : <span>{initials}</span>}
    </span>
  );
}

function Badge({ n, unread }: { n: number; unread: boolean }) {
  if (n > 0) return <span className="dsb-badge">{n > 99 ? '99+' : n}</span>;
  if (unread) return <span className="dsb-dot" aria-label="Unread" />;
  return null;
}

function HomePane() {
  const guilds = useDiscord((s) => s.snap?.guilds ?? []);
  const curGuild = useDiscord((s) => s.snap?.guildId ?? null);
  const dmGuilds = guilds.filter((g) => g.dm);
  const servers = guilds.filter((g) => !g.dm);
  return (
    <div className="dsb-scroll">
      <button className={`dsb-row ${curGuild === '@me' ? 'active' : ''}`} onClick={() => { setPane({ kind: 'dms' }); void discordNav('@me'); }}>
        <span className="dsb-ico"><MessageCircle size={16} strokeWidth={1.6} /></span>
        <span className="dsb-label">Direct messages</span>
        {dmGuilds.length > 0 && <Badge n={dmGuilds.reduce((n, g) => n + g.mentions, 0)} unread />}
      </button>
      {dmGuilds.map((g) => <GuildRow key={g.id} g={g} active={false} dm />)}
      <div className="dsb-section">Servers</div>
      {servers.length === 0 && <p className="dsb-note sm">No servers yet.</p>}
      {servers.map((g) => <GuildRow key={g.id} g={g} active={curGuild === g.id} />)}
    </div>
  );
}

const GuildRow = memo(function GuildRow({ g, active, dm }: { g: DGuild; active: boolean; dm?: boolean }) {
  const open = () => {
    // Unread DMs pinned to Discord's rail: clicking the rail entry opens that conversation.
    if (dm) { setPane({ kind: 'dms' }); void discordNav(g.id); return; }
    setPane({ kind: 'guild', id: g.id });
    void discordNav(g.id);
  };
  return (
    <button className={`dsb-row ${active ? 'active' : ''} ${g.unread ? 'unread' : ''}`} onClick={open} title={g.name}>
      <Avatar src={g.icon} name={g.name} round={dm} />
      <span className="dsb-label">{g.name}</span>
      <Badge n={g.mentions} unread={g.unread} />
    </button>
  );
});

function PaneBack({ label }: { label: string }) {
  return (
    <button className="dsb-crumb" onClick={() => setPane({ kind: 'home' })} title="All servers">
      <ChevronLeft size={15} strokeWidth={1.7} /><span>{label}</span>
    </button>
  );
}

function DmPane() {
  const dms = useDiscord((s) => s.dms);
  const cur = useDiscord((s) => (s.snap?.guildId === '@me' ? s.snap.channelId : null));
  return (
    <div className="dsb-scroll">
      <PaneBack label="Servers" />
      <div className="dsb-pane-title"><MessageCircle size={15} strokeWidth={1.6} /><span>Direct messages</span></div>
      <button className={`dsb-row ${cur === null ? 'active' : ''}`} onClick={() => void discordNav('@me')}>
        <span className="dsb-ico"><Hash size={15} strokeWidth={1.6} /></span><span className="dsb-label">Friends</span>
      </button>
      {dms.length === 0 && <p className="dsb-note sm">Your conversations show up here.</p>}
      {dms.map((d) => (
        <button key={d.id} className={`dsb-row ${cur === d.id ? 'active' : ''} ${d.unread ? 'unread' : ''}`} onClick={() => void discordNav('@me', d.id)} title={d.name}>
          <Avatar src={d.icon} name={d.name} round />
          <span className="dsb-label">{d.name}</span>
          <Badge n={d.mentions} unread={d.unread} />
        </button>
      ))}
    </div>
  );
}

function GuildPane({ id }: { id: string }) {
  const guild = useDiscord((s) => s.snap?.guilds.find((g) => g.id === id) ?? null);
  const live = useDiscord((s) => (s.snap?.guildId === id ? s.snap.categories : null));
  const cached = useDiscord((s) => s.channels[id]);
  const cur = useDiscord((s) => (s.snap?.guildId === id ? s.snap.channelId : null));
  const cats = live && live.length ? live : cached ?? [];
  return (
    <div className="dsb-scroll">
      <PaneBack label="Servers" />
      <div className="dsb-pane-title">
        <Avatar src={guild?.icon ?? null} name={guild?.name ?? 'Server'} size={20} />
        <span>{guild?.name ?? 'Server'}</span>
      </div>
      {cats.length === 0 && <p className="dsb-note sm">Loading channels…</p>}
      {cats.map((c) => <CategoryBlock key={c.id || '_'} c={c} guild={id} cur={cur} />)}
    </div>
  );
}

function CategoryBlock({ c, guild, cur }: { c: DCategory; guild: string; cur: string | null }) {
  return (
    <div className="dsb-cat">
      {c.name && (
        <button className="dsb-cat-head" onClick={() => void discordControl('category', { id: c.id })} aria-expanded={!c.collapsed}>
          <ChevronDown size={12} strokeWidth={2} className={c.collapsed ? 'collapsed' : ''} />
          <span>{c.name}</span>
        </button>
      )}
      {c.channels.map((ch) => <ChannelRow key={ch.id} ch={ch} guild={guild} active={ch.id === cur} />)}
    </div>
  );
}

const ChannelRow = memo(function ChannelRow({ ch, guild, active }: { ch: DChannel; guild: string; active: boolean }) {
  const I = ch.kind === 'voice' || ch.kind === 'stage' ? Volume2 : ch.kind === 'announce' ? Megaphone : ch.kind === 'forum' ? MessagesSquare : Hash;
  const voice = ch.kind === 'voice' || ch.kind === 'stage';
  return (
    <>
      <button
        className={`dsb-ch ${active ? 'active' : ''} ${ch.unread ? 'unread' : ''} ${ch.muted ? 'muted' : ''} ${ch.kind === 'thread' ? 'thread' : ''}`}
        onClick={() => void discordNav(guild, ch.id)} title={voice ? `Join ${ch.name}` : ch.name}
      >
        <I size={15} strokeWidth={1.6} />
        <span className="dsb-label">{ch.name}</span>
        <Badge n={ch.mentions} unread={false} />
      </button>
      {ch.voice.length > 0 && (
        <div className="dsb-voice">
          {ch.voice.map((u) => <div key={u.name} className="dsb-voice-user"><Avatar src={u.avatar} name={u.name} size={18} round /><span>{u.name}</span></div>)}
        </div>
      )}
    </>
  );
});

function Footer() {
  const me = useDiscord((s) => s.snap?.me ?? null);
  const voice = useDiscord((s) => s.snap?.voice ?? null);
  return (
    <div className="dsb-foot">
      {voice?.connected && (
        <div className="dsb-call">
          <span className="dsb-call-dot" />
          <div className="dsb-call-text"><b>Voice connected</b><span>{voice.label}</span></div>
          {voice.canDisconnect && (
            <button className="dsb-iconbtn danger" onClick={() => void discordControl('disconnect')} title="Disconnect"><PhoneOff size={15} strokeWidth={1.7} /></button>
          )}
        </div>
      )}
      {me && (
        <div className="dsb-me">
          <Avatar src={me.avatar} name={me.name || 'You'} size={26} round />
          <span className="dsb-me-name">{me.name || 'You'}</span>
          <button className={`dsb-iconbtn ${me.muted ? 'off' : ''}`} onClick={() => void discordControl('mute')} title={me.muted ? 'Unmute' : 'Mute'}>
            {me.muted ? <MicOff size={15} strokeWidth={1.7} /> : <Mic size={15} strokeWidth={1.7} />}
          </button>
          <button className={`dsb-iconbtn ${me.deafened ? 'off' : ''}`} onClick={() => void discordControl('deafen')} title={me.deafened ? 'Undeafen' : 'Deafen'}>
            {me.deafened ? <HeadphoneOff size={15} strokeWidth={1.7} /> : <Headphones size={15} strokeWidth={1.7} />}
          </button>
          <button className="dsb-iconbtn" onClick={() => void discordControl('settings')} title="Discord settings"><Settings size={15} strokeWidth={1.7} /></button>
        </div>
      )}
    </div>
  );
}
