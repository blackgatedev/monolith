// Bakes Natural Earth (public domain) layers into the GoWild map's compact geo data.
//
//   node scripts/build-gowild-geo.mjs <dir with Natural Earth .geojson files>
//
// Needs: ne_50m_admin_0_countries_lakes, ne_10m_admin_0_countries_lakes,
// ne_50m_admin_1_states_provinces_lakes, ne_10m_admin_1_states_provinces_lakes,
// ne_10m_lakes, ne_10m_populated_places_simple, ne_10m_roads
// (https://github.com/nvkelso/natural-earth-vector/tree/master/geojson).
//
// Output (src/integrations/gowild/geo/):
//   base.json   — low-detail land + state lines, labels, cities (always loaded)
//   detail.json — high-detail land, states, lakes and highways (lazy-loaded when zoomed in)
// Paths are Google-polyline strings (lat/lon at 1e-2 for base, 1e-3 for detail).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = process.argv[2];
if (!src) throw new Error('Pass the folder that holds the Natural Earth GeoJSON files.');
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/integrations/gowild/geo');
fs.mkdirSync(out, { recursive: true });
const read = (name) => JSON.parse(fs.readFileSync(path.join(src, name + '.geojson'), 'utf8')).features;

// Region the map can show: the Americas Frontier serves, plus context around them.
const REGION = { w: -172, e: -48, s: 2, n: 74 };
const DETAIL = { w: -130, e: -56, s: 6, n: 58 };
const NEAR = new Set(['USA', 'CAN', 'MEX', 'GTM', 'BLZ', 'SLV', 'HND', 'NIC', 'CRI', 'PAN', 'CUB', 'JAM', 'HTI', 'DOM', 'PRI', 'BHS', 'COL', 'VEN',
  'TTO', 'ABW', 'CUW', 'VIR', 'VGB', 'KNA', 'ATG', 'DMA', 'LCA', 'VCT', 'GRD', 'BRB', 'TCA', 'CYM', 'BMU', 'SXM', 'MAF', 'AIA', 'MSR', 'BLM', 'GLP', 'MTQ', 'GRL', 'SPM', 'BES']);

function bbox(ring) {
  let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
  for (const [x, y] of ring) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  return { w, e, s, n };
}
const hits = (b, r) => b.e >= r.w && b.w <= r.e && b.n >= r.s && b.s <= r.n;

function simplify(points, tolerance) {
  if (points.length < 4) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  const t2 = tolerance * tolerance;
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a], [bx, by] = points[b];
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    let worst = -1, index = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i];
      let t = len ? ((px - ax) * dx + (py - ay) * dy) / len : 0;
      t = Math.max(0, Math.min(1, t));
      const ex = ax + t * dx - px, ey = ay + t * dy - py, d = ex * ex + ey * ey;
      if (d > worst) { worst = d; index = i; }
    }
    if (worst > t2) { keep[index] = 1; stack.push([a, index], [index, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

function encode(points, precision) {
  const factor = 10 ** precision;
  let lastLat = 0, lastLon = 0, result = '';
  const put = (value) => {
    value = value < 0 ? ~(value << 1) : value << 1;
    while (value >= 0x20) { result += String.fromCharCode((0x20 | (value & 0x1f)) + 63); value >>= 5; }
    result += String.fromCharCode(value + 63);
  };
  for (const [lon, lat] of points) {
    const y = Math.round(lat * factor), x = Math.round(lon * factor);
    put(y - lastLat); put(x - lastLon);
    lastLat = y; lastLon = x;
  }
  return result;
}

function rings(geometry) {
  if (!geometry) return [];
  if (geometry.type === 'Polygon') return geometry.coordinates;
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.flat();
  if (geometry.type === 'LineString') return [geometry.coordinates];
  if (geometry.type === 'MultiLineString') return geometry.coordinates;
  return [];
}

function layer(features, { region, tolerance, precision, minArea = 0, keep = () => true }) {
  const paths = [];
  for (const feature of features) {
    if (!keep(feature.properties)) continue;
    for (const ring of rings(feature.geometry)) {
      const b = bbox(ring);
      if (!hits(b, region)) continue;
      if ((b.e - b.w) * (b.n - b.s) < minArea) continue;
      const line = simplify(ring, tolerance);
      if (line.length >= 2) paths.push(encode(line, precision));
    }
  }
  return paths;
}

const countriesLo = read('ne_50m_admin_0_countries_lakes');
const countriesHi = read('ne_10m_admin_0_countries_lakes');
const statesLo = read('ne_50m_admin_1_states_provinces_lakes');
const statesHi = read('ne_10m_admin_1_states_provinces_lakes');
const admin1 = (p) => ['USA', 'CAN', 'MEX'].includes(p.adm0_a3);
const near = (p) => NEAR.has(p.ADM0_A3) || NEAR.has(p.adm0_a3);

const statesLabels = statesHi.filter((f) => admin1(f.properties)).map(({ properties: p }) => [
  p.name, p.postal || p.abbrev || '', +p.longitude.toFixed(3), +p.latitude.toFixed(3),
  Math.round(Math.log10(Math.max(1, p.area_sqkm)) * 10) / 10, p.adm0_a3 === 'USA' ? 1 : 0,
]).filter((row) => row[0]);

const countryLabels = countriesLo.filter((f) => near(f.properties) && f.properties.LABEL_X != null).map(({ properties: p }) => [
  p.NAME, +p.LABEL_X.toFixed(2), +p.LABEL_Y.toFixed(2), p.LABELRANK ?? 5,
]);

const cities = read('ne_10m_populated_places_simple')
  .map(({ properties: p }) => p)
  .filter((p) => p.longitude >= REGION.w && p.longitude <= REGION.e && p.latitude >= REGION.s && p.latitude <= REGION.n)
  .filter((p) => p.pop_max >= 15_000 || p.adm0cap || p.scalerank <= 6)
  .sort((a, b) => b.pop_max - a.pop_max)
  .map((p) => [p.nameascii || p.name, +p.longitude.toFixed(3), +p.latitude.toFixed(3), p.pop_max, +(p.min_zoom ?? 6).toFixed(1), p.adm0cap ? 2 : p.adm1name && p.featurecla === 'Admin-1 capital' ? 1 : 0]);

const lakes = read('ne_10m_lakes').filter((f) => f.properties.scalerank <= 8);
const roads = read('ne_10m_roads').filter(({ properties: p }) => p.continent?.startsWith('North America')
  && ['Major Highway', 'Beltway', 'Secondary Highway'].includes(p.type));

const base = {
  land: layer(countriesLo, { region: REGION, tolerance: .035, precision: 2, minArea: .002 }),
  states: layer(statesLo, { region: REGION, tolerance: .035, precision: 2, keep: admin1 }),
  lakes: layer(lakes, { region: REGION, tolerance: .04, precision: 2, minArea: .5, keep: (p) => p.scalerank <= 3 }),
  stateLabels: statesLabels,
  countryLabels,
  cities,
};
const detail = {
  land: layer(countriesHi, { region: DETAIL, tolerance: .006, precision: 3, minArea: .0004, keep: near }),
  states: layer(statesHi, { region: DETAIL, tolerance: .006, precision: 3, keep: admin1 }),
  lakes: layer(lakes, { region: DETAIL, tolerance: .006, precision: 3, minArea: .004 }),
  highways: layer(roads.filter((f) => f.properties.type !== 'Secondary Highway'), { region: DETAIL, tolerance: .008, precision: 3 }),
  roads: layer(roads.filter((f) => f.properties.type === 'Secondary Highway'), { region: DETAIL, tolerance: .012, precision: 3 }),
};

for (const [name, data] of Object.entries({ base, detail })) {
  const file = path.join(out, name + '.json');
  fs.writeFileSync(file, JSON.stringify(data));
  const counts = Object.entries(data).map(([k, v]) => k + ':' + v.length).join(' ');
  console.log(name, (fs.statSync(file).size / 1024).toFixed(0) + ' KB', counts);
}
