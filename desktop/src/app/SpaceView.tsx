// Space management: overview, members, join requests, settings (invite code, approval, convert, delete).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ImageIcon, Copy, RefreshCw, Cloud, HardDrive, Trash2, Plus, Table2, Check, X, UserMinus, LogOut, Users, Inbox as InboxIcon, Settings2, LayoutDashboard } from 'lucide-react';
import type { ID, Role, SpaceRecord } from '@monolith/shared';
import { getState, navigate, softDelete, updateSpace, useChildren, useSession, useSpace } from '@/store';
import { apiJson } from '@/lib/api';
import { useSyncStore } from '@/lib/sync';
import { IconView } from '@/ui/IconView';
import { BannerView } from '@/ui/Banner';
import { IconPickerPopover } from '@/ui/IconPicker';
import { BannerPickerPopover } from '@/ui/BannerPicker';
import { Button } from '@/ui/Button';
import { Switch } from '@/ui/Switch';
import { Avatar } from '@/ui/Avatar';
import { confirm } from '@/ui/Modal';
import { toast } from '@/ui/Toast';
import { useMenu } from '@/ui/Popover';
import { copyText, openNew } from './actions';
import { dropRequest, fetchMembers, useMembers, useRequests } from './members';
import { relTime } from './format';

type Tab = 'overview' | 'members' | 'requests' | 'settings';
const EASE = [0.22, 1, 0.36, 1] as const;

export function SpaceView({ id, tab = 'overview' }: { id: ID; tab?: Tab }) {
  const space = useSpace(id);
  const myRole = useSyncStore((s) => s.roles[id]);
  const session = useSession();
  const [iconA, setIconA] = useState<HTMLElement | null>(null);
  const [bannerA, setBannerA] = useState<HTMLElement | null>(null);
  const cloud = space?.storage === 'cloud';
  const requests = useRequests(cloud && (myRole === 'owner' || myRole === 'admin') ? id : null);
  if (!space || space.deleted) return <div className="page-missing"><h2>This space is gone</h2><Button onClick={() => navigate({ name: 'home' })}>Go home</Button></div>;
  const role: Role = cloud ? myRole ?? (space.ownerId === session?.user.id ? 'owner' : 'viewer') : 'owner';
  const admin = role === 'owner' || role === 'admin';

  const tabs: { id: Tab; label: string; icon: React.ComponentType<{ size?: number }>; count?: number; show: boolean }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard, show: true },
    { id: 'members', label: 'Members', icon: Users, show: cloud },
    { id: 'requests', label: 'Requests', icon: InboxIcon, count: requests.length, show: cloud && admin },
    { id: 'settings', label: 'Settings', icon: Settings2, show: admin },
  ];

  return (
    <div className="page scroll space-view">
      <div className="page-banner">
        <BannerView banner={space.banner ?? { type: 'preset', name: 'mist' }} animated />
        {admin && <div className="banner-tools"><button className="banner-tool" onClick={(e) => setBannerA(e.currentTarget)}><ImageIcon size={13} /> Change banner</button></div>}
      </div>
      <div className="page-inner wide has-banner has-icon">
        <div className="page-head">
          <button className="page-icon" disabled={!admin} onClick={(e) => setIconA(e.currentTarget)}><IconView icon={space.icon} size={60} fallback={LayoutDashboard} strokeWidth={1.3} /></button>
          <EditableText className="space-name" value={space.name} readOnly={!admin} onSave={(name) => void updateSpace(space, { name })} placeholder="Untitled space" />
          <EditableText className="space-desc" value={space.description} readOnly={!admin} onSave={(description) => void updateSpace(space, { description })} placeholder={admin ? 'Add a description' : ''} multiline />
          <div className="space-badges">
            <span className="badge">{cloud ? <Cloud size={12} /> : <HardDrive size={12} />}{cloud ? 'Cloud · backed up locally' : 'Local · this device only'}</span>
            {cloud && <span className="badge">{role[0]!.toUpperCase() + role.slice(1)}</span>}
          </div>
        </div>
        <nav className="tabs">
          {tabs.filter((t) => t.show).map((t) => (
            <button key={t.id} className={`tab ${tab === t.id ? 'active' : ''}`} onClick={() => navigate({ name: 'space', id, tab: t.id })}>
              <t.icon size={14} />{t.label}{t.count ? <span className="sb-badge">{t.count}</span> : null}
              {tab === t.id && <motion.span layoutId="space-tab" className="tab-underline" transition={{ duration: 0.28, ease: EASE }} />}
            </button>
          ))}
        </nav>
        <div className="tab-body">
          {tab === 'overview' && <Overview space={space} />}
          {tab === 'members' && cloud && <Members space={space} role={role} />}
          {tab === 'requests' && cloud && admin && <Requests space={space} />}
          {tab === 'settings' && admin && <SpaceSettings space={space} role={role} />}
        </div>
      </div>
      <IconPickerPopover open={!!iconA} anchor={iconA} onClose={() => setIconA(null)} value={space.icon} spaceId={space.id} onChange={(icon) => void updateSpace(space, { icon })} />
      <BannerPickerPopover open={!!bannerA} anchor={bannerA} onClose={() => setBannerA(null)} placement="bottom-end" value={space.banner} spaceId={space.id} onChange={(banner) => void updateSpace(space, { banner })} />
    </div>
  );
}

/** `field-sizing: content` grows a textarea with its text. WebKit before Safari 26 lacks it, so there the height is set by hand. */
const FIELD_SIZING = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content');

function EditableText({ value, onSave, className, placeholder, readOnly, multiline }: { value: string; onSave: (v: string) => void; className?: string; placeholder?: string; readOnly?: boolean; multiline?: boolean }) {
  const [v, setV] = useState(value);
  const focused = useRef(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (!focused.current) setV(value); }, [value]);
  useLayoutEffect(() => {
    const el = area.current;
    if (FIELD_SIZING || !multiline || !el) return;
    const fit = () => { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`; };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [v, multiline]);
  const props = {
    className: `editable ${className ?? ''}`, value: v, placeholder, readOnly, spellCheck: false,
    onFocus: () => { focused.current = true; },
    onBlur: () => { focused.current = false; if (v !== value) onSave(v); },
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV(e.target.value),
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); (e.target as HTMLElement).blur(); } },
  };
  return multiline ? <textarea ref={area} rows={1} {...props} /> : <input {...props} />;
}

function Overview({ space }: { space: SpaceRecord }) {
  const pages = useChildren(space.id, null);
  return (
    <div>
      <div className="section-head">
        <h3>Pages</h3>
        <Button size="sm" variant="secondary" icon={Plus} onClick={() => void openNew({ spaceId: space.id })}>New page</Button>
      </div>
      {pages.length ? (
        <div className="page-cards">
          {pages.map((p, i) => (
            <motion.button
              key={p.id} className="page-card" onClick={() => navigate({ name: 'page', id: p.id })}
              initial={{ opacity: 0, transform: 'translateY(8px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} transition={{ duration: 0.4, ease: EASE, delay: Math.min(i, 10) * 0.03 }}
            >
              <div className="page-card-banner">{p.banner ? <BannerView banner={p.banner} /> : null}</div>
              <div className="page-card-body">
                <IconView icon={p.icon} size={20} fallback={p.kind === 'database' ? Table2 : undefined} />
                <span className="page-card-title">{p.title || 'Untitled'}</span>
                <span className="page-card-meta">Edited {relTime(p.updatedAt)}</span>
              </div>
            </motion.button>
          ))}
        </div>
      ) : (
        <div className="empty-state">
          <div className="empty-title">An empty space</div>
          <div className="empty-body">Start with a page, or a database for tasks and tracking.</div>
          <Button variant="primary" icon={Plus} onClick={() => void openNew({ spaceId: space.id })}>New page</Button>
        </div>
      )}
    </div>
  );
}

const ROLES: Role[] = ['admin', 'editor', 'viewer'];
const ROLE_HELP: Record<Role, string> = { owner: 'Full control', admin: 'Manage members and settings', editor: 'Create and edit pages', viewer: 'Read only' };

function Members({ space, role }: { space: SpaceRecord; role: Role }) {
  const members = useMembers(space.id);
  const me = useSession()?.user.id;
  const admin = role === 'owner' || role === 'admin';
  const menu = useMenu();
  const [target, setTarget] = useState<ID | null>(null);

  const setRole = async (userId: ID, r: Role) => {
    try { await apiJson(`/spaces/${space.id}/members/${userId}`, { method: 'PATCH', body: JSON.stringify({ role: r }) }); await fetchMembers(space.id); toast.success('Role updated'); }
    catch { toast.error('Couldn’t change the role'); }
  };
  const remove = async (userId: ID, self: boolean) => {
    const ok = await confirm({ title: self ? `Leave ${space.name}?` : 'Remove member?', body: self ? 'You’ll lose access until someone invites you again. Your local copy is removed on next sync.' : 'They lose access immediately.', confirm: self ? 'Leave' : 'Remove', danger: true });
    if (!ok) return;
    try { await apiJson(`/spaces/${space.id}/members/${userId}`, { method: 'DELETE' }); await fetchMembers(space.id); if (self) navigate({ name: 'home' }); }
    catch { toast.error('That didn’t work. Try again.'); }
  };

  return (
    <div className="member-list">
      {!members.length && <div className="empty-state small"><div className="empty-body">Loading members… (needs a connection to your server)</div></div>}
      {members.map((m) => {
        const self = m.userId === me;
        // Implicit access comes from the workspace (manage it there); only explicit memberships are editable here.
        const viaWs = m.via === 'workspace';
        return (
          <div key={m.userId} className="member">
            <Avatar userId={m.userId} name={m.user?.name ?? '?'} assetId={m.user?.avatarAssetId} size={32} />
            <div className="member-text">
              <div className="member-name">{m.user?.name ?? m.userId}{self && <span className="muted"> (you)</span>}</div>
              <div className="member-sub">@{m.user?.username} · {viaWs ? 'via workspace' : `joined ${relTime(m.joinedAt)}`}</div>
            </div>
            {admin && !self && !viaWs && m.role !== 'owner' ? (
              <button className="role-btn" onClick={(e) => { setTarget(m.userId); menu.open(e.currentTarget); }}>{m.role}</button>
            ) : <span className="role-static">{m.role}</span>}
            {!viaWs && ((admin && !self && m.role !== 'owner') || (self && m.role !== 'owner')) && (
              <button className="mono-iconbtn" aria-label={self ? 'Leave space' : 'Remove member'} onClick={() => void remove(m.userId, self)}>{self ? <LogOut size={15} /> : <UserMinus size={15} />}</button>
            )}
          </div>
        );
      })}
      {menu.render(ROLES.filter((r) => r !== 'admin' || role === 'owner').map((r) => ({
        id: r, label: r[0]!.toUpperCase() + r.slice(1), hint: ROLE_HELP[r], checked: members.find((m) => m.userId === target)?.role === r,
        onSelect: () => target && void setRole(target, r),
      })))}
    </div>
  );
}

function Requests({ space }: { space: SpaceRecord }) {
  const requests = useRequests(space.id);
  const act = async (userId: ID, approve: boolean) => {
    dropRequest(space.id, userId); // optimistic; animates out
    try {
      await apiJson(`/spaces/${space.id}/requests/${userId}/${approve ? 'approve' : 'deny'}`, { method: 'POST', body: JSON.stringify(approve ? { role: 'editor' } : {}) });
      if (approve) void fetchMembers(space.id);
    } catch { toast.error('Couldn’t update the request'); }
  };
  if (!requests.length) return <div className="empty-state small"><div className="empty-title">No pending requests</div><div className="empty-body">Share the invite code from Settings to bring people in.</div></div>;
  return (
    <div className="member-list">
      <AnimatePresence initial={false}>
        {requests.map((r) => (
          <motion.div key={r.userId} className="member" layout initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0, transition: { duration: 0.2 } }} transition={{ duration: 0.28, ease: EASE }}>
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

function SpaceSettings({ space, role }: { space: SpaceRecord; role: Role }) {
  const cloud = space.storage === 'cloud';
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const rotate = async () => {
    try { const r = await apiJson<{ inviteCode: string }>(`/spaces/${space.id}/invite/rotate`, { method: 'POST' }); await updateSpaceLocal(space, { inviteCode: r.inviteCode }); toast.success('New invite code created. The old one stops working.'); }
    catch { toast.error('Couldn’t rotate the code'); }
  };
  const convert = async () => {
    const ok = await confirm({ title: `Move ${space.name} to the cloud?`, body: 'Every page uploads to your server so you can share it. A full copy stays on this device.', confirm: 'Convert to cloud' });
    if (!ok) return;
    setBusy(true);
    try { const { convertToCloud } = await import('@/lib/sync'); await convertToCloud(space); toast.success('This space now syncs to the cloud'); }
    catch { toast.error('Couldn’t reach the server. Nothing was changed.'); } finally { setBusy(false); }
  };
  const del = async () => {
    const ok = await confirm({ title: `Delete ${space.name}?`, body: cloud ? 'This deletes it for every member. A backup of your local copy is kept.' : 'Every page in it is deleted. A backup is kept under Settings → Backups.', confirm: 'Delete space', danger: true });
    if (!ok) return;
    if (cloud) { try { await apiJson(`/spaces/${space.id}`, { method: 'DELETE' }); } catch { toast.error('Couldn’t delete on the server'); return; } }
    await softDelete(space);
    navigate({ name: 'home' });
  };
  return (
    <div className="settings-rows">
      {cloud && (
        <>
          <Row title="Invite code" body="Anyone with this code can ask to join.">
            <code className="invite-code">{space.inviteCode ?? '—'}</code>
            <button className="mono-iconbtn" aria-label="Copy invite code" onClick={() => space.inviteCode && void copyText(space.inviteCode, 'Invite code copied')}><Copy size={15} /></button>
            <button className="mono-iconbtn" aria-label="Rotate invite code" onClick={() => void rotate()}><RefreshCw size={15} /></button>
          </Row>
          <Row title="Require approval" body="When off, anyone with the code joins instantly as an editor.">
            <Switch checked={space.requireApproval} onChange={(v) => void updateSpace(space, { requireApproval: v })} />
          </Row>
        </>
      )}
      {!cloud && (
        <Row title="Convert to cloud" body={session?.mode === 'cloud' ? 'Sync this space to your server so you can share it. Keeps a local copy.' : 'Sign in to a server to sync and share this space.'}>
          <Button size="sm" variant="secondary" icon={Cloud} loading={busy} disabled={session?.mode !== 'cloud'} onClick={() => void convert()}>Convert</Button>
        </Row>
      )}
      {role === 'owner' && (
        <Row title="Delete space" body="Permanently remove this space and its pages." danger>
          <Button size="sm" variant="danger" icon={Trash2} onClick={() => void del()}>Delete</Button>
        </Row>
      )}
    </div>
  );
}

async function updateSpaceLocal(space: SpaceRecord, patch: Partial<SpaceRecord>) {
  const { bridge } = await import('@/lib/bridge');
  const cur = getState().records.get(space.id) as SpaceRecord;
  await bridge.db.applyRemote([{ ...cur, ...patch }]);
}

export function Row({ title, body, children, danger }: { title: string; body?: React.ReactNode; children?: React.ReactNode; danger?: boolean }) {
  return (
    <div className={`set-row ${danger ? 'danger' : ''}`}>
      <div className="set-row-text"><div className="set-row-title">{title}</div>{body && <div className="set-row-body">{body}</div>}</div>
      <div className="set-row-ctl">{children}</div>
    </div>
  );
}
