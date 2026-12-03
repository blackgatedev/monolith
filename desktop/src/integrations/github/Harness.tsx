// TEMP dev harness (?github | &path=owner/repo/pull/42/files): the GitHub view on fixture data, no sign-in.
import { createRoot } from 'react-dom/client';
import { useStore } from '@/store';
import { setTransportMode } from './transport';
import { useGhAuth } from './auth';
import { GitHubView } from './GitHubView';
import { Toaster } from '@/ui/Toast';
import { ConfirmHost } from '@/ui/Modal';
import '@/app/app.css';

export function mountGitHubHarness() {
  const q = new URLSearchParams(location.search);
  setTransportMode('fixtures');
  useGhAuth.setState({ status: 'signedIn', demo: true, viewer: { login: 'john', name: 'John', avatarUrl: '' }, scopes: ['repo', 'read:org', 'notifications', 'workflow'] });
  useStore.setState({ route: { name: 'github', path: q.get('path') ?? '' } });
  const el = document.getElementById('root')!;
  el.style.cssText = 'position:fixed;inset:0;background:var(--bg)';
  createRoot(el).render(<><div style={{ position: 'absolute', inset: 0 }}><GitHubView /></div><Toaster /><ConfirmHost /></>);
}
