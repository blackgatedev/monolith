/**
 * TEMP preview harness for the intro agent's scenes. Mounted from main.tsx:
 *   ?banners          all banner presets (+ thumbs, mark, lockup)
 *   ?banners=dune     one preset, full width, hero-sized (add &t=12 to freeze)
 *   ?banners=check    compile + time every preset's shader; JSON report in #banner-check
 *   ?banners=picker   the banner picker (mock bridge)
 *   ?banners=strip    every preset at hero size in one column (add &t=12 to freeze)
 *   ?intro            the intro (add &short, &notready, &t=1.4 to freeze a frame)
 *   ?auth             the sign-in screen
 * Remove the main.tsx block before shipping.
 */
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { BannerPreset } from '@monolith/shared';
import { BANNER_PRESETS, BannerArt, BannerThumb, Lockup, MonolithMark, Wordmark } from '@/art';
import { compileProgram } from '@/art/renderer';
import { VERT, fragmentFor } from '@/art/shaders';
import { BannerPicker } from '@/ui/BannerPicker';
import { Intro } from './Intro';
import { AuthScreen } from './AuthScreen';

/** Compile every preset in a private WebGL2 context, then time `frames` full-banner draws each. */
function checkShaders(w = 1100, h = 260, frames = 30) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const gl = c.getContext('webgl2', { antialias: false, preserveDrawingBuffer: false });
  if (!gl) return { error: 'no webgl2' };
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const px = new Uint8Array(4);
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const out: Record<string, unknown> = { renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), size: `${w}x${h}` };
  for (const p of BANNER_PRESETS) {
    const t0 = performance.now();
    const fs = fragmentFor(p.name);
    const sh = gl.createShader(gl.FRAGMENT_SHADER)!;
    gl.shaderSource(sh, fs); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { out[p.name] = { ok: false, log: gl.getShaderInfoLog(sh) }; continue; }
    const prog = compileProgram(gl, VERT, fs);
    if (!prog) { out[p.name] = { ok: false, log: 'link' }; continue; }
    gl.useProgram(prog);
    gl.uniform2f(gl.getUniformLocation(prog, 'uRes'), w, h);
    gl.uniform1f(gl.getUniformLocation(prog, 'uSeed'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const compileMs = performance.now() - t0;
    const t1 = performance.now();
    for (let i = 0; i < frames; i++) {
      gl.uniform1f(gl.getUniformLocation(prog, 'uTime'), 8 + i / 30);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // sync per frame: an upper bound on GPU time
    }
    out[p.name] = { ok: true, compileMs: +compileMs.toFixed(1), frameMs: +((performance.now() - t1) / frames).toFixed(2) };
  }
  return out;
}

function ShaderCheck() {
  const [res, setRes] = useState<string>('running');
  useEffect(() => { setRes(JSON.stringify(checkShaders(), null, 1)); }, []);
  return <pre id="banner-check" style={{ position: 'fixed', inset: 0, overflow: 'auto', padding: 20, background: 'var(--bg)', color: 'var(--text)', font: '12px/1.4 monospace' }}>{res}</pre>;
}

function PickerDemo() {
  const [b, setB] = useState<import('@monolith/shared').Banner>({ type: 'preset', name: 'chrome' });
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'var(--bg)', padding: 40 }}>
      <div className="mono-popover" style={{ position: 'relative', display: 'inline-block' }}>
        <BannerPicker value={b} onChange={setB} spaceId="local" />
      </div>
    </div>
  );
}

function Banners({ only, t }: { only: string | null; t?: number }) {
  if (only === 'check') return <ShaderCheck />;
  if (only === 'picker') return <PickerDemo />;
  if (only === 'strip') {
    return (
      <div style={{ position: 'fixed', inset: 0, overflow: 'auto', background: 'var(--bg)' }}>
        {BANNER_PRESETS.map((p) => (
          <div key={p.name} style={{ position: 'relative', borderBottom: '1px solid var(--line)' }}>
            <BannerArt preset={p.name} height={240} time={t} />
            <div style={{ position: 'absolute', left: 24, top: 16, color: 'var(--text-2)', fontSize: 13 }}>{p.label} · {p.name}</div>
          </div>
        ))}
      </div>
    );
  }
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
