// First-run content so the app is never empty: a "Personal" space with a rich "Getting started" page
// and a Tasks database wired up as the Quick Capture inbox.
import { keyBetween, newPage } from '@monolith/shared';
import { bridge, isWeb } from '@/lib/bridge';
import { IS_TOUCH, isPhone, keys } from '@/lib/platform';
import { defaultHomeWithAi, getState, mutateMany, selectSettings, selectSpaces, updateSettings } from '@/store';
import { createDatabase, createSpace } from './actions';

type N = Record<string, unknown>;
const t = (text: string, ...marks: (string | N)[]): N => ({ type: 'text', text, ...(marks.length ? { marks: marks.map((m) => (typeof m === 'string' ? { type: m } : m)) } : {}) });
const p = (...c: (string | N)[]): N => ({ type: 'paragraph', ...(c.length ? { content: c.map((x) => (typeof x === 'string' ? t(x) : x)) } : {}) });
const h = (level: number, text: string): N => ({ type: 'heading', attrs: { level }, content: [t(text)] });
const li = (...c: (string | N)[]): N => ({ type: 'listItem', content: [p(...c)] });
/** A shortcut as this platform's keyboard shows it ("Ctrl N" on Windows, "⌘N" on a Mac). */
const k = (hint: string): N => t(keys(hint), 'code');
const task = (checked: boolean, ...c: (string | N)[]): N => ({ type: 'taskItem', attrs: { checked }, content: [p(...c)] });

/** On a phone the same first page talks about taps and the tab bar instead of keys and the sidebar. */
const PHONE = IS_TOUCH && isPhone();
const b = (text: string): N => t(text, 'bold');

export const GETTING_STARTED: N = {
  type: 'doc',
  content: [
    p('Monolith is a quiet place for everything you’re working on. Notes, docs, tasks and databases all live in ', t('spaces', 'bold'), ', and everything is saved on this device first.'),
    h(2, 'The basics'),
    { type: 'bulletList', content: PHONE ? [
      li('Tap ', b('Search'), ' to find anything, jump to a page or run a command.'),
      li('Tap ', b('+'), ' for a new page, and ', b('Browse'), ' (or swipe in from the left edge) for your spaces and pages.'),
      li('While you write, the bar above the keyboard inserts headings, lists, tables, code, math and more. Typing ', t('/', 'code'), ' does the same.'),
      li('Press and hold a page in ', b('Browse'), ' for its menu: rename, move, duplicate, delete.'),
    ] : [
      li('Press ', k('Ctrl Space'), ' to search, jump anywhere or run a command.'),
      li('Press ', k('Ctrl N'), ' for a new page, and ', k('Ctrl \\'), ' to hide the sidebar.'),
      li('Type ', t('/', 'code'), ' on an empty line to insert headings, lists, tables, code, math and more.'),
      li('Drag pages in the sidebar to reorder them or nest them inside each other.'),
    ] },
    h(2, 'Write the way you think'),
    p('Text can be ', t('bold', 'bold'), ', ', t('italic', 'italic'), ', ', t('struck through', 'strike'), ', ', t('highlighted', 'highlight'), ' or ', t('inline code', 'code'), '. Markdown shortcuts work too: start a line with ', t('#', 'code'), ', ', t('-', 'code'), ', ', t('[ ]', 'code'), ' or ', t('>', 'code'), '.'),
    { type: 'blockquote', content: [p('Simplicity is the ultimate sophistication. Keep the tool quiet so the work can be loud.')] },
    h(3, 'A checklist to get going'),
    { type: 'taskList', content: [
      task(true, 'Open Monolith'),
      PHONE ? task(false, 'Give this page an icon and a banner (the buttons above its title)') : task(false, 'Give this space an icon and a banner (hover the top of the page)'),
      PHONE ? task(false, 'Create a page with the ', b('+'), ' button') : task(false, 'Create a page with ', k('Ctrl N')),
      task(false, 'Capture a thought from Home with Quick Capture'),
      task(false, 'Customize Home: hit ', t('Edit home', 'bold'), ' and drag the widgets around'),
    ] },
    h(2, 'Databases'),
    p('Databases hold structured things: tasks, bugs, reading lists, journals. Each one can be viewed as a ', t('table', 'bold'), ', ', t('board', 'bold'), ' or ', t('calendar', 'bold'), '. Your ', t('Tasks', 'italic'), ' database in this space feeds the Today widget on Home.'),
    { type: 'codeBlock', attrs: { language: 'ts' }, content: [t('// Code blocks are syntax highlighted\nconst focus = (task: string) => `Doing ${task}, nothing else.`;')] },
    h(2, 'Local or cloud'),
    p('A ', t('local', 'bold'), ' space never leaves this ', PHONE ? 'phone' : 'computer', '. A ', t('cloud', 'bold'), ' space syncs to your server so you can share it, and still keeps a full copy here. Backups run automatically every 30 minutes; find them under Settings → Backups.'),
    { type: 'horizontalRule' },
    p(t('Delete this page whenever you like. It’s yours.', 'italic')),
  ],
};

/**
 * Starter content, created at most once per user. The "seeded" mark lives on the synced settings record (plus a
 * per-device kv mark for older records), so starter pins are never re-added after the user unpins them, and a
 * second device never seeds again. Cloud sessions decide only after the first sync, when the user's real spaces
 * and settings are known; until then (or while offline) nothing is created.
 */
export async function seedIfEmpty() {
  const s = getState();
  if (!s.session) return;
  if (s.session.mode === 'cloud') { void seedAfterFirstSync(s.session.user.id); return; }
  await seedNow();
}

async function seedAfterFirstSync(uid: string) {
  const { useSyncStore } = await import('@/lib/sync');
  const synced = () => useSyncStore.getState().lastSyncAt !== null;
  const t0 = Date.now();
  while (!synced() && Date.now() - t0 < 60_000) {
    await new Promise((r) => setTimeout(r, 250));
    if (getState().session?.user.id !== uid) return; // signed out meanwhile
  }
  if (synced() && getState().session?.user.id === uid) await seedNow();
}

async function seedNow() {
  const s = getState();
  if (!s.session) return;
  const uid = s.session.user.id;
  const key = `seeded:${uid}`;
  if (selectSettings(s)?.seeded || (await bridge.kv.get(key))) return;
  if (selectSpaces(s).length) {
    // An existing user (spaces already here): only record that there's nothing left to seed.
    await bridge.kv.set(key, true);
    if (selectSettings(s)) await updateSettings({ seeded: true });
    return;
  }
  await bridge.kv.set(key, true);

  const space = await createSpace({
    name: 'Personal', storage: isWeb && s.session.mode === 'cloud' ? 'cloud' : 'local', icon: { type: 'lucide', name: 'House' }, banner: { type: 'preset', name: 'dune' },
    description: 'Notes, plans and everything in between.',
  });
  const k1 = keyBetween(null, null);
  const welcome = newPage({
    spaceId: space.id, userId: uid, title: 'Getting started', icon: { type: 'emoji', value: '👋' }, content: GETTING_STARTED,
    banner: { type: 'preset', name: 'monolith' }, sortKey: k1,
  });
  await mutateMany([{ type: 'page', id: welcome.id, spaceId: space.id, patch: welcome }]);
  const tasks = await createDatabase('todo', { spaceId: space.id, open: false }).catch(() => null);
  const settings = selectSettings(getState());
  if (settings) {
    // Starter pins are ordinary pins: added once (never replacing what's there), unpinnable like any other.
    const starter = [welcome.id, ...(tasks ? [tasks.id] : [])];
    await updateSettings({
      seeded: true,
      pinned: [...settings.pinned, ...starter.filter((id) => !settings.pinned.includes(id))],
      inboxDatabaseId: settings.inboxDatabaseId ?? tasks?.id ?? null,
      recent: [{ id: welcome.id, at: Date.now() }, ...settings.recent.filter((r) => r.id !== welcome.id)].slice(0, 50),
      home: defaultHomeWithAi(),
    });
  }
  const { setExpanded } = await import('./treeState');
  setExpanded(`space:${space.id}`, true);
}
