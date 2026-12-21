// Settings → Integrations → GitHub: account, scopes, sign out (or the sign-in options).
import { useEffect } from 'react';
import { ArrowUpRight, LogOut } from 'lucide-react';
import { setUi, useActiveWorkspace } from '@/store';
import { bridge } from '@/lib/bridge';
import { confirm } from '@/ui/Modal';
import { initGitHubAuth, signOutGitHub, useGhAuth } from './auth';
import { goGh } from './nav';
import { SignIn } from './SignIn';
import { GhAvatar, GitHubMark } from './ui';
import './github.css';

export function GitHubPanel() {
  const workspace = useActiveWorkspace();
  const { status, viewer, scopes, demo } = useGhAuth();
  useEffect(() => { void initGitHubAuth(); }, []);
  const out = async () => {
    if (await confirm({ title: 'Sign out of GitHub?', body: 'The token is removed from this device’s keychain. Your notes aren’t affected.', confirm: 'Sign out' })) await signOutGitHub();
  };
  return (
    <div className="ghx-panel ghp">
      <header className="ghp-head">
        <div className="ghp-logo"><GitHubMark size={18} /></div>
        <div className="ghp-text">
          <h2>GitHub</h2>
          <p>Review pull requests, triage issues, browse code and follow Actions runs inside Monolith. Each workspace signs in separately; this is <b>{workspace?.name ?? 'Personal'}</b>’s account.</p>
        </div>
      </header>
      {status === 'signedIn' ? (
        <div className="ghp-acct">
          <GhAvatar src={viewer?.avatarUrl} login={viewer?.login} size={40} />
          <div className="ghp-acct-text">
            <b>{viewer?.name || viewer?.login || 'Signed in'}{demo ? ' (sample data)' : ''}</b>
            <span className="ghx-dim sm">{viewer ? `@${viewer.login}` : ''}</span>
            <div className="ghp-scopes">
              {scopes === null ? <span className="ghx-dim sm">Fine-grained token (permissions set on github.com)</span>
                : scopes.length ? scopes.map((s) => <code key={s}>{s}</code>) : <span className="ghx-dim sm">No scopes</span>}
            </div>
          </div>
          <button className="ghx-btn sm" onClick={() => { setUi({ settingsOpen: false }); goGh(''); }}>Open GitHub</button>
          <button className="ghx-btn sm ghost" onClick={() => void bridge.win.openExternal('https://github.com/settings/applications')} title="Manage authorized apps on github.com"><ArrowUpRight size={13} /></button>
          <button className="ghx-btn sm ghost danger" onClick={() => void out()}><LogOut size={13} />Sign out</button>
        </div>
      ) : status === 'signedOut' ? <SignIn compact /> : null}
    </div>
  );
}
