// Workspace overview + admin: members, requests, invites, spaces, settings. Permissions per protocol.ts.
import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  LayoutDashboard, Users, Inbox as InboxIcon, Send, LayoutGrid, Settings2, ToggleRight, Lock, ImageIcon, Copy, RefreshCw, UserMinus, LogOut, Check, X, Plus, Crown, Trash2, Home as HomeIcon, Building2,
} from 'lucide-react';
import type { ID, JoinRequest, WorkspaceInvite, WorkspaceMember, WorkspaceRecord, WorkspaceRole } from '@monolith/shared';
import { workspaceAllows, workspaceFeatureOn } from '@monolith/shared';
import { FEATURE_DISABLED_HINT } from '@/lib/features';
import { Tooltip } from '@/ui/Tooltip';
import { workspacesApi } from '@/lib/api';
import { bridge } from '@/lib/bridge';
import { useSyncStore } from '@/lib/sync';
import { getState, mutate, navigate, selectHome, setUi, switchWorkspace, useRecord, useSession, useWorkspaceSpaces, type WorkspaceTab } from '@/store';
import { IconView } from '@/ui/IconView';
import { BannerView } from '@/ui/Banner';
import { IconPickerPopover } from '@/ui/IconPicker';
import { BannerPickerPopover } from '@/ui/BannerPicker';
import { Avatar } from '@/ui/Avatar';
import { Button } from '@/ui/Button';
import { Switch } from '@/ui/Switch';
import { confirm } from '@/ui/Modal';
import { useMenu } from '@/ui/Popover';
import { toast } from '@/ui/Toast';
import { Row } from '../SpaceView';
import { copyText } from '../actions';
import { relTime } from '../format';
import { VISIBILITY } from './WorkspaceModals';
import { WorkspaceFeatures } from './WorkspaceFeatures';
import './workspace.css';

const EASE = [0.22, 1, 0.36, 1] as const;
const ROLE_LABEL: Record<WorkspaceRole, string> = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest' };
const ROLE_HELP: Record<WorkspaceRole, string> = { owner: 'Full control', admin: 'Manage people, spaces and settings', member: 'Uses open spaces', guest: 'Only spaces they’re invited to' };

const updateWs = (w: WorkspaceRecord, patch: Partial<WorkspaceRecord>) => mutate('workspace', w.id, w.spaceId, patch);

export function WorkspaceView({ id, tab = 'overview' }: { id: ID; tab?: WorkspaceTab }) {
  const ws = useRecord<WorkspaceRecord>(id);
  const role = useSyncStore((s) => s.wsRoles[id]) ?? (ws && ws.ownerId === useSession()?.user.id ? 'owner' : 'member');
  const [iconA, setIconA] = useState<HTMLElement | null>(null);
  const [bannerA, setBannerA] = useState<HTMLElement | null>(null);
  const [reqCount, setReqCount] = useState(0);
  const admin = role === 'owner' || role === 'admin';
  const canInvite = admin || (role === 'member' && workspaceFeatureOn(ws, 'memberInvites'));
  useEffect(() => { if (admin) void workspacesApi.requests(id).then((r) => setReqCount(r.length)).catch(() => {}); }, [id, admin]);
  if (!ws || ws.deleted) return <div className="page-missing"><h2>This workspace isn’t available</h2><Button onClick={() => navigate({ name: 'home' })}>Go home</Button></div>;

  const tabs: { id: WorkspaceTab; label: string; icon: React.ComponentType<{ size?: number }>; show: boolean; count?: number }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard, show: true },
    { id: 'members', label: 'Members', icon: Users, show: true },
    { id: 'requests', label: 'Requests', icon: InboxIcon, show: admin, count: reqCount },
    { id: 'invites', label: 'Invite', icon: Send, show: canInvite },
    { id: 'spaces', label: 'Spaces', icon: LayoutGrid, show: true },
    { id: 'features', label: 'Features', icon: ToggleRight, show: true },
    { id: 'settings', label: 'Settings', icon: Settings2, show: admin },
  ];
  return (
    <div className="page scroll space-view">
      <div className="page-banner">
        <BannerView banner={ws.banner ?? { type: 'preset', name: 'monolith' }} animated />
        {admin && <div className="banner-tools"><button className="banner-tool" onClick={(e) => setBannerA(e.currentTarget)}><ImageIcon size={13} /> Change banner</button></div>}
      </div>
      <div className="page-inner wide has-banner has-icon">
        <div className="page-head">
          <button className="page-icon ws-big-logo" disabled={!admin} onClick={(e) => setIconA(e.currentTarget)}><IconView icon={ws.icon} size={46} fallback={Building2} strokeWidth={1.4} /></button>
          <div className="space-name">{ws.name}</div>
          {ws.description && <div className="space-desc">{ws.description}</div>}
          <div className="space-badges">
            <span className="badge">{ROLE_LABEL[role]}</span>
          </div>
        </div>
        <nav className="tabs">
          {tabs.filter((t) => t.show).map((t) => (
            <button key={t.id} className={`tab ${tab === t.id ? 'active' : ''}`} onClick={() => navigate({ name: 'workspace', id, tab: t.id })}>
              <t.icon size={14} />{t.label}{t.count ? <span className="sb-badge">{t.count}</span> : null}
              {tab === t.id && <motion.span layoutId="ws-tab" className="tab-underline" transition={{ duration: 0.28, ease: EASE }} />}
            </button>
          ))}
        </nav>
        <div className="tab-body">
          {tab === 'overview' && <Overview ws={ws} role={role} />}
          {tab === 'members' && <Members ws={ws} role={role} />}
          {tab === 'requests' && admin && <Requests ws={ws} onCount={setReqCount} />}
          {tab === 'invites' && canInvite && <Invites ws={ws} role={role} />}
          {tab === 'spaces' && <Spaces ws={ws} role={role} />}
          {tab === 'features' && <WorkspaceFeatures ws={ws} role={role} />}
          {tab === 'settings' && admin && <WsSettings ws={ws} role={role} />}
        </div>
      </div>
      <IconPickerPopover open={!!iconA} anchor={iconA} onClose={() => setIconA(null)} value={ws.icon} spaceId={ws.spaceId} onChange={(icon) => void updateWs(ws, { icon })} allowRemove={false} />
      <BannerPickerPopover open={!!bannerA} anchor={bannerA} onClose={() => setBannerA(null)} placement="bottom-end" value={ws.banner} spaceId={ws.spaceId} onChange={(banner) => void updateWs(ws, { banner })} />
    </div>
  );
}

function useMembersOf(id: ID) {
  const [members, setMembers] = useState<WorkspaceMember[] | null>(null);
  const rev = useSyncStore((s) => s.membershipRev);
  const load = useCallback(() => workspacesApi.members(id).then(setMembers).catch(() => setMembers([])), [id]);
  useEffect(() => { void load(); }, [load, rev]);
  return { members, reload: load, setMembers };
}

function Overview({ ws, role }: { ws: WorkspaceRecord; role: WorkspaceRole }) {
  const spaces = useWorkspaceSpaces(ws.id);
  const { members } = useMembersOf(ws.id);
  return (
    <div className="ws-overview">
      <div className="ws-stats">
        <div className="ws-stat"><span className="ws-stat-n">{members?.length ?? '—'}</span><span className="ws-stat-l">People</span></div>
        <div className="ws-stat"><span className="ws-stat-n">{spaces.length}</span><span className="ws-stat-l">Spaces you can open</span></div>
        <div className="ws-stat"><span className="ws-stat-n">{ROLE_LABEL[role]}</span><span className="ws-stat-l">Your role</span></div>
      </div>
      <div className="section-head"><h3>People</h3></div>
      <div className="ws-faces">
        {(members ?? []).slice(0, 24).map((m) => <Avatar key={m.userId} userId={m.userId} name={m.user?.name ?? '?'} assetId={m.user?.avatarAssetId} size={34} />)}
        {members && members.length > 24 && <span className="ws-faces-more">+{members.length - 24}</span>}
      </div>
      <div className="row-end" style={{ justifyContent: 'flex-start', gap: 8, marginTop: 22 }}>
        <Button variant="primary" icon={HomeIcon} onClick={() => switchWorkspace(ws.id)}>Open {ws.name} home</Button>
        <Button variant="secondary" icon={LayoutGrid} onClick={() => { switchWorkspace(ws.id, { silent: true }); setUi({ browseSpacesOpen: true }); }}>Browse spaces</Button>
      </div>
    </div>
  );
}

function Members({ ws, role }: { ws: WorkspaceRecord; role: WorkspaceRole }) {
  const { members, reload, setMembers } = useMembersOf(ws.id);
  const me = useSession()?.user.id;
  const admin = role === 'owner' || role === 'admin';
  const menu = useMenu();
  const [target, setTarget] = useState<WorkspaceMember | null>(null);
  const [q, setQ] = useState('');
  const setRole = async (m: WorkspaceMember, r: WorkspaceRole) => {
    setMembers((list) => list?.map((x) => (x.userId === m.userId ? { ...x, role: r } : x)) ?? null);
    try { await workspacesApi.setRole(ws.id, m.userId, r); toast.success(`${m.user?.name ?? 'Member'} is now ${ROLE_LABEL[r].toLowerCase()}`); }
    catch { toast.error('Couldn’t change the role'); void reload(); }
  };
  const remove = async (m: WorkspaceMember) => {
    const self = m.userId === me;
    const ok = await confirm({
      title: self ? `Leave ${ws.name}?` : `Remove ${m.user?.name ?? 'member'}?`,
      body: self ? 'You lose access to its spaces until someone invites you again.' : 'They’re removed from every space in this workspace.',
      confirm: self ? 'Leave' : 'Remove', danger: true,
    });
    if (!ok) return;
    try {
      if (self) { await workspacesApi.leave(ws.id); switchWorkspace(null); }
      else { await workspacesApi.removeMember(ws.id, m.userId); setMembers((l) => l?.filter((x) => x.userId !== m.userId) ?? null); }
    } catch { toast.error(self ? 'Owners must transfer ownership before leaving' : 'Couldn’t remove them'); }
  };
  const list = (members ?? []).filter((m) => !q || `${m.user?.name} ${m.user?.username} ${m.user?.email}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div>
      <div className="ws-toolbar">
        <input className="mono-input" placeholder="Search people" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 280 }} />
        <span style={{ flex: 1 }} />
        {(admin || (role === 'member' && workspaceFeatureOn(ws, 'memberInvites'))) && <Button size="sm" variant="secondary" icon={Plus} onClick={() => navigate({ name: 'workspace', id: ws.id, tab: 'invites' })}>Invite people</Button>}
      </div>
      <div className="member-list">
        {members === null && <div className="form-note">Loading members…</div>}
        <AnimatePresence initial={false}>
          {list.map((m) => {
            const self = m.userId === me;
            const canEdit = admin && !self && m.role !== 'owner' && (role === 'owner' || m.role !== 'admin');
            return (
              <motion.div key={m.userId} className="member" layout initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, height: 0, paddingTop: 0, paddingBottom: 0 }} transition={{ duration: 0.24, ease: EASE }}>
                <Avatar userId={m.userId} name={m.user?.name ?? '?'} assetId={m.user?.avatarAssetId} size={32} />
                <div className="member-text">
                  <div className="member-name">{m.user?.name ?? m.userId}{self && <span className="muted"> (you)</span>}{m.role === 'owner' && <Crown size={12} className="owner-crown" />}</div>
                  <div className="member-sub">@{m.user?.username}{m.user?.email ? ` · ${m.user.email}` : ''} · joined {relTime(m.joinedAt)}</div>
                </div>
                {canEdit ? <button className="role-btn" onClick={(e) => { setTarget(m); menu.open(e.currentTarget); }}>{ROLE_LABEL[m.role]}</button> : <span className="role-static">{ROLE_LABEL[m.role]}</span>}
                {(canEdit || (self && m.role !== 'owner')) && (
                  <button className="mono-iconbtn" aria-label={self ? 'Leave workspace' : 'Remove member'} onClick={() => void remove(m)}>{self ? <LogOut size={15} /> : <UserMinus size={15} />}</button>
                )}
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
      {menu.render((['admin', 'member', 'guest'] as WorkspaceRole[]).filter((r) => r !== 'admin' || role === 'owner').map((r) => ({
        id: r, label: ROLE_LABEL[r], hint: ROLE_HELP[r], checked: target?.role === r, onSelect: () => target && void setRole(target, r),
      })))}
    </div>
  );
}

function Requests({ ws, onCount }: { ws: WorkspaceRecord; onCount: (n: number) => void }) {
  const [reqs, setReqs] = useState<(JoinRequest & { workspaceId: ID })[] | null>(null);
  const rev = useSyncStore((s) => s.membershipRev);
  useEffect(() => { void workspacesApi.requests(ws.id).then((r) => { setReqs(r); onCount(r.length); }).catch(() => setReqs([])); }, [ws.id, rev, onCount]);
  const act = async (userId: ID, approve: boolean) => {
    setReqs((r) => { const n = r?.filter((x) => x.userId !== userId) ?? null; onCount(n?.length ?? 0); return n; });
    try { if (approve) await workspacesApi.approve(ws.id, userId, ws.defaultRole); else await workspacesApi.deny(ws.id, userId); }
    catch { toast.error('Couldn’t update the request'); }
  };
  if (reqs && !reqs.length) return <div className="empty-state small"><div className="empty-title">No pending requests</div><div className="empty-body">People who use your invite code show up here when approval is on.</div></div>;
  return (
    <div className="member-list">
      {reqs === null && <div className="form-note">Loading…</div>}
      <AnimatePresence initial={false}>
        {reqs?.map((r) => (
          <motion.div key={r.userId} className="member" layout initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0, x: 24, transition: { duration: 0.24 } }} transition={{ duration: 0.28, ease: EASE }}>
            <Avatar userId={r.userId} name={r.user?.name ?? '?'} assetId={r.user?.avatarAssetId} size={32} />
            <div className="member-text">
              <div className="member-name">{r.user?.name ?? r.userId}</div>
              <div className="member-sub">{r.message ? `“${r.message}”` : `@${r.user?.username ?? ''}`} · {relTime(r.createdAt)}</div>
            </div>
            <Button size="sm" variant="ghost" icon={X} onClick={() => void act(r.userId, false)}>Deny</Button>
            <Button size="sm" variant="primary" icon={Check} onClick={() => void act(r.userId, true)}>Approve</Button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

function Invites({ ws, role }: { ws: WorkspaceRecord; role: WorkspaceRole }) {
  const [login, setLogin] = useState('');
  const [r, setR] = useState<WorkspaceRole>(ws.defaultRole);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<WorkspaceInvite[]>([]);
  const send = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true);
    try { const inv = await workspacesApi.invite(ws.id, login.trim(), r); setSent((s) => [inv, ...s]); setLogin(''); toast.success('Invite sent'); }
    catch (e2) { toast.error((e2 as { code?: string }).code === 'not_found' || (e2 as { status?: number }).status === 404 ? 'No one with that username or email' : 'Couldn’t send the invite'); }
    finally { setBusy(false); }
  };
  return (
    <div className="settings-rows">
      <form className="invite-form" onSubmit={send}>
        <input className="mono-input" placeholder="Username or email" value={login} onChange={(e) => setLogin(e.target.value)} />
        <select className="mono-input mono-select" value={r} onChange={(e) => setR(e.target.value as WorkspaceRole)}>
          {(['member', 'guest', ...(role === 'owner' ? ['admin'] : [])] as WorkspaceRole[]).map((x) => <option key={x} value={x}>{ROLE_LABEL[x]}</option>)}
        </select>
        <Button type="submit" variant="primary" icon={Send} loading={busy} disabled={!login.trim()}>Invite</Button>
      </form>
      <AnimatePresence initial={false}>
        {sent.map((inv) => (
          <motion.div key={inv.id} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }}>
            <Row title="Invite sent" body={`${ROLE_LABEL[inv.role]} · just now`}><Check size={15} /></Row>
          </motion.div>
        ))}
      </AnimatePresence>
      {workspaceFeatureOn(ws, 'inviteCode') ? (
        <Row title="Invite code" body="Anyone with this code can join (or ask to, when approval is on).">
          <code className="invite-code">{ws.inviteCode ?? '—'}</code>
          <button className="mono-iconbtn" aria-label="Copy invite code" onClick={() => ws.inviteCode && void copyText(ws.inviteCode, 'Invite code copied')}><Copy size={15} /></button>
        </Row>
      ) : (
        <Row title="Invite code" body={`${FEATURE_DISABLED_HINT}. People join by invite only.`}><span className="feature-off-chip"><Lock size={11} />Off</span></Row>
      )}
    </div>
  );
}

function Spaces({ ws, role }: { ws: WorkspaceRecord; role: WorkspaceRole }) {
  const canCreate = workspaceAllows(ws, 'memberSpaces', role) && role !== 'guest';
  const [data, setData] = useState<{ spaces: import('@monolith/shared').SpaceRecord[]; memberOf: string[] } | null>(null);
  useEffect(() => { void workspacesApi.spaces(ws.id).then(setData).catch(() => setData(null)); }, [ws.id]);
  const local = useWorkspaceSpaces(ws.id);
  const spaces = data?.spaces ?? local;
  return (
    <div className="browse-list">
      <div className="ws-toolbar"><span style={{ flex: 1 }} />
        {canCreate
          ? <Button size="sm" variant="secondary" icon={Plus} onClick={() => { switchWorkspace(ws.id, { silent: true }); setUi({ createSpaceOpen: true }); }}>New space</Button>
          : role !== 'guest' && <Tooltip content={FEATURE_DISABLED_HINT}><span><Button size="sm" variant="secondary" icon={Lock} disabled>New space</Button></span></Tooltip>}
      </div>
      {spaces.map((sp) => {
        const V = VISIBILITY[sp.visibility ?? 'private'];
        const mine = getState().records.has(sp.id);
        return (
          <div key={sp.id} className="browse-row">
            <span className="browse-icon"><IconView icon={sp.icon} size={20} /></span>
            <span className="browse-text"><b>{sp.name}</b><span>{sp.description || V.body}</span></span>
            <span className="vis-badge"><V.icon size={11} />{V.label}</span>
            {mine ? <Button size="sm" variant="ghost" onClick={() => navigate({ name: 'space', id: sp.id })}>Open</Button> : <span className="browse-pending">No access</span>}
          </div>
        );
      })}
    </div>
  );
}

function WsSettings({ ws, role }: { ws: WorkspaceRecord; role: WorkspaceRole }) {
  const { members } = useMembersOf(ws.id);
  const [name, setName] = useState(ws.name);
  const [desc, setDesc] = useState(ws.description);
  const owner = role === 'owner';
  const transferMenu = useMenu();
  const rotate = async () => {
    try { const r = await workspacesApi.rotateInvite(ws.id); await bridge.db.applyRemote([{ ...ws, inviteCode: r.inviteCode }]); toast.success('New invite code. The old one stops working.'); }
    catch { toast.error('Couldn’t rotate the code'); }
  };
  const transfer = async (m: WorkspaceMember) => {
    if (!(await confirm({ title: `Make ${m.user?.name} the owner?`, body: 'You become an admin. Only the new owner can undo this.', confirm: 'Transfer ownership', danger: true }))) return;
    try { await workspacesApi.transfer(ws.id, m.userId); useSyncStore.setState((s) => ({ wsRoles: { ...s.wsRoles, [ws.id]: 'admin' } })); toast.success('Ownership transferred'); }
    catch { toast.error('Couldn’t transfer ownership'); }
  };
  const del = async () => {
    if (!(await confirm({ title: `Delete ${ws.name}?`, body: 'Every space in it is deleted for everyone. Local backups keep your copy.', confirm: 'Delete workspace', danger: true }))) return;
    try { await workspacesApi.delete(ws.id); await bridge.db.applyRemote([{ ...ws, deleted: true }]); switchWorkspace(null); toast('Workspace deleted'); }
    catch { toast.error('Couldn’t delete the workspace'); }
  };
  return (
    <div className="settings-rows">
      <div className="form-grid" style={{ marginBottom: 8 }}>
        <label><span className="mono-label">Name</span><input className="mono-input" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== ws.name && void updateWs(ws, { name: name.trim() })} /></label>
        <label><span className="mono-label">Description</span><input className="mono-input" value={desc} placeholder="What this workspace is for" onChange={(e) => setDesc(e.target.value)} onBlur={() => desc !== ws.description && void updateWs(ws, { description: desc })} /></label>
      </div>
      <Row title="Invite code" body={workspaceFeatureOn(ws, 'inviteCode') ? 'Share it with people you want to bring in.' : 'Turned off in Features: the code doesn’t work until you turn it back on.'}>
        <code className="invite-code">{ws.inviteCode ?? '—'}</code>
        <button className="mono-iconbtn" aria-label="Copy invite code" onClick={() => ws.inviteCode && void copyText(ws.inviteCode, 'Invite code copied')}><Copy size={15} /></button>
        <button className="mono-iconbtn" aria-label="Rotate invite code" onClick={() => void rotate()}><RefreshCw size={15} /></button>
      </Row>
      <Row title="Require approval" body="When off, anyone with the code joins right away.">
        <Switch checked={ws.requireApproval} onChange={(v) => void updateWs(ws, { requireApproval: v })} />
      </Row>
      <Row title="Default role" body="What people get when they join with the invite code or an invite.">
        <select className="mono-input mono-select" value={ws.defaultRole} onChange={(e) => void updateWs(ws, { defaultRole: e.target.value as 'member' | 'guest' })}>
          <option value="member">Member</option><option value="guest">Guest</option>
        </select>
      </Row>
      <Row title="Access in open spaces" body="The role members get automatically in every open space.">
        <select className="mono-input mono-select" value={ws.openSpaceRole} onChange={(e) => void updateWs(ws, { openSpaceRole: e.target.value as WorkspaceRecord['openSpaceRole'] })}>
          <option value="editor">Editor</option><option value="viewer">Viewer</option><option value="admin">Admin</option>
        </select>
      </Row>
      <Row title="Default home" body={ws.defaultHome ? 'New members start with the home you saved.' : 'New members start with the standard home.'}>
        {ws.defaultHome && <Button size="sm" variant="ghost" onClick={() => void updateWs(ws, { defaultHome: null })}>Reset</Button>}
        <Button size="sm" variant="secondary" icon={HomeIcon} onClick={() => { void updateWs(ws, { defaultHome: selectHome(getState()) }); toast.success('Your current home is now the default for new members'); }}>Use my current home</Button>
      </Row>
      {owner && (
        <>
          <Row title="Transfer ownership" body="Hand the workspace to another member.">
            <Button size="sm" variant="secondary" icon={Crown} onClick={(e) => transferMenu.open(e.currentTarget)}>Transfer</Button>
          </Row>
          <Row title="Delete workspace" body="Permanently removes it and all its spaces." danger>
            <Button size="sm" variant="danger" icon={Trash2} onClick={() => void del()}>Delete</Button>
          </Row>
        </>
      )}
      {transferMenu.render((members ?? []).filter((m) => m.role !== 'owner' && m.role !== 'guest').map((m) => ({
        id: m.userId, label: m.user?.name ?? m.userId, hint: ROLE_LABEL[m.role], onSelect: () => void transfer(m),
      })))}
    </div>
  );
}
