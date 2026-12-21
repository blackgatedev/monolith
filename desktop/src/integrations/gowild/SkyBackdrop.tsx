import { useEffect, useRef } from 'react';
import { appActive } from '@/lib/appFocus';
import { airportsByCode, frontierMarkets } from './airports';
import { drawMap, greatCircle, mercX, mercY, reducedMotion, scaleOf, type MapStyle, type View } from './geo';
import { planePath } from './planeShape';

// Ambient night-sky traffic over the continental US. Illustrative only: these tracks
// are generated between Frontier airports and are independent of any search.
const style: MapStyle = {
  ocean: '#030304', land: '#141518', coast: 'rgba(255,255,255,.2)', border: 'rgba(255,255,255,.26)',
  state: 'rgba(255,255,255,.11)', lake: '#040405', highway: 'transparent', road: 'transparent',
  label: '', labelHalo: '', stateLabel: '', cityDot: '', lights: 1.15, labels: false,
};

// Relative traffic weight of the busiest airports; everything else counts as 1.
const hubs: Record<string, number> = {
  DEN: 14, ATL: 9, ORD: 8, DFW: 8, LAS: 9, MCO: 9, PHX: 6, LAX: 7, MIA: 6, EWR: 5, LGA: 5, PHL: 6, SFO: 5, SEA: 5,
  IAH: 5, MSP: 4, DTW: 4, BOS: 4, CLT: 4, SLC: 4, TPA: 5, FLL: 5, SAN: 4, BWI: 3, MDW: 3, AUS: 3, BNA: 3, RDU: 3,
  CLE: 3, CVG: 3, MSY: 3, PDX: 3, SJU: 4, CUN: 4, STL: 2, MCI: 2, IND: 2, CMH: 2, PIT: 2, SAT: 2,
};
const CONUS = { lon0: -125, lon1: -66.5, lat0: 24, lat1: 49.5 };

type Flight = { path: Float32Array; length: number; start: number; duration: number; from: string; to: string };

function seeded(seed: number) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
}

export function SkyBackdrop({ focus, searching }: { focus?: string; searching?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ focus, searching });
  live.current = { focus, searching };

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const airports = Object.keys(frontierMarkets).flatMap((code) => {
      const a = airportsByCode.get(code);
      return a && a.lon > -126 && a.lon < -60 && a.lat > 14 && a.lat < 50 ? [{ ...a, weight: hubs[code] ?? 1 }] : [];
    });
    const total = airports.reduce((sum, a) => sum + a.weight, 0);
    const random = seeded(7);
    const pick = () => {
      let r = random() * total;
      for (const a of airports) if ((r -= a.weight) <= 0) return a;
      return airports[0]!;
    };
    function route(now: number, spread: boolean): Flight {
      for (;;) {
        const a = pick(), b = pick();
        const km = Math.hypot((a.lon - b.lon) * Math.cos(a.lat * Math.PI / 180), a.lat - b.lat) * 111;
        if (a.code === b.code || km < 350) continue;
        const duration = 26 + km / 55;
        return { path: greatCircle(a, b, 48), length: km, start: now - (spread ? random() * duration : 0), duration, from: a.code, to: b.code };
      }
    }
    const t0 = performance.now() / 1000;
    const flights = Array.from({ length: 230 }, () => route(t0, true));
    const arrivals: { code: string; at: number }[] = [];

    let width = 0, height = 0, dpr = 1, view: View = { cx: 0, cy: 0, zoom: 4, width: 1, height: 1 };
    const basemap = document.createElement('canvas');
    const plane = planePath();

    function layout() {
      const box = { x0: mercX(CONUS.lon0), x1: mercX(CONUS.lon1), y0: mercY(CONUS.lat1), y1: mercY(CONUS.lat0) };
      // The whole lower 48 spans the window width, sitting in the upper half behind the hero.
      const zoom = Math.log2(Math.max(width * 1.02, 760) / (box.x1 - box.x0) / 256);
      const s = scaleOf(zoom);
      view = { cx: (box.x0 + box.x1) / 2 + (width > 1000 ? -width * .04 / s : 0), cy: (box.y0 + box.y1) / 2 + (height * .5 - Math.min(height * .42, 460)) / s, zoom, width, height };
      basemap.width = Math.round(width * dpr); basemap.height = Math.round(height * dpr);
      const b = basemap.getContext('2d');
      if (!b) return;
      b.scale(dpr, dpr);
      drawMap(b, view, style);
    }

    const point = (path: Float32Array, f: number, s: number, ox: number, oy: number) => {
      const n = path.length / 2 - 1, i = Math.min(n - 1, Math.floor(f * n)), k = f * n - i;
      return { x: (path[i * 2]! + (path[i * 2 + 2]! - path[i * 2]!) * k) * s + ox, y: (path[i * 2 + 1]! + (path[i * 2 + 3]! - path[i * 2 + 1]!) * k) * s + oy };
    };

    function draw(now: number) {
      if (!ctx || !width) return;
      const t = now / 1000;
      const s = scaleOf(view.zoom);
      // A slow drift keeps the scene alive without being noticeable.
      const driftX = Math.sin(t / 23) * 10, driftY = Math.cos(t / 31) * 6;
      const ox = width / 2 - view.cx * s + driftX, oy = height / 2 - view.cy * s + driftY;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas!.width, canvas!.height);
      ctx.drawImage(basemap, driftX * dpr, driftY * dpr);
      ctx.scale(dpr, dpr);
      const { focus: home, searching: scan } = live.current;

      // airports
      for (const a of airports) {
        const x = mercX(a.lon) * s + ox, y = mercY(a.lat) * s + oy;
        if (x < -20 || y < -20 || x > width + 20 || y > height + 20) continue;
        const hub = a.weight > 3;
        ctx.globalAlpha = a.code === home ? 1 : hub ? .55 : .3;
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(x, y, hub ? 1.8 : 1.2, 0, Math.PI * 2); ctx.fill();
        if (hub || a.code === home) {
          ctx.font = '500 9px "JetBrains Mono Variable", ui-monospace, monospace';
          ctx.globalAlpha = a.code === home ? .9 : .22;
          ctx.fillText(a.code, x + 5, y - 4);
        }
      }
      // landing ripples
      for (let i = arrivals.length - 1; i >= 0; i--) {
        const arrival = arrivals[i]!, age = t - arrival.at;
        if (age > 2.4) { arrivals.splice(i, 1); continue; }
        const a = airportsByCode.get(arrival.code);
        if (!a) continue;
        ctx.globalAlpha = (1 - age / 2.4) * .35;
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(mercX(a.lon) * s + ox, mercY(a.lat) * s + oy, 2 + age * 9, 0, Math.PI * 2); ctx.stroke();
      }
      // origin beacon
      const origin = home ? airportsByCode.get(home) : undefined;
      if (origin) {
        const x = mercX(origin.lon) * s + ox, y = mercY(origin.lat) * s + oy;
        for (let k = 0; k < 3; k++) {
          const phase = ((t * (scan ? .9 : .45)) + k / 3) % 1;
          ctx.globalAlpha = (1 - phase) * .5;
          ctx.strokeStyle = '#fff'; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.arc(x, y, 4 + phase * 46, 0, Math.PI * 2); ctx.stroke();
        }
      }

      // traffic
      for (let i = 0; i < flights.length; i++) {
        let f = flights[i]!;
        let progress = (t - f.start) / f.duration;
        if (progress >= 1) {
          arrivals.push({ code: f.to, at: t });
          f = flights[i] = route(t, false);
          progress = 0;
        }
        const ease = progress;
        const head = point(f.path, ease, s, ox, oy);
        if (head.x < -60 || head.y < -60 || head.x > width + 60 || head.y > height + 60) continue;
        const tailF = Math.max(0, ease - Math.min(.22, 260 / f.length));
        const tail = point(f.path, tailF, s, ox, oy);
        const fadeIn = Math.min(1, progress * 12, (1 - progress) * 12);
        const related = origin && (f.from === home || f.to === home);
        // contrail
        const g = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
        g.addColorStop(0, 'rgba(255,255,255,0)');
        g.addColorStop(1, `rgba(255,255,255,${(related ? .5 : .26) * fadeIn})`);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = g; ctx.lineWidth = related ? 1.2 : .9;
        ctx.beginPath();
        const steps = 8;
        for (let k = 0; k <= steps; k++) {
          const p = point(f.path, tailF + (ease - tailF) * k / steps, s, ox, oy);
          if (k) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y);
        }
        ctx.stroke();
        // aircraft
        const ahead = point(f.path, Math.min(1, ease + .01), s, ox, oy);
        const heading = Math.atan2(ahead.y - head.y, ahead.x - head.x);
        ctx.save();
        ctx.translate(head.x, head.y); ctx.rotate(heading);
        const size = (related ? .1 : .075) * (f.length > 2000 ? 1.15 : 1);
        ctx.scale(size, size);
        ctx.globalAlpha = (related ? 1 : .78) * fadeIn;
        ctx.fillStyle = '#f4f4f4';
        ctx.fill(plane);
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    }

    let frame = 0, last = 0;
    const tick = (now: number) => {
      if (!appActive()) { frame = 0; return; } // resumes on focus
      frame = requestAnimationFrame(tick);
      if (now - last < 32) return; // ~30fps is plenty for ambient motion
      last = now;
      draw(now);
    };
    function restart() {
      cancelAnimationFrame(frame);
      if (!width || document.hidden) return;
      if (reducedMotion()) draw(performance.now());
      else frame = requestAnimationFrame(tick);
    }
    const resize = new ResizeObserver(([entry]) => {
      if (!entry) return;
      ({ width, height } = entry.contentRect);
      dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
      layout(); restart();
    });
    resize.observe(canvas);
    document.addEventListener('visibilitychange', restart);
    window.addEventListener('focus', restart);
    void document.fonts?.ready.then(() => { if (width) layout(); });
    return () => { cancelAnimationFrame(frame); resize.disconnect(); document.removeEventListener('visibilitychange', restart); window.removeEventListener('focus', restart); };
  }, []);

  return <canvas ref={ref} className="gw-sky-canvas" aria-hidden="true" />;
}
