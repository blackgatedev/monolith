// Roblox analytics client. Talks to the Monolith server (server/src/roblox), or to the in-browser
// demo backend (./mock) in the dev harness and in local-only sessions that ask for the demo.
import type {
  AdCampaign, AdsResult, BehaviorResult, CohortGrid, PriceExperiment, CreateGameReq, InsightPatch, KeyCheckReq, KeyCheckRes, MetricDef, PlaceVersion, ProductsResult,
  RbxDigest, RbxGame, RbxInsight, RbxOverview, RbxRange, SeriesQuery, SeriesResult, SyncState, UpdateGameReq,
} from '@monolith/shared';
import { ApiError, apiJson } from '@/lib/api';

export interface RobloxBackend {
  catalog(): Promise<{ metrics: MetricDef[] }>;
  keyCheck(req: KeyCheckReq): Promise<KeyCheckRes>;
  games(): Promise<{ games: RbxGame[] }>;
  createGame(req: CreateGameReq): Promise<RbxGame>;
  updateGame(id: string, req: UpdateGameReq): Promise<RbxGame>;
  deleteGame(id: string): Promise<void>;
  sync(id: string): Promise<{ sync: SyncState }>;
  overview(id: string, range: RbxRange): Promise<RbxOverview>;
  series(id: string, q: SeriesQuery): Promise<SeriesResult>;
  insights(id: string, status: 'open' | 'all'): Promise<{ insights: RbxInsight[] }>;
  patchInsight(id: string, patch: InsightPatch): Promise<RbxInsight>;
  products(id: string, range: RbxRange): Promise<ProductsResult>;
  versions(id: string, from: number, to: number): Promise<{ versions: PlaceVersion[] }>;
  behavior(id: string, range: RbxRange): Promise<BehaviorResult>;
  cohorts(id: string, granularity: 'day' | 'week'): Promise<CohortGrid>;
  digest(id: string): Promise<RbxDigest | null>;
  experiments(id: string): Promise<{ experiments: PriceExperiment[] }>;
  ads(id: string, range: RbxRange): Promise<AdsResult>;
  /** Pause or resume only. The caller must have shown the user a confirmation first. */
  setAdState(id: string, campaignId: string, state: 'paused' | 'active'): Promise<AdCampaign>;
}

const enc = encodeURIComponent;
const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });
const patch = (body: unknown): RequestInit => ({ method: 'PATCH', body: JSON.stringify(body) });

export const serverBackend: RobloxBackend = {
  catalog: () => apiJson('/roblox/catalog'),
  keyCheck: (req) => apiJson('/roblox/key-check', post(req)),
  games: () => apiJson('/roblox/games'),
  createGame: (req) => apiJson('/roblox/games', post(req)),
  updateGame: (id, req) => apiJson(`/roblox/games/${enc(id)}`, patch(req)),
  deleteGame: async (id) => { await apiJson(`/roblox/games/${enc(id)}`, { method: 'DELETE' }); },
  sync: (id) => apiJson(`/roblox/games/${enc(id)}/sync`, post({})),
  overview: (id, range) => apiJson(`/roblox/games/${enc(id)}/overview?range=${range}`),
  series: (id, q) => apiJson(`/roblox/games/${enc(id)}/series`, post(q)),
  insights: (id, status) => apiJson(`/roblox/games/${enc(id)}/insights?status=${status}`),
  patchInsight: (id, p) => apiJson(`/roblox/insights/${enc(id)}`, patch(p)),
  products: (id, range) => apiJson(`/roblox/games/${enc(id)}/products?range=${range}`),
  versions: (id, from, to) => apiJson(`/roblox/games/${enc(id)}/versions?from=${from}&to=${to}`),
  behavior: (id, range) => apiJson(`/roblox/games/${enc(id)}/behavior?range=${range}`),
  cohorts: (id, g) => apiJson(`/roblox/games/${enc(id)}/cohorts?granularity=${g}`),
  digest: (id) => apiJson(`/roblox/games/${enc(id)}/digest`),
  experiments: (id) => apiJson(`/roblox/games/${enc(id)}/experiments`),
  ads: (id, range) => apiJson(`/roblox/games/${enc(id)}/ads?range=${range}`),
  setAdState: (id, campaignId, state) => apiJson(`/roblox/games/${enc(id)}/ads/${enc(campaignId)}/state`, post({ state, confirm: true })),
};

let backend: RobloxBackend = serverBackend;
let demo = false;

/** Switch to the in-browser demo backend (dev harness, or "Preview with sample data"). */
export async function useDemoBackend() {
  const { mockBackend } = await import('./mock');
  backend = mockBackend;
  demo = true;
}
export function useServerBackend() { backend = serverBackend; demo = false; }
export const isDemo = () => demo;

export const rbx: RobloxBackend = new Proxy({} as RobloxBackend, {
  get: (_t, key: keyof RobloxBackend) => (...args: unknown[]) => (backend[key] as (...a: unknown[]) => unknown)(...args),
});

/** A human sentence for an API failure. */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'not_cloud') return 'Roblox analytics runs on your Monolith server. Sign in to a cloud account to connect a game.';
    if (e.code === 'network') return 'Can’t reach your Monolith server right now.';
    if (e.code === 'invalid_key') return 'Roblox rejected that API key.';
    if (e.code === 'rate_limited') return 'Roblox is rate-limiting requests. Try again in a minute.';
    if (e.code === 'roblox_unavailable') return 'Roblox’s API didn’t respond. Try again shortly.';
    if (e.code === 'not_found') return 'This game isn’t available. It may have been removed, or you lost access.';
    if (e.code === 'forbidden' || e.code.startsWith('feature_disabled')) return 'You don’t have access to this.';
    return e.message || 'Something went wrong.';
  }
  return e instanceof Error ? e.message : String(e);
}
