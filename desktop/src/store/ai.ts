// AI presence slice: sessions from the server (WS snapshot/updates) + local MCP sessions.
// Sessions are ephemeral: active ones expire 10 min after their last update, ended ones
// stay visible for 10 minutes (the "recently finished" section / outcome chips).
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { AiLastActive, AiSession, ID, PageRecord } from '@monolith/shared';
import { getState } from './index';

const ACTIVE_TTL = 600_000; // 10 min, matches server AI_TTL_MS and shared PRESENCE_TTL_MS
const ENDED_TTL = 10 * 60_000;

interface AiState {
  sessions: Record<ID, AiSession>;
  /** ids of sessions that originate from this device's local MCP endpoint */
  local: Record<ID, true>;
  /** latest session per AI identity (`${userId}:${agent}`) — "last active · on what" */
  lastActive: Record<string, AiLastActive>;
  /** per-page history cache (server `/ai/page/:id` merged with local history) */
  pageHistory: Record<ID, AiSession[]>;
  /** ended local-MCP sessions, persisted in kv so history survives restarts */
  localHistory: AiSession[];
}
export const useAiStore = create<AiState>(() => ({ sessions: {}, local: {}, lastActive: {}, pageHistory: {}, localHistory: [] }));

const laKey = (x: { userId: ID; agent: string }) => `${x.userId}:${x.agent}`;

function pageTitleOf(pageId: ID | null): string | null {
  if (!pageId) return null;
  const rec = getState().records.get(pageId) as PageRecord | undefined;
  return rec?.type === 'page' ? rec.title || 'Untitled' : null;
}

export function lastActiveFromSession(x: AiSession): AiLastActive {
  return {
    userId: x.userId, userName: x.userName, userAvatarAssetId: x.userAvatarAssetId, agent: x.agent, agentLabel: x.agentLabel, model: x.model,
    active: !x.endedAt, sessionId: x.id, lastActiveAt: x.endedAt ?? x.updatedAt, task: x.task, status: x.status, pageId: x.pageId,
    pageTitle: pageTitleOf(x.pageId), spaceId: x.spaceId, workspaceId: x.workspaceId, scope: x.scope, workspaceIds: x.workspaceIds,
    outcome: x.outcome, summary: x.summary,
    detail: x.detail ?? null, project: x.project, branch: x.branch, phase: x.phase, progress: x.progress, steps: x.steps, startedAt: x.startedAt, endedAt: x.endedAt,
  };
}

/** Merge last-active entries (snapshot / REST). `replace` drops remote entries not in the list. */
export function setAiLastActive(list: AiLastActive[], opts: { replace?: boolean } = {}) {
  useAiStore.setState((s) => {
    const next: Record<string, AiLastActive> = opts.replace ? {} : { ...s.lastActive };
    if (opts.replace) for (const x of s.localHistory) { const k = laKey(x); const cur = next[k]; if (!cur || cur.lastActiveAt < (x.endedAt ?? x.updatedAt)) next[k] = lastActiveFromSession(x); }
    for (const x of list) { const k = laKey(x); const cur = next[k]; if (!cur || cur.lastActiveAt <= x.lastActiveAt) next[k] = x; }
    return { lastActive: next };
  });
}

export function setPageHistory(pageId: ID, list: AiSession[]) {
  useAiStore.setState((s) => {
    const map = new Map<ID, AiSession>();
    for (const x of [...s.localHistory.filter((h) => h.pageId === pageId), ...list]) map.set(x.id, x);
    return { pageHistory: { ...s.pageHistory, [pageId]: [...map.values()].sort((a, b) => b.startedAt - a.startedAt) } };
  });
}

export function upsertAiSessions(list: AiSession[], opts: { local?: boolean; replaceRemote?: boolean } = {}) {
  useAiStore.setState((s) => {
    const sessions: Record<ID, AiSession> = {};
    if (opts.replaceRemote) { for (const [id, x] of Object.entries(s.sessions)) if (s.local[id]) sessions[id] = x; }
    else Object.assign(sessions, s.sessions);
    for (const x of list) {
      const prev = sessions[x.id];
      // never let an older update overwrite a newer one
      if (prev && prev.updatedAt > x.updatedAt && !x.endedAt) continue;
      sessions[x.id] = x;
    }
    const local = opts.local ? { ...s.local, ...Object.fromEntries(list.map((x) => [x.id, true as const])) } : s.local;
    const lastActive = { ...s.lastActive };
    for (const x of list) {
      const k = laKey(x);
      const cur = lastActive[k];
      const at = x.endedAt ?? x.updatedAt;
      if (!cur || cur.lastActiveAt <= at || cur.sessionId === x.id) lastActive[k] = lastActiveFromSession(x);
    }
    let pageHistory = s.pageHistory;
    for (const x of list) {
      if (x.pageId && x.endedAt && pageHistory[x.pageId]) {
        pageHistory = { ...pageHistory, [x.pageId]: [x, ...pageHistory[x.pageId]!.filter((h) => h.id !== x.id)] };
      }
    }
    return { sessions, local, lastActive, pageHistory };
  });
}

// ── Local persistence (local spaces / local profile) ───────────────────────
const HISTORY_KEY = 'ai.localHistory';
const MAX_LOCAL = 400;
type KV = { get<T>(k: string): Promise<T | null>; set(k: string, v: unknown): Promise<void> };
let kv: KV | null = null;

/** Load persisted local history once (call at boot with bridge.kv). */
export async function loadLocalAiHistory(store: KV) {
  kv = store;
  const list = (await store.get<AiSession[]>(HISTORY_KEY)) ?? [];
  useAiStore.setState({ localHistory: list });
  setAiLastActive([]);
  const la: AiLastActive[] = [];
  for (const x of list) la.push(lastActiveFromSession(x));
  setAiLastActive(la);
}

/** Persist an ended local session. */
export function recordLocalAiSession(x: AiSession) {
  useAiStore.setState((s) => ({ localHistory: [x, ...s.localHistory.filter((h) => h.id !== x.id)].slice(0, MAX_LOCAL) }));
  void kv?.set(HISTORY_KEY, useAiStore.getState().localHistory);
}

export function endAiSession(id: ID, outcome: AiSession['outcome'], summary: string | null): AiSession | null {
  const cur = useAiStore.getState().sessions[id];
  if (!cur) return null;
  const now = Date.now();
  const next: AiSession = { ...cur, endedAt: now, updatedAt: now, outcome, summary, phase: 'finishing' };
  upsertAiSessions([next]);
  return next;
}

export const isActive = (s: AiSession, now = Date.now()) => !s.endedAt && now - s.updatedAt < ACTIVE_TTL;

function prune() {
  const now = Date.now();
  const { sessions, local } = useAiStore.getState();
  let changed = false;
  const next: Record<ID, AiSession> = {};
  for (const [id, s] of Object.entries(sessions)) {
    if (s.endedAt ? now - s.endedAt > ENDED_TTL : now - s.updatedAt > ACTIVE_TTL + ENDED_TTL) { changed = true; continue; }
    next[id] = s;
  }
  if (changed) {
    const l: Record<ID, true> = {};
    for (const id of Object.keys(local)) if (next[id]) l[id] = true;
    useAiStore.setState({ sessions: next, local: l });
  }
}
if (typeof window !== 'undefined') setInterval(prune, 15_000);

export interface AiFilter { workspaceId?: ID | null; spaceId?: string; pageId?: ID; pageIds?: Set<ID> | ID[] }

type Scoped = Pick<AiSession, 'userId' | 'spaceId' | 'workspaceId' | 'scope' | 'workspaceIds'>;
const myId = () => getState().session?.user.id;

/**
 * Where a session "lives" for a workspace context (null = Personal), same rules as the server's
 * `workspaceId` filter: its page's/explicit workspace; a page-less 'all' session shows in every workspace its
 * owner shares with the viewer (`workspaceIds`, server-filled); Personal excludes teammates' 'all' sessions.
 */
export function inAiContext(x: Scoped, ws: ID | null, me = myId()): boolean {
  const pageless = !x.spaceId;
  if (ws === null) return (x.workspaceId ?? null) === null && !(pageless && x.scope === 'all' && x.userId !== me);
  if ((x.workspaceId ?? null) === ws) return true;
  return pageless && x.scope === 'all' && (x.userId === me || !x.workspaceIds || x.workspaceIds.includes(ws));
}

/** UI scoping: your own AI sessions show in every context (Personal and each workspace); teammates' where they live. */
export function showsInAiContext(x: Scoped, ws: ID | null, me = myId()): boolean {
  return x.userId === me || inAiContext(x, ws, me);
}

function matches(s: AiSession, f: AiFilter) {
  if (f.workspaceId !== undefined && !showsInAiContext(s, f.workspaceId)) return false;
  if (f.spaceId !== undefined && s.spaceId !== f.spaceId) return false;
  if (f.pageId !== undefined && s.pageId !== f.pageId) return false;
  if (f.pageIds) {
    const set = f.pageIds instanceof Set ? f.pageIds : new Set(f.pageIds);
    if (!s.pageId || !set.has(s.pageId)) return false;
  }
  return true;
}

const byStart = (a: AiSession, b: AiSession) => a.startedAt - b.startedAt;

/** Active sessions matching the filter (stable shallow array). */
export function useAiSessions(filter: AiFilter = {}): AiSession[] {
  return useAiStore(useShallow((s) => Object.values(s.sessions).filter((x) => isActive(x) && matches(x, filter)).sort(byStart)));
}

/** Recently ended sessions matching the filter, newest first. */
export function useEndedAiSessions(filter: AiFilter = {}): AiSession[] {
  return useAiStore(useShallow((s) => Object.values(s.sessions).filter((x) => !!x.endedAt && matches(x, filter)).sort((a, b) => b.endedAt! - a.endedAt!)));
}

/** The (first) active session on a page, or the session that just ended on it. */
export function useAiOnPage(pageId: ID | null | undefined): AiSession | undefined {
  return useAiStore((s) => {
    if (!pageId) return undefined;
    let best: AiSession | undefined;
    for (const x of Object.values(s.sessions)) if (x.pageId === pageId && isActive(x) && (!best || x.startedAt < best.startedAt)) best = x;
    return best;
  });
}
export function useLastEndedOnPage(pageId: ID | null | undefined): AiSession | undefined {
  return useAiStore((s) => {
    if (!pageId) return undefined;
    let best: AiSession | undefined;
    for (const x of Object.values(s.sessions)) if (x.pageId === pageId && x.endedAt && (!best || x.endedAt > best.endedAt!)) best = x;
    return best;
  });
}
/** Set of page ids with an active session (for filters and tree dots). */
export function useAiPageIds(): Set<ID> {
  const ids = useAiStore(useShallow((s) => Object.values(s.sessions).filter((x) => isActive(x) && x.pageId).map((x) => x.pageId!).sort()));
  const [set, setSet] = useState(() => new Set(ids));
  useEffect(() => { setSet(new Set(ids)); }, [ids]);
  return set;
}
export const useHasAiOnPage = (pageId: ID) => useAiStore((s) => Object.values(s.sessions).some((x) => x.pageId === pageId && isActive(x)));

// ── 1 s ticker: only subscribers (timer texts) re-render ────────────────────
const useTick = create<{ now: number }>(() => ({ now: Date.now() }));
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (!document.hidden) useTick.setState({ now: Date.now() }); });
let tickers = 0;
let tickTimer: ReturnType<typeof setInterval> | null = null;
export function useNow1s(): number {
  useEffect(() => {
    tickers++;
    // No re-renders while the window is hidden (background/tray mode); catch up on show.
    if (!tickTimer) tickTimer = setInterval(() => { if (!document.hidden) useTick.setState({ now: Date.now() }); }, 1000);
    return () => { tickers--; if (!tickers && tickTimer) { clearInterval(tickTimer); tickTimer = null; } };
  }, []);
  return useTick((s) => s.now);
}

export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, '0')}m`;
}

export const OUTCOME_LABEL: Record<NonNullable<AiSession['outcome']>, string> = {
  done: 'Done', implemented_untested: 'Implemented · untested', bugged: 'Bugged', blocked: 'Blocked', abandoned: 'Stopped',
};

export function modelLabel(model: string): string {
  const m = model.toLowerCase();
  const claude = m.match(/claude-(opus|sonnet|haiku|fable)-(\d+)[-.](\d+)/);
  if (claude) return `${claude[1]![0]!.toUpperCase()}${claude[1]!.slice(1)} ${claude[2]}.${claude[3]}`;
  return model.replace(/^(openai|anthropic|google)\//, '');
}


// ── Last active · on what ───────────────────────────────────────────────────
// Stale "active" entries are shown as inactive. The copy must be stable per entry: a fresh object on
// every selector call makes useShallow's snapshot differ each time → React "Maximum update depth" loop.
const staleCopy = new WeakMap<AiLastActive, AiLastActive>();
function asInactive(x: AiLastActive): AiLastActive {
  let c = staleCopy.get(x);
  if (!c) { c = { ...x, active: false }; staleCopy.set(x, c); }
  return c;
}

/** One entry per AI identity shown in the workspace (yours always): live first, then most recent. */
export function useAiLastActive(workspaceId: ID | null | undefined): AiLastActive[] {
  return useAiStore(useShallow((s) => {
    const live = new Set(Object.values(s.sessions).filter((x) => isActive(x)).map((x) => laKey(x)));
    return Object.values(s.lastActive)
      .filter((x) => workspaceId === undefined || showsInAiContext(x, workspaceId ?? null))
      .map((x) => (x.active && !live.has(laKey(x)) && Date.now() - x.lastActiveAt > ACTIVE_TTL ? asInactive(x) : x))
      .sort((a, b) => Number(b.active) - Number(a.active) || b.lastActiveAt - a.lastActiveAt);
  }));
}

/** Most recent finished AI work on a page (for "Last worked on by …" when nothing is active). */
export function useLastAiOnPage(pageId: ID | null | undefined): AiSession | AiLastActive | undefined {
  return useAiStore((s) => {
    if (!pageId) return undefined;
    let best: AiSession | undefined;
    for (const x of Object.values(s.sessions)) if (x.pageId === pageId && x.endedAt && (!best || x.endedAt > best.endedAt!)) best = x;
    for (const x of s.pageHistory[pageId] ?? []) if (x.endedAt && (!best || x.endedAt > best.endedAt!)) best = x;
    for (const x of s.localHistory) if (x.pageId === pageId && x.endedAt && (!best || x.endedAt > best.endedAt!)) best = x;
    if (best) return best;
    let la: AiLastActive | undefined;
    for (const x of Object.values(s.lastActive)) if (x.pageId === pageId && !x.active && (!la || x.lastActiveAt > la.lastActiveAt)) la = x;
    return la;
  });
}

export function usePageHistory(pageId: ID | null | undefined): AiSession[] | undefined {
  return useAiStore((s) => (pageId ? s.pageHistory[pageId] : undefined));
}

// ── Server fetches (cloud) ──────────────────────────────────────────────────
const isCloud = () => getState().session?.mode === 'cloud';

/** GET /ai/last-active for a workspace (null = Personal). */
export async function fetchAiLastActive(workspaceId: ID | null) {
  if (!isCloud()) return;
  try {
    const { apiJson } = await import('@/lib/api');
    const list = await apiJson<AiLastActive[]>(`/ai/last-active${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`);
    setAiLastActive(list);
  } catch { /* older server */ }
}

/** GET /ai/page/:id → history timeline (merged with local history). */
export async function fetchAiPageHistory(pageId: ID) {
  if (!isCloud()) { setPageHistory(pageId, []); return; }
  try {
    const { apiJson } = await import('@/lib/api');
    const r = await apiJson<{ active: AiSession[]; history: AiSession[] }>(`/ai/page/${encodeURIComponent(pageId)}`);
    if (r.active.length) upsertAiSessions(r.active);
    setPageHistory(pageId, r.history);
  } catch { setPageHistory(pageId, []); }
}
