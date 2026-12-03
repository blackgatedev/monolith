// The demo tour: controller (start / step / pause / skip / end) and the scene scripts.
import type { AiSession, AppNotification, DeviceActivity, ID, PageRecord, SettingsRecord, WorkspaceRecord } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { getState, navigate, selectActiveWorkspaceId, selectSettings, setUi, switchWorkspace } from '@/store';
import { endAiSession, setAiLastActive, upsertAiSessions, useAiStore } from '@/store/ai';
import { pushNotification } from '@/store/notifications';
import { setActivities, setCurrentDeviceId, useDevices } from '@/store/devices';
import {
  beat, bumpToken, byText, camera, caption, clearNotes, clickOn, currentToken, cursor, escape, exactText, feature, find, hover, keycap, markSceneStart, note, q,
  raise, reduced, setTour, spot, TourAbort, type, until, useTour, wait,
} from './engine';
import { DEMO, PEOPLE, allDemoRecords, firstName, me, pageRecords, spaceRecords, workspaceHome, workspaceRecord } from './demoData';
import { dropMemory, enterSandbox, exitSandbox, ingestMemory, inSandbox, setCreateWorkspaceHook, setDemoMembers, showTourDesktopNotice } from './sandbox';
import { keys, MAC_WINDOW } from '@/lib/platform';

export const TOUR_SEEN_KEY = 'onboarding.tourSeen';

// ── State helpers (all memory-only while sandboxed) ─────────────────────────
const rec = <T,>(id: ID) => getState().records.get(id) as T | undefined;
function patchMemory(id: ID, patch: object) { const r = getState().records.get(id); if (r) ingestMemory([{ ...r, ...patch, updatedAt: Date.now() } as never]); }
function setStatus(rowId: ID, status: string) {
  const r = rec<PageRecord>(rowId);
  if (r) patchMemory(rowId, { props: { ...r.props, status } });
}
function setActiveWorkspace(id: ID | null) {
  const s = selectSettings(getState());
  if (s) patchMemory(s.id, { activeWorkspaceId: id } satisfies Partial<SettingsRecord>);
}
async function expandTree(ids: ID[]) {
  try {
    const { useTree } = await import('@/app/treeState');
    useTree.setState((s) => ({ expanded: { ...s.expanded, ...Object.fromEntries(ids.flatMap((i) => [[i, true as const], [`space:${i}`, true as const]])) } }));
  } catch { /* tree state moved */ }
}

/** Blackgate + spaces + pages present and active (for jumping straight to a later scene). */
async function ensureWorkspace() {
  if (!rec(DEMO.ws)) ingestMemory(allDemoRecords());
  else if (!rec(DEMO.sprint)) ingestMemory([...spaceRecords(), ...pageRecords()]);
  await expandTree([DEMO.eng, DEMO.design]);
  const s = selectSettings(getState());
  if (s) patchMemory(s.id, { activeWorkspaceId: DEMO.ws, pinned: [DEMO.sprint, DEMO.spec], recent: [DEMO.spec, DEMO.sprint, DEMO.cal, DEMO.brand, DEMO.swing].map((id, i) => ({ id, at: Date.now() - i * 2_400_000 })) });
}
function removeWorkspace() {
  const ids = [...getState().records.values()].filter((r) => r.id.startsWith('demo-')).map((r) => r.id);
  dropMemory(ids);
  setActiveWorkspace(null);
}

// ── AI fakes ────────────────────────────────────────────────────────────────
const CLAUDE = 'demo-ai-claude', CODEX = 'demo-ai-codex';
function aiSession(o: Partial<AiSession> & Pick<AiSession, 'id'>): AiSession {
  const now = Date.now();
  const m = me();
  const s: AiSession = {
    userId: m.id, userName: m.name, userAvatarAssetId: getState().session?.user.avatarAssetId ?? null, agent: 'claude-code', agentLabel: 'Claude Code',
    model: 'claude-opus-5-5', status: 'Reading the auth middleware', task: 'Fix: login loops on expired token', pageId: DEMO.rowLogin, spaceId: DEMO.eng,
    workspaceId: DEMO.ws, project: 'monolith', branch: 'fix/token-refresh', phase: 'working', progress: null, steps: 1, startedAt: now, updatedAt: now,
    endedAt: null, outcome: null, summary: null, ...o,
  };
  upsertAiSessions([s]);
  return s;
}
function aiStatus(id: ID, status: string, extra: Partial<AiSession> = {}) {
  const cur = useAiStore.getState().sessions[id];
  if (cur) upsertAiSessions([{ ...cur, status, steps: cur.steps + 1, updatedAt: Date.now(), ...extra }]);
}
function clearDemoAi() {
  useAiStore.setState((s) => {
    const sessions = { ...s.sessions };
    for (const k of Object.keys(sessions)) if (k.startsWith('demo-')) delete sessions[k];
    const lastActive = { ...s.lastActive };
    for (const [k, v] of Object.entries(lastActive)) if (v.workspaceId === DEMO.ws) delete lastActive[k];
    return { sessions, lastActive };
  });
}
function seedTeamHistory() {
  const now = Date.now();
  const entry = (p: (typeof PEOPLE)[number], agent: AiSession['agent'], agentLabel: string, model: string, minsAgo: number, task: string, pageId: ID, outcome: AiSession['outcome'], summary: string) => ({
    userId: p.userId, userName: p.name, userAvatarAssetId: null, agent, agentLabel, model, active: false, sessionId: `demo-la-${p.username}`,
    lastActiveAt: now - minsAgo * 60_000, task, status: '', pageId, pageTitle: rec<PageRecord>(pageId)?.title ?? null, spaceId: DEMO.eng, workspaceId: DEMO.ws, outcome, summary,
  });
  setAiLastActive([
    entry(PEOPLE[1], 'cursor', 'Cursor', 'gpt-5.5', 52, 'Command palette fuzzy ranking', DEMO.rowPalette, 'done', 'Ranked prefix matches first'),
    entry(PEOPLE[2], 'gemini-cli', 'Gemini CLI', 'gemini-3-pro', 140, 'Offline banner copy', 'demo-row-offline', 'implemented_untested', 'Drafted three variants'),
  ]);
}

let toastIds: number[] = [];
async function notifyFinished(minutes: number) {
  const first = firstName();
  const n: AppNotification = {
    id: `local-demo-${Date.now()}`, userId: me().id, kind: 'ai.finished', title: `${first}’s Claude Code finished`,
    body: `Fix login loop → Implemented – untested · ${minutes}m`, icon: null,
    actor: { userId: me().id, name: me().name, avatarAssetId: null, agent: 'claude-code' }, target: { pageId: DEMO.rowLogin }, createdAt: Date.now(), readAt: null,
  };
  pushNotification(n, { deliver: false });
  const { toast } = await import('@/ui/Toast');
  toastIds.push(toast.notice({ title: n.title, body: n.body, actorName: me().name, actorId: me().id, avatarAssetId: null, agentLabel: 'Claude Code', accent: 'ai' }));
  // A real Monolith desktop popup (bottom-right of the screen, over other apps). Desktop app only.
  return showTourDesktopNotice({ title: n.title, body: n.body, agentLabel: 'Claude Code', accent: 'ai', sound: true, durationMs: 12000 });
}

/** Navigate by clicking the sidebar row when it is there; otherwise navigate directly (beat degrades, never breaks). */
async function openFromSidebar(title: string, id: ID) {
  const el = await clickOn(byText('.sidebar .sb-row', title));
  if (!el || getState().route.name !== 'page' || (getState().route as { id: ID }).id !== id) navigate({ name: 'page', id });
}
function scroller() { return q(['.route:last-child .page.scroll', '.content .scroll']); }
async function smoothScroll(top: number) {
  const el = scroller();
  if (!el) return;
  el.scrollTo({ top, behavior: reduced() ? 'auto' : 'smooth' });
}

// ── Scenes ──────────────────────────────────────────────────────────────────
// Pacing rule: one change at a time, then hold 2.5–4 s on it with a callout.
interface Scene { id: string; est: number; prepare?: () => Promise<void> | void; run: () => Promise<void> }
const card = (id: ID) => `[data-card="${id}"]`;
const HOLD = 3200;

/** Wait until the page editor has rendered real content (the editor loads lazily). */
async function editorReady(min = 4, timeout = 7000) {
  return until(() => { const pm = document.querySelector('.route:last-child .ProseMirror'); return pm && pm.childElementCount >= min ? pm : null; }, timeout);
}

const scenes: Scene[] = [
  {
    id: 'welcome', est: 5200,
    prepare: () => { removeWorkspace(); clearDemoAi(); navigate({ name: 'home' }); },
    async run() {
      cursor.hide();
      setTour({ welcome: `Welcome to Monolith, ${firstName()}.` });
      await wait(3300);
      setTour({ welcome: null });
      await wait(1000);
      cursor.show(innerWidth * 0.5, innerHeight * 0.62);
    },
  },
  {
    id: 'create', est: 26000,
    prepare: () => { removeWorkspace(); clearDemoAi(); if (getState().route.name !== 'home') navigate({ name: 'home' }); },
    async run() {
      caption('1 · Create a workspace', 'A shared home for a team, with its own spaces, people and home screen.');
      await wait(1400);
      await beat('open switcher', async () => {
        const sw = await clickOn(['[data-tour="ws-switch"]', '.ws-switch']);
        if (!sw) { setUi({ createWorkspaceOpen: true }); return; }
        await wait(700);
        const btn = await cursor.moveTo(byText('.ws-action', 'Create workspace'));
        await wait(300);
        if (btn && !(btn as HTMLButtonElement).disabled) await cursor.click(btn);
        else { await cursor.click(null); escape(); setUi({ createWorkspaceOpen: true }); }
      });
      let created = false;
      if (await find('#ws-name', 2500)) {
        await beat('name', async () => {
          await wait(700);
          await clickOn('#ws-name');
          await type('#ws-name', 'Blackgate', { cps: 7 });
          await wait(900);
        });
        caption('1 · Create a workspace', 'Give it a logo and a banner. You can change both any time.');
        await beat('logo', async () => {
          if (!(await clickOn('.cs-icon'))) return;
          await wait(650);
          const tab = q(byText('.mono-picker-tab', /^\s*Icons?\s*$/));
          if (tab && !tab.classList.contains('active')) { await clickOn(tab); await wait(350); }
          if (await type('.mono-popover-picker .mono-picker-search input', 'hexagon', { cps: 10 })) await wait(600);
          await clickOn(['.mono-picker-cell[title="Hexagon"]', '.mono-picker-cell:not(.emoji)', '.mono-picker-cell']);
          await wait(500);
          if (q('.mono-popover-picker')) escape();
        });
        await beat('banner', async () => {
          if (!(await clickOn('.cs-banner-btn'))) return;
          await wait(800);
          await clickOn(() => document.querySelectorAll('.mono-banner-tile')[3] ?? document.querySelector('.mono-banner-tile'));
          await wait(700);
          if (q('.mono-popover-picker')) escape();
          await wait(900);
        });
        await beat('submit', async () => {
          setCreateWorkspaceHook((r) => workspaceRecord((r as WorkspaceRecord).icon, (r as WorkspaceRecord).banner, 'Blackgate'));
          const submit = await clickOn(['.create-space button[type="submit"]', byText('.mono-modal button', 'Create workspace')]);
          if (submit) created = !!(await until(() => selectActiveWorkspaceId(getState()) === DEMO.ws, 2500));
        });
        setCreateWorkspaceHook(null);
      }
      if (!created) {
        setUi({ createWorkspaceOpen: false });
        ingestMemory([workspaceRecord({ type: 'lucide', name: 'Hexagon' }, { type: 'preset', name: 'nebula' })]);
        switchWorkspace(DEMO.ws);
      }
      const ws = rec<WorkspaceRecord>(DEMO.ws)!;
      if (!ws.defaultHome) patchMemory(DEMO.ws, { defaultHome: workspaceHome(ws.banner) });
      await wait(900);
      document.documentElement.classList.add('tour-stagger');
      await expandTree([DEMO.eng, DEMO.design]);
      const pages = pageRecords();
      for (const sp of spaceRecords()) { ingestMemory([sp, ...pages.filter((p) => p.spaceId === sp.id)]); await wait(260); }
      await ensureWorkspace();
      caption('1 · Create a workspace', 'Blackgate is ready: Engineering, Design and Golf, each with its own pages and people.');
      await beat('spaces', () => feature(() => document.querySelector('.sidebar .space-row')?.closest('.sb-section'), 'Spaces in this workspace', { side: 'right', hold: HOLD, pad: 4 }));
      spot(null);
      document.documentElement.classList.remove('tour-stagger');
    },
  },
  {
    id: 'workspace', est: 26000,
    prepare: async () => { await ensureWorkspace(); clearDemoAi(); setStatus(DEMO.rowPalette, 's-doing'); setStatus(DEMO.rowBannerArt, 's-planned'); if (getState().route.name !== 'home') navigate({ name: 'home' }); },
    async run() {
      caption('2 · Your workspace', 'A home with your banner and widgets, and everything the team touched today.');
      await wait(1200);
      await beat('hero', async () => {
        await camera.focus('.hero', 1.06, { anchor: { x: 0.3, y: 0.65 } });
        await cursor.moveTo(['.hero-title', '.hero'], { anchor: { x: 0.2, y: 0.5 } });
        await wait(1600);
      });
      await beat('widgets', async () => {
        await camera.focus('.home-body', 1.05, { anchor: { x: 0.5, y: 0.25 } });
        await cursor.moveTo('.home-body', { anchor: { x: 0.72, y: 0.3 } });
        await wait(2000);
        await camera.reset();
      });
      caption('2 · Your workspace', 'Sprint 14 is a database. Board, table and calendar are views of it.');
      await beat('open board', async () => { await openFromSidebar('Sprint 14', DEMO.sprint); await find('.db-board', 3000); await wait(1400); });
      await beat('move cards', async () => {
        await camera.focus('.db-board', 1.06, { anchor: { x: 0.35, y: 0.25 } });
        if (await cursor.moveTo(card(DEMO.rowPalette))) { await wait(400); await cursor.click(null); }
        setStatus(DEMO.rowPalette, 's-review');
        await wait(2200);
        if (await cursor.moveTo(card(DEMO.rowBannerArt))) { await wait(400); await cursor.click(null); }
        setStatus(DEMO.rowBannerArt, 's-doing');
        await wait(2200);
      }, 10000);
      await beat('status columns', () => feature(exactText('.db-board', 'Implemented – untested'), 'Statuses include “Implemented – untested” and “– bugged”', { side: 'bottom', hold: HOLD }));
      spot(null);
      await camera.reset();
    },
  },
  {
    id: 'pages', est: 20000,
    prepare: async () => { await ensureWorkspace(); },
    async run() {
      caption('3 · Rich pages', 'Callouts, tables, todos, code, math and toggles, written together.');
      await beat('open spec', async () => { await openFromSidebar('Sync engine spec', DEMO.spec); await editorReady(); await wait(1600); }, 10000);
      await beat('scroll', async () => {
        await cursor.moveTo({ x: innerWidth * 0.66, y: innerHeight * 0.55 });
        for (const sel of ['.route:last-child .ProseMirror table', '.route:last-child .ProseMirror pre', '.route:last-child .ProseMirror [data-type="block-math"], .route:last-child .ProseMirror .mn-math', '.route:last-child .ProseMirror ul[data-type="taskList"]']) {
          const el = q(sel);
          if (!el) continue;
          const sc = scroller();
          if (sc) sc.scrollTo({ top: Math.max(0, sc.scrollTop + el.getBoundingClientRect().top - innerHeight * 0.32), behavior: reduced() ? 'auto' : 'smooth' });
          await wait(2300);
        }
      }, 14000);
      await smoothScroll(0);
      await wait(600);
      caption('3 · Rich pages', 'Calendars too: crits, launches and the Thursday golf league.');
      await beat('calendar', async () => { await openFromSidebar('Launch calendar', DEMO.cal); await wait(3000); });
    },
  },
  {
    id: 'ai', est: 48000,
    prepare: async () => { await ensureWorkspace(); clearDemoAi(); setStatus(DEMO.rowLogin, 's-todo'); setStatus(DEMO.rowWebhooks, 's-planned'); },
    async run() {
      const first = firstName();
      caption('4 · AI teammates', `${first}’s Claude Code picks up a bug straight from the board.`);
      await beat('board', async () => { await openFromSidebar('Sprint 14', DEMO.sprint); await find('.db-board', 3000); await wait(1200); });
      const started = Date.now() - 13 * 60_000 - 40_000;
      await beat('claim', async () => {
        await cursor.moveTo(card(DEMO.rowLogin), { anchor: { x: 0.8, y: 0.35 } });
        await wait(600);
        aiSession({ id: CLAUDE, startedAt: started, phase: 'starting', status: 'Claiming the task' });
        setStatus(DEMO.rowLogin, 's-doing');
        await wait(1200);
        await camera.focus(card(DEMO.rowLogin), 1.32, { anchor: { x: 0.5, y: 0.7 } });
      });
      await beat('working', () => feature(`${card(DEMO.rowLogin)} .ai-mini-status`, 'AI working on this task', { sub: 'Spark + spinning ring on the assignee', hold: HOLD }));
      await beat('hover card', async () => {
        const ind = await cursor.moveTo(`${card(DEMO.rowLogin)} .ai-row-ind`);
        if (!ind) return;
        hover(ind, true);
        const pop = await find('.ai-hovercard', 1500);
        await wait(300);
        if (pop) await feature('.ai-hovercard', 'Whose AI + model', { sub: 'Who it works for, the agent, the model and elapsed time', side: 'right', hold: 3600 });
        hover(ind, false);
        await wait(500);
      }, 10000);
      caption('4 · AI teammates', 'The status line streams what the agent is doing right now.');
      await beat('live status', async () => {
        spot(`${card(DEMO.rowLogin)} .ai-mini-status`, 6);
        note(`${card(DEMO.rowLogin)} .ai-mini-status`, 'Live status');
        for (const st of ['Reading the auth module…', 'Writing tests…', 'Running tests…']) { aiStatus(CLAUDE, st, { phase: st.startsWith('Running') ? 'testing' : 'working' }); await wait(2100); }
        clearNotes();
      }, 10000);
      spot(null);
      await camera.reset();
      caption('4 · AI teammates', 'Maya’s Codex starts on another card. The titlebar keeps count.');
      await beat('second agent', async () => {
        aiSession({ id: CODEX, userId: PEOPLE[0].userId, userName: PEOPLE[0].name, userAvatarAssetId: null, agent: 'codex', agentLabel: 'Codex', model: 'gpt-5.5-codex',
          status: 'Mapping v1 webhook handlers', task: 'Migrate billing webhooks to v2', pageId: DEMO.rowWebhooks, branch: 'feat/webhooks-v2', startedAt: Date.now() - 31 * 60_000 });
        setStatus(DEMO.rowWebhooks, 's-doing');
        await wait(900);
        await camera.focus(['[data-tour="ai-pill"]', '.ai-pill'], 1.3, { anchor: { x: 0.5, y: 0.5 } });
        await cursor.moveTo(['[data-tour="ai-pill"]', '.ai-pill']);
        await feature(['[data-tour="ai-pill"]', '.ai-pill'], 'AI agents in this workspace', { sub: '“2 agents” live right now', side: 'bottom', hold: HOLD });
        spot(null);
        await camera.reset();
      });
      caption('4 · AI teammates', 'Open the task: the page shows who is working on it, live.');
      await beat('page bar', async () => {
        await cursor.moveTo(card(DEMO.rowLogin));
        await cursor.click(null);
        navigate({ name: 'page', id: DEMO.rowLogin });
        await find('.ai-pagebar', 2500);
        await wait(900);
        await camera.focus('.ai-pagebar', 1.25, { anchor: { x: 0.5, y: 0.5 } });
        spot('.ai-pagebar', 6);
        note('.ai-pagebar', 'Presence bar', { sub: 'Agent, model, elapsed time and live status', side: 'bottom' });
        aiStatus(CLAUDE, 'Fixing a race in token rotation…');
        await wait(2400);
        aiStatus(CLAUDE, 'Updating the changelog…', { phase: 'finishing' });
        await wait(2000);
        clearNotes();
      }, 12000);
      caption('4 · AI teammates', 'Claude finishes and hands the task back to you.');
      await beat('finish', async () => {
        endAiSession(CLAUDE, 'implemented_untested', 'Backs off on 401 and shows a sign-in banner');
        await wait(700);
        spot('.ai-pagebar', 6);
        note('.ai-pagebar', 'Outcome', { sub: 'What the agent reports when it ends', side: 'bottom' });
        await wait(2800);
        clearNotes();
        spot(null);
        await camera.reset();
        setStatus(DEMO.rowLogin, 's-untested');
        await wait(600);
        const chip = exactText('.row-props', 'Implemented – untested');
        await camera.focus(chip, 1.3, { anchor: { x: 0.5, y: 0.5 } });
        await feature(chip, 'Implemented – untested', { sub: 'AI implemented it — waiting for you to verify', side: 'right', hold: 3600 });
        spot(null);
        await camera.reset();
      }, 16000);
    },
  },
  {
    id: 'notify', est: 22000,
    prepare: async () => {
      await ensureWorkspace();
      const s = useAiStore.getState().sessions;
      if (!s[CODEX]) aiSession({ id: CODEX, userId: PEOPLE[0].userId, userName: PEOPLE[0].name, agent: 'codex', agentLabel: 'Codex', model: 'gpt-5.5-codex', status: 'Running the webhook tests', task: 'Migrate billing webhooks to v2', pageId: DEMO.rowWebhooks, startedAt: Date.now() - 33 * 60_000 });
      if (!s[CLAUDE]) { aiSession({ id: CLAUDE, startedAt: Date.now() - 14 * 60_000 }); endAiSession(CLAUDE, 'implemented_untested', 'Backs off on 401 and shows a sign-in banner'); setStatus(DEMO.rowLogin, 's-untested'); }
      seedTeamHistory();
      if (getState().route.name !== 'page') navigate({ name: 'page', id: DEMO.rowLogin });
    },
    async run() {
      caption('5 · Notifications', 'When an agent finishes, you hear about it, even with Monolith in the background.');
      await wait(1000);
      await beat('toast', async () => {
        const desktop = notifyFinished(14);
        const t = await find('.mono-toaster .mono-toast-shell', 2000);
        await wait(900);
        if (!t) return;
        await cursor.moveTo(t, { anchor: { x: 0.35, y: 0.5 } });
        await feature(t, `${firstName()}’s Claude Code finished`, { sub: 'Task, outcome and how long it took', side: 'top', hold: 3400, pad: 6 });
        await feature('.mono-toaster .mono-toast-drain', 'Stays 30 s, then waits in your Inbox', { side: 'top', hold: 3000, pad: 4 });
        spot(null);
        if (await desktop) {
          caption('5 · Notifications', 'And on your desktop: this popup also appears over other apps, bottom-right of your screen.');
          await wait(4200);
        }
      }, 14000);
      caption('5 · Your AI team', 'Who is working, on what, and what they finished.');
      await beat('team', async () => {
        aiStatus(CODEX, 'Running the webhook tests', { phase: 'testing', progress: 0.7 });
        const pill = await clickOn(['[data-tour="ai-pill"]', '.ai-pill']);
        if (!pill) return;
        await find('.ai-popover', 1500);
        await wait(600);
        await feature('.ai-popover .ai-team', 'AI team: live and last active', { side: 'left', hold: 3800, pad: 4 });
        spot(null);
        escape();
        await wait(500);
      }, 12000);
    },
  },
  {
    id: 'search', est: 26000,
    prepare: async () => { await ensureWorkspace(); setUi({ searchOpen: false }); useDevices.setState({ offer: null }); navigate({ name: 'page', id: DEMO.spec }); },
    async run() {
      caption('6 · Search that forgives typos', `Press ${keys('Ctrl Space')} and type it however it comes out.`);
      await wait(1400);
      await beat('search', async () => {
        keycap(keys('Ctrl Space'));
        await wait(900);
        setUi({ searchOpen: true, paletteMode: 'all' });
        await wait(400);
        keycap(null);
        const input = await type(['.us-input input', '.palette-input input', '[cmdk-input]', '[role="dialog"] input[type="text"]'], 'lgoin lop', { cps: 6 });
        await wait(1200);
        const item = input ? await find(byText('[role="option"], [cmdk-item]', 'Login loops'), 2000) : null;
        if (item) {
          await cursor.moveTo(item);
          await feature(item, 'Found despite two typos', { side: 'right', hold: 2600, pad: 2 });
          await cursor.click(item);
          spot(null);
        }
      }, 14000);
      await wait(300);
      const r = getState().route;
      if (r.name !== 'page' || r.id !== DEMO.rowLogin) { setUi({ searchOpen: false }); navigate({ name: 'page', id: DEMO.rowLogin }); }
      await beat('flash', async () => {
        const title = await find('.page-title', 1500);
        if (!title) return;
        await wait(400);
        title.classList.add('tour-flash');
        setTimeout(() => title.classList.remove('tour-flash'), 1400);
        await wait(1800);
      });
      caption('6 · Pick up where you left off', `Continue from ${firstName()}’s Laptop, right where you were.`);
      await beat('handoff', async () => {
        raise(true);
        const spec = rec<PageRecord>(DEMO.spec);
        const act: DeviceActivity = {
          deviceId: 'demo-dev-laptop', deviceName: `${firstName()}’s Laptop`, platform: 'windows', route: { name: 'page', id: DEMO.spec },
          pageTitle: spec?.title ?? 'Sync engine spec', pageIcon: spec?.icon ?? null, workspaceId: DEMO.ws, scrollRatio: 0.45, selection: null, viewId: null,
          editing: true, focused: false, at: Date.now() - 2 * 60_000,
        };
        setActivities([act]);
        useDevices.setState({ offer: act });
        await wait(1200);
        await cursor.moveTo(['.continue-open', '.continue-card']);
        await feature('.continue-card', 'Handoff from your other device', { side: 'top', hold: 3000, pad: 4 });
        spot(null);
        useDevices.setState({ offer: null });
        await wait(500);
        raise(false);
      }, 10000);
      caption('6 · Always in sync', 'Saved on this device first, synced everywhere.');
      await beat('sync', async () => {
        await setSynced();
        await camera.focus(['[data-tour="sync-pill"]', '.sync-pill'], 1.3, { anchor: { x: 0.5, y: 0.5 } });
        await cursor.moveTo(['[data-tour="sync-pill"]', '.sync-pill']);
        await feature(['[data-tour="sync-pill"]', '.sync-pill'], 'Synced · just now', { side: 'bottom', hold: 2800 });
        spot(null);
        await camera.reset();
      });
    },
  },
  {
    id: 'outro', est: 60_000,
    prepare: () => { setUi({ searchOpen: false }); useDevices.setState({ offer: null }); },
    async run() {
      setTour({ caption: null });
      cursor.hide();
      await wait(300);
      setTour({ outro: true });
      for (;;) await wait(60_000);
    },
  },
];

async function setSynced() {
  try { const { useSyncStore } = await import('@/lib/sync'); useSyncStore.setState({ state: 'synced', lastSyncAt: Date.now(), pending: 0, error: null }); } catch { /* ignore */ }
}

// ── Controller ──────────────────────────────────────────────────────────────
let busy = false;
let keyHandler: ((e: KeyboardEvent) => void) | null = null;
let blockHandler: ((e: Event) => void) | null = null;

async function runFrom(i: number) {
  const tk = bumpToken();
  for (let s = i; s < scenes.length; s++) {
    if (tk !== currentToken()) return;
    const sc = scenes[s]!;
    setTour({ scene: s, outro: false, keycap: null, spot: null, notes: [], raised: false });
    markSceneStart(sc.est);
    try {
      await sc.prepare?.();
      // scene watchdog on top of the per-beat ones (the outro waits for the user, so it has none)
      if (sc.id === 'outro') await sc.run();
      else await beat(`scene ${sc.id}`, () => sc.run(), sc.est * 2 + 10_000);
    } catch (e) {
      if (e instanceof TourAbort) return;
      console.error('[tour] scene failed, continuing', sc.id, e);
    }
    setTour({ notes: [], spot: null });
  }
}

/** Close whatever transient UI a scene left open (modals, palette, popovers). */
function closeTransient() {
  setUi({ searchOpen: false, createWorkspaceOpen: false, joinWorkspaceOpen: false, createSpaceOpen: false, browseSpacesOpen: false, settingsOpen: false });
  if (document.querySelector('.mono-popover, .ai-popover, .ws-menu-pop, [data-popover]')) escape();
  setTour({ spot: null, notes: [], keycap: null, raised: false });
  document.documentElement.classList.remove('tour-stagger');
}

export function goToScene(i: number) {
  const st = useTour.getState();
  if (!st.running || st.closing) return;
  const n = Math.max(0, Math.min(scenes.length - 1, i));
  bumpToken();
  closeTransient();
  void camera.reset(400);
  setTour({ paused: false, welcome: null, outro: false });
  if (n > 0) cursor.show();
  setTimeout(() => void runFrom(n), 60);
}
export function togglePause() { const s = useTour.getState(); if (s.running && !s.outro) setTour({ paused: !s.paused }); }

export async function startDemoTour(): Promise<boolean> {
  if (busy || useTour.getState().running || inSandbox()) return false;
  if (!getState().session || !document.querySelector('.shell')) return false;
  busy = true;
  try {
    try { await bridge.kv.set(TOUR_SEEN_KEY, true); } catch { /* ignore */ }
    await enterSandbox();
    setDemoMembers([{ userId: me().id, name: me().name, username: getState().session?.user.username ?? 'you' }, ...PEOPLE]);
    toastIds = [];
    setCurrentDeviceId('demo-dev-this');
    setActivities([]);
    useDevices.setState({ offer: null });
    await setSynced();
    closeTransient();
    setTour({ running: true, closing: false, total: scenes.length, scene: 0, paused: false, caption: null, welcome: null, outro: false });
    installInput();
    void runFrom(0);
    return true;
  } catch (e) {
    console.error('[tour] failed to start', e);
    await exitSandbox();
    return false;
  } finally { busy = false; }
}

/** End (skip, finish or error): restore the user's real state first, then run `then`. */
export async function endDemoTour(then?: () => void | Promise<void>) {
  const st = useTour.getState();
  if (!st.running || st.closing) return;
  bumpToken();
  setTour({ closing: true, paused: false, spot: null, keycap: null });
  cursor.hide();
  closeTransient();
  camera.clear();
  try { const { dismiss } = await import('@/ui/Toast'); toastIds.forEach(dismiss); } catch { /* ignore */ }
  toastIds = [];
  await new Promise((r) => setTimeout(r, 380));
  try { await exitSandbox(); } catch (e) { console.error('[tour] restore failed', e); }
  removeInput();
  setTour({ running: false, closing: false, caption: null, welcome: null, outro: false, raised: false });
  try { await then?.(); } catch (e) { console.error(e); }
}

function installInput() {
  removeInput();
  keyHandler = (e: KeyboardEvent) => {
    if (!e.isTrusted) return; // the tour's own synthetic keys pass through
    const st = useTour.getState();
    if (!st.running) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); void endDemoTour(); return; }
    if (st.outro && (e.key === 'Tab' || e.key === 'Enter' || e.key === ' ')) return; // outro buttons are real buttons
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.type !== 'keydown') return;
    if (e.key === ' ') togglePause();
    else if (e.key === 'ArrowRight') goToScene(st.scene + 1);
    else if (e.key === 'ArrowLeft') goToScene(st.scene - 1);
  };
  window.addEventListener('keydown', keyHandler, true);
  window.addEventListener('keyup', keyHandler, true);
  // real pointer input into the app is swallowed (the overlay's own controls are exempt)
  blockHandler = (e: Event) => {
    if (!e.isTrusted) return;
    if ((e.target as HTMLElement | null)?.closest?.('.tour-ui')) return;
    e.preventDefault(); e.stopImmediatePropagation();
    windowChrome(e);
  };
  for (const t of ['pointerdown', 'mousedown', 'click', 'dblclick', 'wheel', 'contextmenu']) window.addEventListener(t, blockHandler, { capture: true, passive: false });
}
/** The input shield covers the custom titlebar (decorations: false), so keep the window movable,
 * minimizable and closable during the tour: the top strip drags, its right end maps to the window buttons. */
function windowChrome(e: Event) {
  if (bridge.kind !== 'tauri' || !(e instanceof MouseEvent) || e.button !== 0 || e.clientY > 40) return;
  // macOS: the traffic lights are native and sit above the page, so only dragging needs help here.
  const btn = MAC_WINDOW ? 3 : Math.floor((innerWidth - e.clientX) / 46); // 0 close · 1 maximize · 2 minimize (46 px .winbtn)
  if (btn <= 2) {
    if (e.type === 'click') void (btn === 0 ? bridge.win.close() : btn === 1 ? bridge.win.toggleMaximize() : bridge.win.minimize());
  } else if (e.type === 'mousedown' && e.detail === 1) void bridge.win.startDrag();
  else if (e.type === 'dblclick') void bridge.win.toggleMaximize();
}
function removeInput() {
  if (keyHandler) { window.removeEventListener('keydown', keyHandler, true); window.removeEventListener('keyup', keyHandler, true); keyHandler = null; }
  if (blockHandler) { for (const t of ['pointerdown', 'mousedown', 'click', 'dblclick', 'wheel', 'contextmenu']) window.removeEventListener(t, blockHandler, true); blockHandler = null; }
}

export const SCENE_COUNT = scenes.length;
export const SCENE_IDS = scenes.map((s) => s.id);
