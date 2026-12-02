// App flow: boot (initStore while the intro plays) → auth (if no session) → shell.
import { useEffect, useState } from 'react';
import { MotionConfig } from 'motion/react';
import { initStore, useSession, useSettings, useStore } from '@/store';
import { resumeSession } from '@/lib/api';
import { lazyExport, Lazy, loadIntro, type IntroModule } from './external';
import { FallbackAuth, FallbackIntro } from './Boot';
import { Shell } from './Shell';
import { seedIfEmpty } from './seed';
import { ConfirmHost } from '@/ui/Modal';
import { Toaster } from '@/ui/Toast';
import { DemoTour } from '@/onboarding';
import './app.css';
import './wave2.css';

type IntroProps = { onDone: () => void; onExited?: () => void; ready?: boolean; short?: boolean };
const Intro = lazyExport<IntroProps>(loadIntro, (m: IntroModule) => m.Intro as never, FallbackIntro);
const AuthScreen = lazyExport<{ onDone: () => void }>(loadIntro, (m: IntroModule) => m.AuthScreen, FallbackAuth);

if (import.meta.env.DEV) void import('./dev');

const INTRO_KEY = 'mono.introEnabled';
const readIntroPref = () => { try { return localStorage.getItem(INTRO_KEY) !== 'false'; } catch { return true; } };

export function App() {
  const ready = useStore((s) => s.ready);
  const session = useSession();
  const [introDone, setIntroDone] = useState(false);
  const [introGone, setIntroGone] = useState(false);
  const [short] = useState(() => !readIntroPref());
  const [needAuth, setNeedAuth] = useState(false);
  const reduce = useSettings()?.theme.reduceMotion;

  useEffect(() => {
    void initStore().then(() => resumeSession()).catch((e) => console.error('[monolith] store init failed', e));
  }, []);

  // Safety: if the intro never reports exit, drop it shortly after it's done.
  useEffect(() => {
    if (!introDone || introGone) return;
    const t = setTimeout(() => setIntroGone(true), 1200);
    return () => clearTimeout(t);
  }, [introDone, introGone]);

  useEffect(() => { if (ready && !session) setNeedAuth(true); }, [ready, session]);

  const showAuth = introDone && ready && needAuth;
  const showShell = introDone && ready && !!session && !needAuth;

  return (
    <MotionConfig reducedMotion={reduce ? 'always' : 'user'} transition={{ ease: [0.22, 1, 0.36, 1] }}>
      <ThemeSync />
      {showShell && <Shell entering={!introGone} />}
      {showAuth && (
        <div className="auth-root">
          <Lazy fallback={<div className="boot-black" />}>
            <AuthScreen onDone={async () => {
              try { await seedIfEmpty(); } catch (e) { console.error(e); } finally { setNeedAuth(false); void import('@/onboarding').then((m) => m.maybeAutoPlayTour()); }
            }} />
          </Lazy>
        </div>
      )}
      {!introGone && (
        <div className={`intro-root ${introDone ? 'leaving' : ''}`}>
          <Lazy fallback={<div className="boot-black" />}>
            <Intro short={short} ready={ready} onDone={() => setIntroDone(true)} onExited={() => setIntroGone(true)} />
          </Lazy>
        </div>
      )}
      <Toaster />
      <DemoTour />
      <ConfirmHost />
    </MotionConfig>
  );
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
