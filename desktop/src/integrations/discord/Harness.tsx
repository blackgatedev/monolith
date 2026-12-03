// TEMP dev harness (?discord | &ch=<channelId> | &pane=home|dms | &panel=members|pins|search): the native Discord
// client on fixture data (browser preview, no Discord connection), with the sidebar in Discord mode.
import { createRoot } from 'react-dom/client';
import { useStore } from '@/store';
import { Toaster } from '@/ui/Toast';
import { ConfirmHost } from '@/ui/Modal';
import DiscordView from './DiscordView';
import DiscordSidebar from './DiscordSidebar';
import DiscordHost from './DiscordHost';
import { startDiscord } from './controller';
import { openChannel, openPins, searchMessages, setPanel, useDc } from './client/store';
import '@/app/app.css';

export async function mountDiscordHarness() {
  const q = new URLSearchParams(location.search);
  useStore.setState({ route: { name: 'discord' } });
  await startDiscord();
  const ch = q.get('ch') ?? '300000000000000002';
  const gid = ch.startsWith('4') ? '@me' : '200000000000000001';
  await openChannel(gid, ch);
  const pane = q.get('pane');
  if (pane === 'home' || pane === 'dms') useDc.setState({ pane: { kind: pane } });
  const panel = q.get('panel');
  if (panel === 'members') setPanel('members');
  if (panel === 'pins') void openPins();
  if (panel === 'search') void searchMessages('release');
  const el = document.getElementById('root')!;
  el.style.cssText = 'position:fixed;inset:0;background:var(--bg);display:flex;--titlebar-h:0px';
  createRoot(el).render(
    <>
      <aside style={{ width: 280, flexShrink: 0, background: 'var(--bg-sidebar)', boxShadow: 'inset -1px 0 0 var(--line)', position: 'relative' }}><DiscordSidebar /></aside>
      <main style={{ flex: 1, position: 'relative', minWidth: 0 }}><DiscordView /></main>
      <DiscordHost />
      <Toaster />
      <ConfirmHost />
    </>,
  );
}
