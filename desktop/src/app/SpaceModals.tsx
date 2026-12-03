// Create-space (local vs cloud) and join-space (invite code) modals.
import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { HardDrive, Cloud, Check, ImageIcon } from 'lucide-react';
import type { Banner, Icon, SpaceVisibility, StorageMode } from '@monolith/shared';
import { VISIBILITY } from './workspace/WorkspaceModals';
import { navigate, setUi, useActiveWorkspace, useSession, useUi } from '@/store';
import { Modal } from '@/ui/Modal';
import { Button } from '@/ui/Button';
import { IconView } from '@/ui/IconView';
import { BannerView } from '@/ui/Banner';
import { IconPickerPopover } from '@/ui/IconPicker';
import { BannerPickerPopover } from '@/ui/BannerPicker';
import { toast } from '@/ui/Toast';
import { createSpace } from './actions';
import { FEATURE_DISABLED_HINT, useFeature } from '@/lib/features';
import { setExpanded } from './treeState';

export function CreateSpaceModal() {
  const open = useUi((u) => u.createSpaceOpen);
  const session = useSession();
  const cloudAvailable = session?.mode === 'cloud';
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<Icon>({ type: 'emoji', value: '🪐' });
  const [banner, setBanner] = useState<Banner>({ type: 'preset', name: 'aurora' });
  const [storage, setStorage] = useState<StorageMode>('local');
  const ws = useActiveWorkspace();
  const allowed = useFeature('memberSpaces', ws?.id ?? null);
  const [visibility, setVisibility] = useState<SpaceVisibility>('open');
  const [iconA, setIconA] = useState<HTMLElement | null>(null);
  const [bannerA, setBannerA] = useState<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => setUi({ createSpaceOpen: false });

  useEffect(() => {
    if (open) { setName(''); setStorage(cloudAvailable ? 'cloud' : 'local'); setBusy(false); setVisibility('open'); }
  }, [open, cloudAvailable]);

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!name.trim() || !allowed) return;
    setBusy(true);
    try {
      const sp = await createSpace({ name, icon, banner, storage: ws ? 'cloud' : storage, workspaceId: ws?.id ?? null, visibility });
      setExpanded(`space:${sp.id}`, true);
      close();
      navigate({ name: 'space', id: sp.id });
      toast.success(`Created ${sp.name}`);
    } catch (err) {
      toast.error(storage === 'cloud' ? 'Couldn’t reach the server to create a cloud space. Try again, or create it locally.' : `Couldn’t create space: ${err instanceof Error ? err.message : err}`);
    } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={close} width={520} padded={false} className="create-space">
      <form onSubmit={submit}>
        <div className="cs-banner">
          <BannerView banner={banner} />
          <button type="button" className="banner-tool cs-banner-btn" onClick={(e) => setBannerA(e.currentTarget)}><ImageIcon size={13} /> Banner</button>
          <button type="button" className="cs-icon" onClick={(e) => setIconA(e.currentTarget)} aria-label="Choose icon"><IconView icon={icon} size={34} /></button>
        </div>
        <div className="cs-body">
          <h2>{ws ? `New space in ${ws.name}` : 'Create a space'}</h2>
          <p className="cs-sub">{ws ? 'Spaces group pages and databases for a team or project. Choose who can find it.' : 'Spaces hold pages and databases. Each one can live on this device or sync to your server.'}</p>
          <label className="mono-label" htmlFor="cs-name">Name</label>
          <input id="cs-name" className="mono-input" autoFocus placeholder="e.g. Studio, University, Side projects" value={name} onChange={(e) => setName(e.target.value)} />
          {ws ? (
            <>
              <div className="mono-label" style={{ marginTop: 16 }}>Who can see it</div>
              <div className="vis-choice">
                {(['open', 'restricted', 'private'] as SpaceVisibility[]).map((v) => {
                  const V = VISIBILITY[v];
                  return (
                    <button type="button" key={v} className={`vis-opt ${visibility === v ? 'active' : ''}`} onClick={() => setVisibility(v)} aria-pressed={visibility === v}>
                      <span className="vis-opt-head"><V.icon size={14} />{V.label}</span>
                      <span className="vis-opt-body">{V.body}</span>
                    </button>
                  );
                })}
              </div>
            </>
          ) : (<>
          <div className="mono-label" style={{ marginTop: 16 }}>Where it lives</div>
          <div className="storage-choice">
            <StorageOption
              active={storage === 'local'} onClick={() => setStorage('local')} icon={HardDrive} title="Local"
              body="Stored only on this computer. Fast, private, works offline. Can’t be shared."
            />
            <StorageOption
              active={storage === 'cloud'} disabled={!cloudAvailable} onClick={() => setStorage('cloud')} icon={Cloud} title="Cloud"
              body={cloudAvailable ? 'Syncs to your server so you can share it and use it on other devices. A full local copy is always kept here as a backup.' : 'Sign in to a Monolith server to create cloud spaces.'}
            />
          </div>
          </>)}
          {!allowed && <div className="form-note feature-off-note">{FEATURE_DISABLED_HINT}: only owners and admins can create spaces in {ws?.name}.</div>}
          <div className="mono-modal-actions">
            <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
            <Button type="submit" variant="primary" loading={busy} disabled={!name.trim() || !allowed}>Create space</Button>
          </div>
        </div>
      </form>
      <IconPickerPopover open={!!iconA} anchor={iconA} onClose={() => setIconA(null)} value={icon} spaceId={session ? `user:${session.user.id}` : 'user:local'} onChange={setIcon} />
      <BannerPickerPopover open={!!bannerA} anchor={bannerA} onClose={() => setBannerA(null)} value={banner} spaceId={session ? `user:${session.user.id}` : 'user:local'} onChange={setBanner} placement="bottom-end" />
    </Modal>
  );
}

function StorageOption({ active, disabled, onClick, icon: I, title, body }: { active: boolean; disabled?: boolean; onClick: () => void; icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; title: string; body: string }) {
  return (
    <button type="button" className={`storage-opt ${active ? 'active' : ''}`} disabled={disabled} onClick={onClick} aria-pressed={active}>
      <span className="storage-opt-head">
        <I size={16} strokeWidth={1.6} />
        <span>{title}</span>
        <motion.span className="storage-check" initial={false} animate={{ opacity: active ? 1 : 0, scale: active ? 1 : 0.8 }} transition={{ duration: 0.18 }}>
          <Check size={12} strokeWidth={2.4} />
        </motion.span>
      </span>
      <span className="storage-opt-body">{body}</span>
    </button>
  );
}

export function JoinSpaceModal() {
  const open = useUi((u) => u.joinSpaceOpen);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const cloud = useSession()?.mode === 'cloud';
  const close = () => setUi({ joinSpaceOpen: false });
  useEffect(() => { if (open) { setCode(''); setMessage(''); setErr(null); setPending(false); } }, [open]);

  const fmt = (v: string) => {
    const c = v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    return c.length > 4 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const { joinSpace } = await import('@/lib/sync');
      const r = await joinSpace(code, message || undefined);
      if (r.status === 'joined') {
        close();
        setExpanded(`space:${r.spaceId}`, true);
        navigate({ name: 'space', id: r.spaceId });
        toast.success('You joined the space');
      } else setPending(true);
    } catch (e2) {
      const c = (e2 as { code?: string }).code;
      setErr(c === 'feature_disabled:inviteCode' ? 'This space’s workspace isn’t accepting invite codes right now. Ask an admin to invite you.' : c === 'not_found' || c === 'http_404' ? 'That invite code doesn’t match any space.' : c === 'network' ? 'Can’t reach the server.' : 'Couldn’t join. Check the code and try again.');
    } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={close} width={420} title={pending ? 'Request sent' : 'Join a space'} description={pending ? 'An admin needs to approve your request. The space appears in your sidebar as soon as they do.' : 'Enter the invite code someone shared with you.'}>
      {pending ? (
        <div className="mono-modal-actions"><Button variant="primary" onClick={close}>Done</Button></div>
      ) : (
        <form onSubmit={submit}>
          <input className="mono-input invite-input" autoFocus placeholder="ABCD-1234" value={code} onChange={(e) => setCode(fmt(e.target.value))} disabled={!cloud} />
          <div className="mono-field">
            <label className="mono-label">Message (optional)</label>
            <input className="mono-input" placeholder="Hi! It’s Sam from the design team." value={message} onChange={(e) => setMessage(e.target.value)} disabled={!cloud} />
          </div>
          {!cloud && <div className="form-note">Joining spaces needs a cloud account. Sign in from Settings → Account.</div>}
          {err && <div className="form-err">{err}</div>}
          <div className="mono-modal-actions">
            <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
            <Button type="submit" variant="primary" loading={busy} disabled={!cloud || code.length < 9}>Join space</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
