// Demo records for the tour: the "Blackgate" workspace, its spaces, a sprint board, a bug tracker,
// a rich spec page, a calendar and people. Built fresh per run; lives only in the in-memory store.
import type { AnyRecord, Banner, HomeConfig, Icon, ID, PageRecord, SpaceRecord, WorkspaceRecord } from '@monolith/shared';
import { buildDatabaseTemplate, defaultHome, keysAfter, newPage } from '@monolith/shared';
import { getState } from '@/store';

export const DEMO = {
  ws: 'demo-ws-blackgate',
  eng: 'demo-sp-engineering', design: 'demo-sp-design', golf: 'demo-sp-golf',
  sprint: 'demo-db-sprint', bugs: 'demo-db-bugs', spec: 'demo-pg-spec', cal: 'demo-db-calendar', brand: 'demo-pg-brand', swing: 'demo-pg-swing', courses: 'demo-pg-courses',
  rowLogin: 'demo-row-login', rowWebhooks: 'demo-row-webhooks', rowPalette: 'demo-row-palette', rowBannerArt: 'demo-row-bannerart',
} as const;

export const PEOPLE = [
  { userId: 'demo-u-maya', name: 'Maya Chen', username: 'maya' },
  { userId: 'demo-u-leo', name: 'Leo Park', username: 'leo' },
  { userId: 'demo-u-ines', name: 'Inès Moreau', username: 'ines' },
] as const;

type N = Record<string, unknown>;
const t = (text: string, ...marks: string[]): N => ({ type: 'text', text, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });
const p = (...c: (string | N)[]): N => ({ type: 'paragraph', ...(c.length ? { content: c.map((x) => (typeof x === 'string' ? t(x) : x)) } : {}) });
const h = (level: number, text: string): N => ({ type: 'heading', attrs: { level }, content: [t(text)] });
const ul = (...items: string[]): N => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [p(i)] })) });
const tasks = (...items: [string, boolean][]): N => ({ type: 'taskList', content: items.map(([x, c]) => ({ type: 'taskItem', attrs: { checked: c }, content: [p(x)] })) });
const ICONS: Record<string, string> = { default: '💡', note: 'ℹ️', tip: '✅', important: '📌', warning: '⚠️', caution: '🛑' };
const callout = (variant: 'default' | 'note' | 'tip' | 'important' | 'warning' | 'caution', ...c: N[]): N => ({ type: 'callout', attrs: { variant, icon: ICONS[variant] }, content: c });
const toggle = (summary: string, ...body: N[]): N => ({ type: 'toggle', attrs: { open: true }, content: [{ type: 'toggleSummary', content: [t(summary)] }, { type: 'toggleBody', content: body }] });
const math = (latex: string): N => ({ type: 'blockMath', attrs: { latex } });
const imath = (latex: string): N => ({ type: 'inlineMath', attrs: { latex } });
const quote = (...c: N[]): N => ({ type: 'blockquote', content: c });
const code = (language: string, text: string): N => ({ type: 'codeBlock', attrs: { language }, content: [t(text)] });
const cell = (text: string, header = false): N => ({ type: header ? 'tableHeader' : 'tableCell', content: [p(text)] });
const table = (rows: string[][]): N => ({ type: 'table', content: rows.map((r, i) => ({ type: 'tableRow', content: r.map((x) => cell(x, i === 0)) })) });
const doc = (...c: N[]) => ({ type: 'doc', content: c });
const HOUR = 3_600_000, DAY = 24 * HOUR;

export function me() {
  const s = getState().session;
  return { id: s?.user.id ?? 'local', name: s?.user.name || s?.user.username || 'John', cloud: s?.mode === 'cloud' };
}
export function firstName() { return me().name.split(/\s+/)[0] || 'there'; }

/** Person ids that resolve to a name: demo people resolve only in cloud sessions (member lookup). */
function person(id: string): string[] {
  const m = me();
  return [m.cloud || id === 'me' ? (id === 'me' ? m.id : id) : m.id];
}

export function workspaceHome(banner: Banner): HomeConfig {
  const base = defaultHome();
  return { ...base, banner, eyebrow: 'GOOD {timeOfDay}, {firstName}', title: 'Blackgate.' };
}

export function workspaceRecord(icon: Icon, banner: Banner, name = 'Blackgate'): WorkspaceRecord {
  const uid = me().id;
  const now = Date.now();
  return {
    id: DEMO.ws, type: 'workspace', spaceId: `ws:${DEMO.ws}`, createdAt: now, updatedAt: now, createdBy: uid, updatedBy: uid, deleted: false, seq: 0,
    name, description: 'Platform, product and the Thursday golf league.', icon, banner, ownerId: uid, inviteCode: 'BLKG-7Q2M',
    requireApproval: true, defaultRole: 'member', defaultHome: workspaceHome(banner), openSpaceRole: 'editor',
  };
}

export function spaceRecords(): SpaceRecord[] {
  const uid = me().id;
  const now = Date.now();
  const mk = (id: string, name: string, icon: Icon, banner: Banner, sortKey: string, description: string): SpaceRecord => ({
    id, type: 'space', spaceId: id, createdAt: now - 60 * DAY, updatedAt: now - DAY, createdBy: uid, updatedBy: uid, deleted: false, seq: 0,
    workspaceId: DEMO.ws, visibility: 'open', name, description, icon, banner, storage: 'cloud', ownerId: uid, inviteCode: null, requireApproval: true, sortKey,
  });
  return [
    mk(DEMO.eng, 'Engineering', { type: 'lucide', name: 'Cpu' }, { type: 'preset', name: 'monolith' }, 'a0', 'Desktop app, sync server and the MCP bridge'),
    mk(DEMO.design, 'Design', { type: 'lucide', name: 'PenTool' }, { type: 'preset', name: 'aurora' }, 'a1', 'Brand, product design and launch'),
    mk(DEMO.golf, 'Golf', { type: 'emoji', value: '⛳' }, { type: 'preset', name: 'dune' }, 'a2', 'Thursday league, swing notes and courses'),
  ];
}

function withId(r: PageRecord, id: string, extra: Partial<PageRecord> = {}): PageRecord { return { ...r, id, ...extra }; }

/** All pages, databases and rows (spaces/workspace excluded). */
export function pageRecords(): PageRecord[] {
  const uid = me().id;
  const now = Date.now();
  const keys = keysAfter(null, 6);
  const out: PageRecord[] = [];

  // ── Sprint board (task statuses incl. "Implemented – untested / bugged") ──
  const sprint = buildDatabaseTemplate('todo', { spaceId: DEMO.eng, userId: uid, now, sortKey: keys[0] });
  const board = sprint.database.database!.views.find((v) => v.type === 'board')!;
  const sprintDb = withId(sprint.database, DEMO.sprint, {
    title: 'Sprint 14', icon: { type: 'lucide', name: 'SquareKanban' },
    database: { ...sprint.database.database!, activeViewId: board.id, views: sprint.database.database!.views.map((v) => (v.id === board.id ? { ...v, name: 'Board' } : v)) },
  });
  out.push(sprintDb);
  const rows: [string, string, Record<string, unknown>, Partial<PageRecord>?][] = [
    [DEMO.rowLogin, 'Login loops on expired token', { status: 's-todo', priority: 'p-urgent', assignee: person('me'), labels: ['l-work'], due: { start: now + DAY, allDay: true } }],
    [DEMO.rowWebhooks, 'Migrate billing webhooks to v2', { status: 's-planned', priority: 'p-high', assignee: person(PEOPLE[0].userId), labels: ['l-work'] }],
    [DEMO.rowPalette, 'Command palette polish', { status: 's-doing', priority: 'p-med', assignee: person(PEOPLE[1].userId), labels: ['l-focus'] }],
    ['demo-row-offline', 'Offline banner copy', { status: 's-untested', priority: 'p-low', assignee: person(PEOPLE[2].userId) }],
    ['demo-row-conflict', 'Sync conflict toast', { status: 's-bugged', priority: 'p-high', assignee: person(PEOPLE[1].userId), labels: ['l-work'] }],
    ['demo-row-invites', 'Workspace invite emails', { status: 's-review', priority: 'p-med', assignee: person(PEOPLE[0].userId) }],
    ['demo-row-calendar', 'Calendar drag to reschedule', { status: 's-doing', priority: 'p-med', assignee: person('me'), labels: ['l-focus'] }],
    [DEMO.rowBannerArt, 'Dark-mode banner art', { status: 's-planned', priority: 'p-low', assignee: person(PEOPLE[2].userId) }],
    ['demo-row-typo', 'Search typo tolerance', { status: 's-done', priority: 'p-high', assignee: person('me') }],
    ['demo-row-notes', 'Ship 0.3 release notes', { status: 's-done', priority: 'p-med', assignee: person(PEOPLE[2].userId) }],
  ];
  const rk = keysAfter(null, rows.length);
  rows.forEach(([id, title, props], i) => out.push(newPage({
    id, spaceId: DEMO.eng, userId: uid, parentId: DEMO.sprint, title, props: props as PageRecord['props'], sortKey: rk[i]!,
    updatedAt: now - (i + 1) * 2 * HOUR, createdAt: now - 9 * DAY,
    content: id === DEMO.rowLogin ? doc(
      p('When the refresh token expires while the app is offline, reconnecting sends the client into a loop against ', t('/auth/refresh', 'code'), '.'),
      h(2, 'Repro'), tasks(['Let the refresh token expire offline', true], ['Reconnect', true], ['Watch the network tab hammer /auth/refresh', true]),
      h(2, 'Fix'), p('Back off exponentially and surface a sign-in banner instead of retrying forever.'),
    ) : null,
  })));

  // ── Bug tracker ──
  const bugs = buildDatabaseTemplate('bugs', { spaceId: DEMO.eng, userId: uid, now, sortKey: keys[1] });
  out.push(withId(bugs.database, DEMO.bugs, { title: 'Bug tracker' }));
  bugs.rows.forEach((r, i) => out.push({ ...r, id: `demo-bug-${i}`, parentId: DEMO.bugs }));

  // ── Rich spec page (only node types the editor registers: callout, toggle, blockMath, table, codeBlock, taskList…) ──
  out.push(newPage({
    id: DEMO.spec, spaceId: DEMO.eng, userId: uid, title: 'Sync engine spec', sortKey: keys[2], icon: { type: 'emoji', value: '🛰️' },
    banner: { type: 'preset', name: 'nebula' }, updatedAt: now - 3 * HOUR, createdAt: now - 20 * DAY,
    content: doc(
      callout('note', p(t('Owner ', 'bold'), 'Maya Chen  ·  ', t('Reviewers ', 'bold'), 'Leo Park, Inès Moreau  ·  ', t('Target ', 'bold'), 'v0.4')),
      p('The desktop app writes ', t('locally first', 'bold'), '. A small engine pushes the outbox and pulls with a cursor; conflicts resolve ', t('per field', 'italic'), ', last writer wins.'),
      h(2, 'Goals'),
      ul('Never lose a keystroke, online or off', 'Sync a 10k-page space in under 3 seconds', 'Explain every conflict in plain words'),
      h(2, 'Protocol'),
      table([['Step', 'Transport', 'Budget'], ['Pull since cursor', 'REST', '200 ms'], ['Apply + rebase outbox', 'Local', '16 ms'], ['Push batch (≤ 200)', 'REST', '300 ms'], ['Realtime changes', 'WebSocket', 'live']]),
      callout('warning', p('Expired refresh tokens must ', t('back off', 'bold'), ', never loop. Tracked on the sprint board as “Login loops on expired token”.')),
      code('ts', 'async function cycle(cursor: number) {\n  const changes = await pull(cursor);\n  await bridge.db.applyRemote(changes);\n  await flush(await outbox.peek(200));\n}'),
      h(2, 'Backoff'),
      p('Retries wait ', imath(String.raw`t_n = \min(2^n \cdot 250\,\text{ms},\ 60\,\text{s})`), ' with jitter, so a fleet of clients never stampedes the server:'),
      math(String.raw`t_n = \min\left(2^{n} \cdot 250\,\mathrm{ms},\; 60\,\mathrm{s}\right) \cdot (1 + \varepsilon),\quad \varepsilon \sim U(0, 0.2)`),
      h(2, 'Rollout'),
      tasks(['Field-level LWW on the server', true], ['Outbox rebase on applyRemote', true], ['Presence over the sync socket', true], ['Conflict explanations in the UI', false], ['Load test with 10k pages', false]),
      toggle('Open questions', p('Should presence ride the sync socket or its own channel? Leo prefers one socket; Inès wants isolation for the AI presence stream.')),
      quote(p('Local-first means the network is an optimization, not a dependency.')),
    ),
  }));

  // ── Golf space ──
  out.push(newPage({
    id: DEMO.swing, spaceId: DEMO.golf, userId: uid, title: 'Swing notes', sortKey: keys[0], icon: { type: 'emoji', value: '🏌️' }, banner: { type: 'preset', name: 'dune' },
    content: doc(h(2, 'Setup'), p('Ball inside the lead heel, weight 55/45 toward the lead side.'), h(2, 'Drills'), tasks(['Pump drill, 20 reps', true], ['Feet-together half swings', false])),
  }));
  out.push(newPage({ id: DEMO.courses, spaceId: DEMO.golf, userId: uid, title: 'Thursday league', sortKey: keys[1], icon: { type: 'emoji', value: '🗓️' }, content: doc(p('Tee times at 5:40 pm. Bring Maya’s spare wedge.')) }));

  // ── Design: brand page + launch calendar ──
  out.push(newPage({
    id: DEMO.brand, spaceId: DEMO.design, userId: uid, title: 'Brand refresh', sortKey: keys[0], icon: { type: 'lucide', name: 'Sparkles' }, banner: { type: 'preset', name: 'aurora' },
    content: doc(p('One spark, one weight, one color: light.'), ul('Wordmark v3 in review', 'Banner presets for dark mode', 'Motion principles doc')),
  }));
  const cal = buildDatabaseTemplate('calendar', { spaceId: DEMO.design, userId: uid, now, sortKey: keys[1] });
  out.push(withId(cal.database, DEMO.cal, { title: 'Launch calendar' }));
  const at = (days: number, hour: number, len = 1) => { const d = new Date(now); d.setHours(hour, 0, 0, 0); const s = d.getTime() + days * DAY; return { start: s, end: s + len * HOUR, allDay: false }; };
  const events: [string, unknown, string][] = [
    ['Sprint 14 planning', at(0, 10), 'c-meeting'], ['Design crit', at(1, 14), 'c-meeting'], ['Focus: sync engine', at(2, 9, 3), 'c-focus'],
    ['Golf league', at(3, 17, 2), 'c-personal'], ['0.4 launch review', at(6, 11), 'c-meeting'], ['Offsite in Lisbon', { start: at(9, 0).start, end: at(11, 0).start, allDay: true }, 'c-travel'],
    ['Retro', at(-2, 16), 'c-meeting'], ['Brand v3 sign-off', at(-5, 12), 'c-focus'],
  ];
  const ek = keysAfter(null, events.length);
  events.forEach(([title, date, type], i) => out.push(newPage({ id: `demo-ev-${i}`, spaceId: DEMO.design, userId: uid, parentId: DEMO.cal, title, props: { date: date as never, type }, sortKey: ek[i]! })));

  return out;
}

export function allDemoRecords(icon: Icon = { type: 'lucide', name: 'Hexagon' }, banner: Banner = { type: 'preset', name: 'nebula' }): AnyRecord[] {
  return [workspaceRecord(icon, banner), ...spaceRecords(), ...pageRecords()];
}

export const isDemoId = (id: ID) => id.startsWith('demo-');
