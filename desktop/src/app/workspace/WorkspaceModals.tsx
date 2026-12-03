// Create workspace, join workspace (invite code), and browse spaces in a workspace.
import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ImageIcon, Lock, Eye, Globe2, Check, Building2 } from 'lucide-react';
import type { Banner, Icon, SpaceRecord, SpaceVisibility, WorkspaceRecord } from '@monolith/shared';
import { defaultHome, newId } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { workspacesApi } from '@/lib/api';
import { getState, navigate, setUi, switchWorkspace, useActiveWorkspace, useSession, useUi } from '@/store';
import { Modal } from '@/ui/Modal';
import { Button } from '@/ui/Button';
import { Switch } from '@/ui/Switch';
import { IconView } from '@/ui/IconView';
import { BannerView } from '@/ui/Banner';
import { IconPickerPopover } from '@/ui/IconPicker';
import { BannerPickerPopover } from '@/ui/BannerPicker';
import { toast } from '@/ui/Toast';

const EASE = [0.22, 1, 0.36, 1] as const;

export function CreateWorkspaceModal() {
  const open = useUi((u) => u.createWorkspaceOpen);
  const session = useSession();
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<Icon>({ type: 'lucide', name: 'Building2' });
  const [banner, setBanner] = useState<Banner>({ type: 'preset', name: 'monolith' });
  const [approval, setApproval] = useState(true);
  const [busy, setBusy] = useState(false);
  const [iconA, setIconA] = useState<HTMLElement | null>(null);
  const [bannerA, setBannerA] = useState<HTMLElement | null>(null);
  const close = () => setUi({ createWorkspaceOpen: false });
  useEffect(() => {
    if (!open) return;
    setName(''); setBusy(false); setApproval(true);
  }, [open]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !session) return;
    setBusy(true);
    const id = newId();
    const now = Date.now();
    const rec: WorkspaceRecord = {
      id, type: 'workspace', spaceId: `ws:${id}`, createdAt: now, updatedAt: now, createdBy: session.user.id, updatedBy: session.user.id,
      deleted: false, seq: 0, name: name.trim(), description: '', icon, banner, ownerId: session.user.id, inviteCode: null,
      requireApproval: approval, defaultRole: 'member', defaultHome: null, openSpaceRole: 'editor',
    };
    try {
      const saved = await workspacesApi.create(rec);
      await bridge.db.applyRemote([saved]);
      const { forceSync, useSyncStore } = await import('@/lib/sync');
      useSyncStore.setState((s) => ({ wsRoles: { ...s.wsRoles, [saved.id]: 'owner' } }));
      void forceSync();
      close();
      switchWorkspace(saved.id);
      toast.success(`${saved.name} is ready`);
    } catch { toast.error('Couldn’t create the workspace. Check your connection.'); } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={close} width={540} padded={false} className="create-space">
      <form onSubmit={submit}>
        <div className="cs-banner">
          <BannerView banner={banner} />
          <button type="button" className="banner-tool cs-banner-btn" onClick={(e) => setBannerA(e.currentTarget)}><ImageIcon size={13} /> Banner</button>
          <button type="button" className="cs-icon" onClick={(e) => setIconA(e.currentTarget)} aria-label="Choose logo"><IconView icon={icon} size={30} fallback={Building2} /></button>
        </div>
        <div className="cs-body">
          <h2>Create a workspace</h2>
          <p className="cs-sub">A shared home for a team or company: its own spaces, people and home screen. Workspaces always sync through your server.</p>
          <label className="mono-label" htmlFor="ws-name">Name</label>
          <input id="ws-name" className="mono-input" autoFocus placeholder="e.g. Blackgate" value={name} onChange={(e) => setName(e.target.value)} />
          <div className="set-row" style={{ borderBottom: 0, paddingBottom: 0 }}>
            <div className="set-row-text"><div className="set-row-title">Require approval</div><div className="set-row-body">Admins approve people who join with the invite code.</div></div>
            <div className="set-row-ctl"><Switch checked={approval} onChange={setApproval} /></div>
          </div>
          <div className="mono-modal-actions">
            <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
            <Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>Create workspace</Button>
          </div>
        </div>
      </form>
      <IconPickerPopover open={!!iconA} anchor={iconA} onClose={() => setIconA(null)} value={icon} spaceId={session ? `user:${session.user.id}` : 'user:local'} onChange={setIcon} allowRemove={false} />
      <BannerPickerPopover open={!!bannerA} anchor={bannerA} onClose={() => setBannerA(null)} value={banner} spaceId={session ? `user:${session.user.id}` : 'user:local'} onChange={setBanner} placement="bottom-end" />
    </Modal>
  );
}

export function JoinWorkspaceModal() {
  const open = useUi((u) => u.joinWorkspaceOpen);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const close = () => setUi({ joinWorkspaceOpen: false });
  useEffect(() => {
    if (!open) return;
    setCode(''); setErr(null); setPending(false);
  }, [open]);
  const fmt = (v: string) => { const c = v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8); return c.length > 4 ? `${c.slice(0, 4)}-${c.slice(4)}` : c; };
  const done = async (wsId: string) => {
    const { forceSync } = await import('@/lib/sync');
    await forceSync();
    close(); switchWorkspace(wsId);
    toast.success('You joined the workspace');
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const r = await workspacesApi.join(code);
      if (r.status === 'joined') await done(r.workspaceId); else setPending(true);
    } catch (e2) {
      const c = (e2 as { code?: string }).code;
      setErr(c === 'feature_disabled:inviteCode' ? 'This workspace isn’t accepting invite codes right now. Ask an admin to invite you.' : c === 'not_found' || c === 'http_404' ? 'That code doesn’t match any workspace.' : c === 'network' ? 'Can’t reach the server.' : 'Couldn’t join. Check the code and try again.');
    } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={close} width={440} title={pending ? 'Request sent' : 'Join a workspace'} description={pending ? 'A workspace admin needs to approve you. It appears in your switcher as soon as they do.' : 'Enter the invite code someone shared with you. If the workspace requires approval, an admin lets you in.'}>
      {pending ? <div className="mono-modal-actions"><Button variant="primary" onClick={close}>Done</Button></div> : (
        <form onSubmit={submit}>
          <label className="mono-label">Invite code</label>
          <input className="mono-input invite-input" autoFocus placeholder="ABCD-1234" value={code} onChange={(e) => setCode(fmt(e.target.value))} />
          {err && <div className="form-err">{err}</div>}
          <div className="mono-modal-actions">
            <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
            <Button type="submit" variant="primary" loading={busy} disabled={code.length < 9}>Join</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export const VISIBILITY: Record<SpaceVisibility, { icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; label: string; body: string }> = {
  open: { icon: Globe2, label: 'Open', body: 'Everyone in the workspace can find and use it.' },
  restricted: { icon: Eye, label: 'Restricted', body: 'Listed for everyone; people request access.' },
  private: { icon: Lock, label: 'Private', body: 'Only invited members can see it.' },
};

export function BrowseSpacesModal() {
  const open = useUi((u) => u.browseSpacesOpen);
  const ws = useActiveWorkspace();
  const [data, setData] = useState<{ spaces: SpaceRecord[]; memberOf: string[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [requested, setRequested] = useState<Record<string, true>>({});
  const close = () => setUi({ browseSpacesOpen: false });
  useEffect(() => {
    if (!open || !ws) return;
    setData(null);
    void workspacesApi.spaces(ws.id).then(setData).catch(() => setData({ spaces: [], memberOf: [] }));
  }, [open, ws?.id]);
  const act = async (sp: SpaceRecord) => {
    setBusy(sp.id);
    try {
      const r = await workspacesApi.requestSpaceAccess(sp.id);
      if (r.status === 'joined') {
        const { forceSync } = await import('@/lib/sync');
        await forceSync();
        close();
        if (getState().records.has(sp.id)) navigate({ name: 'space', id: sp.id });
        toast.success(`Joined ${sp.name}`);
      } else { setRequested((x) => ({ ...x, [sp.id]: true })); toast.success('Request sent to the space admins'); }
    } catch { toast.error('Couldn’t request access'); } finally { setBusy(null); }
  };
  return (
    <Modal open={open} onClose={close} width={560} title={`Spaces in ${ws?.name ?? 'this workspace'}`} description="Open spaces are yours to join. Restricted ones need an admin to let you in.">
      <div className="browse-list">
        {!data && <div className="form-note">Loading…</div>}
        {data?.spaces.length === 0 && <div className="empty-state small"><div className="empty-body">No other spaces yet.</div></div>}
        {data?.spaces.map((sp, i) => {
          const member = data.memberOf.includes(sp.id) || getState().records.has(sp.id);
          const V = VISIBILITY[sp.visibility ?? 'private'];
          return (
            <motion.div key={sp.id} className="browse-row" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE, delay: Math.min(i, 8) * 0.03 }}>
              <span className="browse-icon"><IconView icon={sp.icon} size={20} /></span>
              <span className="browse-text"><b>{sp.name}</b><span>{sp.description || V.body}</span></span>
              <span className="vis-badge"><V.icon size={11} />{V.label}</span>
              {member ? <Button size="sm" variant="ghost" icon={Check} onClick={() => { close(); navigate({ name: 'space', id: sp.id }); }}>Open</Button>
                : requested[sp.id] ? <span className="browse-pending">Requested</span>
                : <Button size="sm" variant={sp.visibility === 'open' ? 'primary' : 'secondary'} loading={busy === sp.id} onClick={() => void act(sp)}>{sp.visibility === 'open' ? 'Join' : 'Request access'}</Button>}
            </motion.div>
          );
        })}
      </div>
    </Modal>
  );
}

/** Default home helper for "use my current home as the default". */
export const emptyHome = defaultHome;
