// Home widget: the game's pulse (health, revenue, players) and the one thing that most needs you.
import { useEffect, useState } from 'react';
import type { RbxOverview } from '@monolith/shared';
import { navigate, useActiveWorkspaceId, useSession } from '@/store';
import { fmt, mood, pct } from './format';
import { rbx } from './api';
import { inActiveWorkspace, useRoblox } from './store';
import './roblox.css';

export function RobloxWidget() {
  const session = useSession();
  const [ov, setOv] = useState<RbxOverview | null>(null);
  const [state, setState] = useState<'loading' | 'none' | 'ok' | 'off'>('loading');
  const rev = useRoblox((s) => s.rev);
  const workspace = useActiveWorkspaceId();
  useEffect(() => {
    if (session?.mode !== 'cloud') { setState('off'); return; }
    let live = true;
    void (async () => {
      try {
        const games = (await rbx.games()).games.filter(inActiveWorkspace);
        const pick = games.find((g) => g.id === useRoblox.getState().gameId) ?? games[0];
        if (!pick) { if (live) setState('none'); return; }
        const o = await rbx.overview(pick.id, '24h');
        if (live) { setOv(o); setState('ok'); }
      } catch { if (live) setState('off'); }
    })();
    return () => { live = false; };
  }, [session?.mode, rev, workspace]);

  if (state === 'loading') return <div className="rx-skel" style={{ height: 150 }} />;
  if (state !== 'ok' || !ov) return <div className="empty-mini">
    <p>{state === 'off' ? 'Roblox analytics needs a Monolith cloud account.' : 'Connect a Roblox game to see its pulse here.'}</p>
    {state === 'none' && <button type="button" className="mono-btn sm" onClick={() => navigate({ name: 'roblox' })}>Connect a game</button>}
  </div>;
  const k = (m: string) => ov.kpis.find((x) => x.metric === m);
  const rev24 = k('DailyRevenue'), dau = k('DailyActiveUsers');
  const top = ov.attention[0] ?? ov.wins[0];
  const score = ov.health.score;
  const c = 2 * Math.PI * 20;
  return <div className="rxw">
    <button type="button" className="rxw-top" onClick={() => navigate({ name: 'roblox' })}>
      <span className="rxw-score"><svg width={46} height={46}><circle cx={23} cy={23} r={20} fill="none" stroke="#fff" strokeWidth={3} strokeLinecap="round" strokeDasharray={`${c * (score ?? 0) / 100} ${c}`} transform="rotate(-90 23 23)" /></svg>{score ?? '—'}</span>
      <span className="rxw-name"><b>{ov.game.name}</b><small>{ov.health.headline}</small></span>
    </button>
    <div className="rxw-kpis">
      {[rev24, dau].map((x) => x && <div key={x.metric}><span>{x.metric === 'DailyRevenue' ? 'Robux · 24h' : 'Players · 24h'}</span><b>{fmt(x.value, x.unit)}</b>
        <small data-mood={mood(x.change, x.polarity, x.significant)}>{x.significant ? pct(x.change) : 'normal'}</small></div>)}
    </div>
    {top && <button type="button" className="rxw-top-insight" data-tone={top.tone} onClick={() => { useRoblox.setState({ focusInsight: top.id }); navigate({ name: 'roblox', insight: top.id }); }}>
      <i /><span>{top.title}</span>
    </button>}
  </div>;
}
