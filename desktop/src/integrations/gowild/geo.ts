// Map engine shared by the interactive route map and the ambient sky backdrop.
// Geography is Natural Earth (public domain), baked by scripts/build-gowild-geo.mjs into
// polyline strings, decoded here once into Web Mercator world units (0..1).
import baseData from './geo/base.json';

export interface Shape { pts: Float32Array; x0: number; y0: number; x1: number; y1: number }
export interface Label { name: string; short: string; x: number; y: number; minZoom: number; weight: number }
export interface City { name: string; x: number; y: number; pop: number; minZoom: number; capital: number }
export interface GeoBase { land: Shape[]; states: Shape[]; lakes: Shape[]; stateLabels: Label[]; countryLabels: Label[]; cities: City[] }
export interface GeoDetail { land: Shape[]; states: Shape[]; lakes: Shape[]; highways: Shape[]; roads: Shape[] }
export interface View { cx: number; cy: number; zoom: number; width: number; height: number }

const TILE = 256;
export const mercX = (lon: number) => (lon + 180) / 360;
export function mercY(lat: number) {
  const s = Math.sin(Math.max(-85, Math.min(85, lat)) * Math.PI / 180);
  return .5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}
export const lonOf = (x: number) => x * 360 - 180;
export const latOf = (y: number) => 360 / Math.PI * Math.atan(Math.exp((.5 - y) * 2 * Math.PI)) - 90;
export const scaleOf = (zoom: number) => TILE * 2 ** zoom;
export function toScreen(view: View, x: number, y: number) {
  const s = scaleOf(view.zoom);
  return { x: (x - view.cx) * s + view.width / 2, y: (y - view.cy) * s + view.height / 2 };
}
export function toWorld(view: View, px: number, py: number) {
  const s = scaleOf(view.zoom);
  return { x: (px - view.width / 2) / s + view.cx, y: (py - view.height / 2) / s + view.cy };
}
/** Camera that fits a world-space box into the view with padding (px). */
export function fit(box: { x0: number; y0: number; x1: number; y1: number }, width: number, height: number, pad = 60, maxZoom = 7.2): Omit<View, 'width' | 'height'> {
  const w = Math.max(box.x1 - box.x0, 1e-4), h = Math.max(box.y1 - box.y0, 1e-4);
  const zoom = Math.min(maxZoom, Math.log2(Math.min((width - pad * 2) / w, (height - pad * 2) / h) / TILE));
  return { cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2, zoom };
}

function decode(text: string, precision: number): Shape {
  const factor = 10 ** precision;
  const out: number[] = [];
  let index = 0, lat = 0, lon = 0;
  const next = () => {
    let result = 0, shift = 0, byte = 0;
    do { byte = text.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  while (index < text.length) {
    lat += next(); lon += next();
    const x = mercX(lon / factor), y = mercY(lat / factor);
    out.push(x, y);
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { pts: new Float32Array(out), x0, y0, x1, y1 };
}

type Raw = typeof baseData;
let base: GeoBase | undefined;
export function geoBase(): GeoBase {
  if (base) return base;
  const raw: Raw = baseData;
  base = {
    land: raw.land.map((p) => decode(p, 2)),
    states: raw.states.map((p) => decode(p, 2)),
    lakes: raw.lakes.map((p) => decode(p, 2)),
    stateLabels: (raw.stateLabels as [string, string, number, number, number, number][]).map(([name, short, lon, lat, size, us]) => ({
      name: String(name), short: String(short), x: mercX(+lon), y: mercY(+lat),
      // Big states label early; tiny ones wait until zoomed in.
      minZoom: Math.max(3.4, 9.6 - +size * 1.02) + (us ? 0 : .5), weight: +size,
    })),
    countryLabels: (raw.countryLabels as [string, number, number, number][]).map(([name, lon, lat, rank]) => ({
      name: String(name), short: String(name), x: mercX(+lon), y: mercY(+lat), minZoom: 1.2 + +rank * .62, weight: 10 - +rank,
    })),
    cities: (raw.cities as [string, number, number, number, number, number][]).map(([name, lon, lat, pop, minZoom, capital]) => ({
      name: String(name), x: mercX(+lon), y: mercY(+lat), pop: +pop, minZoom: +minZoom, capital: +capital,
    })),
  };
  return base;
}

let detail: GeoDetail | undefined;
let detailLoad: Promise<GeoDetail> | undefined;
export const geoDetail = () => detail;
export function loadDetail(): Promise<GeoDetail> {
  detailLoad ??= import('./geo/detail.json').then(({ default: raw }) => {
    const shapes = (list: string[]) => list.map((p) => decode(p, 3));
    detail = { land: shapes(raw.land), states: shapes(raw.states), lakes: shapes(raw.lakes), highways: shapes(raw.highways), roads: shapes(raw.roads) };
    return detail;
  });
  return detailLoad;
}

/* ── drawing ─────────────────────────────────────────────────────────────── */

export interface MapStyle {
  ocean: string;
  land: string;
  coast: string;
  border: string;
  state: string;
  lake: string;
  highway: string;
  road: string;
  label: string;
  labelHalo: string;
  stateLabel: string;
  cityDot: string;
  lights?: number; // city-lights glow strength (0 = off)
  labels?: boolean;
}

export const interactiveStyle: MapStyle = {
  ocean: '#060708', land: '#131416', coast: 'rgba(255,255,255,.22)', border: 'rgba(255,255,255,.34)',
  state: 'rgba(255,255,255,.13)', lake: '#07080a', highway: 'rgba(255,255,255,.13)', road: 'rgba(255,255,255,.06)',
  label: 'rgba(242,242,242,.86)', labelHalo: 'rgba(6,7,8,.92)', stateLabel: 'rgba(255,255,255,.30)', cityDot: '#d8d8d8',
  lights: .5, labels: true,
};

type Box = { x0: number; y0: number; x1: number; y1: number };
const visible = (s: Shape, b: Box) => s.x1 >= b.x0 && s.x0 <= b.x1 && s.y1 >= b.y0 && s.y0 <= b.y1;

function trace(ctx: CanvasRenderingContext2D, shapes: Shape[], b: Box, view: View, close: boolean, minPx = 0) {
  const s = scaleOf(view.zoom), ox = view.width / 2 - view.cx * s, oy = view.height / 2 - view.cy * s;
  for (const shape of shapes) {
    if (!visible(shape, b)) continue;
    if (minPx && Math.max(shape.x1 - shape.x0, shape.y1 - shape.y0) * s < minPx) continue;
    const p = shape.pts;
    let lx = p[0]! * s + ox, ly = p[1]! * s + oy;
    ctx.moveTo(lx, ly);
    for (let i = 2; i < p.length; i += 2) {
      const x = p[i]! * s + ox, y = p[i + 1]! * s + oy;
      // Skip sub-pixel steps: big win when zoomed out on detailed data.
      if (Math.abs(x - lx) + Math.abs(y - ly) < .7 && i < p.length - 2) continue;
      ctx.lineTo(x, y); lx = x; ly = y;
    }
    if (close) ctx.closePath();
  }
}

const ramp = (z: number, from: number, to: number) => Math.max(0, Math.min(1, (z - from) / (to - from)));

export function viewBox(view: View, margin = 0): Box {
  const a = toWorld(view, -margin, -margin), b = toWorld(view, view.width + margin, view.height + margin);
  return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
}

/** Draws the basemap. Returns label rectangles placed so overlays can avoid them. */
export function drawMap(ctx: CanvasRenderingContext2D, view: View, style: MapStyle, reserved: Box[] = []) {
  const geo = geoBase();
  const z = view.zoom;
  const fine = z >= 5.4 ? geoDetail() : undefined;
  if (z >= 4.6 && !detailLoad) void loadDetail();
  const b = viewBox(view, 2);
  ctx.fillStyle = style.ocean;
  ctx.fillRect(0, 0, view.width, view.height);

  // land
  ctx.beginPath();
  trace(ctx, fine?.land ?? geo.land, b, view, true, 1.2);
  ctx.fillStyle = style.land;
  ctx.fill('evenodd');

  // city lights: soft glow that makes metros read like a night satellite view
  if (style.lights) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const s = scaleOf(z);
    for (const city of geo.cities) {
      if (city.x < b.x0 || city.x > b.x1 || city.y < b.y0 || city.y > b.y1 || city.pop < 150_000) continue;
      const p = toScreen(view, city.x, city.y);
      const r = Math.min(90, Math.max(5, Math.sqrt(city.pop) / 1000 * s / 260));
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      const a = Math.min(.16, city.pop / 9e7 + .025) * style.lights;
      g.addColorStop(0, `rgba(255,255,255,${a})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(p.x - r, p.y - r, r * 2, r * 2);
    }
    ctx.restore();
  }

  // lakes
  ctx.beginPath();
  trace(ctx, fine?.lakes ?? geo.lakes, b, view, true, 2);
  ctx.fillStyle = style.lake;
  ctx.fill('evenodd');

  // roads, faded in with zoom
  if (fine) {
    const minor = ramp(z, 6.6, 7.6);
    if (minor > 0) {
      ctx.beginPath(); trace(ctx, fine.roads, b, view, false);
      ctx.strokeStyle = style.road; ctx.globalAlpha = minor; ctx.lineWidth = .7; ctx.stroke();
    }
    const major = ramp(z, 5.4, 6.4);
    if (major > 0) {
      ctx.beginPath(); trace(ctx, fine.highways, b, view, false);
      ctx.strokeStyle = style.highway; ctx.globalAlpha = major; ctx.lineWidth = Math.min(2.2, .6 + (z - 5.4) * .4); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // state / province lines
  const states = ramp(z, 2.6, 3.6);
  if (states > 0) {
    ctx.beginPath(); trace(ctx, fine?.states ?? geo.states, b, view, true, 3);
    ctx.strokeStyle = style.state; ctx.globalAlpha = states; ctx.lineWidth = z > 6 ? 1.1 : .8; ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // coastline & national borders
  ctx.beginPath(); trace(ctx, fine?.land ?? geo.land, b, view, true, 1.2);
  ctx.strokeStyle = style.coast; ctx.lineWidth = .9; ctx.stroke();

  if (!style.labels) return reserved;
  const placed = reserved.slice();
  const free = (r: Box) => !placed.some((o) => r.x0 < o.x1 && r.x1 > o.x0 && r.y0 < o.y1 && r.y1 > o.y0);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';

  // country & state labels: wide letterspaced caps, quiet, under everything
  const caps = (label: Label, size: number, color: string, text: string) => {
    const p = toScreen(view, label.x, label.y);
    ctx.font = `600 ${size}px "Geist Variable", system-ui, sans-serif`;
    ctx.letterSpacing = size * .22 + 'px';
    const w = ctx.measureText(text).width;
    const r = { x0: p.x - w / 2 - 4, y0: p.y - size, x1: p.x + w / 2 + 4, y1: p.y + size };
    if (p.x < -w || p.x > view.width + w || p.y < -20 || p.y > view.height + 20 || !free(r)) return;
    ctx.fillStyle = color;
    ctx.fillText(text, p.x, p.y);
    placed.push(r);
  };
  for (const label of geo.countryLabels) {
    if (z < label.minZoom + .6 || z > 6.2) continue;
    caps(label, z < 3.5 ? 11 : 13, 'rgba(255,255,255,.34)', label.name.toUpperCase());
  }

  // cities first (they matter more), states fill the gaps
  const cityLabels: Box[] = [];
  // Apple Maps-style hierarchy: zoomed out shows only the big metros, then each zoom
  // step lets in roughly 3x smaller places (z4 ≈ 2M+, z5 ≈ 700k+, z6 ≈ 250k+, z7 ≈ 90k+).
  const minPop = 6e6 * .35 ** (z - 3);
  // Labels breathe more when zoomed out, like a map app.
  const pad = Math.max(4, 30 - z * 3.4);
  const roomy = (r: Box): Box => ({ x0: r.x0 - pad, y0: r.y0 - pad * .5, x1: r.x1 + pad, y1: r.y1 + pad * .5 });
  const shown = geo.cities.filter((c) => c.x > b.x0 && c.x < b.x1 && c.y > b.y0 && c.y < b.y1 && c.pop >= minPop);
  for (const city of shown) {
    const p = toScreen(view, city.x, city.y);
    const major = city.pop > 2_000_000 ? 2 : city.pop > 500_000 ? 1 : 0;
    const size = major === 2 ? 12.5 : major === 1 ? 11.5 : 10.5;
    ctx.font = `${major ? 560 : 480} ${size}px "Geist Variable", system-ui, sans-serif`;
    ctx.letterSpacing = '0px';
    const w = ctx.measureText(city.name).width;
    const right = { x0: p.x - 4, y0: p.y - size * .7, x1: p.x + 8 + w, y1: p.y + size * .7 };
    const left = { x0: p.x - 8 - w, y0: right.y0, x1: p.x + 4, y1: right.y1 };
    const side = free(roomy(right)) ? right : free(roomy(left)) ? left : undefined;
    if (!side) continue;
    placed.push(roomy(side)); cityLabels.push(side);
    ctx.beginPath(); ctx.arc(p.x, p.y, major === 2 ? 2.6 : major ? 2.1 : 1.6, 0, Math.PI * 2);
    ctx.fillStyle = style.cityDot; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = style.labelHalo; ctx.stroke();
    ctx.textAlign = side === right ? 'left' : 'right';
    const tx = side === right ? p.x + 7 : p.x - 7;
    ctx.lineWidth = 3; ctx.strokeStyle = style.labelHalo; ctx.strokeText(city.name, tx, p.y);
    ctx.fillStyle = major ? style.label : 'rgba(220,220,220,.7)';
    ctx.fillText(city.name, tx, p.y);
    if (placed.length > 260) break;
  }
  ctx.textAlign = 'center';
  for (const label of geo.stateLabels) {
    if (z < label.minZoom) continue;
    const text = z < label.minZoom + .9 && label.short ? label.short : label.name.toUpperCase();
    caps(label, Math.min(13, 9.5 + (z - label.minZoom) * 1.2), style.stateLabel, text);
  }
  ctx.letterSpacing = '0px';
  return placed;
}

/** Great-circle path between two lon/lat points as world-space samples. */
export function greatCircle(a: { lon: number; lat: number }, b: { lon: number; lat: number }, steps = 64): Float32Array {
  const rad = Math.PI / 180;
  const [l1, p1, l2, p2] = [a.lon * rad, a.lat * rad, b.lon * rad, b.lat * rad];
  const d = 2 * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2));
  const out = new Float32Array((steps + 1) * 2);
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    let lon: number, lat: number;
    if (d < 1e-6) { lon = a.lon; lat = a.lat; } else {
      const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
      const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
      const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
      const z = A * Math.sin(p1) + B * Math.sin(p2);
      lat = Math.atan2(z, Math.hypot(x, y)) / rad; lon = Math.atan2(y, x) / rad;
    }
    out[i * 2] = mercX(lon); out[i * 2 + 1] = mercY(lat);
  }
  return out;
}

export function reducedMotion() {
  return document.documentElement.dataset.reduceMotion === 'true' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
