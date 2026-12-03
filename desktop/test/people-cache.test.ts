// People cache (database/peopleCache.ts): a teammate joins the workspace → the WS membership event refreshes
// pickers (implicit members included), and an unknown person id resolves on demand from workspace members.
// Run:  npx tsx --tsconfig desktop/tsconfig.json desktop/test/people-cache.test.ts
import type { Member, WorkspaceMember } from '@monolith/shared';
import { createPeopleCache } from '../src/database/peopleCache.ts';

let passed = 0, failed = 0;
function ok(name: string, cond: unknown) { if (cond) passed++; else { failed++; console.log(`✗ ${name}`); } }

const user = (id: string, name: string) => ({ id, username: name.toLowerCase(), name, avatarAssetId: `av-${id}` });
const spaceMembers: Member[] = [{ spaceId: 'sp-open', userId: 'u-me', role: 'owner', joinedAt: 1, user: user('u-me', 'Me'), via: 'space' }];
const wsMembers: WorkspaceMember[] = [{ workspaceId: 'ws1', userId: 'u-me', role: 'owner', joinedAt: 1, user: { ...user('u-me', 'Me'), email: 'me@example.com' } }];
const calls: string[] = [];
let t = 0;
const people = createPeopleCache({
  async fetchJson<T>(path: string) {
    calls.push(path);
    if (path === '/spaces/sp-open/members') return structuredClone(spaceMembers) as T;
    if (path === '/workspaces/ws1/members') return structuredClone(wsMembers) as T;
    return null;
  },
  isCloudSpace: (id) => id === 'sp-open',
  workspaceIds: () => ['ws1'],
  selfId: () => 'u-me',
  now: () => t,
});

let renders = 0;
people.subscribe(() => renders++);
people.people('sp-open');
await people.reload('sp-open');
ok('initial load', people.cache.get('sp-open')?.length === 1);

// Erin joins the workspace: the server now lists her as an implicit member of the open space.
spaceMembers.push({ spaceId: 'sp-open', userId: 'u-erin', role: 'editor', joinedAt: 2, user: user('u-erin', 'Erin'), via: 'workspace' });
wsMembers.push({ workspaceId: 'ws1', userId: 'u-erin', role: 'member', joinedAt: 2, user: { ...user('u-erin', 'Erin'), email: 'erin@example.com' } });
ok('no refetch without an event', !people.cache.get('sp-open')?.some((p) => p.id === 'u-erin'));
const before = renders;
await people.membershipChanged();
ok('membership event refreshes the picker list (implicit member included)', people.cache.get('sp-open')?.some((p) => p.id === 'u-erin' && p.name === 'Erin'));
ok('subscribers re-render on refresh', renders > before);
ok('name + avatar known after refresh', people.person('u-erin')?.avatarAssetId === 'av-u-erin');

// A person value for someone never fetched (another workspace member) resolves on demand, throttled.
wsMembers.push({ workspaceId: 'ws1', userId: 'u-sam', role: 'member', joinedAt: 3, user: { ...user('u-sam', 'Sam'), email: 'sam@example.com' } });
t = 100_000;
ok('unknown before', !people.person('u-sam'));
await people.ensureKnown('u-sam');
ok('unknown id fetched on demand from workspace members', people.person('u-sam')?.name === 'Sam');
const n = calls.length;
t += 1000;
ok('throttled', people.ensureKnown('u-nobody') === undefined && calls.length === n);
ok('self never fetched', people.ensureKnown('u-me') === undefined);

// Erin changes her picture (WS `profile`): every cached copy updates in place, no refetch.
const c0 = calls.length, r0 = renders;
const erinBefore = people.person('u-erin');
people.upsertUser({ id: 'u-erin', name: 'Erin', username: 'erin', avatarAssetId: 'av-new' });
ok('profile event: avatar updated in known people', people.person('u-erin')?.avatarAssetId === 'av-new');
ok('profile event: avatar updated in space lists', people.cache.get('sp-open')?.find((p) => p.id === 'u-erin')?.avatarAssetId === 'av-new');
ok('profile event: new object identity (memoized views re-render)', people.person('u-erin') !== erinBefore);
ok('profile event: subscribers notified, nothing fetched', renders > r0 && calls.length === c0);
people.upsertUser({ id: 'u-erin', avatarAssetId: null });
ok('profile event: removed picture falls back to initials', people.person('u-erin')?.avatarAssetId === null && people.person('u-erin')?.name === 'Erin');
people.upsertUser({ id: 'u-new', name: 'John', avatarAssetId: 'av-john' });
ok('profile event: unknown user remembered', people.person('u-new')?.avatarAssetId === 'av-john');

console.log(`people cache: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
