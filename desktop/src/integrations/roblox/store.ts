// Roblox view state: connected games, the selected game/range, the overview, and live sync pushes.
import { create } from 'zustand';
import type { InsightPatch, RbxGame, RbxInsight, RbxOverview, RbxPush, RbxRange } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { errorText, rbx } from './api';

interface RobloxState {
  loaded: boolean;
  games: RbxGame[];
  error: string | null;
  gameId: string | null;
  range: RbxRange;
  overview: RbxOverview | null;
  overviewKey: string | null;
  loadingOverview: boolean;
  /** Insight to open (from a notification or a link). */
  focusInsight: string | null;
  /** The connect showcase is playing for this game id. */
  showcase: string | null;
  /** Bumped when insights changed (push) so open panels refetch. */
  rev: number;
}

export const useRoblox = create<RobloxState>(() => ({
  loaded: false, games: [], error: null, gameId: null, range: '7d', overview: null, overviewKey: null, loadingOverview: false,
  focusInsight: null, showcase: null, rev: 0,
}));
const set = useRoblox.setState;
const get = useRoblox.getState;

const PREF_KEY = 'roblox.view.v1';

export async function loadGames() {
  try {
    const [{ games }, pref] = await Promise.all([rbx.games(), bridge.kv.get<{ gameId?: string; range?: RbxRange }>(PREF_KEY).catch(() => null)]);
    const cur = get().gameId;
    const pick = games.find((g) => g.id === cur)?.id ?? games.find((g) => g.id === pref?.gameId)?.id ?? games[0]?.id ?? null;
    set({ games, loaded: true, error: null, gameId: pick, range: pref?.range ?? get().range });
    if (pick) void loadOverview();
  } catch (e) {
    set({ loaded: true, error: errorText(e) });
  }
}

export function selectGame(id: string) {
  if (get().gameId === id) return;
  set({ gameId: id, overview: null, overviewKey: null });
  void bridge.kv.set(PREF_KEY, { gameId: id, range: get().range }).catch(() => {});
  void loadOverview();
}

export function setRange(range: RbxRange) {
  set({ range });
  void bridge.kv.set(PREF_KEY, { gameId: get().gameId, range }).catch(() => {});
  void loadOverview();
}

let seq = 0;
export async function loadOverview(quiet = false) {
  const { gameId, range } = get();
  if (!gameId) return;
  const key = gameId + ':' + range;
  const my = ++seq;
  if (!quiet) set({ loadingOverview: true });
  try {
    const overview = await rbx.overview(gameId, range);
    if (my !== seq) return;
    set({ overview, overviewKey: key, loadingOverview: false, error: null, games: get().games.map((g) => g.id === overview.game.id ? overview.game : g) });
  } catch (e) {
    if (my === seq) set({ loadingOverview: false, error: errorText(e) });
  }
}

export function upsertGame(game: RbxGame) {
  const games = get().games.some((g) => g.id === game.id) ? get().games.map((g) => g.id === game.id ? game : g) : [...get().games, game];
  set({ games });
}
export function removeGame(id: string) {
  const games = get().games.filter((g) => g.id !== id);
  set({ games, gameId: get().gameId === id ? games[0]?.id ?? null : get().gameId, overview: get().gameId === id ? null : get().overview });
  if (get().gameId) void loadOverview();
}

/** Optimistic insight update (dismiss / snooze / link task). */
export async function patchInsight(insight: RbxInsight, patch: InsightPatch) {
  const ov = get().overview;
  const apply = (i: RbxInsight) => i.id === insight.id ? { ...i, ...patch } : i;
  if (ov) set({ overview: { ...ov, attention: ov.attention.map(apply), wins: ov.wins.map(apply) } });
  try {
    const next = await rbx.patchInsight(insight.id, patch);
    const o = get().overview;
    if (o) set({ overview: { ...o, attention: o.attention.map((i) => i.id === next.id ? next : i), wins: o.wins.map((i) => i.id === next.id ? next : i) } });
    return next;
  } catch (e) {
    if (ov) set({ overview: ov });
    throw e;
  }
}

/** WS push from the server (see sync.ts). */
export function onRobloxPush(msg: RbxPush) {
  if (msg.kind === 'sync') {
    set({ games: get().games.map((g) => g.id === msg.gameId ? { ...g, sync: msg.sync } : g) });
    if (msg.gameId === get().gameId && msg.sync.status === 'idle') void loadOverview(true);
  } else if (msg.kind === 'insights') {
    set({ rev: get().rev + 1 });
    if (msg.gameId === get().gameId) void loadOverview(true);
  }
}

export const currentGame = () => { const s = get(); return s.games.find((g) => g.id === s.gameId) ?? null; };
