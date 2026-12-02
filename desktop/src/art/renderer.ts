/**
 * One shared, offscreen WebGL2 context renders every banner on screen.
 * Each banner owns only a 2D canvas; the renderer draws its preset into the
 * shared GL canvas and blits the result. This keeps the app at a single GL
 * context no matter how many banners or thumbnails exist, and one rAF loop
 * drives all of them (throttled, paused offscreen and when the window hides).
 */
import type { BannerPreset } from '@monolith/shared';
import { VERT, fragmentFor } from './shaders';

interface Program {
  prog: WebGLProgram;
  uRes: WebGLUniformLocation | null;
  uTime: WebGLUniformLocation | null;
  uSeed: WebGLUniformLocation | null;
}

class SharedRenderer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null;
  private programs = new Map<BannerPreset, Program | null>();
  private lost = false;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 2;
    this.canvas.height = 2;
    this.gl = this.canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'low-power',
    });
    if (this.gl) this.initGeometry(this.gl);
    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
    });
    this.canvas.addEventListener('webglcontextrestored', () => {
      this.lost = false;
      this.programs.clear();
      if (this.gl) this.initGeometry(this.gl);
      scheduler.invalidateAll();
    });
  }

  get ok() {
    return !!this.gl && !this.lost;
  }

  private initGeometry(gl: WebGL2RenderingContext) {
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  private program(preset: BannerPreset): Program | null {
    if (this.programs.has(preset)) return this.programs.get(preset)!;
    const gl = this.gl!;
    const prog = compileProgram(gl, VERT, fragmentFor(preset));
    const p = prog
      ? { prog, uRes: gl.getUniformLocation(prog, 'uRes'), uTime: gl.getUniformLocation(prog, 'uTime'), uSeed: gl.getUniformLocation(prog, 'uSeed') }
      : null;
    this.programs.set(preset, p);
    return p;
  }

  /** Render `preset` at w×h device px and copy into `target`. Returns false on failure. */
  draw(preset: BannerPreset, w: number, h: number, time: number, seed: number, target: CanvasRenderingContext2D, feather = 0): boolean {
    if (!this.ok || w < 1 || h < 1) return false;
    const gl = this.gl!;
    const p = this.program(preset);
    if (!p) return false;
    // grow-only so alternating banner sizes don't thrash the backbuffer
    if (this.canvas.width < w || this.canvas.height < h) {
      this.canvas.width = Math.max(this.canvas.width, w);
      this.canvas.height = Math.max(this.canvas.height, h);
    }
    gl.viewport(0, 0, w, h);
    gl.useProgram(p.prog);
    gl.uniform2f(p.uRes, w, h);
    gl.uniform1f(p.uTime, time);
    gl.uniform1f(p.uSeed, seed);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const tc = target.canvas;
    target.clearRect(0, 0, tc.width, tc.height);
    // GL origin is bottom-left: our w×h region sits at the bottom of the backbuffer
    target.drawImage(this.canvas, 0, this.canvas.height - h, w, h, 0, 0, tc.width, tc.height);
    if (feather > 0) featherBottom(target, feather);
    return true;
  }
}

/** Erase the bottom `frac` of a 2D canvas along an eased ramp so it melts into the surface below. */
function featherBottom(ctx: CanvasRenderingContext2D, frac: number) {
  const { width: w, height: h } = ctx.canvas;
  const y0 = h * (1 - frac);
  const g = ctx.createLinearGradient(0, y0, 0, h);
  // eased (smoothstep-like) ramp; a linear ramp shows a visible "shelf"
  for (let i = 0; i <= 8; i++) {
    const x = i / 8;
    g.addColorStop(x, `rgba(0,0,0,${(x * x * (3 - 2 * x)).toFixed(3)})`);
  }
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = g;
  ctx.fillRect(0, y0, w, h - y0);
  ctx.restore();
}

export function compileProgram(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram | null {
  const mk = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.warn('[monolith/art] shader error', gl.getShaderInfoLog(s));
      gl.deleteShader(s);
      return null;
    }
    return s;
  };
  const v = mk(gl.VERTEX_SHADER, vs);
  const f = mk(gl.FRAGMENT_SHADER, fs);
  if (!v || !f) return null;
  const prog = gl.createProgram()!;
  gl.attachShader(prog, v);
  gl.attachShader(prog, f);
  gl.bindAttribLocation(prog, 0, 'aPos');
  gl.linkProgram(prog);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.warn('[monolith/art] link error', gl.getProgramInfoLog(prog));
    return null;
  }
  return prog;
}

let shared: SharedRenderer | null = null;
export function getRenderer(): SharedRenderer {
  return (shared ??= new SharedRenderer());
}

export function reducedMotion(el?: Element | null): boolean {
  if (typeof window === 'undefined') return true;
  if (el?.closest('[data-reduce-motion="true"]')) return true;
  if (document.documentElement.getAttribute('data-reduce-motion') === 'true') return true;
  // called per banner per frame: reuse one MediaQueryList instead of allocating one each call
  reduceMq ??= window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;
  return reduceMq?.matches ?? false;
}
let reduceMq: MediaQueryList | null | undefined;

/* ── scheduler ─────────────────────────────────────────────────────────── */

export interface BannerInstance {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  preset: BannerPreset;
  seed: number;
  animated: boolean;
  /** fraction of the height feathered into transparency at the bottom (0 = none) */
  feather: number;
  visible: boolean;
  dirty: boolean;
  last: number;
  /** device-px render size (already scaled by quality) */
  w: number;
  h: number;
  onFail: () => void;
  onFirst: () => void;
  drawnOnce: boolean;
}

const FRAME_MS = 1000 / 30; // banners drift slowly; 30fps is indistinguishable and halves the cost

class Scheduler {
  private set = new Set<BannerInstance>();
  private raf = 0;
  private t0 = performance.now();

  constructor() {
    document.addEventListener('visibilitychange', () => this.kick());
  }

  add(i: BannerInstance) {
    this.set.add(i);
    this.kick();
  }
  remove(i: BannerInstance) {
    this.set.delete(i);
  }
  invalidateAll() {
    for (const i of this.set) i.dirty = true;
    this.kick();
  }
  kick() {
    if (!this.raf && !document.hidden) this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.raf = 0;
    if (document.hidden) return;
    const r = getRenderer();
    let keepGoing = false;
    const time = (now - this.t0) / 1000;
    for (const i of this.set) {
      if (!i.visible) continue;
      const live = i.animated && !reducedMotion(i.canvas);
      if (!i.dirty && !(live && now - i.last >= FRAME_MS)) {
        if (live) keepGoing = true;
        continue;
      }
      const t = live ? time : 8;
      if (r.draw(i.preset, i.w, i.h, t, i.seed, i.ctx, i.feather)) {
        i.dirty = false;
        i.last = now;
        if (!i.drawnOnce) {
          i.drawnOnce = true;
          i.onFirst();
        }
      } else {
        i.dirty = false;
        i.onFail();
      }
      if (live) keepGoing = true;
    }
    if (keepGoing) this.kick();
  };
}

let sched: Scheduler | null = null;
export const scheduler = {
  get(): Scheduler {
    return (sched ??= new Scheduler());
  },
  invalidateAll() {
    sched?.invalidateAll();
  },
};

/* ── static renders (thumbnails) ───────────────────────────────────────── */

const thumbCache = new Map<string, string>();
/** Render one still frame to a data URL (cached per preset+size). Null if WebGL2 is unavailable. */
export function renderStill(preset: BannerPreset, w: number, h: number, time = 8): string | null {
  const key = `${preset}:${w}x${h}:${time}`;
  const hit = thumbCache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx || !getRenderer().draw(preset, w, h, time, 0, ctx)) return null;
  // paint the page color under the light so the thumbnail reads like the real banner
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const o = out.getContext('2d')!;
  o.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#070707';
  o.fillRect(0, 0, w, h);
  o.drawImage(c, 0, 0);
  const url = out.toDataURL('image/png');
  thumbCache.set(key, url);
  return url;
}
