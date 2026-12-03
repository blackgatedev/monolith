// TEMP preview harness: /?search  (optionally ?search=<query>, &stress for +10k pages, &tab=tasks). Remove before ship.
import { createRoot } from 'react-dom/client';
import type { AiSession, AnyRecord, DeviceActivity, PageRecord, Session, SpaceRecord, WorkspaceRecord } from '@monolith/shared';
import { buildDatabaseTemplate, keyBetween, newPage, newSpace } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { getState, initStore, mutateMany, selectSpaces, setSession } from '@/store';
import { useMembership } from '@/app/members';
import { upsertAiSessions } from '@/store/ai';
import { setActivities, setCurrentDeviceId } from '@/store/devices';
import { UniversalSearch } from './UniversalSearch';
import { SearchTrigger } from './SearchTrigger';
import { openSearch } from './state';
import '@/app/app.css';

const ME = { id: 'u-john', name: 'John Mehta', username: 'john', email: 'john@blackgate.com' };
const PEOPLE = [ME, { id: 'u-lena', name: 'Lena Ortiz', username: 'lena', email: '' }, { id: 'u-sam', name: 'Sam Kim', username: 'sam', email: '' }, { id: 'u-noor', name: 'Noor Haddad', username: 'noor', email: '' }];

type N = Record<string, unknown>;
const t = (text: string, ...marks: string[]): N => ({ type: 'text', text, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });
const p = (...c: (string | N)[]): N => ({ type: 'paragraph', content: c.map((x) => (typeof x === 'string' ? t(x) : x)) });
const h = (level: number, text: string): N => ({ type: 'heading', attrs: { level }, content: [t(text)] });
const ul = (...items: string[]): N => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [p(i)] })) });
const tasks = (...items: [string, boolean][]): N => ({ type: 'taskList', content: items.map(([x, c]) => ({ type: 'taskItem', attrs: { checked: c }, content: [p(x)] })) });
const doc = (...c: N[]) => ({ type: 'doc', content: c });
const DAY = 86_400_000;

async function seed() {
  const session: Session = { mode: 'local', user: { ...ME, avatarAssetId: null, createdAt: Date.now() }, serverUrl: null, accessToken: null, expiresAt: null };
  if (!getState().session) await setSession(session);
  await bridge.kv.set('mock.people', Object.fromEntries(PEOPLE.map((x) => [x.id, x.name])));
  if (selectSpaces(getState()).length) return;
  const now = Date.now();
  const uid = ME.id;
  const recs: AnyRecord[] = [];
  const ws: WorkspaceRecord = {
    id: 'ws-blackgate', type: 'workspace', spaceId: 'ws:ws-blackgate', createdAt: now, updatedAt: now, createdBy: uid, updatedBy: uid, deleted: false, seq: 0,
    name: 'Blackgate', description: 'Blackgate Labs: product and engineering', icon: { type: 'lucide', name: 'Hexagon' }, banner: null, ownerId: uid,
    inviteCode: null, requireApproval: true, defaultRole: 'member', defaultHome: null, openSpaceRole: 'editor',
  };
  recs.push(ws);
  const golf: SpaceRecord = { ...newSpace({ name: 'Golf', storage: 'local', userId: uid, sortKey: 'a' }), icon: { type: 'emoji', value: '⛳' }, banner: { type: 'preset', name: 'dune' }, description: 'Swing notes, courses and the short game' };
  const eng: SpaceRecord = { ...newSpace({ name: 'Engineering', storage: 'cloud', userId: uid, sortKey: 'b' }), workspaceId: ws.id, icon: { type: 'lucide', name: 'Cpu' }, banner: { type: 'preset', name: 'monolith' }, description: 'Desktop app, sync server and the MCP bridge' };
  const home: SpaceRecord = { ...newSpace({ name: 'Personal', storage: 'local', userId: uid, sortKey: 'c' }), icon: { type: 'lucide', name: 'House' } };
  recs.push(golf, eng, home);

  const page = (spaceId: string, title: string, content: unknown, extra: Partial<PageRecord> = {}, ago = 0) =>
    newPage({ spaceId, userId: uid, title, content, updatedAt: now - ago, createdAt: now - ago - DAY, sortKey: keyBetween(null, null), ...extra });

  const swing = page(golf.id, 'Swing notes', doc(
    h(1, 'Setup'),
    p('Ball just inside the lead heel. Weight ', t('55/45', 'bold'), ' toward the lead side with irons, neutral with the driver.'),
    h(2, 'Takeaway'),
    p('Keep the club head outside the hands until hip height. The ', t('swing plane', 'italic'), ' should feel shallow; the wrists stay quiet until the top.'),
    ul('One-piece takeaway', 'Lead arm across the chest', 'Trail elbow points at the ground'),
    h(2, 'Transition'),
    p('Start down with the lower body. If the club gets steep, feel the trail elbow drop into the slot before the shoulders unwind.'),
    { type: 'blockquote', content: [p('Tempo beats power. Three counts back, one count through.')] },
    h(2, 'Drills'),
    tasks(['Pump drill, 20 reps', true], ['Feet-together half swings', false], ['Alignment stick gate on the range', false]),
  ), { icon: { type: 'emoji', value: '🏌️' }, banner: { type: 'preset', name: 'dune' } }, 2 * 3_600_000);
  const courses = page(golf.id, 'Courses to play', doc(
    p('A running list of courses, green fees and who to bring.'),
    ul('Torrey Pines South: book 7 days out, bring Sam', 'Bandon Dunes: walking only, caddie recommended', 'Pebble Beach: the dream, someday'),
  ), { icon: { type: 'emoji', value: '🗺️' } }, 3 * DAY);
  const shortGame = page(golf.id, 'Short game', doc(
    h(2, 'Chipping'), p('Narrow stance, ball back, hands ahead. Let the bounce do the work.'),
    h(2, 'Putting'), p('Read from below the hole. Speed first, line second: a putt that dies at the hole has every chance.'),
  ), { parentId: swing.id }, 6 * DAY);
  recs.push(swing, courses, shortGame);

  const spec = page(eng.id, 'Sync engine design', doc(
    p('The desktop app writes locally first; a ', t('JS sync engine', 'bold'), ' pushes the outbox and pulls with a cursor. Conflicts resolve per field (last writer wins).'),
    h(2, 'Login loop on expired token'),
    p('When the refresh token expires while offline, the client retries forever. Fix: back off exponentially and surface a sign-in banner instead of looping.'),
    h(2, 'Backups'),
    p('Every 30 minutes a zstd snapshot is written with a dedup asset manifest. Restore makes a pre-restore backup first.'),
    { type: 'codeBlock', attrs: { language: 'ts' }, content: [t('await bridge.backup.create("manual");')] },
  ), { icon: { type: 'lucide', name: 'RefreshCw' } }, 5 * 3_600_000);
  const onboarding = page(eng.id, 'Onboarding checklist', doc(
    tasks(['Install Rust stable and MSVC build tools', true], ['Run the desktop app with npm run app:dev', true], ['Read the CONTRACT before touching shared types', false]),
  ), { icon: { type: 'emoji', value: '🧭' } }, 9 * DAY);
  recs.push(spec, onboarding);

  // databases
  const todo = buildDatabaseTemplate('todo', { spaceId: eng.id, userId: uid, now });
  todo.database.title = 'Tasks';
  const [r0, r1, r2, r3, r4, r5] = todo.rows;
  if (r0) { r0.title = 'Fix login loop on expired token'; r0.props = { ...r0.props, status: 's-bugged', priority: 'p-urgent', assignee: ['u-john'], labels: ['l-work'] }; r0.content = doc(p('Repro: let the refresh token expire offline, then reconnect. The client hammers /auth/refresh.'), h(2, 'Notes'), p('Probably the retry wrapper in sync.ts ignores the 401 path.')); }
  if (r1) { r1.title = 'Export settings to file'; r1.props = { ...r1.props, status: 's-untested', assignee: ['u-lena'] }; }
  if (r2) { r2.title = 'Search: typo tolerance for short tokens'; r2.props = { ...r2.props, status: 's-doing', assignee: ['u-john'], priority: 'p-high' }; }
  if (r3) { r3.title = 'Golf club fitting appointment'; r3.props = { ...r3.props, status: 's-planned', assignee: ['u-sam'], labels: ['l-personal'] }; }
  if (r4) { r4.title = 'Backup rotation keeps 20 files'; r4.props = { ...r4.props, status: 's-bugged', assignee: ['u-noor'], priority: 'p-med' }; }
  if (r5) { r5.title = 'Ship onboarding flow'; r5.props = { ...r5.props, assignee: ['u-lena'] }; }
  todo.rows.forEach((r, i) => { r.updatedAt = now - (i + 1) * 3 * 3_600_000; r.updatedBy = PEOPLE[i % PEOPLE.length]!.id; });
  const bugs = buildDatabaseTemplate('bugs', { spaceId: eng.id, userId: uid, now });
  bugs.database.title = 'Bugs';
  bugs.database.template = 'bugs';
  const b = bugs.rows;
  if (b[0]) { b[0].title = 'Sidebar flickers when dragging pages'; b[0].props = { ...b[0].props, status: 'b-reopened', assignee: ['u-sam'], labels: ['bl-ui'] }; }
  if (b[1]) { b[1].title = 'Crash on importing a .monolith file with images'; b[1].props = { ...b[1].props, status: 'b-open', assignee: ['u-john'], labels: ['bl-crash'] }; }
  recs.push(todo.database, ...todo.rows, bugs.database, ...bugs.rows);

  const journal = page(home.id, 'Weekend plans', doc(p('Range session Saturday morning, then work on the swing plane drill. Groceries, call mom.')), {}, 26 * 3_600_000);
  const reading = page(home.id, 'Reading list', doc(ul('The Design of Everyday Things', 'Ben Hogan’s Five Lessons', 'Designing Data-Intensive Applications')), { icon: { type: 'emoji', value: '📚' } }, 4 * DAY);
  recs.push(journal, reading);

  await mutateMany(recs.map((r) => ({ type: r.type, id: r.id, spaceId: r.spaceId, patch: r })));
  const st = `settings:${uid}`;
  await mutateMany([{ type: 'settings', id: st, spaceId: `user:${uid}`, patch: { recent: [swing, spec, todo.rows[0]!, courses, journal].map((x, i) => ({ id: x.id, at: now - i * 3_600_000 })) } }]);
}

async function seedStress() {
  if (await bridge.kv.get('search.stress')) return;
  const uid = ME.id;
  const space = { ...newSpace({ name: 'Archive', storage: 'local', userId: uid, sortKey: 'z' }), icon: { type: 'lucide' as const, name: 'Archive' } };
  const words = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey'.split(' ');
  const recs: AnyRecord[] = [space];
  for (let i = 0; i < 10_000; i++) {
    const w = (k: number) => words[(i * 7 + k * 13) % words.length]!;
    recs.push(newPage({ spaceId: space.id, userId: uid, title: `${w(1)} ${w(2)} note ${i}`, updatedAt: Date.now() - i * 60_000,
      content: doc(p(`${w(3)} ${w(4)} ${w(5)} ${w(6)} ${w(7)} meeting ${i}`), p(`${w(8)} ${w(9)} ${w(10)}`)) }));
  }
  await mutateMany(recs.map((r) => ({ type: r.type, id: r.id, spaceId: r.spaceId, patch: r })));
  await bridge.kv.set('search.stress', true);
}

function liveExtras() {
  const s = getState();
  const pages = [...s.records.values()].filter((r): r is PageRecord => r.type === 'page' && !r.deleted);
  const bug = pages.find((x) => x.title === 'Fix login loop on expired token');
  const spec = pages.find((x) => x.title === 'Sync engine design');
  // people for membership-backed sources
  const members = Object.fromEntries(selectSpaces(s).map((sp) => [sp.id, PEOPLE.map((u) => ({ spaceId: sp.id, userId: u.id, role: 'editor' as const, joinedAt: 0, user: { id: u.id, username: u.username, name: u.name, avatarAssetId: null } }))]));
  useMembership.setState((m) => ({ ...m, members }));
  const now = Date.now();
  if (bug) {
    const ai: AiSession = {
      id: 'ai-1', userId: ME.id, userName: ME.name, userAvatarAssetId: null, agent: 'claude-code', agentLabel: 'Claude Code', model: 'claude-opus-5-5',
      status: 'Writing a regression test for the 401 refresh path', task: 'Fix: login loops on expired token', pageId: bug.id, spaceId: bug.spaceId, workspaceId: 'ws-blackgate',
      project: 'monolith', branch: 'fix/login-loop', phase: 'testing', progress: 0.6, steps: 7, startedAt: now - 14 * 60_000, updatedAt: now, endedAt: null, outcome: null, summary: null,
    };
    upsertAiSessions([ai]);
    setInterval(() => upsertAiSessions([{ ...ai, updatedAt: Date.now() }]), 30_000);
  }
  if (spec) {
    const act: DeviceActivity = {
      deviceId: 'dev-laptop', deviceName: 'Laptop', platform: 'macos', route: { name: 'page', id: spec.id }, pageTitle: spec.title, pageIcon: spec.icon,
      workspaceId: 'ws-blackgate', scrollRatio: 0.4, selection: null, viewId: null, editing: false, focused: false, at: now - 18 * 60_000,
    };
    setCurrentDeviceId('dev-here');
    setActivities([act]);
  }
}

function Backdrop() {
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'var(--bg)', display: 'grid', gridTemplateColumns: '264px 1fr' }}>
      <div style={{ background: 'var(--bg-sidebar)', borderRight: '1px solid var(--line)', padding: '52px 10px' }}>
        {['Home', 'Inbox'].map((x) => <div key={x} className="sb-item">{x}</div>)}
        <SearchRow />
      </div>
      <div style={{ padding: '80px 72px', color: 'var(--text-3)' }}>
        <div style={{ fontSize: 40, fontWeight: 650, color: 'var(--text)', letterSpacing: '-0.03em' }}>Your workspace.</div>
        <p>Search harness. Press Ctrl Space.</p>
      </div>
    </div>
  );
}
function SearchRow() { return <SearchTrigger />; }

export async function mountSearchHarness() {
  const q = new URLSearchParams(location.search);
  await initStore();
  await seed();
  if (q.has('stress')) await seedStress();
  await bridge.search.reindex();
  liveExtras();
  const host = document.createElement('div');
  document.body.appendChild(host);
  createRoot(host).render(<><Backdrop /><UniversalSearch hotkeys /></>);
  const initial = q.get('search') ?? '';
  setTimeout(() => openSearch(initial, q.get('tab') === 'pages' ? 'pages' : 'all'), 50);
}
