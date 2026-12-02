// TEMP harness (?tour, optional &scene=N): boots the app with an offline demo profile and runs the tour.
// It wraps the bridge's write paths with counters BEFORE the app starts, so window.__tour.report()
// proves that a full tour never reaches the database, the outbox, kv or desktop notifications.
import { createRoot } from 'react-dom/client';
import type { Session } from '@monolith/shared';
import { bridge } from '@/lib/bridge';

type Obj = Record<string, unknown>;
const counts: Record<string, number> = {};
let counting = false;

function wrap(group: string, key: string) {
  const o = (bridge as unknown as Record<string, Obj>)[group]!;
  const orig = o[key] as (...a: unknown[]) => unknown;
  o[key] = (...a: unknown[]) => { if (counting && !(key === 'set' && a[0] === 'onboarding.tourSeen')) counts[`${group}.${key}`] = (counts[`${group}.${key}`] ?? 0) + 1; return orig.apply(o, a); };
}

export async function mountTourHarness() {
  for (const [g, k] of [['db', 'mutate'], ['db', 'applyRemote'], ['outbox', 'peek'], ['outbox', 'ack'], ['outbox', 'fail'], ['kv', 'set'], ['notify', 'show'], ['secrets', 'set']] as const) wrap(g, k);

  const qs = new URLSearchParams(location.search);
  if (qs.has('cloud')) {
    const now = Date.now();
    await bridge.kv.set('session', {
      mode: 'cloud', serverUrl: 'http://127.0.0.1:9', accessToken: 'tour-harness', expiresAt: now + 86_400_000,
      user: { id: 'u-john', username: 'john', email: 'john@example.com', name: 'John Carter', avatarAssetId: null, createdAt: now },
    } satisfies Session);
  }
  if (!(await bridge.kv.get('session'))) {
    const now = Date.now();
    const session: Session = {
      mode: 'local', serverUrl: null, accessToken: null, expiresAt: null,
      user: { id: 'u-john', username: 'john', email: 'john@example.com', name: 'John Carter', avatarAssetId: null, createdAt: now },
    };
    await bridge.kv.set('session', session);
  }
  const store = await import('@/store');
  await store.initStore();
  const { seedIfEmpty } = await import('@/app/seed');
  await seedIfEmpty().catch(() => {});
  const { App } = await import('@/app/App');
  createRoot(document.getElementById('root')!).render(<App />);

  const tour = await import('./index');
  const q = new URLSearchParams(location.search);
  const t0 = Date.now();
  while (!document.querySelector('.shell') && Date.now() - t0 < 20_000) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 1800));

  const api = {
    before: '', after: '', counts, firewall: tour.firewallHits,
    async start() {
      api.before = tour.realStateFingerprint();
      counting = true;
      await tour.startDemoTour();
      const scene = Number(q.get('scene') ?? 0);
      if (scene > 0) tour.goToScene(scene);
    },
    async end() {
      await tour.endDemoTour();
      counting = false;
      api.after = tour.realStateFingerprint();
      return api.report();
    },
    report() {
      return {
        unchanged: api.before === api.after, bridgeWrites: { ...counts }, firewallHits: { ...tour.firewallHits },
        totalBridgeWrites: Object.values(counts).reduce((a, b) => a + b, 0),
      };
    },
    state: () => tour.useTour.getState(),
  };
  (window as unknown as { __tour: typeof api }).__tour = api;
  if (!q.has('manual')) void api.start();
}
