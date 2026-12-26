// Workspace → Features: owner/admin feature toggles (WorkspaceRecord.features). Members see the same list
// read-only. Toggles are optimistic (a field patch on the workspace record, merged per key on the server).
import { memo } from 'react';
import { motion } from 'motion/react';
import {
  Activity, PenLine, MousePointer2, LayoutGrid, Database, LayoutTemplate, KeyRound, UserPlus, FileDown, Cloud, MessagesSquare, CalendarSync, ShieldCheck, Lock, Gamepad2,
} from 'lucide-react';
import type { WorkspaceFeature, WorkspaceRecord, WorkspaceRole } from '@monolith/shared';
import { WORKSPACE_FEATURES, workspaceFeatureOn } from '@monolith/shared';
import { mutate } from '@/store';
import { Switch } from '@/ui/Switch';
import { Tooltip } from '@/ui/Tooltip';
import { confirm } from '@/ui/Modal';
import { toast } from '@/ui/Toast';
import { GithubIcon } from '@/integrations/github/icon';
import { CAN } from '@/lib/platform';

type IconC = React.ComponentType<{ size?: number; strokeWidth?: number }>;
interface Meta { title: string; body: string; icon: IconC; risky?: { title: string; body: string; confirm: string } }

const META: Record<WorkspaceFeature, Meta> = {
  aiPresence: {
    title: 'AI agent activity', body: 'Show which AI agents are working in this workspace, and on what.', icon: Activity,
    risky: { title: 'Hide AI agent activity?', body: 'People stop seeing what AI agents are doing here. Each person still sees their own.', confirm: 'Hide activity' },
  },
  aiEdits: {
    title: 'AI tools can edit', body: 'Members’ AI tools (MCP) can create and change content. Off makes them read-only here.', icon: PenLine,
    risky: { title: 'Make AI tools read-only?', body: 'Members’ AI assistants can still read and search, but every write in this workspace is refused.', confirm: 'Make read-only' },
  },
  liveCursors: { title: 'Live cursors', body: 'Show collaborators’ carets and who’s on a page while editing together.', icon: MousePointer2 },
  memberSpaces: { title: 'Members create spaces', body: 'Members can start new spaces. Off: only owners and admins can.', icon: LayoutGrid },
  memberDatabases: { title: 'Members create databases', body: 'Members can add and delete databases in workspace spaces.', icon: Database },
  memberTemplates: { title: 'Members save templates', body: 'Members can save pages to the workspace’s template gallery.', icon: LayoutTemplate },
  inviteCode: { title: 'Invite code', body: 'Anyone with the code can join, or ask to. Off: people join by invite only.', icon: KeyRound },
  memberInvites: { title: 'Members invite people', body: 'Members can invite others as members or guests.', icon: UserPlus },
  export: {
    title: 'Export', body: 'Members can export pages to Markdown, Word and PDF.', icon: FileDown,
    risky: { title: 'Turn off export for members?', body: 'Members can no longer save workspace pages as Markdown, Word or PDF files. Owners and admins still can.', confirm: 'Turn off export' },
  },
  github: { title: 'GitHub', body: 'The GitHub panel while this workspace is open.', icon: GithubIcon },
  onedrive: { title: 'OneDrive & SharePoint', body: 'Open and sync files from OneDrive and SharePoint.', icon: Cloud },
  discord: { title: 'Discord', body: 'The Discord panel while this workspace is open.', icon: MessagesSquare },
  calendarFeeds: { title: 'Calendar feeds', body: 'Google Calendar and ICS subscriptions can sync into this workspace’s databases.', icon: CalendarSync },
  roblox: { title: 'Roblox analytics', body: 'Members can see analytics, insights and alerts for Roblox games shared with this workspace.', icon: Gamepad2 },
};

const GROUPS: { title: string; ids: WorkspaceFeature[] }[] = [
  { title: 'AI agents', ids: ['aiPresence', 'aiEdits'] },
  { title: 'Collaboration', ids: ['liveCursors', 'memberSpaces', 'memberDatabases', 'memberTemplates'] },
  { title: 'People', ids: ['inviteCode', 'memberInvites'] },
  { title: 'Data', ids: ['export'] },
  { title: 'Integrations', ids: ['github', 'onedrive', 'discord', 'calendarFeeds', 'roblox'] },
];

const EXEMPT = new Set<WorkspaceFeature>(WORKSPACE_FEATURES.filter((f) => f.admins).map((f) => f.id));
const EASE = [0.22, 1, 0.36, 1] as const;

export function WorkspaceFeatures({ ws, role }: { ws: WorkspaceRecord; role: WorkspaceRole }) {
  const admin = role === 'owner' || role === 'admin';
  const toggle = async (f: WorkspaceFeature, v: boolean) => {
    const risky = META[f].risky;
    if (!v && risky && !(await confirm({ title: risky.title, body: risky.body, confirm: risky.confirm, danger: true }))) return;
    try {
      // Only the changed key differs from what we read: the server merges it with other admins' toggles.
      await mutate('workspace', ws.id, ws.spaceId, { features: { ...(ws.features ?? {}), [f]: v } });
      toast.success(`${META[f].title} ${v ? 'on' : 'off'} for ${ws.name}`, { duration: 1800 });
    } catch {
      toast.error('Couldn’t change that setting');
    }
  };
  return (
    <div className="wsf">
      <div className={`wsf-banner ${admin ? '' : 'readonly'}`}>
        {admin ? <ShieldCheck size={15} strokeWidth={1.7} /> : <Lock size={14} strokeWidth={1.7} />}
        <span>{admin
          ? 'Choose what people can use in this workspace. Changes apply to everyone right away.'
          : 'Managed by admins. This is what’s turned on in this workspace.'}</span>
      </div>
      {GROUPS.map((g, gi) => (
        <motion.section key={g.title} className="wsf-group" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.32, ease: EASE, delay: gi * 0.04 }}>
          <div className="wsf-group-title">{g.title}</div>
          <div className="wsf-list">
            {g.ids.filter((f) => (CAN.discord || f !== 'discord') && (CAN.onedrive || f !== 'onedrive')).map((f) => <FeatureRow key={f} f={f} on={workspaceFeatureOn(ws, f)} admin={admin} onChange={(v) => void toggle(f, v)} />)}
          </div>
        </motion.section>
      ))}
    </div>
  );
}

const FeatureRow = memo(function FeatureRow({ f, on, admin, onChange }: { f: WorkspaceFeature; on: boolean; admin: boolean; onChange: (v: boolean) => void }) {
  const m = META[f];
  const I = m.icon;
  const sw = <Switch checked={on} disabled={!admin} onChange={onChange} label={m.title} />;
  return (
    <div className={`wsf-row ${on ? '' : 'off'}`}>
      <span className="wsf-icon"><I size={15} strokeWidth={1.6} /></span>
      <div className="wsf-text">
        <div className="wsf-title">
          {m.title}
          {EXEMPT.has(f) && !on && <span className="wsf-tag">Admins exempt</span>}
        </div>
        <div className="wsf-body">{m.body}</div>
      </div>
      {admin ? sw : <Tooltip content="Managed by admins"><span>{sw}</span></Tooltip>}
    </div>
  );
});
