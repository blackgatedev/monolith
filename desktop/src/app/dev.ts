// DEV ONLY: window.__mnDev helpers to fake AI sessions, notifications, workspaces and devices for
// visual QA. Loaded from App only when import.meta.env.DEV, so it never ships in production builds.
import type { AiSession, AppNotification, DeviceActivity, PageRecord, WorkspaceMember, WorkspaceRecord } from '@monolith/shared';
import { defaultHome, newId } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { devicesApi, workspacesApi } from '@/lib/api';
import { useSyncStore } from '@/lib/sync';
import { getState, mutateMany, navigate, openSettings, selectSpaces, setUi, switchWorkspace } from '@/store';
import { endAiSession, recordLocalAiSession, setAiLastActive, upsertAiSessions } from '@/store/ai';
import { pushNotification } from '@/store/notifications';
import { setActivities, setCurrentDeviceId, useDevices } from '@/store/devices';

const people = [
  { id: 'u-john', name: 'John Shah' }, { id: 'u-maya', name: 'Maya Chen' }, { id: 'u-leo', name: 'Leo Park' }, { id: 'u-ines', name: 'Inès Moreau' },
];

function firstRow(): PageRecord | undefined {
  for (const r of getState().records.values()) {
    if (r.type !== 'page' || r.deleted || !r.parentId) continue;
    const p = getState().records.get(r.parentId);
    if (p?.type === 'page' && p.kind === 'database') return r;
  }
}
function rows(): PageRecord[] {
  const out: PageRecord[] = [];
  for (const r of getState().records.values()) {
    if (r.type !== 'page' || r.deleted || !r.parentId) continue;
    const p = getState().records.get(r.parentId);
    if (p?.type === 'page' && p.kind === 'database') out.push(r);
  }
  return out;
}

function aiSession(o: Partial<AiSession> = {}): AiSession {
  const who = people[Math.floor(Math.random() * people.length)]!;
  const row = o.pageId === undefined ? firstRow() : undefined;
  const now = Date.now();
  const s: AiSession = {
    id: newId(), userId: who.id, userName: who.name, userAvatarAssetId: null, agent: 'claude-code', agentLabel: 'Claude Code',
    model: 'claude-opus-5-5', status: 'Writing tests for the auth refresh flow', task: 'Fix: login loops on expired token (BUG-12)',
    pageId: row?.id ?? null, spaceId: row?.spaceId ?? null, workspaceId: getState().records.get(`settings:${getState().session?.user.id}`) ? (getState().records.get(`settings:${getState().session?.user.id}`) as { activeWorkspaceId?: string | null }).activeWorkspaceId ?? null : null,
    project: 'monolith', branch: 'fix/token-refresh', phase: 'working', progress: 0.42, steps: 7, startedAt: now - 12 * 60_000 - 3000, updatedAt: now,
    endedAt: null, outcome: null, summary: null, ...o,
  };
  upsertAiSessions([s]);
  return s;
}

const STATUSES = ['Reading the auth middleware', 'Writing tests for the auth refresh flow', 'Running the test suite', 'Fixing a race in token rotation', 'Updating the changelog'];

let deliverNext = true;
function notify(kind: AppNotification['kind'] = 'ai.finished', o: Partial<AppNotification> = {}) {
  const who = people[0]!;
  const base: Record<string, Partial<AppNotification>> = {
    'ai.finished': { title: 'John’s Claude Code finished', body: 'Fix login loop → Implemented · untested · 14m', actor: { userId: who.id, name: who.name, avatarAssetId: null, agent: 'claude-code' } },
    'ai.started': { title: 'Maya’s Codex started', body: 'Migrate billing webhooks to v2', actor: { userId: 'u-maya', name: 'Maya Chen', avatarAssetId: null, agent: 'codex' } },
    mention: { title: 'Leo mentioned you', body: '“@you can you sanity-check the onboarding copy?” · Launch plan', actor: { userId: 'u-leo', name: 'Leo Park', avatarAssetId: null } },
    'task.assigned': { title: 'Assigned to you', body: 'Ship onboarding flow · Tasks', actor: { userId: 'u-ines', name: 'Inès Moreau', avatarAssetId: null } },
    'workspace.joinRequest': { title: 'Sam wants to join Blackgate', body: 'sam@blackgate.com · “Joining the platform team”', actor: { userId: 'u-sam', name: 'Sam Rivera', avatarAssetId: null } },
  };
  const n: AppNotification = {
    id: newId(), userId: getState().session?.user.id ?? 'local', kind, title: '', body: '', icon: null, actor: null, target: null,
    createdAt: Date.now(), readAt: null, ...base[kind], ...o,
  };
  pushNotification(n, { deliver: deliverNext });
  return n;
}

async function workspace(name = 'Blackgate') {
  const uid = getState().session?.user.id ?? 'local';
  const id = `ws-${name.toLowerCase()}`;
  const now = Date.now();
  const ws: WorkspaceRecord = {
    id, type: 'workspace', spaceId: `ws:${id}`, createdAt: now, updatedAt: now, createdBy: uid, updatedBy: uid, deleted: false, seq: 1,
    name, description: 'Platform, product and research.', icon: { type: 'lucide', name: 'Hexagon' }, banner: { type: 'preset', name: 'monolith' }, ownerId: uid,
    inviteCode: 'BLKG-7Q2M', requireApproval: true, defaultRole: 'member', defaultHome: null, openSpaceRole: 'editor',
  };
  await bridge.db.applyRemote([ws]);
  useSyncStore.setState((s) => ({ wsRoles: { ...s.wsRoles, [id]: 'owner' } }));
  const mk = (n: string, icon: string, visibility: 'open' | 'restricted' | 'private') => ({
    id: `sp-${n.toLowerCase()}`, type: 'space' as const, spaceId: `sp-${n.toLowerCase()}`, createdAt: now, updatedAt: now, createdBy: uid, updatedBy: uid,
    deleted: false, seq: 1, name: n, description: '', icon: { type: 'lucide' as const, name: icon }, banner: null, storage: 'cloud' as const, ownerId: uid,
    inviteCode: null, requireApproval: true, sortKey: n, workspaceId: id, visibility,
  });
  const spaces = [mk('Engineering', 'Cpu', 'open'), mk('Product', 'Compass', 'open'), mk('Leadership', 'Lock', 'private')];
  await bridge.db.applyRemote(spaces);
  const members: WorkspaceMember[] = [
    { workspaceId: id, userId: uid, role: 'owner', joinedAt: now - 90 * 86_400_000, user: { id: uid, name: getState().session?.user.name ?? 'You', username: 'you', avatarAssetId: null, email: 'you@blackgate.com' } },
    ...people.map((p, i) => ({ workspaceId: id, userId: p.id, role: (i === 0 ? 'admin' : i === 3 ? 'guest' : 'member') as WorkspaceMember['role'], joinedAt: now - (30 - i * 5) * 86_400_000, user: { id: p.id, name: p.name, username: p.name.split(' ')[0]!.toLowerCase(), avatarAssetId: null, email: `${p.name.split(' ')[0]!.toLowerCase()}@blackgate.com` } })),
  ];
  Object.assign(workspacesApi, {
    members: async () => members,
    requests: async () => [{ workspaceId: id, spaceId: id, userId: 'u-sam', message: 'Joining the platform team', createdAt: now - 3600_000, user: { id: 'u-sam', name: 'Sam Rivera', username: 'sam', avatarAssetId: null } }],
    spaces: async () => ({ spaces: [...spaces, mk('Research', 'FlaskConical', 'restricted'), mk('Design', 'PenTool', 'open')], memberOf: spaces.map((s) => s.id) }),
    setRole: async (_: string, userId: string, role: WorkspaceMember['role']) => ({ ...members.find((m) => m.userId === userId)!, role }),
  });
  useSyncStore.setState({ invites: [{ id: 'inv-1', workspaceId: 'ws-north', workspaceName: 'Northwind Labs', workspaceIcon: { type: 'emoji', value: '🧭' }, invitedBy: { id: 'u-maya', name: 'Maya Chen', username: 'maya' }, role: 'member', createdAt: now }] });
  return ws;
}

function devices() {
  const row = firstRow() ?? [...getState().records.values()].find((r): r is PageRecord => r.type === 'page' && !r.deleted);
  setCurrentDeviceId('dev-this');
  const act: DeviceActivity = {
    deviceId: 'dev-laptop', deviceName: 'John’s Laptop', platform: 'windows', route: row ? { name: 'page', id: row.id } : null,
    pageTitle: row?.title ?? 'Fix login loop', pageIcon: row?.icon ?? null, workspaceId: null, scrollRatio: 0.3, selection: null, viewId: null,
    editing: true, focused: false, at: Date.now() - 2 * 60_000,
  };
  setActivities([act, { ...act, deviceId: 'dev-this', deviceName: 'Desktop', at: Date.now() - 10 * 60_000 }]);
  Object.assign(devicesApi, {
    list: async () => [
      { id: 'dev-this', name: 'Studio Desktop', platform: 'windows', appVersion: '0.2.0', createdAt: Date.now() - 40 * 86_400_000, lastSeenAt: Date.now(), online: true, current: true },
      { id: 'dev-laptop', name: 'John’s Laptop', platform: 'windows', appVersion: '0.2.0', createdAt: Date.now() - 20 * 86_400_000, lastSeenAt: Date.now() - 120_000, online: true, current: false },
      { id: 'dev-web', name: 'Chrome on MacBook', platform: 'web', appVersion: '0.2.0', createdAt: Date.now() - 3 * 86_400_000, lastSeenAt: Date.now() - 2 * 86_400_000, online: false, current: false },
    ],
  });
  useDevices.setState({ offer: act });
}

// ── Profile pictures for visual QA ──────────────────────────────────────────
const avatarIds: Record<string, string> = {};
async function avatarPng(seed: number): Promise<Uint8Array> {
  const c = document.createElement('canvas');
  c.width = c.height = 96;
  const g = c.getContext('2d')!;
  const hue = (seed * 67) % 360;
  const bg = g.createLinearGradient(0, 0, 96, 96);
  bg.addColorStop(0, `hsl(${hue} 45% 62%)`); bg.addColorStop(1, `hsl(${(hue + 40) % 360} 40% 30%)`);
  g.fillStyle = bg; g.fillRect(0, 0, 96, 96);
  g.fillStyle = `hsl(${hue} 30% 88%)`;
  g.beginPath(); g.arc(48, 38, 17, 0, Math.PI * 2); g.fill(); // head
  g.beginPath(); g.ellipse(48, 96, 34, 30, 0, Math.PI, 0); g.fill(); // shoulders
  const blob = await new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}
/**
 * Give the dev people (and me) uploaded pictures. Coworkers' pictures arrive the way they do in production:
 * as WS `profile` events into the people cache. Snapshots (AI sessions, notifications) keep `null` on purpose,
 * so the live resolution by user id is what shows the picture.
 */
async function avatars(opts: { skip?: string[] } = {}) {
  const me = getState().session;
  const list = [...people, { id: 'u-sam', name: 'Sam Rivera' }, ...(me ? [{ id: me.user.id, name: me.user.name }] : [])];
  let i = 1;
  for (const p of list) {
    i++;
    if (opts.skip?.includes(p.id)) continue;
    const id = avatarIds[p.id] ?? `av-${p.id}`;
    await bridge.assets.put({ spaceId: `user:${p.id}`, name: 'avatar.png', mime: 'image/png', bytes: await avatarPng(i), id });
    avatarIds[p.id] = id;
    if (me && p.id === me.user.id) { const { setSession } = await import('@/store'); await setSession({ ...me, user: { ...me.user, avatarAssetId: id } }); }
    else window.dispatchEvent(new CustomEvent('monolith:profile', { detail: { id: p.id, name: p.name, username: p.name.split(' ')[0]!.toLowerCase(), avatarAssetId: id } }));
  }
  return avatarIds;
}
/** Assign the dev people to the first database's person property (board / table assignee chips). */
async function assignPeople() {
  const db = [...getState().records.values()].find((r): r is PageRecord => r.type === 'page' && !r.deleted && r.kind === 'database' && !!r.database?.properties.some((p) => p.type === 'person'));
  if (!db) return null;
  const prop = db.database!.properties.find((p) => p.type === 'person')!;
  const me = getState().session?.user.id;
  const ids = [...people.map((p) => p.id), ...(me ? [me] : [])];
  const rs = [...getState().records.values()].filter((r): r is PageRecord => r.type === 'page' && !r.deleted && r.parentId === db.id);
  await mutateMany(rs.map((r, k) => ({ type: 'page', id: r.id, spaceId: r.spaceId, patch: { props: { ...r.props, [prop.id]: k % 3 === 2 ? [ids[k % ids.length]!, ids[(k + 1) % ids.length]!] : [ids[k % ids.length]!] } } })));
  return db.id;
}

async function demo() {
  await workspace();
  await avatars({ skip: ['u-ines'] }); // Inès has no picture: initials fallback
  const rs = rows();
  aiSession({
    pageId: rs[0]?.id ?? null, spaceId: rs[0]?.spaceId ?? null, workspaceId: null,
    detail: 'Fix: login loops on expired token (BUG-12)\nWhen the refresh token expires while the app is in the background, the next request gets a 401, the refresh call races the retry and the user ends up on the login screen in a loop.\n\nRepro: sign in as …, wait for the token to expire, resume. Make the refresh single-flight, add a test for the race, and keep the session if the refresh succeeds.',
  });
  aiSession({ pageId: rs[1]?.id ?? null, spaceId: rs[1]?.spaceId ?? null, workspaceId: null, userName: 'Maya Chen', userId: 'u-maya', agent: 'codex', agentLabel: 'Codex', model: 'gpt-5.5-codex', status: 'Running the test suite', task: 'Migrate billing webhooks to v2', phase: 'testing', progress: 0.78, branch: 'feat/webhooks-v2', startedAt: Date.now() - 31 * 60_000 });
  const ended = aiSession({ pageId: rs[2]?.id ?? null, workspaceId: null, userName: 'Leo Park', userId: 'u-leo', task: 'Draft onboarding emails', status: '', startedAt: Date.now() - 20 * 60_000 });
  endAiSession(ended.id, 'implemented_untested', 'Wrote 4 emails and a test plan; not sent yet');
  // history: John's Claude Code worked on row 3 earlier; Inès's Cursor yesterday
  const h = (o: Partial<AiSession>): AiSession => ({ ...aiSession({ pageId: rs[3]?.id ?? null, spaceId: rs[3]?.spaceId ?? null, workspaceId: null, ...o }) });
  const a1 = h({ userName: 'John Shah', userId: 'u-john', task: 'Add passport renewal checklist', startedAt: Date.now() - 3.4 * 3600_000 });
  const e1 = endAiSession(a1.id, 'implemented_untested', 'Checklist added with 6 steps; links not verified')!;
  const e1b = { ...e1, endedAt: Date.now() - 3 * 3600_000, updatedAt: Date.now() - 3 * 3600_000 };
  const a2 = h({ userName: 'Inès Moreau', userId: 'u-ines', agent: 'cursor', agentLabel: 'Cursor', model: 'claude-sonnet-5-0', task: 'Research renewal office hours', startedAt: Date.now() - 27 * 3600_000 });
  const e2 = endAiSession(a2.id, 'done', 'Office open 9–4 on weekdays; booked a slot reminder')!;
  const e2b = { ...e2, endedAt: Date.now() - 26 * 3600_000, updatedAt: Date.now() - 26 * 3600_000 };
  upsertAiSessions([e1b, e2b]);
  recordLocalAiSession(e1b); recordLocalAiSession(e2b);
  setAiLastActive([{ userId: 'u-sam', userName: 'Sam Rivera', userAvatarAssetId: null, agent: 'gemini-cli', agentLabel: 'Gemini CLI', model: 'gemini-3-pro', active: false, sessionId: 'x', lastActiveAt: Date.now() - 2 * 86_400_000, task: 'Summarize Q3 research notes', status: '', pageId: null, pageTitle: null, spaceId: null, workspaceId: null, outcome: 'bugged', summary: 'Hit a rate limit halfway through' }]);
  useAiStoreClear(e1b.id, e2b.id);
  deliverNext = false; notify('mention'); notify('task.assigned', { readAt: Date.now() }); notify('workspace.joinRequest');
  notify('ai.started', { createdAt: Date.now() - 30 * 3600_000, readAt: Date.now() });
  deliverNext = true; notify('ai.finished');
}

const api = {
  aiSession, notify, workspace, devices, demo, avatars, assignPeople, endAi: endAiSession,
  /** cycle the status line on all active sessions (to see the animation) */
  tick() {
    const st = (window as unknown as { __mnAi?: number }).__mnAi = (((window as unknown as { __mnAi?: number }).__mnAi ?? 0) + 1);
    const { useAiStore } = require_ai();
    upsertAiSessions(Object.values(useAiStore.getState().sessions).filter((s) => !s.endedAt).map((s) => ({ ...s, status: STATUSES[st % STATUSES.length]!, updatedAt: Date.now(), progress: Math.min(1, (s.progress ?? 0) + 0.1) })));
  },
  go: navigate, switchWorkspace,
  /** The live store (a module imported again from the console is a second copy after a hot update). */
  getState, setUi, openSettings, bridge,
  openDb() { const p = [...getState().records.values()].find((r) => r.type === 'page' && !r.deleted && r.kind === 'database'); if (p) navigate({ name: 'page', id: p.id }); },
  openRow(i = 0) { const r = rows()[i]; if (r) navigate({ name: 'page', id: r.id }); },
  openWorkspace(tab?: string) { navigate({ name: 'workspace', id: 'ws-blackgate', tab: tab as never }); },
  setView(type: string) {
    const p = [...getState().records.values()].find((r): r is PageRecord => r.type === 'page' && !r.deleted && r.kind === 'database');
    const v = p?.database?.views.find((x) => x.type === type);
    if (p && v) void mutateMany([{ type: 'page', id: p.id, spaceId: p.spaceId, patch: { database: { ...p.database!, activeViewId: v.id } } }]);
  }, selectSpaces: () => selectSpaces(getState()), mutateMany, defaultHome,
};
import * as aiMod from '@/store/ai';
function require_ai() { return aiMod; }
/** keep history sessions out of the 'recently finished' list (they're older than 10 min) */
function useAiStoreClear(...ids: string[]) { aiMod.useAiStore.setState((st) => { const sessions = { ...st.sessions }; for (const id of ids) delete sessions[id]; return { sessions }; }); }

(window as unknown as { __mnDev: typeof api }).__mnDev = api;
console.info('[monolith] dev helpers on window.__mnDev');
