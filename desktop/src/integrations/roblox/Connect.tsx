// Connect a game: make an Open Cloud key, paste it with the Universe ID, see exactly what it unlocks, connect.
// On success the showcase plays while the server imports history in the background.
import { useMemo, useState, type FormEvent } from 'react';
import { motion } from 'motion/react';
import { ArrowUpRight, Check, CircleAlert, Eye, EyeOff, KeyRound, Lock, PlayCircle, ShieldCheck, X } from 'lucide-react';
import type { KeyCheckRes, RbxScope, WorkspaceRecord } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { useSession, useStore } from '@/store';
import { errorText, rbx } from './api';
import { selectGame, upsertGame, useRoblox } from './store';

const EASE = [0.22, 1, 0.36, 1] as const;
const CREDENTIALS_URL = 'https://create.roblox.com/dashboard/credentials';
const SCOPES: { scope: string; label: string; unlocks: string; required?: boolean }[] = [
  { scope: 'universe.analytics:read', label: 'universe-analytics · read', unlocks: 'Revenue, players, retention, acquisition, performance', required: true },
  { scope: 'universe.place:read', label: 'universe-places · read', unlocks: 'Release markers from place versions' },
  { scope: 'game-pass:read', label: 'game-pass · read', unlocks: 'Pass names and prices' },
  { scope: 'developer-product:read', label: 'developer-product · read', unlocks: 'Product names and prices' },
];

/** Accepts a bare id, or a pasted Creator Dashboard / game URL. */
function universeFrom(input: string) {
  const s = input.trim();
  const m = s.match(/experiences\/(\d+)/) ?? s.match(/universes?\/(\d+)/) ?? s.match(/^(\d{5,})$/);
  return m?.[1] ?? '';
}

export function Connect({ offline, error, onDemo, onCancel, onConnected }: { offline?: boolean; error?: string; onDemo?: () => void; onCancel?: () => void; onConnected?: () => void }) {
  const session = useSession();
  const workspaces = useStore((s) => JSON.stringify([...s.records.values()].filter((r) => r.type === 'workspace' && !r.deleted).map((r) => [r.id, (r as WorkspaceRecord).name])));
  const wsList = useMemo(() => JSON.parse(workspaces) as [string, string][], [workspaces]);
  const [universe, setUniverse] = useState('');
  const [key, setKey] = useState('');
  const [show, setShow] = useState(false);
  const [scope, setScope] = useState<RbxScope>(`user:${session?.user.id ?? 'me'}`);
  const [repo, setRepo] = useState('');
  const [check, setCheck] = useState<KeyCheckRes | null>(null);
  const [busy, setBusy] = useState<'check' | 'connect' | null>(null);
  const [err, setErr] = useState(error ?? '');
  const uid = universeFrom(universe);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!uid) { setErr('Paste your Universe ID, or the experience’s Creator Dashboard link.'); return; }
    if (key.trim().length < 20 && !check) { /* real keys are long; still let the server decide */ }
    setErr('');
    if (!check?.ok) {
      setBusy('check');
      try {
        const r = await rbx.keyCheck({ universeId: uid, apiKey: key.trim() });
        setCheck(r);
        if (!r.ok) setErr(r.error === 'invalid_key' ? 'Roblox didn’t accept this key. Check you copied all of it.'
          : r.error === 'wrong_universe' ? 'This key doesn’t have access to that experience. Add it under Access Permissions.'
          : r.error === 'no_analytics_scope' ? 'This key can’t read analytics. Add the universe-analytics read permission.'
          : 'Roblox couldn’t verify the key right now. Try again in a moment.');
      } catch (x) { setErr(errorText(x)); } finally { setBusy(null); }
      return;
    }
    setBusy('connect');
    try {
      const game = await rbx.createGame({ universeId: uid, apiKey: key.trim(), scope, githubRepo: repo.trim() || null });
      setKey('');
      upsertGame(game);
      selectGame(game.id);
      useRoblox.setState({ showcase: game.id });
      onConnected?.();
    } catch (x) { setErr(errorText(x)); } finally { setBusy(null); }
  };

  return <div className="rx rx-connect">
    <header className="rx-connect-hero">
      <span className="rx-kicker"><i className="rx-live-dot" /> Roblox · Open Cloud</span>
      <h1>Know how your game<br />is really doing.</h1>
      <p>Monolith reads your experience’s analytics from Roblox, learns what normal looks like for your game, and tells you what changed, why it matters and what to do about it.</p>
      <ul className="rx-promise">
        <li><b>One glance</b><span>Health score, vital signs and the few things that need you, on one screen.</span></li>
        <li><b>Explains, not just charts</b><span>“Revenue rose because payers spent more, not because more people bought.”</span></li>
        <li><b>Wired into your work</b><span>Releases on the timeline, insights become tasks, a daily digest in your notifications.</span></li>
      </ul>
    </header>

    {offline ? <div className="rx-connect-card rx-offline">
      <Lock size={20} strokeWidth={1.5} />
      <b>Roblox analytics runs on your Monolith server</b>
      <p>Your API key is stored encrypted on the server, which syncs in the background and sends you alerts even when this app is closed. Sign in to a Monolith cloud account to connect a game.</p>
      {onDemo && <button type="button" className="rx-btn" onClick={onDemo}><PlayCircle size={15} /> Preview with sample data</button>}
    </div> : <div className="rx-connect-grid">
      <ol className="rx-steps">
        <li><span>1</span><div><b>Create an Open Cloud API key</b><p>Creator Dashboard → Open Cloud → API Keys → Create API Key.</p>
          <button type="button" className="rx-link" onClick={() => void bridge.win.openExternal(CREDENTIALS_URL)}>Open Creator Dashboard <ArrowUpRight size={13} /></button></div></li>
        <li><span>2</span><div><b>Give it read access to your experience</b><p>Under Access Permissions, add your experience and these read-only permissions:</p>
          <ul className="rx-scopes">{SCOPES.map((s) => {
            const has = check?.scopes.includes(s.scope);
            const missing = check && !has;
            return <li key={s.scope} data-state={has ? 'ok' : missing ? (s.required ? 'bad' : 'warn') : undefined}>
              <i>{has ? <Check size={11} /> : missing ? (s.required ? <X size={11} /> : <CircleAlert size={11} />) : null}</i>
              <code>{s.label}</code>{s.required && <em>required</em>}<small>{s.unlocks}</small>
            </li>;
          })}</ul>
          <p className="rx-hint"><ShieldCheck size={12} /> Read-only: Monolith never changes anything in your game.</p></div></li>
        <li><span>3</span><div><b>Paste it here</b><p>The key is encrypted on your Monolith server and never shown again, not even to you.</p></div></li>
      </ol>

      <form className="rx-connect-card" onSubmit={submit} data-tour="rx-connect-form">
        <label className="rx-field"><span>Universe ID</span>
          <input value={universe} onChange={(e) => { setUniverse(e.target.value); setCheck(null); }} placeholder="3120884471 or a Creator Dashboard link" inputMode="numeric" autoComplete="off" spellCheck={false} />
          {universe && !uid && <small className="rx-field-err">That doesn’t look like a Universe ID.</small>}
          {!universe && <small>Creator Dashboard → your experience → ⋯ → Copy Universe ID</small>}
        </label>
        <label className="rx-field"><span>API key</span>
          <span className="rx-key"><KeyRound size={14} /><input type={show ? 'text' : 'password'} value={key} onChange={(e) => { setKey(e.target.value); setCheck(null); }} placeholder="Paste your key" autoComplete="off" spellCheck={false} />
            <button type="button" aria-label={show ? 'Hide key' : 'Show key'} onClick={() => setShow(!show)}>{show ? <EyeOff size={14} /> : <Eye size={14} />}</button></span>
        </label>
        <label className="rx-field"><span>Who can see it</span>
          <select value={scope} onChange={(e) => setScope(e.target.value as RbxScope)}>
            <option value={`user:${session?.user.id ?? 'me'}`}>Only me</option>
            {wsList.map(([id, name]) => <option key={id} value={`ws:${id}`}>Everyone in {name}</option>)}
          </select>
        </label>
        <label className="rx-field"><span>GitHub repo <em>optional</em></span>
          <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/repo · shows your releases on the timeline" spellCheck={false} />
        </label>
        {check?.ok && <motion.div className="rx-verified" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE }}>
          <Check size={15} /><div><b>{check.name ?? 'Experience found'}</b><span>{check.scopes.length} of {SCOPES.length} permissions{check.missing.length ? ` · without ${check.missing.map((m) => m.unlocks.toLowerCase()).join(', ')}` : ''}</span></div>
        </motion.div>}
        {err && <p className="rx-error" role="alert">{err}</p>}
        <div className="rx-connect-foot">
          <button type="submit" className="rx-go" disabled={busy !== null || !uid || !key.trim()}>
            {busy === 'check' ? 'Checking with Roblox…' : busy === 'connect' ? 'Connecting…' : check?.ok ? 'Connect game' : 'Check key'}
          </button>
          {onCancel && <button type="button" className="rx-ghost" onClick={onCancel}>Cancel</button>}
          {onDemo && <button type="button" className="rx-ghost" onClick={onDemo}><PlayCircle size={14} /> Try with sample data</button>}
        </div>
      </form>
    </div>}
  </div>;
}
