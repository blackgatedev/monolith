// Desktop wiring for calendar subscriptions: an IcsHost over the app store + the scheduler.
// Schedule: shortly after start, every minute (each feed refreshes when its refreshMinutes elapsed,
// coordinated across devices through the synced lastSyncAt), on window focus, and on "Sync now".
import { create } from 'zustand';
import type { CalendarFeed, ID, PageRecord } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { FEATURE_DISABLED_HINT, featureAllowedIn } from '@/lib/features';
import { getState, mutateMany, selectActiveWorkspaceId, selectSettings, selectSpaces, updateSettings } from '@/store';
import {
  addFeed, isStale, previewFeed, removeFeed, syncFeed, updateFeed, newFeed, type FeedPreview, type IcsHost, type NewFeedInput, type SyncResult,
} from './engine';

export interface IcsUiState {
  syncing: Record<ID, boolean>;
  results: Record<ID, SyncResult>;
}
export const useIcs = create<IcsUiState>(() => ({ syncing: {}, results: {} }));

export function feedsOf(): CalendarFeed[] {
  return selectSettings(getState())?.calendarFeeds ?? [];
}

export const icsHost: IcsHost = {
  get userId() { return getState().session?.user.id ?? 'local'; },
  async pages() {
    const recs = await bridge.db.query({ type: 'page', includeDeleted: true });
    // overlay optimistic in-memory state (newer than the DB for a few ms after a write)
    const mem = getState().records;
    return recs.map((r) => (mem.get(r.id) as PageRecord | undefined) ?? r).filter((r): r is PageRecord => r.type === 'page');
  },
  async write(items) {
    // Workspace admins can turn calendar feeds off: the sync stops with a visible reason instead of writing.
    if (items.some((i) => !featureAllowedIn('calendarFeeds', i.spaceId))) throw new Error(`${FEATURE_DISABLED_HINT} (calendar feeds in this workspace)`);
    await mutateMany(items);
  },
  fetchIcs: (req) => bridge.calendar.fetchIcs(req),
  feeds: feedsOf,
  async saveFeeds(next) {
    if (!selectSettings(getState())) throw new Error('Settings are not loaded yet.');
    await updateSettings({ calendarFeeds: next });
  },
  defaultSpaceId() {
    const s = getState();
    const ws = selectActiveWorkspaceId(s);
    const spaces = selectSpaces(s);
    return (spaces.find((sp) => (sp.workspaceId ?? null) === ws) ?? spaces[0])?.id ?? null;
  },
};

async function track(id: ID, run: () => Promise<SyncResult>): Promise<SyncResult> {
  useIcs.setState((s) => ({ syncing: { ...s.syncing, [id]: true } }));
  try {
    const r = await run();
    if (r.status !== 'skipped') useIcs.setState((s) => ({ results: { ...s.results, [id]: r } }));
    return r;
  } finally {
    useIcs.setState((s) => { const { [id]: _, ...rest } = s.syncing; return { syncing: rest }; });
  }
}

export function syncNow(id: ID, force = true): Promise<SyncResult> {
  return track(id, () => syncFeed(icsHost, id, { force }));
}

export async function syncAllNow(force = false): Promise<SyncResult[]> {
  const out: SyncResult[] = [];
  for (const f of feedsOf()) {
    if (!f.enabled) continue;
    if (!force && !isStale(f)) continue;
    out.push(await syncNow(f.id, force));
  }
  return out;
}

export async function subscribe(input: NewFeedInput & { syncNow?: boolean }): Promise<{ feed: CalendarFeed; result: SyncResult | null }> {
  const feed = await addFeed(icsHost, input);
  const result = input.syncNow === false ? null : await syncNow(feed.id);
  return { feed: feedsOf().find((f) => f.id === feed.id) ?? feed, result };
}

/** One-time import: rows are created but nothing is stored in settings, so it never refreshes. */
export async function importOnce(input: NewFeedInput): Promise<SyncResult> {
  const feed = newFeed(input, feedsOf());
  return track(`once:${feed.id}`, () => syncFeed(icsHost, feed.id, { force: true, oneTime: feed }));
}

export const preview = (url: string): Promise<FeedPreview> => previewFeed(icsHost, url);
export const setFeed = (id: ID, patch: Partial<Omit<CalendarFeed, 'id'>>) => updateFeed(icsHost, id, patch);
export const unsubscribe = (id: ID, removeItems: boolean) => removeFeed(icsHost, id, removeItems);

let started = false;
/** Called by the shell after login (desktop and browser; the browser fetch is CORS-limited). */
export function startIcsSync(): void {
  if (started) return;
  started = true;
  const tick = () => { if (selectSettings(getState())) void syncAllNow(false).catch((e) => console.warn('[ics] sync failed', e)); };
  setTimeout(tick, 4_000);
  setInterval(tick, 60_000);
  window.addEventListener('focus', () => { if (feedsOf().some((f) => isStale(f))) tick(); });
}
