// Workspace switcher (top of the sidebar) + the animated, workspace-scoped sidebar body.
import { useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronsUpDown, Check, Plus, KeyRound, Settings2, Building2, X } from 'lucide-react';
import type { WorkspaceInvite, WorkspaceRecord } from '@monolith/shared';
import { navigate, setUi, setWorkspaceOrder, switchWorkspace, useActiveWorkspace, useActiveWorkspaceId, useSession, useWorkspaces } from '@/store';
import { useSyncStore } from '@/lib/sync';
import { workspacesApi } from '@/lib/api';
import { IconView } from '@/ui/IconView';
import { Popover } from '@/ui/Popover';
import { Kbd } from '@/ui/Button';
import { beginReorder, moveInList, reorderKey, stepInList, useReorderRow, type ReorderPos } from '@/ui/reorder';
import { toast } from '@/ui/Toast';
import { Mark } from '../external';
import './workspace.css';

const EASE = [0.22, 1, 0.36, 1] as const;

export function WorkspaceLogo({ ws, size = 26 }: { ws: WorkspaceRecord | null | undefined; size?: number }) {
  return (
    <span className={`ws-logo ${ws ? '' : 'personal'}`} style={{ width: size, height: size, borderRadius: Math.round(size * 0.3) }}>
      {ws ? <IconView icon={ws.icon} size={Math.round(size * 0.62)} fallback={Building2} /> : <Mark size={Math.round(size * 0.58)} />}
    </span>
  );
}

export function WorkspaceSwitcher() {
  const active = useActiveWorkspace();
  const activeId = useActiveWorkspaceId();
  const workspaces = useWorkspaces();
  const invites = useSyncStore((s) => s.invites);
  const roles = useSyncStore((s) => s.wsRoles);
  const cloud = useSession()?.mode === 'cloud';
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const close = () => setAnchor(null);

  const respond = async (inv: WorkspaceInvite, accept: boolean) => {
    try {
      const r = await workspacesApi.respondInvite(inv.id, accept);
      useSyncStore.setState((s) => ({ invites: s.invites.filter((x) => x.id !== inv.id) }));
      if (accept) {
        const { forceSync } = await import('@/lib/sync');
        await forceSync();
        switchWorkspace(r.workspaceId);
        toast.success(`Welcome to ${inv.workspaceName}`);
        close();
      }
    } catch { toast.error('Couldn’t respond to the invite'); }
  };

  return (
    <>
      <button ref={btn} data-tour="ws-switch" className={`ws-switch ${anchor ? 'open' : ''}`} onClick={() => setAnchor(anchor ? null : btn.current)} aria-label="Switch workspace">
        <WorkspaceLogo ws={active} />
        <span className="ws-switch-text">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span key={activeId ?? 'personal'} className="ws-switch-name"
              initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22, ease: EASE }}>
              {active?.name ?? 'Personal'}
            </motion.span>
          </AnimatePresence>
        </span>
        {invites.length > 0 && <span className="ws-invite-dot" aria-label={`${invites.length} pending invites`} />}
        <ChevronsUpDown size={14} className="ws-switch-chev" />
      </button>
      <Popover open={!!anchor} anchor={anchor} onClose={close} placement="bottom-start" width={290} className="ws-menu-pop">
        <div className="ws-menu">
          <div className="ws-menu-section">Workspaces{workspaces.length > 1 && <span className="ws-menu-hint">Drag or Alt ↑↓ to reorder</span>}</div>
          <WsRow label="Personal" sub="Your private spaces" logo={<WorkspaceLogo ws={null} size={28} />} active={!activeId} hint="Ctrl 1" onClick={() => { switchWorkspace(null); close(); }} />
          {workspaces.map((w, i) => (
            <WsRow key={w.id} id={w.id} label={w.name} sub={roleLabel(roles[w.id])} logo={<WorkspaceLogo ws={w} size={28} />} active={activeId === w.id}
              hint={i < 8 ? `Ctrl ${i + 2}` : undefined} onClick={() => { switchWorkspace(w.id); close(); }}
              reorder={workspaces.length > 1 ? {
                onDrop: (d, t, pos) => void setWorkspaceOrder(moveInList(workspaces.map((x) => x.id), d, t, pos)),
                onStep: (dir) => { const ids = workspaces.map((x) => x.id); const n = stepInList(ids, ids, w.id, dir); if (n) void setWorkspaceOrder(n); },
              } : undefined} />
          ))}
          {invites.length > 0 && (
            <>
              <div className="ws-menu-section">Invitations <span className="ws-badge">{invites.length}</span></div>
              {invites.map((inv) => (
                <div key={inv.id} className="ws-invite">
                  <span className="ws-logo" style={{ width: 28, height: 28, borderRadius: 8 }}><IconView icon={inv.workspaceIcon} size={17} fallback={Building2} /></span>
                  <span className="ws-invite-text"><b>{inv.workspaceName}</b><span>from {inv.invitedBy.name}</span></span>
                  <button className="ws-invite-icon" aria-label="Decline" title="Decline" onClick={() => void respond(inv, false)}><X size={13} /></button>
                  <button className="ws-invite-btn" onClick={() => void respond(inv, true)}>Accept</button>
                </div>
              ))}
            </>
          )}
          <div className="mono-menu-sep" />
          {activeId && (
            <button className="ws-action" onClick={() => { close(); navigate({ name: 'workspace', id: activeId }); }}><Settings2 size={15} /> Workspace settings</button>
          )}
          <button className="ws-action" disabled={!cloud} onClick={() => { close(); setUi({ createWorkspaceOpen: true }); }}><Plus size={15} /> Create workspace{!cloud && <span className="ws-action-hint">Cloud only</span>}</button>
          <button className="ws-action" disabled={!cloud} onClick={() => { close(); setUi({ joinWorkspaceOpen: true }); }}><KeyRound size={15} /> Join workspace</button>
        </div>
      </Popover>
    </>
  );
}

function roleLabel(r: string | undefined) {
  return r ? r[0]!.toUpperCase() + r.slice(1) : 'Member';
}

function WsRow({ id, label, sub, logo, active, hint, onClick, reorder }: {
  id?: string; label: string; sub: string; logo: ReactNode; active: boolean; hint?: string; onClick: () => void;
  /** Drag (pointer) and Alt+↑/↓ reordering; the user's order is saved to their settings. */
  reorder?: { onDrop: (dragId: string, targetId: string, pos: ReorderPos) => void; onStep: (dir: -1 | 1) => void };
}) {
  const drag = useReorderRow(GROUP, id ?? '');
  return (
    <motion.button
      layout={reorder ? 'position' : false} transition={{ layout: { duration: 0.2, ease: EASE } }}
      className={`ws-row ${active ? 'active' : ''} ${reorder ? `ws-row-sortable ${drag}` : ''}`} onClick={onClick}
      {...(reorder && id ? {
        'data-reorder-group': GROUP, 'data-reorder-id': id, 'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
        onPointerDown: (e: React.PointerEvent) => beginReorder(e, { group: GROUP, id, onDrop: reorder.onDrop }),
        onKeyDown: (e: React.KeyboardEvent) => { reorderKey(e, GROUP, id, reorder.onStep); },
      } : {})}
    >
      {logo}
      <span className="ws-row-text"><span className="ws-row-name">{label}</span><span className="ws-row-sub">{sub}</span></span>
      {active ? <Check size={14} strokeWidth={2.2} /> : hint ? <Kbd>{hint}</Kbd> : null}
    </motion.button>
  );
}
const GROUP = 'workspaces';

/** Sidebar body that crossfades + slides when the active workspace changes. */
export function WorkspaceScoped({ children }: { children: ReactNode }) {
  const id = useActiveWorkspaceId() ?? 'personal';
  return (
    <div className="sb-scroll">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div key={id}
          initial={{ opacity: 0, transform: 'translateX(14px)' }} animate={{ opacity: 1, transform: 'translateX(0px)' }}
          exit={{ opacity: 0, transform: 'translateX(-14px)', transition: { duration: 0.16 } }} transition={{ duration: 0.32, ease: EASE }}>
          {children}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
