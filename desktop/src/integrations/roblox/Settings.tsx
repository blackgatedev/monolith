// Per-game settings: sharing, links (GitHub, task database), notifications, key rotation, disconnect.
import { useEffect, useMemo, useState } from 'react';
import { BellRing, KeyRound, Trash2 } from 'lucide-react';
import type { RbxGame, RbxGameSettings, RbxScope, WorkspaceRecord } from '@monolith/shared';
import { useSession, useStore } from '@/store';
import { Modal, confirm } from '@/ui/Modal';
import { Switch } from '@/ui/Switch';
import { toast } from '@/ui/Toast';
import { errorText, rbx } from './api';
import { taskDatabaseChoices } from './links';
import { removeGame, upsertGame } from './store';

export function GameSettings({ open, game, onClose }: { open: boolean; game: RbxGame; onClose: () => void }) {
  const session = useSession();
  const workspaces = useStore((s) => JSON.stringify([...s.records.values()].filter((r) => r.type === 'workspace' && !r.deleted).map((r) => [r.id, (r as WorkspaceRecord).name])));
  const wsList = useMemo(() => JSON.parse(workspaces) as [string, string][], [workspaces]);
  const [name, setName] = useState(game.name);
  const [repo, setRepo] = useState(game.githubRepo ?? '');
  const [key, setKey] = useState('');
  const [s, setS] = useState<RbxGameSettings>(game.settings);
  useEffect(() => { if (open) { setName(game.name); setRepo(game.githubRepo ?? ''); setS(game.settings); setKey(''); } }, [open, game]);
  const dbs = open ? taskDatabaseChoices() : [];

  const save = async (patch: Parameters<typeof rbx.updateGame>[1], msg = 'Saved') => {
    try { upsertGame(await rbx.updateGame(game.id, patch)); toast(msg); } catch (e) { toast.error(errorText(e)); }
  };
  const setting = (p: Partial<RbxGameSettings>) => { setS({ ...s, ...p }); void save({ settings: p }); };
  const ro = !game.canManage;

  return <Modal open={open} onClose={onClose} title="Game settings" description={`${game.name} · Universe ${game.universeId}`} width={560} className="rx-settings">
    <div className="rx-set">
      <section>
        <h3>General</h3>
        <label className="rx-field"><span>Name in Monolith</span><input value={name} disabled={ro} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== game.name && void save({ name: name.trim() })} /></label>
        <label className="rx-field"><span>Who can see it</span>
          <select value={game.scope} disabled={ro} onChange={(e) => void save({ scope: e.target.value as RbxScope }, 'Sharing updated')}>
            <option value={`user:${session?.user.id ?? 'me'}`}>Only me</option>
            {wsList.map(([id, n]) => <option key={id} value={`ws:${id}`}>Everyone in {n}</option>)}
          </select>
        </label>
      </section>
      <section>
        <h3>Links</h3>
        <label className="rx-field"><span>GitHub repo</span><input value={repo} disabled={ro} placeholder="owner/repo" onChange={(e) => setRepo(e.target.value)} onBlur={() => repo !== (game.githubRepo ?? '') && void save({ githubRepo: repo.trim() || null })} /><small>Releases appear on every timeline next to Roblox place versions.</small></label>
        <label className="rx-field"><span>Tasks go to</span>
          <select value={game.taskDatabaseId ?? ''} onChange={(e) => void save({ taskDatabaseId: e.target.value || null })}>
            <option value="">Ask each time</option>
            {[...new Set(dbs.map((c) => c.space))].map((space) => <optgroup key={space} label={space}>
              {dbs.filter((c) => c.space === space).map((c) => <option key={c.db.id} value={c.db.id}>{(c.db.title || 'Untitled database') + (c.parent ? ` · in ${c.parent}` : '')}</option>)}
            </optgroup>)}
          </select>
        </label>
      </section>
      <section>
        <h3>Notifications</h3>
        <label className="rx-row"><span><b>Important insights</b><small>New or escalating high-priority problems, at most once per issue.</small></span><Switch checked={s.notifyInsights} onChange={(v) => setting({ notifyInsights: v })} label="Important insights" /></label>
        <label className="rx-row"><span><b>Daily digest</b><small>One summary a day of what changed.</small></span><Switch checked={s.dailyDigest} onChange={(v) => setting({ dailyDigest: v })} label="Daily digest" /></label>
        {s.dailyDigest && <label className="rx-row"><span><b>Digest time</b><small>Your local time.</small></span>
          <select value={s.digestHourUtc} onChange={(e) => setting({ digestHourUtc: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, h) => { const local = new Date(Date.UTC(2026, 0, 1, h)); return <option key={h} value={h}>{local.toLocaleTimeString([], { hour: 'numeric' })}</option>; })}
          </select></label>}
        <label className="rx-row"><span><b>Sales pings</b><small>When an hour’s Robux spending passes a threshold.</small></span><Switch checked={s.salesPingMinRobux != null} onChange={(v) => setting({ salesPingMinRobux: v ? 1000 : null })} label="Sales pings" /></label>
        {s.salesPingMinRobux != null && <label className="rx-row"><span><b>Threshold</b></span><span className="rx-robux-in">R$ <input type="number" min={1} step={50} value={s.salesPingMinRobux} onChange={(e) => setS({ ...s, salesPingMinRobux: Number(e.target.value) || 1 })} onBlur={() => void save({ settings: { salesPingMinRobux: s.salesPingMinRobux } })} /> per hour</span></label>}
        <label className="rx-row"><span><b>Milestones</b><small>Records and best days.</small></span><Switch checked={s.milestones} onChange={(v) => setting({ milestones: v })} label="Milestones" /></label>
        <div className="rx-row"><span><b>Test it</b><small>Send a sample {game.name} alert to check it reaches you.</small></span><button type="button" className="rx-ghost" onClick={() => void import('@/store/notifications').then((m) => m.sendTestNotification('roblox', { name: game.name, iconUrl: game.iconUrl }))}><BellRing size={14} /> Send test alert</button></div>
      </section>
      {game.canManage && <section>
        <h3>API key</h3>
        <p className="rx-muted">Current key ends in <code>…{game.keyHint}</code> · {game.keyScopes.length} permissions</p>
        <div className="rx-keyrow"><span className="rx-key"><KeyRound size={14} /><input type="password" value={key} placeholder="Paste a new key to replace it" onChange={(e) => setKey(e.target.value)} autoComplete="off" /></span>
          <button type="button" className="rx-btn" disabled={key.trim().length < 8} onClick={async () => {
            const r = await rbx.keyCheck({ universeId: game.universeId, apiKey: key.trim() }).catch(() => null);
            if (!r?.ok) { toast.error('Roblox didn’t accept that key for this experience'); return; }
            await save({ apiKey: key.trim() }, 'Key replaced'); setKey('');
          }}>Replace</button></div>
        <button type="button" className="rx-danger" onClick={async () => {
          if (!await confirm({ title: `Disconnect ${game.name}?`, body: 'Monolith deletes the stored key and this game’s history. You can reconnect later; history is re-imported from Roblox.', confirm: 'Disconnect', danger: true })) return;
          try { await rbx.deleteGame(game.id); removeGame(game.id); onClose(); toast('Disconnected'); } catch (e) { toast.error(errorText(e)); }
        }}><Trash2 size={14} /> Disconnect game</button>
      </section>}
    </div>
  </Modal>;
}
