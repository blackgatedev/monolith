/**
 * The intro's single full-screen pass. Everything is analytic (no FBOs):
 * the spark, its bloom, the anamorphic flare, the two sweeping arcs with
 * their light trails, the dust field, grain, and the outward light-ring wipe
 * that reveals the app underneath (alpha → 0 inside the ring).
 * All timing lives in JS; this shader only draws the current state.
 */
import { SPARK_TIPS, STAR_CENTER, STAR_IMAGE, STAR_UNIT } from '@/art/spark';

const tip = (v: readonly [number, number]) => `vec2(${v[0].toFixed(3)}, ${(-v[1]).toFixed(3)})`; // flip y: GL is y-up

export const INTRO_VERT = /* glsl */ `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

export const INTRO_FRAG = /* glsl */ `#version 300 es
precision highp float;
out vec4 fragColor;

uniform vec2 uRes;        // device px
uniform float uDpr;
uniform float uW;         // wall clock (s), drives ambient motion
uniform vec2 uStar;       // star center, device px (GL coords)
uniform float uStarScale; // px per emblem unit
uniform vec2 uArms;       // arm growth: x = horizontal pair, y = vertical pair (0..1)
uniform float uStarI;     // star intensity
uniform float uCore;      // crisp-core visibility (fades as the SVG mark takes over)
uniform float uFlare;     // anamorphic streak
uniform float uArcHead;   // 0..1 sweep progress
uniform float uArcSettle; // persistent arc light after the sweep
uniform float uArcScale;  // >1 during the push-through
uniform float uArcI;
uniform float uPush;      // 0..1 camera push through the spark
uniform float uWipe;      // ring radius in device px (<0 = no wipe)
uniform float uDust;
uniform float uBreath;    // 0..1 breathing amount while holding for the app
uniform sampler2D uStarTex; // official star.png (alpha = shape)
uniform float uTexOn;       // 1 once the texture has loaded

const vec2 STAR_C = vec2(${STAR_CENTER[0].toFixed(1)}, ${STAR_CENTER[1].toFixed(1)});
const vec2 STAR_SZ = vec2(${STAR_IMAGE.width.toFixed(1)}, ${STAR_IMAGE.height.toFixed(1)});
const float STAR_U = ${STAR_UNIT.toFixed(1)};

const vec2 T_L = ${tip(SPARK_TIPS.left)};
const vec2 T_T = ${tip(SPARK_TIPS.top)};
const vec2 T_R = ${tip(SPARK_TIPS.right)};
const vec2 T_B = ${tip(SPARK_TIPS.bottom)};

float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec2 h22(vec2 p) { float n = h21(p); return vec2(n, h21(p + n * 17.17)); }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

// one tapered arm of the spark. returns (shape, glow)
vec2 arm(vec2 q, vec2 tipv, float grow, float w0) {
  float L = length(tipv) * grow;
  if (L < 1e-4) return vec2(0.0);
  vec2 dir = normalize(tipv);
  float a = dot(q, dir);
  float p = abs(q.x * dir.y - q.y * dir.x);
  float u = clamp(a / L, 0.0, 1.0);
  float inside = step(0.0, a) * step(a, L);
  float w = w0 * pow(1.0 - u, 1.55) + 0.35;
  float shape = inside * smoothstep(w + 0.9, w - 0.6, p);
  float glow = inside * exp(-p / (w * 2.2 + 2.0)) * (1.0 - u * 0.75);
  // light keeps travelling slightly past the tip (soft spike)
  float spike = step(L, a) * exp(-(a - L) / (L * (0.12 + 0.5 * uFlare) + 1.0)) * exp(-p / 1.6);
  return vec2(shape, glow + spike);
}

vec3 spark(vec2 frag) {
  float s = uStarScale * (1.0 + uPush * uPush * uPush * 22.0);
  vec2 q = frag - uStar;
  float w0 = 0.15 * s / (1.0 + uPush * uPush * 26.0); // arms thin into streaks as we fly through
  vec2 a1 = arm(q, T_L * s, uArms.x, w0);
  vec2 a2 = arm(q, T_R * s, uArms.x, w0);
  vec2 a3 = arm(q, T_T * s, uArms.y, w0);
  vec2 a4 = arm(q, T_B * s, uArms.y, w0);
  float shape = max(max(a1.x, a2.x), max(a3.x, a4.x));
  // once the arms have fully grown, the silhouette becomes the official artwork
  vec2 tuv = (STAR_C + vec2(q.x, -q.y) / s * STAR_U) / STAR_SZ;
  float tex = texture(uStarTex, tuv).a;
  float useTex = uTexOn * smoothstep(0.8, 1.0, min(uArms.x, uArms.y)) * (1.0 - smoothstep(0.0, 0.25, uPush));
  shape = mix(shape, tex, useTex);
  float glow = a1.y + a2.y + a3.y + a4.y;
  float r = length(q);
  float core = exp(-r / (2.2 * uDpr));
  float sb = min(s, uStarScale * 4.0);              // bloom stops growing; only the arms fly past
  float halo = 1.0 / (1.0 + pow(r / (sb * 0.55 + 6.0 * uDpr), 2.0));
  float bloom = exp(-r / (sb * 1.6 + 30.0 * uDpr));
  vec3 c = vec3(0.0);
  c += vec3(1.0) * shape * uCore * (1.0 - uPush * 0.6);
  c += vec3(0.55) * glow;
  c += vec3(1.6) * core;
  c += vec3(0.36) * halo;
  c += vec3(0.16) * bloom;
  return c * uStarI;
}

vec3 flare(vec2 frag) {
  vec2 q = frag - uStar;
  float W = uRes.x;
  float streak = exp(-abs(q.y) / (1.3 * uDpr)) * exp(-abs(q.x) / (W * 0.32));
  float soft = exp(-abs(q.y) / (14.0 * uDpr)) * exp(-abs(q.x) / (W * 0.16)) * 0.35;
  float r = length(q);
  float ring = exp(-pow((r - uRes.y * 0.21) / (uRes.y * 0.012), 2.0)) * 0.018;
  float ring2 = exp(-pow((r - uRes.y * 0.075) / (uRes.y * 0.02), 2.0)) * 0.06;
  // faint ghost on the far side of the screen center
  vec2 g = uRes * 0.5 + (uRes * 0.5 - uStar) * 0.6;
  float ghost = exp(-length(frag - g) / (uRes.y * 0.05)) * 0.05;
  return vec3(streak + soft + ring + ring2 + ghost) * uFlare;
}

// One of the brand's two sweeping arcs: a wide circle cut by the frame, running
// from p0 (left edge) to p1 (top edge). The head travels p0 → p1 leaving a trail.
vec3 arcLight(vec2 frag, vec2 p0, vec2 p1, float R, float head, float settle) {
  vec2 dv = p1 - p0;
  float len = length(dv);
  vec2 dir = dv / len;
  vec2 n = vec2(dir.y, -dir.x);                // toward the frame center
  vec2 ctr = (p0 + p1) * 0.5 + n * sqrt(max(R * R - len * len * 0.25, 0.0));
  float d = length(frag - ctr) - R;
  float s = dot(frag - p0, dir) / len;        // 0 at the left edge, 1 at the top edge
  float hs = mix(-0.25, 1.3, head);
  float u = hs - s;                            // >0 = already swept
  float behind = smoothstep(0.0, 0.015, u);
  // brightest through the middle-left of the run, like the logo
  float along = 0.3 + 0.7 * exp(-pow((s - 0.38) / 0.42, 2.0));
  float trail = behind * (exp(-u / 0.22) * 1.4 + settle * along * 1.5);
  float hot = exp(-abs(u) * 40.0) * step(0.001, head) * step(head, 0.999) * 2.4;
  float I = trail + hot;
  // light travelling along the settled arc (keeps it alive while we wait)
  I += settle * behind * 0.55 * pow(0.5 + 0.5 * sin(s * 5.0 - uW * 1.3), 30.0);
  float px = abs(d);
  float wcore = (0.85 + 1.6 * hot) * uDpr;
  float side = d < 0.0 ? 1.0 : 0.6;            // glow leans toward the center
  return vec3(1.0) * I * (exp(-px / wcore) + side * (0.34 * exp(-px / (7.0 * uDpr)) + 0.09 * exp(-px / (52.0 * uDpr))));
}

vec3 arcs(vec2 frag) {
  vec2 c = uRes * 0.5;
  // the push-through scales the arcs out past the frame
  vec2 f = c + (frag - c) / uArcScale;
  vec2 p0 = vec2(-0.02 * uRes.x, 0.66 * uRes.y);
  vec2 p1 = vec2(0.40 * uRes.x, 1.02 * uRes.y);
  float R = uRes.x * 1.15;
  vec3 col = arcLight(f, p0, p1, R, uArcHead, uArcSettle);
  // the second arc is the first turned half a revolution about the center
  col += arcLight(uRes - f, p0, p1, R, clamp(uArcHead * 1.06 - 0.06, 0.0, 1.0), uArcSettle);
  return col * uArcI;
}

vec3 dust(vec2 frag) {
  vec3 col = vec3(0.0);
  vec2 c = uRes * 0.5;
  float zoom = 1.0 + uPush * uPush * 6.0;
  for (int l = 0; l < 2; l++) {
    float fl = float(l);
    float cell = (46.0 + fl * 34.0) * uDpr;
    vec2 p = (frag - c) / zoom + vec2(uW * (4.0 + fl * 3.0), uW * (1.5 - fl)) * uDpr;
    vec2 g = p / cell;
    vec2 id = floor(g);
    float s = h21(id + fl * 19.0);
    if (s < 0.72) continue;
    vec2 o = h22(id + 3.0) - 0.5;
    vec2 f = (fract(g) - 0.5 - o * 0.7) * cell;
    float rr = length(f) / uDpr;
    float tw = 0.5 + 0.5 * sin(uW * (1.0 + s * 2.5) + s * 30.0);
    // particles near the spark catch its light
    float lit = 0.25 + 1.6 * exp(-length(frag - uStar) / (uRes.y * 0.35));
    float sz = 0.6 + fl * 0.5 + uPush * 2.5;
    col += vec3(exp(-rr / sz)) * tw * lit * (0.18 + fl * 0.1);
  }
  return col * uDust;
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  vec3 col = spark(frag) + flare(frag) + arcs(frag) + dust(frag);

  // filmic roll-off; light should bloom, never clip
  col = vec3(1.0) - exp(-col * 1.15);

  // vignette + grain on the black
  vec2 nv = frag / uRes - 0.5;
  col *= 1.0 - dot(nv, nv) * 0.55;
  float grain = h21(frag / uDpr + floor(uW * 24.0) * vec2(7.13, 3.71)) - 0.5;
  col += grain * 0.028;
  col = max(col, 0.0);

  // breathing hold: barely-there lift of the whole field
  col *= 1.0 + uBreath * 0.06;

  float alpha = 1.0;
  if (uWipe >= 0.0) {
    float r = length(frag - uStar);
    float feather = uRes.y * 0.12;
    float m = smoothstep(uWipe - feather, uWipe, r);
    // a crisp light front with a soft wake, like the arcs
    float x = r - uWipe + feather * 0.25;
    float ring = exp(-pow(x / (feather * 0.07), 2.0)) + 0.35 * exp(-pow(x / (feather * 0.3), 2.0));
    float ringI = 0.85 * (1.0 - smoothstep(0.55, 1.0, uWipe / length(uRes)));
    col = col * m + vec3(ring * ringI);
    alpha = clamp(max(m, ring * ringI), 0.0, 1.0);
    col = min(col, vec3(alpha));
  }
  fragColor = vec4(col, alpha);
}`;
