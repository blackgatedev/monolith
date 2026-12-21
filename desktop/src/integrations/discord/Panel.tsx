// Settings → Integrations → Discord.
import { useEffect, useState } from 'react';
import { LogOut } from 'lucide-react';
import { isTauri } from '@/lib/bridge';
import { setUi, useActiveWorkspace } from '@/store';
import { Switch } from '@/ui/Switch';
import { confirm } from '@/ui/Modal';
import { useFeature } from '@/lib/features';
import { DiscordIcon } from './icon';
import { loadDiscordPrefs, openDiscord, setDiscordPref, useDiscord } from './state';
import './discord.css';

export function DiscordPanel() {
  const workspace = useActiveWorkspace();
  const prefs = useDiscord((s) => s.prefs);
  const signedIn = useDiscord((s) => s.signedIn);
  const allowed = useFeature('discord');
  const [busy, setBusy] = useState(false);
  const [me, setMe] = useState<string | null>(null);
  useEffect(() => { void loadDiscordPrefs(); }, []);
  useEffect(() => {
    if (!useDiscord.getState().clientLoaded) return;
    void import('./client/store').then((m) => { const u = m.useDc.getState().me; setMe(u ? (u.global_name || u.username) : null); });
  }, [signedIn]);

  const logout = async () => {
    if (!(await confirm({ title: 'Log out of Discord?', body: 'Signs out of Discord in Monolith and clears its cookies and site data. Your notes aren’t affected.', confirm: 'Log out', danger: true }))) return;
    setBusy(true);
    try {
      const { discordLogout } = await import('./controller');
      await discordLogout();
      setMe(null);
    } finally { setBusy(false); }
  };

  return (
    <div className="dsp">
      <header className="dsp-head">
        <div className="dsp-logo"><DiscordIcon size={18} /></div>
        <div className="dsp-text">
          <h2>Discord</h2>
          <p>Monolith shows your Discord in its own interface by reading what the official Discord app loads. You sign in to Discord itself; Monolith never sees your password. Each workspace has its own Discord sign-in; this is <b>{workspace?.name ?? 'Personal'}</b>’s.</p>
        </div>
        {allowed && prefs.enabled && <button className="dsc-btn sm" onClick={() => { setUi({ settingsOpen: false }); openDiscord(); }}>Open</button>}
      </header>
      {!allowed && <p className="form-note">Turned off for the active workspace by an owner or admin.</p>}
      <Row title="Show Discord in the sidebar" sub="Nothing loads until you open it (or at startup if background notifications are on and you’re signed in).">
        <Switch checked={prefs.enabled} onChange={(v) => void setDiscordPref('enabled', v)} label="Show Discord in the sidebar" />
      </Row>
      <Row title="Stay connected in the background" sub="Keeps Discord running after you leave the Discord view and after restarts, so mentions, DMs and calls keep working.">
        <Switch checked={prefs.background} onChange={(v) => void setDiscordPref('background', v)} label="Stay connected in the background" />
      </Row>
      <Row title="Show Discord notifications as Monolith popups" sub="Discord decides what notifies you (your Discord notification settings); Monolith shows it and respects Focus Assist.">
        <Switch checked={prefs.notify} onChange={(v) => void setDiscordPref('notify', v)} label="Route Discord notifications through Monolith" />
      </Row>
      {isTauri && (
        <div className="dsp-foot">
          <span className="form-note">{signedIn ? (me ? `Signed in as ${me}.` : 'Signed in to Discord in this app.') : 'Not signed in.'}</span>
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
