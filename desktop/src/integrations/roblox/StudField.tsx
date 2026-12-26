// Ambient backdrop: a field of studs (the classic Roblox brick top) seen at a low angle, with a slow
// wave of light rolling through it and studs that flicker on like players joining. Monochrome, cheap
// (one 2D canvas, capped DPR, paused when hidden or with reduced motion).
import { appActive } from '@/lib/appFocus';
import { useEffect, useRef } from 'react';

export function StudField({ live = true, intensity = 1 }: { live?: boolean; intensity?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef(live);
  liveRef.current = live;
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const reduce = () => document.documentElement.dataset.reduceMotion === 'true' || matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0, w = 0, h = 0, dpr = 1, last = 0, visible = true;
    const sparks: { i: number; j: number; born: number }[] = [];
    const resize = () => {
      dpr = Math.min(1, devicePixelRatio || 1); // ambient art: 1x is plenty and keeps GPU memory small
      w = canvas.clientWidth; h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const draw = (now: number) => {
      // ~24 fps is smooth for a slow ambient wave and costs a fraction of 60/120 Hz.
      if (now - last < 41) { raf = requestAnimationFrame(draw); return; }
      last = now;
      const t = now / 1000;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const horizon = h * 0.08;
      const rows = 26, cols = 34;
      if (liveRef.current && Math.random() < 0.06) sparks.push({ i: Math.floor(Math.random() * cols), j: Math.floor(Math.random() * rows), born: t });
      while (sparks.length && t - sparks[0]!.born > 3.2) sparks.shift();
      for (let j = 0; j < rows; j++) {
        // perspective: rows nearer the bottom are bigger and further apart
        const z = (j + 1) / rows;
        const y = horizon + Math.pow(z, 1.7) * (h - horizon) * 1.05;
        const scale = 0.25 + z * 1.15;
        const spacing = (w / cols) * (0.45 + z * 0.9);
        const offset = (w - spacing * (cols - 1)) / 2;
        for (let i = 0; i < cols; i++) {
          const x = offset + i * spacing;
          if (x < -20 || x > w + 20) continue;
          // light wave rolling diagonally
          const phase = (i * 0.32 + j * 0.55) - t * 0.9;
          const wave = Math.pow(Math.max(0, Math.sin(phase * 0.5)), 10);
          let a = (0.035 + wave * 0.22) * z * intensity;
          const spark = sparks.find((s) => s.i === i && s.j === j);
          if (spark) a += Math.sin(Math.min(1, (t - spark.born) / 3.2) * Math.PI) * 0.5 * z;
          const r = 3.4 * scale;
          // stud: a soft cylinder top (ellipse) with a lit rim
          ctx.beginPath();
          ctx.ellipse(x, y, r, r * 0.42, 0, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(255,255,255,${a * 0.55})`;
          ctx.fill();
          ctx.beginPath();
          ctx.ellipse(x, y - r * 0.18, r * 0.82, r * 0.3, 0, Math.PI, Math.PI * 2);
          ctx.strokeStyle = `rgba(255,255,255,${a})`;
          ctx.lineWidth = Math.max(0.6, scale * 0.8);
          ctx.stroke();
        }
      }
      if (!reduce() && appActive() && visible) raf = requestAnimationFrame(draw);
    };
    // Pause entirely while scrolled out of view.
    const io = new IntersectionObserver(([e]) => {
      const was = visible; visible = !!e?.isIntersecting;
      if (visible && !was && !document.hidden && !reduce()) { cancelAnimationFrame(raf); raf = requestAnimationFrame(draw); }
    });
    io.observe(canvas);
    raf = requestAnimationFrame(draw);
    const onVis = () => { if (appActive() && !reduce() && visible) { cancelAnimationFrame(raf); raf = requestAnimationFrame(draw); } };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onVis);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); document.removeEventListener('visibilitychange', onVis); window.removeEventListener('focus', onVis); };
  }, [intensity]);
  return <canvas ref={ref} className="rx-studs" />;
}
