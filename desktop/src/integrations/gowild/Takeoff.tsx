import { useEffect, useRef } from 'react';
import { reducedMotion } from './geo';
import { ENGINE_EXHAUST, PLANE_BODY, PLANE_ENGINES, PLANE_TAIL, PLANE_WINGS, WINGTIPS } from './planeShape';

const DURATION = 2300;
const COCKPIT = 'M44.5-2.1 46.8-1.3 47.4 0 46.8 1.3 44.5 2.1 43.6 0Z';

type Pose = { x: number; y: number; angle: number; scale: number; bank: number };
type Puff = { x: number; y: number; r: number; born: number; drift: number };

/** Results are in: an airliner climbs across the screen, over the camera, trailing contrails. */
export function Takeoff({ run, onDone }: { run: number; onDone?: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!run || !canvas || !ctx || reducedMotion()) { done.current?.(); return; }
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const W = rect.width, H = rect.height;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    const body = new Path2D(PLANE_BODY), wings = new Path2D(PLANE_WINGS), tail = new Path2D(PLANE_TAIL), engines = new Path2D(PLANE_ENGINES), cockpit = new Path2D(COCKPIT);
    const silhouette = new Path2D();
    for (const p of [wings, tail, engines, body]) silhouette.addPath(p);
    // flight path: low from the bottom-left, banking up and out past the top-right corner
    const P0 = { x: -.18 * W, y: 1.02 * H }, P1 = { x: .38 * W, y: .78 * H }, P2 = { x: .78 * W, y: .2 * H }, P3 = { x: 1.25 * W, y: -.32 * H };
    const bez = (t: number) => {
      const u = 1 - t;
      return {
        x: u * u * u * P0.x + 3 * u * u * t * P1.x + 3 * u * t * t * P2.x + t * t * t * P3.x,
        y: u * u * u * P0.y + 3 * u * u * t * P1.y + 3 * u * t * t * P2.y + t * t * t * P3.y,
      };
    };
    const base = Math.max(1.4, Math.min(W, H) / 260);
    const puffs: Puff[] = [];
    const last: ({ x: number; y: number } | undefined)[] = [];
    const start = performance.now();
    let frame = 0;

    const pose = (k: number): Pose => {
      // ease in like a takeoff roll, then rush past the camera
      const t = k < .5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      const p = bez(t), q = bez(Math.min(1, t + .01));
      return { ...p, angle: Math.atan2(q.y - p.y, q.x - p.x), scale: base * (.55 + t * t * 2.8), bank: Math.sin(t * Math.PI) * .32 };
    };
    const local = (pose: Pose, [lx, ly]: readonly [number, number]) => {
      const c = Math.cos(pose.angle), s = Math.sin(pose.angle), sy = 1 - pose.bank * .5;
      return { x: pose.x + (lx * c - ly * sy * s) * pose.scale, y: pose.y + (lx * s + ly * sy * c) * pose.scale };
    };

    function drawPlane(p: Pose, alpha: number, now: number) {
      const c = ctx!;
      c.save();
      c.translate(p.x, p.y); c.rotate(p.angle); c.scale(p.scale, p.scale * (1 - p.bank * .5));
      c.globalAlpha = alpha;
      const skin = c.createLinearGradient(0, -48, 0, 48);
      skin.addColorStop(0, '#9c9c9c'); skin.addColorStop(.42, '#f4f4f4'); skin.addColorStop(.5, '#ffffff'); skin.addColorStop(.58, '#e2e2e2'); skin.addColorStop(1, '#7a7a7a');
      c.fillStyle = skin; c.fill(wings); c.fill(tail);
      const nacelle = c.createLinearGradient(0, -19, 0, 19);
      nacelle.addColorStop(0, '#8a8a8a'); nacelle.addColorStop(.5, '#e8e8e8'); nacelle.addColorStop(1, '#6e6e6e');
      c.fillStyle = nacelle; c.fill(engines);
      c.fillStyle = 'rgba(0,0,0,.55)'; c.fillRect(11.4, -17.6, 1.6, 4.8); c.fillRect(11.4, 12.8, 1.6, 4.8);
      const fuselage = c.createLinearGradient(0, -4, 0, 4);
      fuselage.addColorStop(0, '#bdbdbd'); fuselage.addColorStop(.35, '#ffffff'); fuselage.addColorStop(1, '#8d8d8d');
      c.fillStyle = fuselage; c.fill(body);
      c.fillStyle = '#111'; c.fill(cockpit);
      // panel lines: wing root and spine
      c.strokeStyle = 'rgba(0,0,0,.18)'; c.lineWidth = .35;
      c.beginPath(); c.moveTo(40, 0); c.lineTo(-44, 0); c.stroke();
      c.restore();
      // wingtip strobes
      if (alpha > .9 && Math.floor(now / 90) % 11 === 0) {
        for (const tip of WINGTIPS) {
          const w = local(p, tip), r = 26 * p.scale / base;
          const g = c.createRadialGradient(w.x, w.y, 0, w.x, w.y, r);
          g.addColorStop(0, 'rgba(255,255,255,.95)'); g.addColorStop(1, 'rgba(255,255,255,0)');
          c.fillStyle = g; c.fillRect(w.x - r, w.y - r, r * 2, r * 2);
        }
      }
    }

    function draw(now: number) {
      const c = ctx!;
      const k = Math.min(1, (now - start) / DURATION);
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, W, H);
      const p = pose(k);

      // contrails: puffs shed from each engine, spreading and fading
      // fill the gap since the last frame so the trail stays continuous at speed
      if (k < .97) ENGINE_EXHAUST.forEach((e, n) => {
        const at = local(p, e), from = last[n] ?? at;
        const gap = Math.hypot(at.x - from.x, at.y - from.y), count = Math.max(1, Math.ceil(gap / 5));
        for (let j = 1; j <= count; j++) {
          const f = j / count;
          puffs.push({ x: from.x + (at.x - from.x) * f, y: from.y + (at.y - from.y) * f, r: 2.4 * p.scale, born: now - (1 - f) * 16, drift: (Math.random() - .5) * .6 });
        }
        last[n] = at;
      });
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (let i = puffs.length - 1; i >= 0; i--) {
        const puff = puffs[i]!, age = (now - puff.born) / 1400;
        if (age >= 1) { puffs.splice(i, 1); continue; }
        const r = puff.r * (1 + age * 5);
        const g = c.createRadialGradient(puff.x, puff.y + age * 6, 0, puff.x, puff.y + age * 6, r);
        g.addColorStop(0, `rgba(255,255,255,${(1 - age) ** 2 * .07})`);
        g.addColorStop(1, 'rgba(255,255,255,0)');
        c.fillStyle = g;
        c.fillRect(puff.x - r + puff.drift * age * 20, puff.y - r + age * 6, r * 2, r * 2);
      }
      c.restore();

      // the shadow sweeping across the interface below
      c.save();
      c.translate(p.x + 70 * p.scale / base, p.y + 120 * p.scale / base); c.rotate(p.angle); c.scale(p.scale * .96, p.scale * .96);
      c.filter = `blur(${Math.round(4 + p.scale * 2)}px)`;
      c.globalAlpha = .38 * Math.min(1, k * 4);
      c.fillStyle = '#000'; c.fill(silhouette);
      c.restore();

      // glow of light around the aircraft
      const halo = 160 * p.scale / base;
      const g = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, halo);
      g.addColorStop(0, 'rgba(255,255,255,.12)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g; c.fillRect(p.x - halo, p.y - halo, halo * 2, halo * 2);

      // the aircraft
      drawPlane(p, 1, now);

      if (k < 1 || puffs.length) frame = requestAnimationFrame(draw);
      else { c.clearRect(0, 0, W, H); done.current?.(); }
    }
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [run]);

  return <canvas ref={ref} className="gw-takeoff" aria-hidden="true" />;
}
