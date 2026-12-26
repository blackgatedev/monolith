// App flow: boot (initStore while the intro plays) → auth (if no session) → shell.
import { useEffect, useState } from 'react';
import { MotionConfig } from 'motion/react';
import { initStore, useSession, useSettings, useStore } from '@/store';
import { resumeSession } from '@/lib/api';
import { bridge, isTauri, isWeb } from '@/lib/bridge';
import { CAN } from '@/lib/platform';
import { lazyExport, Lazy, loadIntro, type IntroModule } from './external';
import { FallbackAuth, FallbackIntro } from './Boot';
import { Shell } from './Shell';
import { seedIfEmpty } from './seed';
import { ConfirmHost } from '@/ui/Modal';
import { Toaster } from '@/ui/Toast';
import { AiDetailsHost } from '@/ui/AiDetails';
import { startUpdater } from '@/lib/updater';
import { DemoTour } from '@/onboarding';
import './app.css';
import './wave2.css';
import '@/styles/mobile.css'; // phone layout and touch: scoped to html[data-phone|touch|ios]

type IntroProps = { onDone: () => void; onExited?: () => void; ready?: boolean; short?: boolean };
const Intro = lazyExport<IntroProps>(loadIntro, (m: IntroModule) => m.Intro as never, FallbackIntro);
const AuthScreen = lazyExport<{ onDone: () => void }>(loadIntro, (m: IntroModule) => m.AuthScreen, FallbackAuth);

if (import.meta.env.DEV) void import('./dev');

const INTRO_KEY = 'mono.introEnabled';
const readIntroPref = () => { try { return localStorage.getItem(INTRO_KEY) !== 'false'; } catch { return true; } };

/** Started at sign-in with `--hidden`: no intro (no WebGL while hidden) and no tour autoplay. */
const launchedHidden: Promise<boolean> = isTauri ? bridge.app.launchedHidden().catch(() => false) : Promise.resolve(false);

/** Default "launch at startup" to on after the first successful sign-in (respects a saved choice). */
async function defaultAutostartOn() {
  if (!CAN.background) return;
  try { if ((await bridge.kv.get<boolean>('app.autostart')) == null) await bridge.app.autostart.set(true); } catch { /* ignore */ }
}

export function App() {
  const ready = useStore((s) => s.ready);
  const session = useSession();
  // null = still asking Rust whether this is a background launch (render nothing heavy yet)
  const [hidden, setHidden] = useState<boolean | null>(isTauri ? null : false);
  const [introDone, setIntroDone] = useState(false);
  const [introGone, setIntroGone] = useState(false);
  const [short] = useState(() => !readIntroPref());
  const [needAuth, setNeedAuth] = useState(false);
  const [bootError, setBootError] = useState(false);
  const reduce = useSettings()?.theme.reduceMotion;

  // Updates are checked from launch on every screen (intro, sign-in, app), not only once signed in.
  // (The iOS app is updated by the App Store.)
  useEffect(() => { if (CAN.selfUpdate) return startUpdater(); }, []);

  useEffect(() => {
    void initStore().then(() => resumeSession()).catch((e) => {
      console.error('[monolith] store init failed', e);
      setBootError(true);
    });
  }, []);

  useEffect(() => {
    void launchedHidden.then((h) => {
      setHidden(h);
      if (h) { setIntroDone(true); setIntroGone(true); } // straight to the shell when the user opens it
    });
  }, []);

  useBackgroundShell(!!session);

  // Safety: if the intro never reports exit, drop it shortly after it's done.
  useEffect(() => {
    if (!introDone || introGone) return;
    const t = setTimeout(() => setIntroGone(true), 1200);
    return () => clearTimeout(t);
  }, [introDone, introGone]);

  useEffect(() => { if (ready && !session) setNeedAuth(true); }, [ready, session]);

  const showAuth = introDone && ready && needAuth;
  const showShell = introDone && ready && !!session && !needAuth;

  if (bootError) return <main role="alert">Monolith couldn’t open its local storage. Reload and check that browser storage is available.</main>;

  return (
    <MotionConfig reducedMotion={reduce ? 'always' : 'user'} transition={{ ease: [0.22, 1, 0.36, 1] }}>
      <ThemeSync />
      {showShell && <Shell entering={!introGone} />}
      {showAuth && (
        <div className="auth-root">
          <Lazy fallback={<div className="boot-black" />}>
            <AuthScreen onDone={async () => {
              try { await seedIfEmpty(); } catch (e) { console.error(e); } finally {
                setNeedAuth(false);
                if (!isWeb) void defaultAutostartOn();
                void import('@/onboarding').then((m) => m.maybeAutoPlayTour());
              }
            }} />
          </Lazy>
        </div>
      )}
      {!introGone && hidden === false && (
        <div className={`intro-root ${introDone ? 'leaving' : ''}`}>
          <Lazy fallback={<div className="boot-black" />}>
            <Intro short={short} ready={ready} onDone={() => setIntroDone(true)} onExited={() => setIntroGone(true)} />
          </Lazy>
        </div>
      )}
      <Toaster />
      <AiDetailsHost />
      <DemoTour />
      <ConfirmHost />
    </MotionConfig>
  );
}

/** Tray integration: tooltip mirrors the sync state; tray menu actions (sync now, pause notifications). */
function useBackgroundShell(signedIn: boolean) {
  useEffect(() => {
    if (!isTauri || !signedIn || !CAN.background) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    void import('@/lib/sync').then(({ useSyncStore, forceSync }) => {
      if (cancelled) return;
      const label = { synced: 'Synced', syncing: 'Syncing…', offline: 'Offline', error: 'Sync issue', local: 'On this device' } as const;
      let last = '';
      const push = () => {
        const st = useSyncStore.getState();
        const text = `Monolith · ${label[st.state as keyof typeof label] ?? 'Running'}${st.pending ? ` · ${st.pending} pending` : ''}`;
        if (text !== last) { last = text; void bridge.app.tray.setTooltip(text).catch(() => {}); }
      };
      push();
      const unsub = useSyncStore.subscribe(push);
      const offTray = bridge.app.onTrayAction((a) => {
        if (a === 'syncNow') void forceSync();
        else void import('@/ui/Toast').then(({ toast }) => toast(a === 'pauseNotifications' ? 'Desktop notifications paused for 1 hour' : 'Desktop notifications resumed'));
      });
      stop = () => { unsub(); offTray(); };
    });
    return () => { cancelled = true; stop?.(); };
  }, [signedIn]);
}

/** Mirrors settings.theme onto the document (reduce motion, density, accent) and remembers the intro pref. */
function ThemeSync() {
  const theme = useSettings()?.theme;
  useEffect(() => {
    const root = document.documentElement;
    const osReduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    root.dataset.reduceMotion = String(!!theme?.reduceMotion || osReduce);
    root.dataset.density = theme?.density ?? 'comfortable';
    if (theme?.accent) {
      root.style.setProperty('--accent', theme.accent);
      root.style.setProperty('--accent-glow', `color-mix(in srgb, ${theme.accent} 18%, transparent)`);
    }
    if (theme) { try { localStorage.setItem(INTRO_KEY, String(theme.introEnabled)); } catch { /* ignore */ } }
  }, [theme?.reduceMotion, theme?.density, theme?.accent, theme?.introEnabled]);
  return null;
}
