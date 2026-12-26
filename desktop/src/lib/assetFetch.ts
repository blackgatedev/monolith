// On-demand asset bytes. Background sync downloads the bytes of every asset record this device holds
// (`assets.missing()`), but an asset can be referenced without its record being here: a space or workspace
// icon uploaded into its creator's `user:` scope, another member's avatar, an image whose record hasn't been
// pulled yet. Anything that renders an asset (useAssetUrl, file cards) calls ensureAsset(): when the bytes
// aren't local it fetches them from the server (which checks read access), stores them locally (offline
// later) and announces `monolith:asset` so views re-render with the now-available URL.
import type { ID } from '@monolith/shared';
import { bridge, isWeb } from '@/lib/bridge';
import { authedFetch } from '@/lib/api';
import { getState } from '@/store';

export const ASSET_EVENT = 'monolith:asset';

const present = new Set<ID>();
const inflight = new Map<ID, Promise<boolean>>();
const backoff = new Map<ID, { n: number; next: number }>();
const profileKey = () => {
  const session = getState().session;
  return JSON.stringify([session?.serverUrl, session?.user.id]);
};

/** Tell views showing `id` that its bytes are now local. */
export function announceAsset(id: ID) {
  present.add(id);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(ASSET_EVENT, { detail: id }));
}

/** Ms until a failed fetch of `id` may be retried (null when it isn't waiting on a retry). */
export function retryIn(id: ID): number | null {
  if (present.has(id)) return null;
  const b = backoff.get(id);
  return b ? Math.max(250, b.next - Date.now()) : null;
}

/** Make sure the bytes of `id` are local. Resolves true when they were just fetched (views should refresh). */
export function ensureAsset(id: ID | null | undefined): Promise<boolean> {
  if (!id || present.has(id)) return Promise.resolve(false);
  const running = inflight.get(id);
  if (running) return running;
  const b = backoff.get(id);
  if (b && Date.now() < b.next) return Promise.resolve(false);
  const p = (async () => {
    const profile = profileKey();
    try {
      if (await bridge.assets.has(id)) { present.add(id); return false; }
      const s = getState().session;
      if (s?.mode !== 'cloud' || !s.serverUrl) return false;
      const res = await authedFetch(`/assets/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error(String(res.status));
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (isWeb && profile !== profileKey()) return false;
      await bridge.assets.putBytes(id, bytes);
      backoff.delete(id);
      announceAsset(id);
      return true;
    } catch {
      const n = (b?.n ?? 0) + 1;
      backoff.set(id, { n, next: Date.now() + Math.min(600_000, 3_000 * 2 ** n) });
      return false;
    } finally {
      inflight.delete(id);
    }
  })();
  inflight.set(id, p);
  return p;
}
