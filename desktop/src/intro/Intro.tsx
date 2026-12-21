import { useEffect, useId, useRef } from 'react';
import { LOCKUP_SLASH_D, LOCKUP_STAR_D, WORDMARK_LETTERS_D } from '@/art/brandPaths';
import { compileProgram, reducedMotion } from '@/art/renderer';
import { STAR_IMAGE } from '@/art/spark';
import { INTRO_FRAG, INTRO_VERT } from './introShader';
import './intro.css';

export interface IntroProps {
  /** Fires when the reveal starts, so the shell can animate in underneath. */
  onDone: () => void;
  /** Fires once the intro's last layer has faded (unmount it then). */
  onExited?: () => void;
  /** True once the app has loaded (`initStore()` resolved). Until then the intro holds on a breathing spark. */
  ready?: boolean;
  /** ~600 ms version for repeat launches: spark flash plus bloom wipe. */
  short?: boolean;
  /** Preview only: freeze the timeline at this time (seconds). */
  freezeAt?: number;
}

/* ── timeline (seconds) ─────────────────────────────────────────────────── */
const FULL = {
  ignite: 0.12,
  armsH: [0.2, 0.9] as const,
  armsV: [0.3, 1.0] as const,
  arcs: [0.48, 1.55] as const,
  settle: [0.9, 1.8] as const,
  slide: [0.98, 1.52] as const,
  slash: [1.2, 1.46] as const,
  letters: 1.28,
  stagger: 0.055,
  letterDur: 0.6,
  crisp: [1.4, 1.85] as const,
  hold: 2.2,
  recede: [2.2, 2.55] as const,
  push: [2.22, 2.74] as const,
  reveal: 2.6,
  end: 3.2,
};
const SHORT = {
  ignite: 0,
  armsH: [0.02, 0.22] as const,
  armsV: [0.04, 0.24] as const,
  hold: 0.2,
  push: [0.16, 0.46] as const,
  reveal: 0.28,
  end: 0.62,
};

/** Official lockup viewBox (source units) and where the spark sits inside it. */
const VB = { x: 79, y: 81, w: 1783, h: 439 } as const;
const LOCKUP_STAR = { cx: 325.3, cy: 324.8, unit: 234.3 } as const; // center + units per emblem unit
const EM = 283; // one "em" of the wordmark in source units (letters are 0.72em tall)

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const prog = (t: number, [a, b]: readonly [number, number]) => clamp01((t - a) / (b - a));
const outExpo = (x: number) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x));
const outCubic = (x: number) => 1 - Math.pow(1 - x, 3);
const inOutCubic = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const inCubic = (x: number) => x * x * x;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** Ring radius for the reveal: starts quick out of the spark, decelerates to the corners. */
const wipeRadius = (k: number, W: number, H: number, x: number, y: number) =>
  (1 - Math.pow(1 - k, 1.7)) * (Math.hypot(Math.max(x, W - x), Math.max(y, H - y)) + H * 0.14);

/** Full-window intro: a point of light ignites into the spark, the arcs sweep, the wordmark resolves, then the camera pushes through and a light ring reveals the app. */
export function Intro({ onDone, onExited, ready = true, short = false, freezeAt }: IntroProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lockupRef = useRef<SVGSVGElement>(null);
  const markRef = useRef<SVGPathElement>(null);
  const slashRef = useRef<SVGPathElement>(null);
  const lettersRef = useRef<(SVGPathElement | null)[]>([]);
  const clipId = `mn-intro-clip-${useId().replace(/:/g, '')}`;

  // live props for the rAF loop without re-running the effect
  const live = useRef({ ready, onDone, onExited });
  live.current = { ready, onDone, onExited };

  useEffect(() => {
    const root = rootRef.current!;
    const canvas = canvasRef.current!;
    const reduce = reducedMotion(root);

    // ── reduced motion: a calm crossfade, no light show ────────────────
    if (reduce) {
      root.dataset.mode = 'reduced';
      let raf = 0;
      let doneFired = false;
      const t0 = performance.now();
      const step = () => {
        const t = (performance.now() - t0) / 1000;
        const minT = short ? 0.25 : 0.9;
        if (t >= minT && live.current.ready && !doneFired) {
          doneFired = true;
          root.dataset.leaving = 'true';
          live.current.onDone();
          setTimeout(() => live.current.onExited?.(), 360);
          return;
        }
        raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
      return () => cancelAnimationFrame(raf);
    }

    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' }); // high-performance moves the whole GPU process onto a discrete GPU, for good
    const program = gl && compileProgram(gl, INTRO_VERT, INTRO_FRAG);
    if (!gl || !program) {
      // no WebGL2: fall back to the reduced crossfade
      root.dataset.mode = 'reduced';
      const id = setTimeout(function wait() {
        if (!live.current.ready) return void setTimeout(wait, 100);
        root.dataset.leaving = 'true';
        live.current.onDone();
        setTimeout(() => live.current.onExited?.(), 360);
      }, short ? 250 : 900);
      return () => clearTimeout(id);
    }

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(program);
    const U = (n: string) => gl.getUniformLocation(program, n);
    const u = {
      res: U('uRes'), dpr: U('uDpr'), w: U('uW'), star: U('uStar'), starScale: U('uStarScale'), arms: U('uArms'),
      starI: U('uStarI'), core: U('uCore'), flare: U('uFlare'), arcHead: U('uArcHead'), arcSettle: U('uArcSettle'),
      arcScale: U('uArcScale'), arcI: U('uArcI'), push: U('uPush'), wipe: U('uWipe'), dust: U('uDust'), breath: U('uBreath'),
      tex: U('uStarTex'), texOn: U('uTexOn'),
    };

    // the official star as a texture: the WebGL silhouette is exactly the logo
    let texOn = 0;
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(u.tex, 0);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (gl.isContextLost()) return;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      texOn = 1;
    };
    img.src = STAR_IMAGE.url;

    // ── layout ────────────────────────────────────────────────────────
    let dpr = 1;
    let W = 0, H = 0; // css px
    let markCx = 0, markCy = 0, markScale = 1; // css px; emblem center + px/unit
    let pxu = 1; // css px per lockup source unit
    const measure = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 1.25);
      W = window.innerWidth;
      H = window.innerHeight;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
      const r = lockupRef.current?.getBoundingClientRect();
      if (r && r.width > 0) {
        pxu = r.width / VB.w;
        markScale = LOCKUP_STAR.unit * pxu;
        markCx = r.left + (LOCKUP_STAR.cx - VB.x) * pxu;
        markCy = r.top + (LOCKUP_STAR.cy - VB.y) * pxu;
      }
    };

    // ── clock ─────────────────────────────────────────────────────────
    const TL = short ? SHORT : FULL;
    let T = 0;          // timeline time
    let rate = 1;       // >1 while fast-forwarding a skip
    let last = 0;
    let wall = 0;
    let breath = 0;
    let started = false;
    let doneFired = false;
    let exited = false;
    let raf = 0;

    let skipQueued = false;
    const applySkip = () => {
      const target = live.current.ready ? TL.reveal : TL.hold;
      if (T < target - 0.05) rate = Math.max(rate, (target - T) / 0.32);
    };
    const skip = (e?: Event) => {
      if (exited) return;
      if (e instanceof KeyboardEvent && (e.metaKey || e.ctrlKey || e.altKey) && e.key !== 'Escape') return;
      // fonts may still be loading: remember the request and honor it on the first frame
      if (!started) skipQueued = true;
      else applySkip();
    };
    window.addEventListener('keydown', skip);
    root.addEventListener('pointerdown', skip);

    const setLetters = (t: number) => {
      const els = lettersRef.current;
      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        if (!el) continue;
        const k = clamp01((t - (FULL.letters + i * FULL.stagger)) / FULL.letterDur);
        const e = outExpo(k);
        const track = outCubic(clamp01((t - FULL.letters) / 1.0));
        const spread = (i - (els.length - 1) / 2) * 0.09 * EM * (1 - track); // tracking settles inward
        el.style.opacity = String(clamp01(k * 2.2));
        // SVG user units: px here are source units of the lockup
        el.style.transform = `translate(${spread.toFixed(2)}px, ${((1 - e) * 0.62 * EM).toFixed(2)}px)`;
        el.style.filter = k >= 1 ? 'none' : `blur(${(((1 - e) * 9) / pxu).toFixed(2)}px)`;
      }
    };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = last ? Math.min((now - last) / 1000, 0.1) : 0;
      last = now;
      wall += dt;
      const { ready: isReady } = live.current;
      if (skipQueued) {
        skipQueued = false;
        applySkip();
      }

      if (freezeAt !== undefined) {
        T = freezeAt;
      } else {
        T += dt * rate;
        if (!isReady && T >= TL.hold) {
          T = TL.hold;
          rate = 1;
        }
        if (isReady && rate > 1 && T >= TL.reveal) rate = 1;
      }
      const holding = !isReady && T >= TL.hold && freezeAt === undefined;
      breath = lerp(breath, holding ? 1 : 0, 1 - Math.exp(-dt * 3));
      const pulse = breath * (0.5 + 0.5 * Math.sin(wall * 2.1));

      const cx = W / 2, cy = H / 2;
      let starX = cx, starY = cy, scale = markScale, armsH = 0, armsV = 0, starI = 0, core = 1, fl = 0;
      let arcHead = 0, arcSettle = 0, arcI = 0, arcScale = 1, push = 0, wipe = -1, dust = 0;

      if (!short) {
        const ign = clamp01((T - FULL.ignite) / 0.16);
        starI = ign * (1 + 0.9 * Math.exp(-Math.max(0, T - FULL.ignite - 0.14) * 5) * ign);
        // once the crisp mark lands, the light settles to a quiet glow behind it
        starI *= 1 - 0.5 * outCubic(prog(T, FULL.crisp));
        armsH = outExpo(prog(T, FULL.armsH));
        armsV = outExpo(prog(T, FULL.armsV));
        fl = ign * Math.exp(-Math.max(0, T - 0.3) * 2.6) + 0.5 * inCubic(prog(T, FULL.push));
        const sl = inOutCubic(prog(T, FULL.slide));
        starX = lerp(cx, markCx, sl);
        starY = lerp(cy, markCy, sl);
        scale = markScale * lerp(1.35, 1, sl);
        arcHead = inOutCubic(prog(T, FULL.arcs));
        arcSettle = outCubic(prog(T, FULL.settle));
        arcI = 1;
        core = 1 - 0.85 * outCubic(prog(T, FULL.crisp));
        dust = clamp01(T / 0.8);

        // outro: lockup recedes, camera pushes through the spark
        const rc = prog(T, FULL.recede);
        push = inCubic(prog(T, FULL.push));
        arcScale = 1 + push * 1.6;
        arcI = 1 - push * 0.9;
        starI *= 1 + push * 3.0;
        core = lerp(core, 1, clamp01(rc * 3));
        if (T >= FULL.reveal) wipe = wipeRadius(clamp01((T - FULL.reveal) / (FULL.end - FULL.reveal)), W, H, starX, starY);

        // DOM layers
        const lock = lockupRef.current;
        if (lock) {
          const e = outCubic(rc);
          lock.style.opacity = String(1 - e);
          lock.style.transform = `scale(${1 - 0.07 * e})`;
          lock.style.filter = rc > 0 ? `blur(${(e * 6).toFixed(2)}px)` : 'none';
        }
        const mark = markRef.current;
        if (mark) mark.style.opacity = String(outCubic(prog(T, FULL.crisp)) * (1 - pulse * 0.08));
        const slash = slashRef.current;
        if (slash) {
          const s = outExpo(prog(T, FULL.slash));
          slash.style.transform = `scaleY(${s.toFixed(4)})`;
          slash.style.opacity = s > 0 ? '1' : '0';
          slash.style.filter = `drop-shadow(0 0 ${((4 + 18 * (1 - s)) / pxu).toFixed(1)}px rgba(255,255,255,${Math.min(1, 0.25 + 2.4 * (1 - s) * s).toFixed(3)}))`;
        }
        setLetters(T);
      } else {
        const ign = clamp01((T - SHORT.ignite) / 0.08);
        starI = ign * (1 + 0.8 * Math.exp(-T * 6));
        armsH = outExpo(prog(T, SHORT.armsH));
        armsV = outExpo(prog(T, SHORT.armsV));
        scale = Math.min(W, H) * 0.09;
        fl = ign * Math.exp(-T * 4);
        push = inCubic(prog(T, SHORT.push));
        starI *= 1 + push * 1.5;
        dust = 0.6;
        if (T >= SHORT.reveal) wipe = wipeRadius(clamp01((T - SHORT.reveal) / (SHORT.end - SHORT.reveal)), W, H, starX, starY);
      }

      // breathing hold
      starI *= 1 + pulse * 0.22;
      scale *= 1 + pulse * 0.025;

      gl.uniform2f(u.res, canvas.width, canvas.height);
      gl.uniform1f(u.dpr, dpr);
      gl.uniform1f(u.w, wall);
      gl.uniform2f(u.star, starX * dpr, (H - starY) * dpr);
      gl.uniform1f(u.starScale, scale * dpr);
      gl.uniform2f(u.arms, armsH, armsV);
      gl.uniform1f(u.starI, starI);
      gl.uniform1f(u.core, core);
      gl.uniform1f(u.flare, fl);
      gl.uniform1f(u.arcHead, arcHead);
      gl.uniform1f(u.arcSettle, arcSettle);
      gl.uniform1f(u.arcScale, arcScale);
      gl.uniform1f(u.arcI, arcI);
      gl.uniform1f(u.push, push);
      gl.uniform1f(u.wipe, wipe * dpr);
      gl.uniform1f(u.dust, dust);
      gl.uniform1f(u.breath, pulse);
      gl.uniform1f(u.texOn, texOn);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      if (!doneFired && T >= TL.reveal && freezeAt === undefined) {
        doneFired = true;
        root.style.pointerEvents = 'none';
        root.dataset.revealing = 'true';
        live.current.onDone();
      }
      if (!exited && T >= TL.end && freezeAt === undefined) {
        exited = true;
        cancelAnimationFrame(raf);
        root.dataset.leaving = 'true'; // fades any residue (grain) out
        setTimeout(() => {
          gl.getExtension('WEBGL_lose_context')?.loseContext();
          live.current.onExited?.();
        }, 220);
      }
    };

    const onResize = () => measure();
    window.addEventListener('resize', onResize);

    // preload the wordmark face so letters never reflow mid-reveal
    let cancelled = false;
    const fontReady = Promise.race([
      document.fonts?.load('760 100px "Geist Variable"').catch(() => undefined) ?? Promise.resolve(),
      new Promise((r) => setTimeout(r, 900)),
    ]);
    // paint black immediately so there's no flash before the first frame
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    void fontReady.then(() => {
      if (cancelled) return;
      measure();
      started = true;
      raf = requestAnimationFrame(frame);
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', skip);
      root.removeEventListener('pointerdown', skip);
      window.removeEventListener('resize', onResize);
    };
    // the loop reads live props through `live`; run once per mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div ref={rootRef} className="mn-intro" data-short={short || undefined} role="presentation" aria-label="monolith">
      <canvas ref={canvasRef} className="mn-intro__gl" />
      {!short && (
        <div className="mn-intro__stage">
          <svg ref={lockupRef} className="mn-intro__lockup" viewBox={`${VB.x} ${VB.y} ${VB.w} ${VB.h}`} fill="#fff" aria-hidden>
            <defs>
              <clipPath id={clipId}>
                {/* baseline mask: letters rise into view from beneath it */}
                <rect x={720} y={40} width={1170} height={368} />
              </clipPath>
            </defs>
            <path ref={markRef} className="mn-intro__mark" d={LOCKUP_STAR_D} />
            <path ref={slashRef} className="mn-intro__slash" d={LOCKUP_SLASH_D} />
            <g clipPath={`url(#${clipId})`}>
              <g className="mn-intro__word">
                {WORDMARK_LETTERS_D.map((d, i) => (
                  <path key={i} ref={(el) => { lettersRef.current[i] = el; }} className="mn-intro__ch" d={d} />
                ))}
              </g>
            </g>
          </svg>
        </div>
      )}
      <span className="mn-intro__skip" aria-hidden>Press any key to skip</span>
    </div>
  );
}
