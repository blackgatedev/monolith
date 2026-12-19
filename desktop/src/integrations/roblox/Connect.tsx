// Connect games: paste one read-only Open Cloud key, see every game it can read (with icons), tick the ones you want,
// optionally share them with a workspace. On success the showcase plays while history imports.
import { useMemo, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUpRight, Check, Eye, EyeOff, Gamepad2, KeyRound, Lock, PlayCircle, ShieldCheck, Users } from 'lucide-react';
import type { KeyCheckRes, KeyGame, RbxScope, WorkspaceRecord } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { selectActiveWorkspaceId, useSession, useStore } from '@/store';
import { fmt } from './format';
import { errorText, rbx } from './api';
import { selectGame, upsertGame, useRoblox } from './store';

const EASE = [0.22, 1, 0.36, 1] as const;
const CREDENTIALS_URL = 'https://create.roblox.com/dashboard/credentials';
/** Exactly what the Creator Dashboard shows (API system → operation). */
const SCOPES: { scope: string; system: string; op: string; unlocks: string; required?: boolean }[] = [
  { scope: 'universe.analytics:read', system: 'universe-analytics', op: 'read', unlocks: 'All the stats', required: true },
  { scope: 'universe.place:read', system: 'universe', op: 'universe.place → read', unlocks: 'Release markers from version history' },
  { scope: 'game-pass:read', system: 'game-passes', op: 'read', unlocks: 'Pass names and prices' },
  { scope: 'developer-product:read', system: 'developer-products', op: 'read', unlocks: 'Product names and prices' },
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
  const activeWs = useStore(selectActiveWorkspaceId);
  const wsList = useMemo(() => JSON.parse(workspaces) as [string, string][], [workspaces]);
  const connectedGames = useRoblox((s) => s.games);
  const connected = useMemo(() => new Set(connectedGames.map((g) => g.universeId)), [connectedGames]);
  const [key, setKey] = useState('');
  const [show, setShow] = useState(false);
  const [check, setCheck] = useState<KeyCheckRes | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [share, setShare] = useState<boolean>(!!activeWs);
  const [shareWs, setShareWs] = useState<string>(activeWs ?? wsList[0]?.[0] ?? '');
  const [manual, setManual] = useState(false);
  const [universe, setUniverse] = useState('');
  const [busy, setBusy] = useState<'check' | 'connect' | null>(null);
  const [progress, setProgress] = useState<string>('');
  const [err, setErr] = useState(error ?? '');

  const games = check?.games ?? [];
  const runCheck = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!key.trim()) return;
    setErr(''); setBusy('check'); setCheck(null);
    try {
      const uid = manual ? universeFrom(universe) : '';
      const r = await rbx.keyCheck(uid ? { universeId: uid, apiKey: key.trim() } : { apiKey: key.trim() });
      // Single-universe answers (manual id, or the demo) become a one-game list.
      const list: KeyGame[] = r.games ?? (r.ok && uid ? [{ universeId: uid, name: r.name ?? 'Experience ' + uid, iconUrl: r.iconUrl ?? null, rootPlaceId: r.rootPlaceId ?? null, owner: 'user', ownerName: '', visits: null, playing: null }] : []);
      setCheck({ ...r, games: list });
      const fresh = list.filter((g) => !connected.has(g.universeId));
      setPicked(new Set(fresh.slice(0, 1).map((g) => g.universeId)));
      if (!r.ok) setErr(r.error === 'invalid_key' ? 'Roblox didn’t accept this key. Check you copied all of it, and that it isn’t disabled or expired.'
        : r.error === 'no_analytics_scope' ? 'This key can’t read analytics. Add universe-analytics → read to it.'
        : r.error === 'no_games' ? 'The key works, but it can’t read analytics for any of your games. Check it covers your games (or turn off Restrict by Experience), and that your group role can see analytics.'
        : r.error === 'wrong_universe' ? 'This key doesn’t cover that experience.'
        : 'Roblox couldn’t verify the key right now. Try again in a moment.');
    } catch (x) { setErr(errorText(x)); } finally { setBusy(null); }
  };

  const connect = async () => {
    const chosen = games.filter((g) => picked.has(g.universeId));
    if (!chosen.length) return;
    const scope: RbxScope = share && shareWs ? `ws:${shareWs}` : `user:${session?.user.id ?? 'me'}`;
    setBusy('connect'); setErr('');
    let first: string | null = null, failed = 0;
    for (const [n, g] of chosen.entries()) {
      setProgress(`Connecting ${g.name} (${n + 1} of ${chosen.length})`);
      try {
        const game = await rbx.createGame({ universeId: g.universeId, apiKey: key.trim(), scope });
        upsertGame(game);
        first ??= game.id;
      } catch { failed++; }
    }
    setBusy(null); setProgress('');
    if (!first) { setErr('None of the games could be connected. Try again in a moment.'); return; }
    setKey('');
    selectGame(first);
    useRoblox.setState({ showcase: first });
    if (failed) setErr(`${failed} game${failed === 1 ? '' : 's'} couldn’t be connected. You can add ${failed === 1 ? 'it' : 'them'} later from the game menu.`);
    onConnected?.();
  };

  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const wsName = wsList.find(([id]) => id === shareWs)?.[1];

  return <div className="rx rx-connect">
    <header className="rx-connect-hero">
      <span className="rx-kicker"><i className="rx-live-dot" /> Roblox · Open Cloud</span>
      <h1>Know how your game<br />is really doing.</h1>
      <p>Monolith reads your games’ analytics from Roblox, learns what normal looks like for each one, and tells you what changed, why it matters and what to do about it.</p>
      <ul className="rx-promise">
        <li><b>One glance</b><span>Health score, vital signs and the one thing that needs you, on one screen.</span></li>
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
        <li><span>1</span><div><b>Create a User API Key</b><p>Creator Dashboard → Open Cloud → API Keys → <em>Create User API Key</em>. Group keys can’t read analytics, but a user key covers your groups’ games too.</p>
          <button type="button" className="rx-link" onClick={() => void bridge.win.openExternal(CREDENTIALS_URL)}>Open Creator Dashboard <ArrowUpRight size={13} /></button></div></li>
        <li><span>2</span><div><b>Add these read-only permissions</b><p>Under Access Permissions, pick each API system and its operation. Turn off <em>Restrict by Experience</em> to cover all your games with one key.</p>
          <ul className="rx-scopes">{SCOPES.map((s) => {
            const has = check?.scopes.includes(s.scope);
            const missing = check?.ok && !has;
            return <li key={s.scope} data-state={has ? 'ok' : missing ? (s.required ? 'bad' : 'warn') : undefined}>
              <i>{has ? <Check size={11} /> : null}</i>
              <code>{s.system}</code><span className="rx-scope-op">{s.op}</span>{s.required && <em>required</em>}<small>{s.unlocks}</small>
            </li>;
          })}</ul>
          <p className="rx-hint"><ShieldCheck size={12} /> Read-only: never add anything with <code>write</code> or <code>publish</code>. Locking the key to your server’s IP makes a leaked key useless.</p></div></li>
        <li><span>3</span><div><b>Paste it and pick your games</b><p>Monolith finds every game the key can read. The key is encrypted on your Monolith server and never shown again.</p></div></li>
      </ol>

      <div className="rx-connect-card" data-tour="rx-connect-form">
        <form onSubmit={runCheck} className="rx-connect-form">
          <label className="rx-field"><span>API key</span>
            <span className="rx-key"><KeyRound size={14} /><input type={show ? 'text' : 'password'} value={key} onChange={(e) => { setKey(e.target.value); setCheck(null); }} placeholder="Paste your key" autoComplete="off" spellCheck={false} autoFocus />
              <button type="button" aria-label={show ? 'Hide key' : 'Show key'} onClick={() => setShow(!show)}>{show ? <EyeOff size={14} /> : <Eye size={14} />}</button></span>
          </label>
          {manual && <label className="rx-field"><span>Universe ID</span>
            <input value={universe} onChange={(e) => { setUniverse(e.target.value); setCheck(null); }} placeholder="3120884471 or a Creator Dashboard link" inputMode="numeric" spellCheck={false} />
          </label>}
          {!check?.ok && <div className="rx-connect-foot">
            <button type="submit" className="rx-go" disabled={busy !== null || !key.trim() || (manual && !universeFrom(universe))}>{busy === 'check' ? 'Finding your games…' : 'Find my games'}</button>
            {onCancel && <button type="button" className="rx-ghost" onClick={onCancel}>Cancel</button>}
            {onDemo && <button type="button" className="rx-ghost" onClick={onDemo}><PlayCircle size={14} /> Try with sample data</button>}
          </div>}
          {!check?.ok && <button type="button" className="rx-textbtn" onClick={() => setManual(!manual)}>{manual ? 'Find my games automatically' : 'Enter a Universe ID instead'}</button>}
        </form>

        <AnimatePresence>{check?.ok && games.length > 0 && <motion.div className="rx-picker" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: EASE }}>
          <div className="rx-picker-h"><b>{games.length === 1 ? '1 game' : `${games.length} games`} this key can read</b>
            {games.length > 1 && <button type="button" className="rx-textbtn" onClick={() => setPicked(picked.size === games.length ? new Set() : new Set(games.filter((g) => !connected.has(g.universeId)).map((g) => g.universeId)))}>{picked.size === games.length ? 'Select none' : 'Select all'}</button>}
          </div>
          <ul className="rx-games" role="listbox" aria-multiselectable="true">{games.map((g, n) => {
            const already = connected.has(g.universeId), on = picked.has(g.universeId);
            return <li key={g.universeId} style={{ ['--i' as string]: n }}>
              <button type="button" role="option" aria-selected={on} disabled={already} className="rx-gamecard" data-on={on || undefined} onClick={() => toggle(g.universeId)}>
                <span className="rx-gamecard-icon">{g.iconUrl ? <img src={g.iconUrl} alt="" loading="lazy" /> : <Gamepad2 size={20} />}</span>
                <span className="rx-gamecard-main"><b>{g.name}</b>
                  <small>{g.owner === 'group' ? <><Users size={11} /> {g.ownerName}</> : 'Your game'}{g.visits != null ? ` · ${fmt(g.visits, 'count')} visits` : ''}{g.playing ? ` · ${fmt(g.playing, 'users')} playing` : ''}</small></span>
                <span className="rx-gamecard-tick">{already ? <em>Connected</em> : on ? <Check size={14} /> : null}</span>
              </button>
            </li>;
          })}</ul>
          {wsList.length > 0 && <label className="rx-share">
            <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />
            <span className="rx-share-box"><Check size={12} /></span>
            <span className="rx-share-text"><b>Share with {wsList.length > 1 ? 'a workspace' : wsName}</b><small>Everyone in {wsName ?? 'the workspace'} sees these games, insights and alerts. The key stays encrypted on the server; nobody else needs it.</small></span>
            {wsList.length > 1 && share && <select value={shareWs} onChange={(e) => setShareWs(e.target.value)} onClick={(e) => e.stopPropagation()}>{wsList.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>}
          </label>}
          <div className="rx-connect-foot">
            <button type="button" className="rx-go" disabled={busy !== null || picked.size === 0} onClick={() => void connect()}>
              {busy === 'connect' ? progress || 'Connecting…' : picked.size > 1 ? `Connect ${picked.size} games` : 'Connect game'}
            </button>
            <button type="button" className="rx-ghost" onClick={() => setCheck(null)}>Use a different key</button>
          </div>
        </motion.div>}</AnimatePresence>
        {err && <p className="rx-error" role="alert">{err}</p>}
      </div>
    </div>}
  </div>;
}
