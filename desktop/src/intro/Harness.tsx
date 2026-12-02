/**
 * TEMP preview harness for the intro agent's scenes. Mounted from main.tsx:
 *   ?banners          all banner presets (+ thumbs, mark, lockup)
 *   ?banners=dune     one preset, full width, hero-sized (add &t=12 to freeze)
 *   ?intro            the intro (add &short, &notready, &t=1.4 to freeze a frame)
 *   ?auth             the sign-in screen
 * Remove the main.tsx block before shipping.
 */
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { BannerPreset } from '@monolith/shared';
import { BANNER_PRESETS, BannerArt, BannerThumb, Lockup, MonolithMark, Wordmark } from '@/art';
import { Intro } from './Intro';
import { AuthScreen } from './AuthScreen';

function Banners({ only, t }: { only: string | null; t?: number }) {
  if (only) {
    return (
      <div style={{ position: 'fixed', inset: 0, background: 'var(--bg)' }}>
        <BannerArt preset={only as BannerPreset} height={420} time={t} />
        <div style={{ position: 'absolute', left: 120, top: 190 }}>
          <div style={{ fontSize: 15, letterSpacing: '0.14em', color: 'var(--text-2)', textTransform: 'uppercase' }}>Good afternoon, John</div>
          <div style={{ fontSize: 64, fontWeight: 600, letterSpacing: '-0.03em' }}>Your workspace.</div>
        </div>
      </div>
    );
  }
  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'auto', background: 'var(--bg)', padding: 40 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 48, marginBottom: 32 }}>
        <Lockup size={44} />
        <Lockup size={20} />
        <MonolithMark size={64} glow animated />
        <MonolithMark size={16} />
        <Wordmark size={28} />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24 }}>
        {BANNER_PRESETS.map((p) => (
          <div key={p.name} style={{ border: '1px solid var(--line)', borderRadius: 14, overflow: 'hidden' }}>
            <BannerArt preset={p.name} height={200} time={t} />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 14px', color: 'var(--text-2)' }}>
              <span>{p.label} · {p.hint}</span>
              <BannerThumb preset={p.name} width={96} height={36} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function IntroDemo({ short, notReady, t }: { short: boolean; notReady: boolean; t?: number }) {
  const [ready, setReady] = useState(!notReady);
  const [shell, setShell] = useState(false);
  const [gone, setGone] = useState(false);
  const [run, setRun] = useState(0);
  useEffect(() => {
    if (notReady) {
      const id = setTimeout(() => setReady(true), 6000);
      return () => clearTimeout(id);
    }
  }, [notReady, run]);
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'var(--bg)' }}>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          transition: 'opacity 600ms var(--ease-out), transform 900ms var(--ease-out)',
          opacity: shell ? 1 : 0,
          transform: shell ? 'none' : 'scale(1.02)',
        }}
      >
        <BannerArt preset="dune" height={420} />
        <div style={{ position: 'absolute', left: 120, top: 190 }}>
          <div style={{ fontSize: 15, letterSpacing: '0.14em', color: 'var(--text-2)', textTransform: 'uppercase' }}>Good afternoon</div>
          <div style={{ fontSize: 64, fontWeight: 600, letterSpacing: '-0.03em' }}>Your workspace.</div>
          <button
            style={{ marginTop: 24, padding: '8px 14px', border: '1px solid var(--line-strong)', borderRadius: 10 }}
            onClick={() => { setShell(false); setGone(false); setReady(!notReady); setRun((r) => r + 1); }}
          >
            Replay
          </button>
        </div>
      </div>
      {!gone && (
        <Intro key={run} ready={ready} short={short} freezeAt={t} onDone={() => setShell(true)} onExited={() => setGone(true)} />
      )}
    </div>
  );
}

export function mountIntroHarness(): boolean {
  const q = new URLSearchParams(location.search);
  const t = q.has('t') ? Number(q.get('t')) : undefined;
  let el: React.ReactNode = null;
  if (q.has('banners')) el = <Banners only={q.get('banners') || null} t={t} />;
  else if (q.has('intro')) el = <IntroDemo short={q.has('short')} notReady={q.has('notready')} t={t} />;
  else if (q.has('auth')) el = <AuthScreen onDone={() => console.log('[harness] auth done')} />;
  if (!el) return false;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483000;';
  document.body.appendChild(host);
  createRoot(host).render(el);
  return true;
}
