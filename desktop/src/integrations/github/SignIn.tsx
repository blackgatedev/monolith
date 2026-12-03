// Sign-in: OAuth device flow (when a client ID is configured), import from the GitHub CLI, or paste a token.
import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { Terminal, KeyRound, Copy, ArrowUpRight, Sparkles, ShieldCheck } from 'lucide-react';
import { bridge, isTauri } from '@/lib/bridge';
import { toast } from '@/ui/Toast';
import { GITHUB_CLIENT_ID, GITHUB_SCOPES, cancelDevice, signInWithCli, signInWithDevice, signInWithToken, startDemo, useGhAuth } from './auth';
import { cliAvailable } from './transport';
import { errorText } from './client';
import { EASE, GitHubMark, Spinner } from './ui';

export function SignIn({ compact }: { compact?: boolean }) {
  const device = useGhAuth((s) => s.device);
  const authErr = useGhAuth((s) => s.error);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(authErr);
  const [token, setTokenText] = useState('');
  const [showPat, setShowPat] = useState(!GITHUB_CLIENT_ID && !isTauri);
  const [gh, setGh] = useState<boolean | null>(null);
  useEffect(() => { void cliAvailable().then(setGh); }, []);

  const run = async (k: string, fn: () => Promise<void>) => {
    setBusy(k); setErr(null);
    try { await fn(); toast.success('Signed in to GitHub'); }
    catch (e) { setErr(errorText(e)); }
    finally { setBusy(null); }
  };

  const patUrl = `https://github.com/settings/tokens/new?description=Monolith&scopes=${encodeURIComponent(GITHUB_SCOPES.replace(/ /g, ','))}`;

  return (
    <motion.div className={`ghs ${compact ? 'compact' : ''}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE }}>
      {!compact && (
        <div className="ghs-hero">
          <div className="ghs-mark"><GitHubMark size={26} /></div>
          <h1>GitHub, inside Monolith</h1>
          <p>Review pull requests, triage issues, browse code and watch your Actions runs without leaving your notes.</p>
        </div>
      )}

      {device ? (
        <div className="ghs-card ghs-device">
          <div className="ghs-label">Enter this code on GitHub</div>
          <button className="ghs-code" onClick={() => void navigator.clipboard.writeText(device.userCode).then(() => toast.success('Code copied'))} title="Copy code">
            {device.userCode}<Copy size={14} strokeWidth={1.7} />
          </button>
          <p className="ghs-sub">We opened <b>{device.verificationUri.replace('https://', '')}</b> in your browser and copied the code. This window updates as soon as you approve.</p>
          <div className="ghs-row">
            <button className="ghx-btn" onClick={() => void bridge.win.openExternal(device.verificationUri)}>Open GitHub <ArrowUpRight size={13} /></button>
            <button className="ghx-btn ghost" onClick={() => { cancelDevice(); setBusy(null); }}>Cancel</button>
            <span className="ghs-wait"><Spinner /> Waiting for approval</span>
          </div>
        </div>
      ) : (
        <div className="ghs-options">
          {GITHUB_CLIENT_ID && isTauri && (
            <button className="ghs-card ghs-opt primary" disabled={!!busy} onClick={() => void run('device', signInWithDevice)}>
              <span className="ghs-opt-ic"><GitHubMark size={18} /></span>
              <span className="ghs-opt-text"><b>Sign in with GitHub</b><span>Approve Monolith in your browser. No password here.</span></span>
              {busy === 'device' && <Spinner />}
            </button>
          )}
          {isTauri && (
            <button className="ghs-card ghs-opt" disabled={!!busy || gh === false} onClick={() => void run('cli', signInWithCli)}>
              <span className="ghs-opt-ic"><Terminal size={17} strokeWidth={1.7} /></span>
              <span className="ghs-opt-text"><b>Use the GitHub CLI sign-in</b><span>{gh === false ? 'Install gh and run “gh auth login” to use this.' : 'Copies the token from “gh auth token” straight into your OS keychain.'}</span></span>
              {busy === 'cli' ? <Spinner /> : gh === null ? <span className="ghs-dim">Checking…</span> : null}
            </button>
          )}
          <div className={`ghs-card ghs-opt col ${showPat ? 'open' : ''}`}>
            <button className="ghs-opt-headbtn" onClick={() => setShowPat((v) => !v)}>
              <span className="ghs-opt-ic"><KeyRound size={17} strokeWidth={1.7} /></span>
              <span className="ghs-opt-text"><b>Paste a personal access token</b><span>Classic tokens need <code>repo</code>, <code>read:org</code>, <code>notifications</code> and <code>workflow</code>.</span></span>
            </button>
            {showPat && (
              <form className="ghs-pat" onSubmit={(e) => { e.preventDefault(); if (token.trim()) void run('pat', () => signInWithToken(token)).then(() => setTokenText('')); }}>
                <input type="password" autoComplete="off" spellCheck={false} placeholder="ghp_… or github_pat_…" value={token} onChange={(e) => setTokenText(e.target.value)} autoFocus />
                <button className="ghx-btn primary" disabled={!token.trim() || !!busy}>{busy === 'pat' ? <Spinner /> : 'Connect'}</button>
                <button type="button" className="ghx-btn ghost" onClick={() => void bridge.win.openExternal(patUrl)}>Create a token <ArrowUpRight size={13} /></button>
              </form>
            )}
          </div>
          {!isTauri && (
            <button className="ghs-card ghs-opt" disabled={!!busy} onClick={() => void run('demo', startDemo)}>
              <span className="ghs-opt-ic"><Sparkles size={17} strokeWidth={1.7} /></span>
              <span className="ghs-opt-text"><b>Explore with sample data</b><span>Browser preview: a fixture repository, no network.</span></span>
            </button>
          )}
        </div>
      )}
      {err && <div className="ghs-err">{err}</div>}
      <p className="ghs-foot"><ShieldCheck size={13} strokeWidth={1.7} /> Your token is stored in the {isTauri ? 'OS keychain' : 'local secret store'} and only used to talk to api.github.com.</p>
    </motion.div>
  );
}
