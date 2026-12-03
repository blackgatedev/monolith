// Settings → Integrations → Discord.
import { useEffect, useState } from 'react';
import { LogOut } from 'lucide-react';
import { isTauri } from '@/lib/bridge';
import { setUi } from '@/store';
import { Switch } from '@/ui/Switch';
import { confirm } from '@/ui/Modal';
import { useFeature } from '@/lib/features';
import { DiscordIcon } from './icon';
import { loadDiscordPrefs, openDiscord, setDiscordPref, useDiscord } from './state';
import './discord.css';

export function DiscordPanel() {
  const prefs = useDiscord((s) => s.prefs);
  const loggedIn = useDiscord((s) => !!s.snap?.loggedIn);
  const allowed = useFeature('discord');
  const [busy, setBusy] = useState(false);
  useEffect(() => { void loadDiscordPrefs(); }, []);

  const logout = async () => {
    if (!(await confirm({ title: 'Log out of Discord?', body: 'Clears Discord’s cookies and site data in Monolith. Your notes aren’t affected.', confirm: 'Log out', danger: true }))) return;
    setBusy(true);
    try {
      if (isTauri) {
        const { discordLogout } = await import('./controller');
        await discordLogout();
      }
    } finally { setBusy(false); }
  };

  return (
    <div className="dsp">
      <header className="dsp-head">
        <div className="dsp-logo"><DiscordIcon size={18} /></div>
        <div className="dsp-text">
          <h2>Discord</h2>
          <p>Your own Discord account inside Monolith: the official Discord web app with its own sign-in. Monolith never sees your password or token.</p>
        </div>
        {allowed && prefs.enabled && <button className="dsc-btn sm" onClick={() => { setUi({ settingsOpen: false }); openDiscord(); }}>Open</button>}
      </header>
      {!allowed && <p className="form-note">Turned off for the active workspace by an owner or admin.</p>}
      <Row title="Show Discord in the sidebar" sub="The panel loads the first time you open it, so startup stays fast.">
        <Switch checked={prefs.enabled} onChange={(v) => void setDiscordPref('enabled', v)} label="Show Discord in the sidebar" />
      </Row>
      <Row title="Monolith layout" sub="Servers, DMs and channels move into Monolith’s sidebar and the panel shows just the conversation. Off: classic Discord layout.">
        <Switch checked={prefs.layout === 'monolith'} onChange={(v) => void setDiscordPref('layout', v ? 'monolith' : 'classic')} label="Monolith layout" />
      </Row>
      <Row title="Monolith theme for Discord" sub="Near-black surfaces, hairlines, Geist and quieter chrome. Off: stock Discord. Applies instantly.">
        <Switch checked={prefs.theme} onChange={(v) => void setDiscordPref('theme', v)} label="Monolith theme for Discord" />
      </Row>
      <Row title="Keep Discord running in the background" sub="Calls, voice and notifications continue when you leave the Discord view. Off: Discord unloads when you leave.">
        <Switch checked={prefs.keepAlive} onChange={(v) => void setDiscordPref('keepAlive', v)} label="Keep Discord running in the background" />
      </Row>
      <Row title="Show Discord notifications as Monolith popups" sub="Respects Focus Assist and your notification settings. Off: Windows’ default notifications.">
        <Switch checked={prefs.notify} onChange={(v) => void setDiscordPref('notify', v)} label="Route Discord notifications through Monolith" />
      </Row>
      {isTauri && (
        <div className="dsp-foot">
          <span className="form-note">{loggedIn ? 'Signed in to Discord in this app.' : 'Log out clears Discord’s site data in this app.'}</span>
          <button className="dsc-btn sm ghost danger" disabled={busy} onClick={() => void logout()}><LogOut size={13} />Log out of Discord</button>
        </div>
      )}
    </div>
  );
}

function Row({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
  return (
    <div className="dsp-row">
      <div className="dsp-row-text"><b>{title}</b><span>{sub}</span></div>
      {children}
    </div>
  );
}

