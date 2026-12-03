// The Discord route: a Monolith header (channel, topic, Discord's own header controls) above a stage
// the native Discord webview is laid over. Desktop only; the browser preview shows an explainer card.
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft, ArrowRight, ArrowUpRight, Bell, Hash, HelpCircle, Inbox, LayoutPanelLeft, Loader2, Megaphone, MessagesSquare, MoreHorizontal,
  PanelsTopLeft, Phone, Pin, RotateCw, Search, Settings, SquareArrowOutUpRight, User, UserPlus, Users, Video, Volume2, X, Circle, AtSign,
} from 'lucide-react';
import { isTauri } from '@/lib/bridge';
import { openSettings } from '@/store';
import { Popover, Menu, type MenuItem } from '@/ui/Popover';
import { FeatureGate } from '@/app/FeatureGate';
import { DiscordIcon } from './icon';
import { setDiscordPref, useDiscord, type DHeaderButton } from './state';
import { attachStage, discordAction, discordControl, discordPopin, discordPopout, initDiscord } from './controller';
import './discord.css';

const EASE = [0.22, 1, 0.36, 1] as const;

export default function DiscordView() {
  return (
    <FeatureGate feature="discord" title="Discord">
      {isTauri ? <DesktopView /> : <BrowserCard />}
    </FeatureGate>
  );
}

function DesktopView() {
  useEffect(() => { initDiscord(); }, []);
  const status = useDiscord((s) => s.status);
  const snap = useDiscord((s) => s.snap);
  const covered = useDiscord((s) => s.covered);
  const enabled = useDiscord((s) => s.prefs.enabled);
  const layout = useDiscord((s) => s.prefs.layout);
  const hintDismissed = useDiscord((s) => s.hintDismissed);
  const stageRef = useRef<HTMLDivElement>(null);
  useEffect(() => { attachStage(stageRef.current); return () => attachStage(null); }, [enabled]);

  const loggedIn = !!snap?.loggedIn;
  const fallback = loggedIn && layout === 'monolith' && snap && !snap.hooks;
  const loading = !status.created || status.loading;

  if (!enabled) {
    return (
      <div className="dsc"><div className="dsc-empty">
        <span className="dsc-mark"><DiscordIcon size={22} /></span>
        <h2>Discord is turned off</h2>
        <p>Turn it back on in Settings → Integrations.</p>
        <button className="dsc-btn" onClick={() => openSettings('integrations')}>Open settings</button>
      </div></div>
    );
  }

  return (
    <div className="dsc">
      <Header />
      <AnimatePresence initial={false}>
        {fallback && !hintDismissed && (
          <motion.div className="dsc-hint" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.2, ease: EASE }}>
            <PanelsTopLeft size={13} strokeWidth={1.7} />
            <span>Compact layout unavailable after a Discord update. Showing Discord’s own navigation.</span>
            <button className="dsc-iconbtn sm" onClick={() => useDiscord.setState({ hintDismissed: true })} aria-label="Dismiss"><X size={12} /></button>
          </motion.div>
        )}
      </AnimatePresence>
      <div className="dsc-stage" ref={stageRef}>
        {status.popped ? (
          <div className="dsc-empty">
            <span className="dsc-mark"><SquareArrowOutUpRight size={20} strokeWidth={1.6} /></span>
            <h2>Discord is in its own window</h2>
            <p>Calls and notifications keep running there.</p>
            <button className="dsc-btn" onClick={() => void discordPopin()}>Bring it back</button>
          </div>
        ) : covered ? (
          <div className="dsc-covered"><DiscordIcon size={28} /></div>
        ) : loading ? (
          <div className="dsc-loading">
            <motion.span className="dsc-mark big" initial={{ scale: 0.92, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 0.56, ease: EASE }}>
              <DiscordIcon size={30} />
              <span className="dsc-ring" />
            </motion.span>
            <div className="dsc-loading-text">Opening Discord…</div>
            <div className="dsc-loading-sub">Sign in with the QR code or your email. Monolith never sees your credentials.</div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

const ICONS: [RegExp, React.ComponentType<{ size?: number; strokeWidth?: number }>][] = [
  [/thread/i, MessagesSquare], [/notif/i, Bell], [/pin/i, Pin], [/member|user list/i, Users], [/inbox/i, Inbox], [/help/i, HelpCircle],
  [/video/i, Video], [/voice|call/i, Phone], [/add (friend|member)|invite/i, UserPlus], [/profile/i, User], [/mention/i, AtSign],
];
const iconFor = (label: string) => ICONS.find(([re]) => re.test(label))?.[1] ?? Circle;

function Header() {
  const snap = useDiscord((s) => s.snap);
  const status = useDiscord((s) => s.status);
  const layout = useDiscord((s) => s.prefs.layout);
  const [menuAt, setMenuAt] = useState<DOMRect | null>(null);
  const loggedIn = !!snap?.loggedIn;
  const compact = !!snap?.compact;
  const channel = snap?.guildId && snap.channelId ? findChannel(snap.channelId) : null;
  const dm = snap?.guildId === '@me' && snap.channelId ? useDiscord.getState().dms.find((d) => d.id === snap.channelId) : null;
  const name = channel?.name ?? dm?.name ?? (snap?.header.name.replace(/^#/, '') || (snap?.guildId === '@me' ? 'Friends' : snap?.guild?.name ?? 'Discord'));
  const KindIcon = channel ? (channel.kind === 'voice' || channel.kind === 'stage' ? Volume2 : channel.kind === 'announce' ? Megaphone : channel.kind === 'forum' ? MessagesSquare : Hash) : dm ? AtSign : null;
  const items: MenuItem[] = [
    { id: 'back', label: 'Back', icon: ArrowLeft, onSelect: () => void discordAction('back') },
    { id: 'fwd', label: 'Forward', icon: ArrowRight, onSelect: () => void discordAction('forward') },
    { id: 'reload', label: 'Reload', icon: RotateCw, onSelect: () => void discordAction('reload') },
    { id: 'ext', label: 'Open in browser', icon: ArrowUpRight, onSelect: () => void discordAction('external'), separatorBefore: true },
    status.popped ? { id: 'popin', label: 'Bring back into Monolith', icon: LayoutPanelLeft, onSelect: () => void discordPopin() } : { id: 'popout', label: 'Pop out window', icon: SquareArrowOutUpRight, onSelect: () => void discordPopout() },
    { id: 'layout', label: layout === 'monolith' ? 'Use classic Discord layout' : 'Use Monolith layout', icon: PanelsTopLeft, onSelect: () => void setDiscordPref('layout', layout === 'monolith' ? 'classic' : 'monolith'), separatorBefore: true },
    { id: 'settings', label: 'Discord settings in Monolith', icon: Settings, onSelect: () => openSettings('integrations') },
  ];
  return (
    <header className="dsc-head">
      <div className="dsc-title">
        {loggedIn ? (
          <>
            {KindIcon ? <KindIcon size={16} strokeWidth={1.7} /> : <DiscordIcon size={16} />}
            <h1>{name}</h1>
            {snap?.header.topic && <span className="dsc-topic" title={snap.header.topic}>{snap.header.topic}</span>}
          </>
        ) : (
          <>
            <DiscordIcon size={16} />
            <h1>Discord</h1>
            <span className="dsc-topic">{status.created && !status.loading ? 'Sign in to continue' : ''}</span>
          </>
        )}
      </div>
      <div className="dsc-tools">
        {loggedIn && compact && snap?.header.buttons.map((b) => <HeaderButton key={`${b.index}:${b.label}`} b={b} />)}
        {loggedIn && compact && snap?.header.search && (
          <button className="dsc-iconbtn" onClick={() => void discordControl('search')} title="Search messages"><Search size={16} strokeWidth={1.6} /></button>
        )}
        <span className="dsc-sep" />
        <button className="dsc-iconbtn" onClick={() => void discordAction('reload')} title="Reload" disabled={!status.created}>
          {status.loading ? <Loader2 size={15} className="dsc-spin" /> : <RotateCw size={15} strokeWidth={1.6} />}
        </button>
        <button className="dsc-iconbtn" onClick={(e) => setMenuAt(e.currentTarget.getBoundingClientRect())} title="More" aria-haspopup="menu" disabled={!status.created}>
          <MoreHorizontal size={16} strokeWidth={1.6} />
        </button>
        <Popover open={!!menuAt} anchor={menuAt} onClose={() => setMenuAt(null)} offset={6} placement="bottom-end">
          <Menu items={items} onClose={() => setMenuAt(null)} />
        </Popover>
      </div>
    </header>
  );
}

function HeaderButton({ b }: { b: DHeaderButton }) {
  const I = iconFor(b.label);
  return (
    <button className={`dsc-iconbtn ${b.pressed ? 'on' : ''}`} title={b.label} aria-label={b.label} aria-pressed={b.pressed}
      onClick={() => void discordControl('header', { index: b.index, label: b.label })}>
      <I size={16} strokeWidth={1.6} />
    </button>
  );
}

function findChannel(id: string) {
  const s = useDiscord.getState();
  const cats = s.snap?.categories.length ? s.snap.categories : (s.snap?.guildId ? s.channels[s.snap.guildId] ?? [] : []);
  for (const c of cats) for (const ch of c.channels) if (ch.id === id) return ch;
  return null;
}

function BrowserCard() {
  return (
    <div className="dsc"><div className="dsc-empty">
      <span className="dsc-mark big"><DiscordIcon size={28} /></span>
      <h2>Discord runs in the desktop app</h2>
      <p>Monolith hosts the official Discord web app in a native panel, with your own login. It isn’t available in the browser preview.</p>
    </div></div>
  );
}
