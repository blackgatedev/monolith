// Onboarding demo tour. Mount <DemoTour/> once; call startDemoTour() to replay,
// maybeAutoPlayTour() once after the first sign-in (kv `onboarding.tourSeen`).
import { bridge, isWeb } from '@/lib/bridge';
import { IS_TOUCH, isPhone } from '@/lib/platform';
import { startDemoTour, endDemoTour, goToScene, TOUR_SEEN_KEY } from './tour';

export { DemoTour } from './DemoTour';
export { startDemoTour, endDemoTour, goToScene, TOUR_SEEN_KEY };
export { useTour } from './engine';
export { inSandbox, firewallHits, realStateFingerprint } from './sandbox';
import { firewallHits, realStateFingerprint } from './sandbox';

const MIN_W = 1100, MIN_H = 700;

/** Auto-play once, right after the first successful sign-in. Small windows get a "Watch the tour" toast instead. */
export async function maybeAutoPlayTour() {
  try { if (await bridge.kv.get(TOUR_SEEN_KEY)) return; } catch { return; }
  const t0 = Date.now();
  while (!document.querySelector('.shell') && Date.now() - t0 < 10_000) await new Promise((r) => setTimeout(r, 120));
  if (!document.querySelector('.shell')) return;
  if (isWeb && matchMedia('(max-width: 760px)').matches) {
    await bridge.kv.set(TOUR_SEEN_KEY, true).catch(() => {});
    return;
  }
  await new Promise((r) => setTimeout(r, 1100)); // let the shell's entrance settle
  // The tour is a scripted mouse pointer moving through the desktop layout: with a finger, or in the
  // phone layout, there is nothing for it to point at.
  if (IS_TOUCH || isPhone()) {
    try { await bridge.kv.set(TOUR_SEEN_KEY, true); } catch { /* ignore */ }
    return;
  }
  if (isWeb || innerWidth < MIN_W || innerHeight < MIN_H) {
    try { await bridge.kv.set(TOUR_SEEN_KEY, true); } catch { /* ignore */ }
    const { toast } = await import('@/ui/Toast');
    toast('A one-minute tour of Monolith is ready', { action: { label: 'Watch the tour', onClick: () => void startDemoTour() }, duration: 12_000 });
    return;
  }
  void startDemoTour();
}

// Stable handle for QA scripts and devtools (the module URL can change under HMR).
if (typeof window !== 'undefined') {
  void import('./engine').then((e) => {
    (window as unknown as { __monolithTour: unknown }).__monolithTour = { start: startDemoTour, end: endDemoTour, goTo: goToScene, state: () => e.useTour.getState(), fingerprint: realStateFingerprint, firewall: firewallHits, bridge };
  });
}
