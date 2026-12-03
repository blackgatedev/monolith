/**
 * Fragment shaders for the procedural banners. Each preset defines
 * `vec3 art(vec2 uv, float A, float t)` where uv is in *height units*
 * (x ∈ [0, A], y ∈ [0, 1], y down) and returns emitted light. The light is
 * written premultiplied with alpha = luminance, so banners composite as pure
 * light over whatever surface sits underneath.
 */
import type { BannerPreset } from '@monolith/shared';
import { ANIMATED_ART } from './shadersAnimated';
import { BANNER_PRESETS } from './presets';

export const VERT = /* glsl */ `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

export const COMMON = /* glsl */ `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform float uSeed;
out vec4 fragColor;

float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec2 h22(vec2 p) { float n = h21(p); return vec2(n, h21(p + n * 17.17)); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
  return s;
}
float fbm3(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
  return s;
}
// signed distance (approx) to an axis-aligned ellipse with semi-axes ab
float sdEllipse(vec2 q, vec2 ab) {
  float k0 = length(q / ab);
  float k1 = length(q / (ab * ab));
  return k0 * (k0 - 1.0) / max(k1, 1e-5);
}
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
// a glowing hairline: d in px
float hairline(float dpx, float core, float glow) {
  float a = abs(dpx);
  return exp(-a / core) + glow * (0.32 * exp(-a / (core * 7.0)) + 0.1 * exp(-a / (core * 45.0)));
}
// cosine palette (iq)
vec3 pal(float x, vec3 a, vec3 b, vec3 c, vec3 d) { return a + b * cos(6.2831853 * (c * x + d)); }
// sparse twinkling pinpoint stars: sc = cells per height unit, th = 1 - density
float stars(vec2 uv, float sc, float th, float t) {
  vec2 g = uv * sc;
  vec2 id = floor(g);
  float s = h21(id + 7.7);
  float d = length(fract(g) - 0.5 - (h22(id) - 0.5) * 0.6);
  return step(th, s) * exp(-d * 24.0) * (0.55 + 0.45 * sin(t * (0.5 + 2.0 * s) + s * 40.0));
}
`;

const MAIN = /* glsl */ `
void main() {
  vec2 frag = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  float A = uRes.x / uRes.y;
  vec2 uv = frag / uRes.y;
  vec3 c = art(uv, A, uTime + uSeed * 37.0);
  // ordered-ish dither kills banding in the long dark gradients
  c += (h21(frag + fract(uTime) * 61.0) - 0.5) / 255.0;
  c = max(c, 0.0);
  // soft shoulder so highlights roll off like light, not clip
  c = c / (1.0 + c * 0.35);
  float a = clamp(max(c.r, max(c.g, c.b)), 0.0, 1.0);
  fragColor = vec4(min(c, vec3(a)), a);
}`;

/* ─────────────────────────────────────────────────────────────────────────
   dune: the reference hero. A knife-edged dune crest rim-lit from behind,
   its face made of silky ribbons that converge to the left and fan out right.
   ───────────────────────────────────────────────────────────────────────── */
const DUNE = /* glsl */ `
// crest heights as a function of r = distance from the right edge (height units)
float crestBack(float r, float t) {
  float s = r - 1.21;
  float y = s > 0.0
    ? 0.385 + 0.30 * (1.0 - exp(-s / 0.5)) + 0.05 * s
    : 0.385 + 0.24 * (1.0 - exp(-(s * s) / 0.56));
  return y + 0.004 * sin(r * 3.1 + t * 0.08);
}
float crestFront(float r, float t) {
  float a = smoothstep(2.0, -0.1, r);
  float b = smoothstep(2.05, 3.1, r);
  return 0.615 + 0.245 * a + 0.2 * b + 0.006 * sin(r * 2.3 - t * 0.06) + 0.012 * exp(-pow((r - 1.75) * 3.0, 2.0));
}
vec3 art(vec2 uv, float A, float t) {
  float r = A - uv.x;
  float y = uv.y;
  float ypx = uRes.y;
  // a slow "sun": light drifts along the crests
  float sun = 0.85 + 0.15 * sin(t * 0.05);
  float glint = exp(-pow(r - (1.0 + 0.8 * sin(t * 0.037)), 2.0) * 2.5);
  vec3 col = vec3(0.0);

  // ── sky: back-light halo around the apex
  vec2 pk = vec2(r - 1.21, y - 0.385);
  float halo = exp(-length(pk * vec2(0.75, 1.5)) * 2.6);
  col += vec3(0.20) * halo * sun;
  col += vec3(0.035) * exp(-length(pk * vec2(0.3, 1.0)) * 1.5);

  // ── back dune
  float c1 = crestBack(r, t);
  float d1 = y - c1;
  float s1 = r - 1.21;
  float along1 = s1 > 0.0 ? exp(-s1 / 1.25) : 0.55 + 0.45 * exp(-s1 * s1 / 0.25);
  if (d1 > 0.0) {
    col = vec3(0.0);
    // lit slip-face: the wedge left of a spine falling down-left from the apex
    float lit = smoothstep(-0.015, 0.09, r - (1.21 + 0.78 * d1));
    float grad = 0.85 * exp(-d1 * 4.2) + 0.16 * exp(-d1 * 1.3);
    float silk = 1.0 + 0.10 * sin(d1 * 150.0 + fbm3(vec2(r * 2.0, d1 * 6.0)) * 7.0 - t * 0.04);
    float fadeL = exp(-max(s1, 0.0) / 1.6);
    col += vec3(1.0) * lit * grad * silk * fadeL * sun;
    // shadow side keeps a whisper of bounce light under the rim
    col += vec3(0.16) * exp(-d1 * 28.0) * along1 + vec3(0.018) * exp(-d1 * 3.0);
  } else {
    col += vec3(0.10) * exp(d1 * 30.0) * along1;
  }
  col += vec3(1.0) * along1 * (0.8 + 0.4 * glint) * hairline(d1 * ypx, 0.8, 1.0) * 0.8;

  // ── front dune (occludes the back one)
  float c2 = crestFront(r, t);
  float d2 = y - c2;
  float occ = smoothstep(0.0, 2.0 / ypx, d2);
  float rimF = 0.25 + 0.75 * exp(-pow((r - 0.95) / 0.75, 2.0)) + 0.5 * smoothstep(1.9, 2.4, r) * exp(-(r - 2.3) * 0.8);
  vec3 front = vec3(0.0);
  float litF = smoothstep(1.8, 2.35, r);
  front += vec3(1.0) * litF * (0.7 * exp(-d2 * 5.0) + 0.14 * exp(-d2 * 1.5)) * exp(-max(r - 2.3, 0.0) * 1.2)
         * (1.0 + 0.08 * sin(d2 * 170.0 + fbm3(vec2(r * 2.5, d2 * 5.0)) * 6.0));
  front += vec3(0.22) * exp(-d2 * 30.0) * rimF + vec3(0.015) * exp(-d2 * 4.0);
  col = mix(col, front * sun, occ);
  col += vec3(1.0) * rimF * (0.75 + 0.5 * glint) * hairline(d2 * ypx, 0.75, 0.9) * 0.75;

  // fine grain so the faces read as sand, not plastic
  col *= 0.92 + 0.16 * h21(floor(uv * ypx * 0.9));

  // fade into the page at the left and bottom
  col *= smoothstep(3.4, 2.3, r);
  col *= smoothstep(0.0, 0.6, uv.x);
  col *= 1.0 - smoothstep(0.7, 1.02, y);
  return col;
}`;

/* monolith: the brand's two sweeping light arcs, one ellipse cut by the frame */
const MONOLITH = /* glsl */ `
vec3 arcs(vec2 uv, float A, float t, float scale) {
  vec2 ctr = vec2(A * 0.5, 0.5);
  vec2 q = rot(-0.2) * (uv - ctr) / scale;
  vec2 ab = vec2(A * 0.62, 0.6 + 0.02 * sin(t * 0.11));
  float d = sdEllipse(q, ab) * scale;
  float ang = atan(q.y / ab.y, q.x / ab.x);
  // brightness along the ellipse: two bright passes, symmetric about center
  float along = 0.08 + 0.92 * pow(abs(sin(ang + 0.35 + 0.08 * sin(t * 0.07))), 5.0);
  float travel = 0.6 * pow(0.5 + 0.5 * sin(ang * 2.0 - t * 0.22), 18.0);
  float I = along + travel;
  float px = d * uRes.y;
  float inner = d < 0.0 ? 1.0 : 0.7; // glow spills a touch more toward the center
  return vec3(1.0) * I * (exp(-abs(px) / 0.8) + inner * (0.3 * exp(-abs(px) / 5.0) + 0.05 * exp(-abs(px) / 30.0)));
}
vec3 art(vec2 uv, float A, float t) {
  vec3 col = arcs(uv, A, t, 1.0);
  // faint echo arc for depth
  col += 0.18 * arcs(uv + vec2(0.0, 0.035), A, t * 0.8 + 3.0, 1.06);
  col += vec3(0.02) * exp(-length((uv - vec2(A * 0.5, 0.5)) * vec2(0.5, 1.2)) * 2.0);
  return col;
}`;

/* aurora: monochrome light curtains */
const AURORA = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec3 col = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float x = uv.x * (0.9 + fi * 0.25) + fi * 7.3;
    float base = 0.3 + fi * 0.1 + 0.12 * sin(x * 0.9 + t * 0.05 + fi) + 0.08 * (fbm3(vec2(x * 0.6, t * 0.02 + fi)) - 0.5);
    float dy = uv.y - base;
    float streak = pow(vnoise(vec2(x * 14.0, t * 0.08 + fi * 3.0)), 2.2) * 0.8 + 0.2;
    float curtain = dy > 0.0 ? exp(-dy * (5.0 + fi * 2.0)) : exp(dy * 42.0);
    float edge = exp(-abs(dy) * 90.0) * 0.6;
    float w = (0.55 - fi * 0.13) * (0.5 + 0.5 * sin(x * 0.5 - t * 0.03 + fi * 2.0));
    col += vec3(0.86, 0.9, 0.96) * w * (curtain * streak + edge);
  }
  col *= smoothstep(0.0, 1.4, uv.x) * (0.45 + 0.55 * smoothstep(0.0, A, uv.x));
  col *= 1.0 - smoothstep(0.5, 1.0, uv.y);
  return col * 0.9;
}`;

/* nebula: domain-warped dust and a sprinkling of stars */
const NEBULA = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec2 p = uv * vec2(1.0, 1.0) * 1.6;
  vec2 w = vec2(fbm(p + vec2(0.0, t * 0.015)), fbm(p + vec2(5.2, 1.3) - t * 0.012));
  float n = fbm(p + 2.2 * w);
  float cloud = smoothstep(0.42, 0.95, n);
  float focus = exp(-pow(length((uv - vec2(A * 0.72, 0.38)) * vec2(0.55, 1.0)), 2.0) * 1.4);
  vec3 col = vec3(0.55) * cloud * focus + vec3(0.08) * n * focus;
  // filaments
  col += vec3(0.25) * pow(1.0 - abs(n - 0.6) * 4.0, 8.0) * focus * step(0.0, 1.0 - abs(n - 0.6) * 4.0);
  // stars
  vec2 g = uv * 70.0;
  vec2 id = floor(g);
  vec2 o = h22(id) - 0.5;
  float s = h21(id + 3.1);
  float star = s > 0.93 ? exp(-length(fract(g) - 0.5 - o * 0.6) * 22.0) : 0.0;
  star *= 0.6 + 0.4 * sin(t * (0.6 + s * 2.0) + s * 40.0);
  col += vec3(star) * (0.4 + focus);
  col *= smoothstep(0.0, 1.2, uv.x);
  col *= 1.0 - smoothstep(0.55, 1.0, uv.y);
  return col;
}`;

/* tide: drifting topographic water lines */
const TIDE = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec2 p = vec2(uv.x * 0.7, uv.y);
  float f = uv.y * 1.2 + 0.22 * fbm(p * 1.4 + vec2(t * 0.025, -t * 0.01)) + 0.08 * sin(uv.x * 1.7 + t * 0.06);
  float k = f * 18.0;
  float line = 1.0 - smoothstep(0.0, 1.1, abs(fract(k - 0.5) - 0.5) / max(fwidth(k), 1e-4));
  line *= 0.55 + 0.45 * vnoise(vec2(uv.x * 3.0 - t * 0.05, k));
  float light = exp(-pow(length((uv - vec2(A * 0.7 + 0.4 * sin(t * 0.04), 0.3)) * vec2(0.45, 1.3)), 2.0) * 1.2);
  vec3 col = vec3(0.55) * line * (0.08 + 0.92 * light);
  col += vec3(0.05) * light;
  col *= smoothstep(0.0, 1.5, uv.x);
  col *= 1.0 - smoothstep(0.5, 1.0, uv.y);
  return col;
}`;

/* ember: rising sparks over a low warm glow (barely tinted) */
const EMBER = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec3 warm = vec3(1.0, 0.88, 0.76);
  vec2 src = vec2(A * 0.74, 1.05);
  float g = exp(-pow(length((uv - src) * vec2(0.55, 1.4)), 2.0) * 2.2);
  vec3 col = warm * g * 0.38;
  col += warm * 0.12 * fbm3(vec2(uv.x * 2.0, uv.y * 3.0 + t * 0.12)) * g;
  for (int l = 0; l < 3; l++) {
    float fl = float(l);
    float sc = 18.0 + fl * 14.0;
    vec2 q = uv * sc + vec2(0.0, t * (0.5 + fl * 0.25));
    q.x += sin(q.y * 0.35 + fl) * 0.6;
    vec2 id = floor(q);
    float s = h21(id + fl * 11.0);
    if (s > 0.86) {
      vec2 o = h22(id) - 0.5;
      float dd = length(fract(q) - 0.5 - o * 0.7);
      float fl2 = 0.5 + 0.5 * sin(t * 3.0 + s * 50.0);
      float near = exp(-pow(length((uv - src) * vec2(0.4, 0.8)), 2.0) * 1.2);
      col += warm * exp(-dd * (26.0 - fl * 4.0)) * fl2 * near * (1.0 - fl * 0.25);
    }
  }
  col *= smoothstep(0.0, 1.3, uv.x);
  col *= 1.0 - smoothstep(0.62, 1.0, uv.y);
  return col;
}`;

/* mist: slow layered fog lit from the upper right */
const MIST = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec3 col = vec3(0.0);
  float light = exp(-pow(length((uv - vec2(A * 0.8, 0.0)) * vec2(0.4, 1.0)), 2.0) * 1.1);
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    vec2 p = vec2(uv.x * (0.6 + fi * 0.3) + t * (0.012 + fi * 0.008), uv.y * (2.2 + fi) + fi * 4.0);
    float n = fbm(p);
    float band = smoothstep(0.35, 0.8, n) * exp(-pow((uv.y - 0.25 - fi * 0.16) * 3.2, 2.0));
    col += vec3(0.32 - fi * 0.06) * band;
  }
  col *= 0.35 + 0.9 * light;
  col += vec3(0.07) * light;
  col *= smoothstep(0.0, 1.2, uv.x);
  col *= 1.0 - smoothstep(0.5, 1.0, uv.y);
  return col;
}`;

/* grid: a perspective floor running to a lit horizon, one monolith standing on it */
const GRID = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  float hz = 0.46;
  vec3 col = vec3(0.0);
  float mx = A * 0.7;
  if (uv.y > hz) {
    float z = 0.28 / (uv.y - hz);
    vec2 g = vec2((uv.x - mx) * z * 3.0, z * 3.0 + t * 0.12);
    vec2 l = 1.0 - smoothstep(vec2(0.0), vec2(1.1), abs(fract(g - 0.5) - 0.5) / max(fwidth(g), vec2(1e-4)));
    float line = max(l.x, l.y);
    float fade = exp(-z * 0.18) * smoothstep(0.0, 0.03, uv.y - hz);
    col += vec3(0.55) * line * fade * exp(-pow((uv.x - mx) * 0.35, 2.0));
  }
  // horizon glow
  col += vec3(0.9) * exp(-abs(uv.y - hz) * uRes.y / 1.2) * exp(-pow((uv.x - mx) * 0.6, 2.0)) * 0.7;
  col += vec3(0.16) * exp(-abs(uv.y - hz) * 9.0) * exp(-pow((uv.x - mx) * 0.4, 2.0));
  // the monolith: a slim slab with a rim light
  vec2 q = uv - vec2(mx, hz);
  float slab = step(abs(q.x + q.y * 0.0), 0.035) * step(-0.3, q.y) * step(q.y, 0.0);
  col *= 1.0 - slab;
  float edge = exp(-abs(abs(q.x) - 0.035) * uRes.y / 0.9) * step(-0.3, q.y) * step(q.y, 0.0);
  col += vec3(0.6) * edge * (0.4 + 0.6 * smoothstep(-0.3, 0.0, q.y)) * (q.x > 0.0 ? 1.0 : 0.35);
  col += vec3(0.85) * exp(-abs(q.y + 0.3) * uRes.y / 0.9) * step(abs(q.x), 0.035) * 0.7;
  col *= smoothstep(0.0, 1.4, uv.x);
  col *= 1.0 - smoothstep(0.62, 1.0, uv.y);
  return col;
}`;

const ART: Record<BannerPreset, string> = {
  ...ANIMATED_ART,
  dune: DUNE,
  aurora: AURORA,
  monolith: MONOLITH,
  nebula: NEBULA,
  tide: TIDE,
  ember: EMBER,
  mist: MIST,
  grid: GRID,
};

/** Full fragment source for a preset. Unknown names (synced from a newer client) render as 'dune'. */
export function fragmentFor(preset: BannerPreset | string): string {
  return COMMON + (Object.hasOwn(ART, preset) ? ART[preset as BannerPreset] : DUNE) + MAIN;
}

/** CSS used when WebGL2 is unavailable (and as the first paint). Look up with `presetFallbackCss` for unknown names. */
export const FALLBACK_CSS: Record<BannerPreset, string> = Object.fromEntries(BANNER_PRESETS.map((p) => [p.name, p.css])) as Record<BannerPreset, string>;
export { presetFallbackCss } from './presets';
