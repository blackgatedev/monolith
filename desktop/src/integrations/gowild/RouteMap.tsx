import { useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, Minus, Plus } from 'lucide-react';
import { airportsByCode, type Airport } from './airports';
import type { Fare, FareBoard } from './fares';
import { drawMap, fit, greatCircle, interactiveStyle, loadDetail, mercX, mercY, reducedMotion, scaleOf, toScreen, toWorld, type View } from './geo';
import { planePath } from './planeShape';

export interface MapRoute {
  key: string;
  board: FareBoard;
  fares: Fare[];
  label: string;
  standard: boolean;
}

type Camera = { cx: number; cy: number; zoom: number };
type Flight = { from: Camera; to: Camera; start: number; duration: number };
const MIN_ZOOM = 2.6, MAX_ZOOM = 8.8;
const US = { x0: mercX(-125), x1: mercX(-66), y0: mercY(50), y1: mercY(23) };
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const ease = (t: number) => t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
const world = (a: Airport) => ({ x: mercX(a.lon), y: mercY(a.lat) });

function boxOf(airports: Airport[]) {
  if (!airports.length) return US;
  const xs = airports.map((a) => mercX(a.lon)), ys = airports.map((a) => mercY(a.lat));
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

/** Screen points along a great-circle leg, bowed upward like a flight arc. */
function arc(view: View, path: Float32Array, lift = .16) {
  const n = path.length / 2;
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i < n; i++) pts.push(toScreen(view, path[i * 2]!, path[i * 2 + 1]!));
  const a = pts[0]!, b = pts[n - 1]!;
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  let nx = dy / len, ny = -dx / len;
  if (ny > 0) { nx = -nx; ny = -ny; }
  const bow = Math.min(len * lift, 140);
  return pts.map((p, i) => {
    const s = Math.sin(Math.PI * i / (n - 1)) * bow;
    return { x: p.x + nx * s, y: p.y + ny * s };
  });
}
function strokePts(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[], upto = 1) {
  const last = Math.max(1, Math.floor((pts.length - 1) * upto));
  ctx.beginPath();
  ctx.moveTo(pts[0]!.x, pts[0]!.y);
  for (let i = 1; i <= last; i++) ctx.lineTo(pts[i]!.x, pts[i]!.y);
  return pts[last]!;
}
function along(pts: { x: number; y: number }[], f: number) {
  const n = pts.length - 1, i = Math.min(n - 1, Math.floor(f * n)), k = f * n - i;
  const a = pts[i]!, b = pts[i + 1]!;
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, angle: Math.atan2(b.y - a.y, b.x - a.x) };
}

export function RouteMap({ origin, routes, selected, flight, reveal, onSelect, network = [], scanning, checked = [] }: {
  origin: string;
  routes: MapRoute[];
  selected: string;
  flight?: Fare;
  reveal: number;
  onSelect: (key: string) => void;
  /** Destinations served from the origin, previewed before a search. */
  network?: string[];
  /** Destination being checked right now. */
  scanning?: string;
  checked?: string[];
}) {
  const surface = useRef<HTMLDivElement>(null);
  const baseCanvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const pins = useRef(new Map<string, HTMLButtonElement>());
  const originTag = useRef<HTMLSpanElement>(null);
  // screen-space polylines drawn this frame, for hit-testing lines under the cursor
  const hitLines = useRef<{ key: string; pts: { x: number; y: number }[] }[]>([]);
  const callFrom = useRef<HTMLDivElement>(null);
  const callTo = useRef<HTMLDivElement>(null);
  const callMid = useRef<HTMLDivElement>(null);
  const camera = useRef<Camera>({ ...fit(US, 900, 480, 40), });
  const flightTo = useRef<Flight | null>(null);
  const velocity = useRef({ x: 0, y: 0 });
  const drag = useRef<{ id: number; x: number; y: number; t: number; moved: number } | null>(null);
  const dirty = useRef(true);
  const pinched = useRef(1);
  const size = useRef({ width: 0, height: 0, dpr: 1 });
  const [hover, setHover] = useState('');
  const [zoomShown, setZoomShown] = useState(0);
  const props = useRef({ routes, selected, flight, hover, network, scanning, checked, origin, reveal });
  props.current = { routes, selected, flight, hover, network, scanning, checked, origin, reveal };
  const revealAt = useRef({ key: '', at: 0 });

  const from = airportsByCode.get(origin);
  // Great-circle geometry per leg, computed once per result set.
  const legs = useMemo(() => {
    const cache = new Map<string, Float32Array>();
    const get = (a: string, b: string) => {
      const key = a + ':' + b;
      let path = cache.get(key);
      if (!path) {
        const A = airportsByCode.get(a), B = airportsByCode.get(b);
        if (!A || !B) return undefined;
        path = greatCircle(A, B, 56);
        cache.set(key, path);
      }
      return path;
    };
    return get;
  }, []);

  function flyTo(target: Camera, duration = 1100) {
    const now = performance.now();
    const to = { ...target, zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, target.zoom)) };
    if (reducedMotion()) { camera.current = to; dirty.current = true; return; }
    flightTo.current = { from: { ...camera.current }, to, start: now, duration };
    velocity.current = { x: 0, y: 0 };
  }
  function frameAll(animate = true) {
    const { width, height } = size.current;
    if (!width) return;
    const codes = props.current.routes.length ? props.current.routes.flatMap((r) => [r.board.query.destination, ...(props.current.routes.length === 1 ? r.fares.flatMap((f) => f.path ?? []) : [])])
      : props.current.network.length ? props.current.network : [];
    const airports = [origin, ...codes].flatMap((c) => airportsByCode.get(c) ?? []);
    const target = airports.length > 1 ? fit(boxOf(airports), width, height, 70, 6.6) : from ? { cx: mercX(from.lon), cy: mercY(from.lat), zoom: 4.6 } : fit(US, width, height, 30);
    if (animate) flyTo(target); else { camera.current = target; dirty.current = true; }
  }

  // Re-frame when the result set or origin changes.
  const routeKeys = routes.map((r) => r.key).join('|');
  useEffect(() => { dirty.current = true; frameAll(); }, [origin, routeKeys, network.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  // Bring the selected destination into view (Apple Maps style), without zooming in further than needed.
  useEffect(() => {
    const route = routes.find((r) => r.key === selected);
    const to = route && airportsByCode.get(route.board.query.destination);
    const { width, height } = size.current;
    if (!to || !from || !width) return;
    const view = { ...camera.current, width, height };
    const p = toScreen(view, mercX(to.lon), mercY(to.lat)), o = toScreen(view, mercX(from.lon), mercY(from.lat));
    const inside = (q: { x: number; y: number }) => q.x > 60 && q.x < width - 60 && q.y > 70 && q.y < height - 60;
    if (inside(p) && inside(o)) return;
    const target = fit(boxOf([from, to]), width, height, 90, 6.2);
    flyTo({ ...target, zoom: Math.min(target.zoom, camera.current.zoom) });
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = surface.current, bc = baseCanvas.current, oc = overlay.current;
    const maybeBase = bc?.getContext('2d'), ctx = oc?.getContext('2d');
    if (!el || !bc || !oc || !maybeBase || !ctx) return;
    const base = maybeBase;
    const plane = planePath();
    let frame = 0;
    let first = true;
    void loadDetail().then(() => { dirty.current = true; });

    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const dpr = Math.min(devicePixelRatio || 1, 2);
      size.current = { width: entry.contentRect.width, height: entry.contentRect.height, dpr };
      for (const c of [bc, oc]) { c.width = Math.round(size.current.width * dpr); c.height = Math.round(size.current.height * dpr); }
      if (first) { first = false; frameAll(false); }
      dirty.current = true;
    });
    observer.observe(el);
    void document.fonts?.ready.then(() => { dirty.current = true; });

    function step(now: number) {
      frame = requestAnimationFrame(step);
      const { width, height, dpr } = size.current;
      if (!width) return;
      // camera motion: scripted flights, then inertia
      const f = flightTo.current;
      if (f) {
        const t = Math.min(1, (now - f.start) / f.duration), k = ease(t);
        // zoom out a little mid-flight for long hops, like a map app
        const hop = Math.hypot(f.to.cx - f.from.cx, f.to.cy - f.from.cy) * scaleOf(Math.min(f.from.zoom, f.to.zoom)) / width;
        const dip = Math.sin(Math.PI * k) * Math.min(1.1, Math.max(0, hop - .6) * .8);
        camera.current = {
          cx: f.from.cx + (f.to.cx - f.from.cx) * k, cy: f.from.cy + (f.to.cy - f.from.cy) * k,
          zoom: f.from.zoom + (f.to.zoom - f.from.zoom) * k - dip,
        };
        if (t >= 1) flightTo.current = null;
        dirty.current = true;
      } else if (!drag.current && (Math.abs(velocity.current.x) > .02 || Math.abs(velocity.current.y) > .02)) {
        const s = scaleOf(camera.current.zoom);
        camera.current.cx -= velocity.current.x / s; camera.current.cy -= velocity.current.y / s;
        velocity.current.x *= .92; velocity.current.y *= .92;
        dirty.current = true;
      }
      const cam = camera.current;
      cam.cx = Math.max(mercX(-170), Math.min(mercX(-50), cam.cx));
      cam.cy = Math.max(mercY(72), Math.min(mercY(5), cam.cy));
      const view: View = { ...cam, width, height };
      if (dirty.current) {
        dirty.current = false;
        base.setTransform(dpr, 0, 0, dpr, 0, 0);
        // keep basemap labels clear of the origin tag, destination dots and their pins
        const reserved = [];
        const home = airportsByCode.get(props.current.origin);
        if (home) { const p = toScreen(view, mercX(home.lon), mercY(home.lat)); reserved.push({ x0: p.x - 10, y0: p.y - 28, x1: p.x + 96, y1: p.y + 16 }); }
        for (const route of props.current.routes) {
          const to = airportsByCode.get(route.board.query.destination);
          if (!to) continue;
          const p = toScreen(view, mercX(to.lon), mercY(to.lat));
          reserved.push({ x0: p.x - 8, y0: p.y - 8, x1: p.x + 8, y1: p.y + 8 });
        }
        drawMap(base, view, interactiveStyle, reserved);
        setZoomShown(Math.round(cam.zoom * 10) / 10);
      }
      drawOverlay(view, now, dpr);
    }

    function drawOverlay(view: View, now: number, dpr: number) {
      const { routes, selected, flight, hover, network, scanning, checked, origin, reveal } = props.current;
      const { width, height } = view;
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx!.clearRect(0, 0, width, height);
      const home = airportsByCode.get(origin);
      const t = now / 1000;
      const still = reducedMotion();
      const c = ctx!;
      c.lineCap = 'round'; c.lineJoin = 'round';

      const revealKey = reveal + ':' + routes.map((r) => r.key).join('|');
      if (revealAt.current.key !== revealKey) revealAt.current = { key: revealKey, at: now + (revealAt.current.key ? 0 : 0) };
      const since = now - revealAt.current.at;

      // network preview before searching: faint dotted arcs to every market
      if (!routes.length && home && network.length) {
        c.setLineDash([1.5, 5]);
        c.strokeStyle = 'rgba(255,255,255,.28)'; c.lineWidth = 1;
        for (const code of network) {
          const path = legs(origin, code);
          if (!path) continue;
          const pts = arc(view, path);
          const done = checked.includes(code);
          c.globalAlpha = scanning ? (done ? .9 : .35) : .8;
          strokePts(c, pts); c.stroke();
          const end = pts[pts.length - 1]!;
          c.setLineDash([]);
          c.fillStyle = done ? '#fff' : 'rgba(255,255,255,.55)';
          c.beginPath(); c.arc(end.x, end.y, done ? 2.4 : 1.8, 0, Math.PI * 2); c.fill();
          c.setLineDash([1.5, 5]);
        }
        c.setLineDash([]); c.globalAlpha = 1;
      }

      // the destination being checked: a scanning pulse that runs out and back
      if (scanning && home) {
        const path = legs(origin, scanning);
        if (path) {
          const pts = arc(view, path);
          c.strokeStyle = 'rgba(255,255,255,.65)'; c.lineWidth = 1.4;
          strokePts(c, pts); c.stroke();
          const p = along(pts, (t * .9) % 1);
          const g = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, 14);
          g.addColorStop(0, 'rgba(255,255,255,.95)'); g.addColorStop(1, 'rgba(255,255,255,0)');
          c.fillStyle = g; c.fillRect(p.x - 14, p.y - 14, 28, 28);
          const end = pts[pts.length - 1]!;
          const ring = (t * 1.6) % 1;
          c.globalAlpha = 1 - ring; c.beginPath(); c.arc(end.x, end.y, 3 + ring * 18, 0, Math.PI * 2); c.stroke(); c.globalAlpha = 1;
        }
      }

      // result routes
      const hits: { key: string; pts: { x: number; y: number }[] }[] = [];
      let hoverArc: { x: number; y: number }[] | undefined;
      const active = routes.find((r) => r.key === selected);
      const ordered = [...routes].sort((a, b) => (a.key === selected ? 1 : 0) - (b.key === selected ? 1 : 0) || (a.key === hover ? 1 : 0) - (b.key === hover ? 1 : 0));
      ordered.forEach((route, index) => {
        const isActive = route.key === selected, isHover = route.key === hover;
        const grow = still ? 1 : Math.max(0, Math.min(1, (since - index * 22) / 900));
        const progress = 1 - (1 - grow) ** 3;
        if (progress <= 0) return;
        const codes = new Map<string, boolean>();
        for (const fare of isActive ? route.fares : [route.fares[0]]) {
          const path = fare?.path?.length ? fare.path : [route.board.query.origin, route.board.query.destination];
          if (!isActive) { codes.set(route.board.query.origin + ':' + route.board.query.destination, fare?.kind === 'standard'); break; }
          for (let i = 1; i < path.length; i++) codes.set(path[i - 1] + ':' + path[i], fare?.kind === 'standard');
        }
        for (const [key, standard] of codes) {
          const [a, b] = key.split(':') as [string, string];
          const path = legs(a, b);
          if (!path) continue;
          const pts = arc(view, path);
          c.setLineDash(standard ? [4, 5] : []);
          if (isActive || isHover) {
            c.shadowColor = 'rgba(255,255,255,.7)'; c.shadowBlur = isActive ? 14 : 8;
          }
          const start = pts[0]!, end = pts[pts.length - 1]!;
          const g = c.createLinearGradient(start.x, start.y, end.x, end.y);
          // hovering one route dims the rest so it stands out
          const strength = isActive || isHover ? 1 : hover ? .16 : selected ? .32 : .55;
          g.addColorStop(0, `rgba(255,255,255,${strength * .35})`);
          g.addColorStop(1, `rgba(255,255,255,${strength})`);
          c.strokeStyle = standard ? `rgba(190,190,190,${strength * .8})` : g;
          c.lineWidth = isActive ? 2.2 : isHover ? 2.4 : 1.2;
          if (progress >= 1) hits.push({ key: route.key, pts });
          if (isHover && a === route.board.query.origin && b === route.board.query.destination) hoverArc = pts;
          if (isHover && !hoverArc && b === route.board.query.destination) hoverArc = pts;
          const tip = strokePts(c, pts, progress); c.stroke();
          c.shadowBlur = 0; c.setLineDash([]);
          if (progress < 1) {
            c.fillStyle = '#fff'; c.beginPath(); c.arc(tip.x, tip.y, 2.6, 0, Math.PI * 2); c.fill();
          }
          // light flowing outward along the active route
          if ((isActive || isHover) && progress >= 1 && !still) {
            c.save();
            c.setLineDash(isHover && !isActive ? [10, 14] : [2, 22]); c.lineDashOffset = -t * (isHover ? 90 : 60);
            c.strokeStyle = 'rgba(255,255,255,.9)'; c.lineWidth = isHover && !isActive ? 2 : 2.6;
            strokePts(c, pts); c.stroke();
            c.restore();
          }
        }
        // destination dot
        const to = airportsByCode.get(route.board.query.destination);
        if (to && progress >= 1) {
          const p = toScreen(view, mercX(to.lon), mercY(to.lat));
          c.fillStyle = route.standard ? '#9a9a9a' : '#fff';
          c.beginPath(); c.arc(p.x, p.y, isActive ? 4 : 2.8, 0, Math.PI * 2); c.fill();
          c.strokeStyle = '#060708'; c.lineWidth = 1.5; c.stroke();
        }
      });

      hitLines.current = hits;
      // hover callouts: departure and arrival boxes at each airport, summary chip mid-arc
      const hovered = routes.find((r) => r.key === hover);
      const fromA = hovered && airportsByCode.get(hovered.board.query.origin), toA = hovered && airportsByCode.get(hovered.board.query.destination);
      if (fromA && toA && callFrom.current && callTo.current && callMid.current) {
        const a = toScreen(view, mercX(fromA.lon), mercY(fromA.lat)), b = toScreen(view, mercX(toA.lon), mercY(toA.lat));
        // keep each box on screen: default below the airport (pins sit above), flip when near an edge
        const place = (el: HTMLDivElement, p: { x: number; y: number }, preferLeft: boolean) => {
          const w = el.offsetWidth || 130, h = el.offsetHeight || 64;
          const left = preferLeft ? p.x - w - 16 > 4 : p.x + 16 + w > width - 4;
          const above = p.y + 16 + h > height - 6;
          const x = left ? p.x - w - 16 : p.x + (above ? 52 : 16);
          const y = above ? p.y - h - 16 : p.y + 16;
          el.style.transform = `translate(${Math.max(4, Math.min(width - w - 4, x))}px, ${Math.max(4, y)}px)`;
        };
        place(callFrom.current, a, true);
        place(callTo.current, b, false);
        const mid = hoverArc ? hoverArc[Math.floor(hoverArc.length / 2)]! : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        callMid.current.style.transform = `translate(${mid.x}px, ${mid.y}px)`;
      }

      // the selected flight: an aircraft flying its legs on a loop
      if (active && flight && !still) {
        const path = flight.path?.length ? flight.path : [active.board.query.origin, active.board.query.destination];
        const arcs = path.slice(1).flatMap((code, i) => { const p = legs(path[i]!, code); return p ? [arc(view, p)] : []; });
        if (arcs.length) {
          const cycle = 4.2 * arcs.length;
          const f = ((t % cycle) / cycle) * arcs.length;
          const leg = arcs[Math.min(arcs.length - 1, Math.floor(f))]!;
          const local = ease(f - Math.floor(f));
          const p = along(leg, Math.min(.999, local));
          const fade = Math.min(1, local * 8, (1 - local) * 8);
          c.save();
          c.globalAlpha = fade;
          c.translate(p.x, p.y + 10); c.rotate(p.angle); c.scale(.2, .2);
          c.fillStyle = 'rgba(0,0,0,.55)'; c.fill(plane); // shadow
          c.restore();
          c.save();
          c.globalAlpha = fade;
          c.translate(p.x, p.y); c.rotate(p.angle); c.scale(.2, .2);
          c.shadowColor = 'rgba(255,255,255,.8)'; c.shadowBlur = 12;
          c.fillStyle = '#fff'; c.fill(plane);
          c.restore();
        }
      }

      // origin beacon
      if (home) {
        const p = toScreen(view, mercX(home.lon), mercY(home.lat));
        for (let k = 0; k < 2; k++) {
          const ring = still ? .4 : (t * .6 + k / 2) % 1;
          c.globalAlpha = (1 - ring) * .6; c.strokeStyle = '#fff'; c.lineWidth = 1;
          c.beginPath(); c.arc(p.x, p.y, 5 + ring * 26, 0, Math.PI * 2); c.stroke();
        }
        c.globalAlpha = 1;
        c.fillStyle = '#fff'; c.beginPath(); c.arc(p.x, p.y, 5, 0, Math.PI * 2); c.fill();
        c.fillStyle = '#060708'; c.beginPath(); c.arc(p.x, p.y, 2, 0, Math.PI * 2); c.fill();
        if (originTag.current) originTag.current.style.transform = `translate(${p.x}px, ${p.y}px)`;
      }

      // price pins: place in priority order, hide any that would collide
      const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
      const priority = [...routes].sort((a, b) =>
        (b.key === selected ? 2 : b.key === hover ? 1 : 0) - (a.key === selected ? 2 : a.key === hover ? 1 : 0)
        || (Number(a.standard) - Number(b.standard))
        || (a.fares[0]?.price ?? 1e9) - (b.fares[0]?.price ?? 1e9));
      priority.forEach((route) => {
        const pin = pins.current.get(route.key);
        const to = airportsByCode.get(route.board.query.destination);
        if (!pin || !to) return;
        const p = toScreen(view, mercX(to.lon), mercY(to.lat));
        const w = pin.offsetWidth || 60, h = pin.offsetHeight || 32;
        const box = { x0: p.x - w / 2 - 2, y0: p.y - h - 12, x1: p.x + w / 2 + 2, y1: p.y - 6 };
        const onScreen = p.x > -40 && p.x < width + 40 && p.y > -10 && p.y < height + 50;
        const shown = onScreen && since > 500 && (route.key === selected || route.key === hover || !placed.some((o) => box.x0 < o.x1 && box.x1 > o.x0 && box.y0 < o.y1 && box.y1 > o.y0));
        if (shown) placed.push(box);
        pin.style.transform = `translate(${p.x}px, ${p.y}px)`;
        pin.dataset.hidden = shown ? 'false' : 'true';
      });
    }

    frame = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function zoomAt(px: number, py: number, delta: number, animate = false) {
    const { width, height } = size.current;
    const cam = flightTo.current?.to ?? camera.current;
    const view = { ...cam, width, height };
    const anchor = toWorld(view, px, py);
    const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cam.zoom + delta));
    const s = scaleOf(zoom);
    const next = { zoom, cx: anchor.x - (px - width / 2) / s, cy: anchor.y - (py - height / 2) / s };
    if (animate) flyTo(next, 420);
    else { flightTo.current = null; camera.current = next; dirty.current = true; }
  }
  function local(e: { clientX: number; clientY: number }) {
    const r = surface.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function nearest(px: number, py: number) {
    const { width, height } = size.current;
    const view = { ...camera.current, width, height };
    let best: MapRoute | undefined, distance = 16;
    for (const route of routes) {
      const to = airportsByCode.get(route.board.query.destination);
      if (!to) continue;
      const p = toScreen(view, mercX(to.lon), mercY(to.lat));
      const d = Math.hypot(p.x - px, p.y - py);
      if (d < distance) { distance = d; best = route; }
    }
    if (best) return best;
    // then the lines themselves: closest segment within a few pixels
    let key = '', near = 9;
    for (const line of hitLines.current) {
      for (let i = 1; i < line.pts.length; i++) {
        const a = line.pts[i - 1]!, b = line.pts[i]!;
        const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len));
        const d = Math.hypot(a.x + t * dx - px, a.y + t * dy - py);
        if (d < near) { near = d; key = line.key; }
      }
    }
    return routes.find((r) => r.key === key);
  }

  useEffect(() => {
    const el = surface.current;
    if (!el) return;
    // Native listener so the page doesn't scroll while zooming the map.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      const delta = e.ctrlKey ? -e.deltaY * .012 : -e.deltaY * (e.deltaMode === 1 ? .05 : .0022);
      zoomAt(p.x, p.y, Math.max(-.6, Math.min(.6, delta)));
    };
    // A trackpad pinch: Chromium reports it as a wheel with ctrlKey, WebKit (the Mac app) as gesture events
    // whose `scale` counts from the start of the pinch.
    type Pinch = Event & { scale: number; clientX: number; clientY: number };
    const pinch = (event: Event) => {
      const e = event as Pinch;
      e.preventDefault();
      if (e.type === 'gesturestart') { pinched.current = 1; return; }
      if (!(e.scale > 0)) return;
      const p = local(e);
      zoomAt(p.x, p.y, Math.log2(e.scale / pinched.current));
      pinched.current = e.scale;
    };
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('gesturestart', pinch);
    el.addEventListener('gesturechange', pinch);
    return () => {
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('gesturestart', pinch);
      el.removeEventListener('gesturechange', pinch);
    };
  });

  const activeRoute = routes.find((route) => route.key === selected);
  const hoverRoute = routes.find((route) => route.key === hover);
  const hoverFare = hoverRoute && (hoverRoute.key === selected && flight ? flight : hoverRoute.fares[0]);
  const hoverFrom = hoverRoute && airportsByCode.get(hoverRoute.board.query.origin);
  const hoverTo = hoverRoute && airportsByCode.get(hoverRoute.board.query.destination);
  const day = (date?: string) => date ? new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(date + 'T12:00:00Z')) : '';
  return <div className="gw-map" ref={surface} tabIndex={0} aria-label="Route map. Drag to pan, scroll to zoom."
    onPointerDown={(e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
      flightTo.current = null; velocity.current = { x: 0, y: 0 };
      drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 };
      e.currentTarget.setPointerCapture(e.pointerId);
      e.currentTarget.dataset.dragging = 'true';
    }}
    onPointerMove={(e) => {
      const d = drag.current;
      if (d?.id === e.pointerId) {
        const dx = e.clientX - d.x, dy = e.clientY - d.y, now = performance.now();
        const s = scaleOf(camera.current.zoom);
        camera.current.cx -= dx / s; camera.current.cy -= dy / s;
        const dt = Math.max(8, now - d.t);
        velocity.current = { x: dx * 16 / dt, y: dy * 16 / dt };
        drag.current = { ...d, x: e.clientX, y: e.clientY, t: now, moved: d.moved + Math.abs(dx) + Math.abs(dy) };
        dirty.current = true;
        return;
      }
      const p = local(e);
      const near = nearest(p.x, p.y);
      if ((near?.key ?? '') !== hover) setHover(near?.key ?? '');
    }}
    onPointerUp={(e) => {
      const d = drag.current;
      if (d && d.moved < 4) {
        const p = local(e);
        const near = nearest(p.x, p.y);
        if (near) onSelect(near.key);
        velocity.current = { x: 0, y: 0 };
      }
      if (performance.now() - (d?.t ?? 0) > 60) velocity.current = { x: 0, y: 0 };
    }}
    onLostPointerCapture={(e) => { drag.current = null; e.currentTarget.dataset.dragging = 'false'; }}
    onPointerLeave={() => setHover('')}
    onDoubleClick={(e) => { const p = local(e); zoomAt(p.x, p.y, e.shiftKey ? -1 : 1, true); }}
    onKeyDown={(e) => {
      const { width, height } = size.current;
      const pan: Record<string, [number, number]> = { ArrowLeft: [-80, 0], ArrowRight: [80, 0], ArrowUp: [0, -80], ArrowDown: [0, 80] };
      if (e.key === '+' || e.key === '=') zoomAt(width / 2, height / 2, .7, true);
      else if (e.key === '-') zoomAt(width / 2, height / 2, -.7, true);
      else if (e.key in pan) {
        const [dx, dy] = pan[e.key]!, s = scaleOf(camera.current.zoom);
        flyTo({ ...camera.current, cx: camera.current.cx + dx / s, cy: camera.current.cy + dy / s }, 260);
      } else return;
      e.preventDefault();
    }}
    data-hover={hover ? 'true' : undefined}>
    <canvas ref={baseCanvas} aria-hidden="true" />
    <canvas ref={overlay} aria-hidden="true" />
    {from && <span className="gw-map-origin" ref={originTag} aria-hidden="true"><b>{from.code}</b><small>{from.city}</small></span>}
    {routes.map((route) => {
      const to = airportsByCode.get(route.board.query.destination);
      return <button key={route.key} type="button" className="gw-map-pin" data-hidden="true"
        ref={(el) => { if (el) pins.current.set(route.key, el); else pins.current.delete(route.key); }}
        aria-label={`${to?.city ?? route.board.query.destination}, ${route.label}, ${route.standard ? 'standard fare' : 'GoWild fare'}`}
        aria-pressed={route.key === selected} data-standard={route.standard} data-hover={route.key === hover || undefined}
        onPointerEnter={() => setHover(route.key)} onClick={() => onSelect(route.key)}>
        <span><strong>{route.label}</strong><small>{route.board.query.destination}</small></span>
      </button>;
    })}
    {hoverRoute && hoverFare && hoverFrom && hoverTo && <>
      <div className="gw-callout" data-end="from" ref={callFrom} aria-hidden="true">
        <div><b>{hoverFrom.code}</b><span>Departs</span></div>
        <strong>{hoverFare.departure || '—'}</strong>
        <small>{hoverFrom.city}{hoverFare.date ? ' · ' + day(hoverFare.date) : ''}</small>
      </div>
      <div className="gw-callout" data-end="to" ref={callTo} aria-hidden="true">
        <div><b>{hoverTo.code}</b><span>Arrives</span></div>
        <strong>{hoverFare.arrival || '—'}{(hoverFare.arrivalOffset ?? 0) > 0 && <sup>+{hoverFare.arrivalOffset}</sup>}</strong>
        <small>{hoverTo.city}</small>
      </div>
      <div className="gw-callout-mid" ref={callMid} aria-hidden="true">
        <b>{hoverFare.price == null ? '—' : money.format(hoverFare.price)}</b>
        <span>{[hoverFare.duration, hoverFare.stops || 'Nonstop'].filter(Boolean).join(' · ')}</span>
        {hoverRoute.fares.length > 1 && <span>{hoverRoute.fares.length} flights · click to view</span>}
      </div>
    </>}
    <div className="gw-map-legend" aria-hidden="true">
      <span><i /> GoWild</span><span><i data-kind="standard" /> Standard</span>
    </div>
    <div className="gw-map-tools">
      <button type="button" aria-label="Zoom in" onClick={() => zoomAt(size.current.width / 2, size.current.height / 2, .8, true)}><Plus size={15} /></button>
      <button type="button" aria-label="Zoom out" onClick={() => zoomAt(size.current.width / 2, size.current.height / 2, -.8, true)}><Minus size={15} /></button>
      <button type="button" aria-label="Fit routes" onClick={() => frameAll()}><Crosshair size={14} /></button>
    </div>
    <span className="gw-map-scale" aria-hidden="true">Z {zoomShown.toFixed(1)}</span>
    <span className="gw-map-credit">Natural Earth</span>
    {activeRoute && flight && <div className="gw-map-ticket" aria-live="polite">
      <div className="gw-ticket-codes">
        <strong>{activeRoute.board.query.origin}</strong>
        <span className="gw-ticket-line"><i /></span>
        <strong>{activeRoute.board.query.destination}</strong>
      </div>
      <div className="gw-ticket-meta">
        <span>{flight.departure || '—'} → {flight.arrival || '—'}{(flight.arrivalOffset ?? 0) > 0 ? ' +' + flight.arrivalOffset : ''}</span>
        <b>{flight.price == null ? '—' : money.format(flight.price)}</b>
      </div>
      <small>{flight.kind === 'standard' ? 'Standard fare' : 'GoWild pass fare'}{flight.stops ? ' · ' + flight.stops : ''}</small>
    </div>}
  </div>;
}
