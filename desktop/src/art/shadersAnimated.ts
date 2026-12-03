/**
 * The animated banner collection. Same contract as shaders.ts: each entry defines
 * `vec3 art(vec2 uv, float A, float t)` (uv in height units, y down) returning emitted light.
 *
 * Budget per preset (they run at 30 fps on a sub-native buffer): no more than ~16 value-noise taps,
 * loops of at most 9 iterations, no texture reads. Motion is meant to be clearly visible but calm:
 * nothing flashes, nothing moves faster than a slow pan.
 */

/* chrome: liquid metal. Gaussian metaballs whose gradient becomes a normal that reflects a studio horizon. */
const CHROME = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  float f = 0.0;
  vec2 g = vec2(0.0);
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    float sp = 0.14 + 0.045 * fi;
    vec2 c = vec2(A * (0.66 + 0.17 * sin(t * sp * 0.8 + fi * 2.4)) + 0.08 * sin(t * 0.21 + fi), 0.4 + 0.2 * sin(t * sp + fi * 1.7));
    float r = 0.15 + 0.04 * sin(fi * 3.3);
    vec2 d = uv - c;
    float k = exp(-dot(d, d) / (r * r));
    f += k;
    g -= 2.0 * k * d / (r * r);
  }
  float aa = fwidth(f) * 1.2 + 1e-4;
  float inside = smoothstep(0.45 - aa, 0.45 + aa, f);
  vec3 n = normalize(vec3(-g * 0.42, 1.0));
  vec3 R = reflect(vec3(0.0, 0.0, -1.0), n);
  float hor = R.y + 0.14 * sin(R.x * 2.4 + t * 0.35);
  float sky = smoothstep(0.015, -0.015, hor);
  vec3 ground = vec3(0.03) + vec3(0.16) * exp(-max(hor, 0.0) * 7.0);
  vec3 skyc = vec3(0.86, 0.9, 1.0) * (0.3 + 0.55 * pow(clamp(-hor, 0.0, 1.0), 0.6));
  skyc += vec3(0.5) * smoothstep(0.86, 0.94, sin(R.x * 5.0 - t * 0.25)) * smoothstep(0.1, 0.5, -hor);
  vec3 env = mix(ground, skyc, sky) + vec3(0.9) * exp(-abs(hor) * 45.0);
  float spec = pow(max(dot(n, normalize(vec3(0.45, -0.6, 0.66))), 0.0), 70.0);
  vec3 col = (env + vec3(1.0) * spec * 0.9) * inside;
  col += vec3(0.65, 0.7, 0.8) * 0.07 * smoothstep(0.04, 0.45, f) * (1.0 - inside);
  col *= smoothstep(0.0, 1.3, uv.x);
  col *= 1.0 - smoothstep(0.78, 1.02, uv.y);
  return col * 0.9;
}`;

/* borealis: coloured northern lights, rays shimmering along an undulating hem, over faint stars */
const BOREALIS = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec3 col = vec3(0.7, 0.8, 1.0) * stars(uv, 64.0, 0.965, t) * 0.55;
  for (int i = 0; i < 2; i++) {
    float fi = float(i);
    float x = uv.x + fi * 3.1;
    float base = 0.52 - fi * 0.13 + 0.1 * sin(x * 0.9 + t * 0.2 + fi) + 0.05 * sin(x * 2.3 - t * 0.31) + 0.05 * (vnoise(vec2(x * 1.4, t * 0.12 + fi)) - 0.5);
    float dy = base - uv.y;
    float rays = 0.3 + 0.7 * pow(vnoise(vec2(x * 20.0 + t * (0.35 + 0.2 * fi), fi * 7.0 + t * 0.05)), 1.5);
    float drift = vnoise(vec2(x * 3.0 - t * 0.25, fi * 3.0));
    float body = dy > 0.0 ? exp(-dy * (3.0 + fi * 1.5)) : exp(dy * 55.0);
    float hem = exp(-abs(dy) * 70.0);
    vec3 c = mix(vec3(0.22, 1.0, 0.6), vec3(0.62, 0.32, 1.0), smoothstep(0.03, 0.32, dy));
    c = mix(c, vec3(0.2, 0.78, 0.95), 0.35 * drift);
    float w = (0.8 - fi * 0.3) * (0.5 + 0.5 * sin(x * 0.6 - t * 0.11 + fi * 2.0));
    col += c * w * (body * rays * (0.55 + 0.45 * drift) + hem * 0.55);
  }
  col *= smoothstep(0.0, 1.4, uv.x);
  col *= 1.0 - smoothstep(0.66, 1.0, uv.y);
  return col * 0.75;
}`;

/* silk: three twisting ribbons that weave past each other */
const SILK = /* glsl */ `
vec4 ribbon(vec2 uv, float t, float k) {
  float x = uv.x;
  float yc = 0.42 + 0.15 * sin(x * 0.85 + t * 0.22 + k * 2.0) + 0.07 * sin(x * 2.0 - t * 0.3 + k * 5.0);
  float w = 0.1 + 0.045 * sin(x * 0.7 + t * 0.16 + k * 3.0);
  float ph = x * 1.2 - t * 0.33 + k * 1.7;
  float cw = cos(ph);
  float hw = w * max(abs(cw), 0.05);
  float v = (uv.y - yc) / hw;
  float aa = fwidth(v) * 1.5 + 1e-3;
  float m = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
  float facing = abs(cw);
  float u = v * sign(cw);
  float sheen = exp(-pow((u - 0.4 * sin(ph * 1.3 + t * 0.2)) * 2.0, 2.0));
  float threads = 0.93 + 0.07 * sin(v * 24.0 + x * 3.0);
  float shade = (0.16 + 0.5 * facing * (0.55 + 0.45 * (1.0 - u * u))) * threads + 0.6 * sheen * facing;
  shade *= cw > 0.0 ? 1.0 : 0.62;
  float edge = exp(-(1.0 - abs(v)) * hw * uRes.y / 1.4);
  return vec4(vec3(shade + edge * 0.35), m);
}
vec3 art(vec2 uv, float A, float t) {
  vec3 col = vec3(0.0);
  vec3 tint[3] = vec3[3](vec3(0.74, 0.72, 1.0), vec3(1.0, 0.8, 0.74), vec3(0.96, 0.94, 0.9));
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    vec4 r = ribbon(uv + vec2(0.0, (fi - 1.0) * 0.08), t, fi * 1.37 + 0.4);
    col = mix(col, r.rgb * tint[i] * (0.6 + 0.2 * fi), r.a);
  }
  col += vec3(0.95, 0.85, 0.9) * 0.05 * exp(-pow(length((uv - vec2(A * 0.68, 0.42)) * vec2(0.35, 1.2)), 2.0));
  col *= smoothstep(0.0, 1.6, uv.x);
  col *= 1.0 - smoothstep(0.78, 1.02, uv.y);
  return col * 0.9;
}`;

/* synthwave: a slatted sun sinking behind a running neon floor */
const SYNTHWAVE = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  float hz = 0.53;
  vec2 sc = vec2(A * 0.7, hz - 0.17);
  float R = 0.25;
  vec3 col = vec3(0.0);
  float fx = exp(-pow((uv.x - sc.x) * 0.45, 2.0));
  col += vec3(0.55, 0.12, 0.5) * 0.22 * exp(-pow((uv.y - hz) * 4.0, 2.0)) * fx;
  col += vec3(0.25, 0.08, 0.35) * 0.12 * smoothstep(0.0, hz, uv.y) * fx;
  vec2 q = uv - sc;
  float d = length(q);
  float px = 1.0 / uRes.y;
  float disc = (1.0 - smoothstep(R - 1.5 * px, R + 1.5 * px, d)) * (1.0 - smoothstep(hz - px, hz + px, uv.y));
  float yy = clamp((q.y + R) / (2.0 * R), 0.0, 1.0);
  vec3 sun = mix(vec3(1.0, 0.86, 0.42), vec3(1.0, 0.24, 0.55), smoothstep(0.1, 0.95, yy));
  float sy = (q.y + R) / (2.0 * R) * 8.0 - t * 0.22;
  float s = fract(sy);
  float gap = smoothstep(0.45, 1.0, yy) * 0.6;
  float saa = 8.0 * px / (2.0 * R) * 1.5;
  float slat = mix(1.0, smoothstep(gap - saa, gap + saa, s), step(0.001, gap));
  col = mix(col, sun * 0.95, disc * slat);
  col += sun * 0.22 * exp(-max(d - R, 0.0) * 8.0) * (1.0 - disc) * step(uv.y, hz);
  float dy = max(uv.y - hz, 1e-3);
  float z = 0.2 / dy;
  vec2 g = vec2((uv.x - sc.x) * z * 2.4, z * 2.4 + t * 0.55);
  vec2 l = 1.0 - smoothstep(vec2(0.0), vec2(1.2), abs(fract(g - 0.5) - 0.5) / max(fwidth(g), vec2(1e-4)));
  float line = max(l.x, l.y);
  float floorM = smoothstep(hz, hz + 2.0 * px, uv.y);
  float fade = exp(-z * 0.22) * smoothstep(0.0, 0.035, dy);
  col += floorM * vec3(1.0, 0.3, 0.75) * line * fade * 0.85 * exp(-pow((uv.x - sc.x) * 0.3, 2.0));
  col += floorM * vec3(0.4, 0.06, 0.35) * 0.22 * exp(-dy * 6.0) * fx;
  col += vec3(1.0, 0.5, 0.72) * exp(-abs(uv.y - hz) / (1.3 * px)) * 0.6 * exp(-pow((uv.x - sc.x) * 0.35, 2.0));
  col *= smoothstep(0.0, 1.4, uv.x);
  col *= 1.0 - smoothstep(0.8, 1.02, uv.y);
  return col;
}`;

/* warp: stars streaming out of a vanishing point */
const WARP = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec2 c = vec2(A * 0.7, 0.42);
  vec2 d = uv - c;
  float r = length(d);
  float a = atan(d.y, d.x);
  vec3 col = vec3(0.0);
  for (int l = 0; l < 3; l++) {
    float fl = float(l);
    float N = 70.0 + fl * 54.0;
    float sa = a / 6.2831853 * N + fl * 0.37;
    float id = floor(sa);
    float fa = fract(sa) - 0.5;
    float h = h21(vec2(id, fl * 7.1 + 1.0));
    float h2 = h21(vec2(id + 11.3, fl * 3.7 + 2.0));
    float z = fract(h2 + t * (0.06 + 0.025 * fl) * (0.7 + 0.6 * h));
    float zz = z * z;
    float rs = 0.03 + zz * 2.6;
    float len = 0.01 + 0.32 * zz;
    float aw = abs(fa - (h - 0.5) * 0.5) * r * 6.2831853 / N * uRes.y;
    float along = smoothstep(rs - len, rs, r) * (1.0 - smoothstep(rs, rs + 2.0 / uRes.y, r));
    float thin = exp(-aw / (0.55 + zz * 1.2));
    col += vec3(0.82, 0.88, 1.0) * along * thin * (0.25 + 1.3 * z) * step(0.3, h);
  }
  col *= smoothstep(0.015, 0.25, r);
  col += vec3(0.75, 0.8, 1.0) * (0.16 * exp(-r * 7.0) + 0.05 * exp(-r * 1.5));
  col *= smoothstep(0.0, 1.2, uv.x);
  col *= 1.0 - smoothstep(0.72, 1.02, uv.y);
  return col;
}`;

/* ocean: a moon over slow swells; its path glitters on the wave slopes */
const OCEAN = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  float hz = 0.47;
  vec2 m = vec2(A * 0.72, 0.17);
  vec3 moonC = vec3(0.93, 0.95, 1.0);
  float px = 1.0 / uRes.y;
  float dm = length(uv - m);
  float fx = exp(-pow((uv.x - m.x) * 0.4, 2.0));
  vec3 col = vec3(0.08, 0.12, 0.22) * 0.55 * smoothstep(0.0, hz, uv.y) * fx;
  col += moonC * (0.17 * exp(-dm * 5.0) + 0.05 * exp(-dm * 1.5));
  col += vec3(0.75, 0.82, 1.0) * stars(uv, 70.0, 0.97, t) * 0.5 * smoothstep(0.06, 0.2, dm);
  float disc = 1.0 - smoothstep(0.052, 0.052 + 1.5 * px, dm);
  float mare = 0.86 + 0.14 * vnoise((uv - m) * 55.0 + 3.0);
  col = mix(col, moonC * mare, disc);
  float dy = max(uv.y - hz, 1e-3);
  float z = 0.05 / dy;
  vec2 w = vec2((uv.x - m.x) * z * 5.0, z * 7.0);
  float h = 0.5 * sin(w.x * 1.1 + w.y * 0.9 + t * 0.7) + 0.35 * sin(-w.x * 0.7 + w.y * 1.7 + t * 0.95) + 0.6 * vnoise(w * 1.7 + vec2(t * 0.2, t * 0.5));
  float width = 0.045 + dy * 1.1;
  float path = exp(-pow((uv.x - m.x) / width, 2.0));
  float glit = pow(clamp((h - 0.3) * 1.4, 0.0, 1.0), 2.5);
  float near = smoothstep(0.0, 0.06, dy);
  vec3 sea = moonC * path * glit * 1.5 * near;
  sea += vec3(0.25, 0.35, 0.55) * path * 0.12;
  sea += vec3(0.05, 0.08, 0.14) * (0.5 + 0.5 * h * near) * exp(-dy * 3.0) * fx;
  sea += vec3(0.5, 0.6, 0.8) * 0.12 * pow(clamp(h - 0.2, 0.0, 1.0), 3.0) * near * fx * (1.0 - path);
  col = mix(col, sea, smoothstep(hz - 0.5 * px, hz + 0.5 * px, uv.y));
  col += vec3(0.45, 0.55, 0.75) * exp(-abs(uv.y - hz) / (1.2 * px)) * 0.35 * exp(-pow((uv.x - m.x) * 0.5, 2.0));
  col *= smoothstep(0.0, 1.3, uv.x);
  col *= 1.0 - smoothstep(0.8, 1.02, uv.y);
  return col;
}`;

/* lava: warm wax blobs rising, merging and falling */
const LAVA = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  float f = 0.0;
  for (int i = 0; i < 7; i++) {
    float fi = float(i);
    float sp = 0.09 + 0.022 * fi;
    vec2 c = vec2(A * (0.42 + 0.068 * fi) + 0.12 * sin(t * 0.13 + fi * 2.7), 0.44 + 0.3 * sin(t * sp + fi * 1.9));
    float r = 0.1 + 0.07 * h21(vec2(fi, 3.0));
    vec2 d = uv - c;
    d.y *= 0.82;
    f += exp(-dot(d, d) / (r * r));
  }
  float aa = fwidth(f) * 1.2 + 1e-4;
  float m = smoothstep(0.5 - aa, 0.5 + aa, f);
  vec3 lo = vec3(1.0, 0.42, 0.14);
  vec3 hi = vec3(1.0, 0.2, 0.48);
  vec3 c = mix(lo, hi, smoothstep(0.25, 0.85, 1.0 - uv.y));
  float inner = smoothstep(0.5, 1.7, f);
  vec3 col = c * m * (0.3 + 0.45 * inner) + vec3(1.0, 0.8, 0.45) * m * pow(inner, 3.0) * 0.35;
  col += c * m * (1.0 - smoothstep(0.5, 0.62, f)) * 0.15;
  col += c * 0.12 * smoothstep(0.05, 0.5, f) * (1.0 - m);
  col += lo * 0.1 * exp(-pow((uv.y - 1.0) * 2.5, 2.0)) * exp(-pow((uv.x - A * 0.65) * 0.5, 2.0));
  col *= smoothstep(0.0, 1.4, uv.x);
  col *= 1.0 - smoothstep(0.8, 1.02, uv.y);
  return col * 0.9;
}`;

/* galaxy: a tilted two-armed spiral turning around a warm core */
const GALAXY = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec2 c = vec2(A * 0.7, 0.42);
  vec2 q = rot(0.35) * (uv - c);
  q.y *= 2.3;
  float r = length(q);
  float a = atan(q.y, q.x);
  float spin = t * 0.07;
  float sp = 2.0 * (a - spin) - log(r + 1e-3) * 4.5;
  float arms = pow(0.5 + 0.5 * cos(sp), 2.5);
  float lane = smoothstep(0.6, 0.95, 0.5 + 0.5 * cos(sp + 0.9));
  float dust = fbm3(rot(spin) * q * 5.0);
  float disk = exp(-r * 2.6);
  vec3 col = vec3(0.6, 0.72, 1.0) * arms * disk * (0.45 + 0.9 * dust) * 0.95;
  col *= 1.0 - 0.55 * lane * smoothstep(0.05, 0.25, r);
  col += vec3(1.0, 0.85, 0.6) * (exp(-r * 14.0) * 1.0 + exp(-r * 5.0) * 0.3);
  vec2 g = rot(spin) * q * 26.0;
  vec2 id = floor(g);
  float hs = h21(id);
  float knot = step(0.9, hs) * exp(-length(fract(g) - 0.5) * 9.0) * arms * disk;
  col += mix(vec3(1.0, 0.55, 0.75), vec3(0.75, 0.85, 1.0), step(0.95, hs)) * knot * 0.9;
  col += vec3(0.8, 0.85, 1.0) * stars(uv, 72.0, 0.972, t) * 0.5;
  col *= smoothstep(0.0, 1.3, uv.x);
  col *= 1.0 - smoothstep(0.78, 1.02, uv.y);
  return col;
}`;

/* rain: drops beading and sliding down a window, refracting warm city bokeh */
const RAIN = /* glsl */ `
vec3 bokeh(vec2 uv, float t) {
  vec3 col = vec3(0.0);
  for (int l = 0; l < 2; l++) {
    float fl = float(l);
    float sc = 3.2 + fl * 2.2;
    vec2 p = uv * sc + vec2(t * (0.03 + fl * 0.025), fl * 3.3);
    vec2 id = floor(p);
    vec2 h = h22(id + fl * 17.0);
    vec2 o = (h - 0.5) * 0.45;
    float d = length(fract(p) - 0.5 - o);
    float rad = 0.2 + 0.16 * h.y;
    float disc = smoothstep(rad, rad - 0.08, d) * (0.7 + 0.3 * smoothstep(rad - 0.14, rad - 0.03, d));
    vec3 c = h.x < 0.45 ? vec3(1.0, 0.68, 0.38) : (h.x < 0.75 ? vec3(0.45, 0.8, 1.0) : vec3(1.0, 0.5, 0.62));
    float on = step(0.55, fract(h.x * 7.3 + h.y * 3.1));
    col += c * disc * on * (0.36 - fl * 0.14) * (0.8 + 0.2 * sin(t * 0.5 + h.y * 20.0));
  }
  return col;
}
vec3 art(vec2 uv, float A, float t) {
  vec2 g = uv * 16.0;
  vec2 id = floor(g);
  vec2 h = h22(id);
  vec2 f = fract(g) - 0.5 - (h - 0.5) * 0.5;
  float rr = 0.08 + 0.13 * h.y;
  float bead = smoothstep(rr, rr * 0.7, length(f)) * step(0.62, h.x);
  vec2 n = f / rr * bead;
  float cx = uv.x * 5.0;
  float cid = floor(cx);
  float ch = h21(vec2(cid, 4.0));
  float lx = (fract(cx) - 0.5 - (ch - 0.5) * 0.5) / 5.0 + 0.006 * sin(uv.y * 30.0 + ch * 10.0);
  float ty = fract(t * (0.045 + 0.05 * ch) + ch * 7.3);
  ty += 0.025 * sin(ty * 38.0);
  float yd = ty * 1.5 - 0.25;
  vec2 dd = vec2(lx, (uv.y - yd) * 0.75);
  float dr = 0.022 + 0.01 * ch;
  float live = step(0.35, ch);
  float drop = smoothstep(dr, dr * 0.6, length(dd)) * live;
  n += dd / dr * drop;
  float above = yd - uv.y;
  float tcell = floor(uv.y * 36.0);
  float tdist = length(vec2(lx, (fract(uv.y * 36.0) - 0.5) / 36.0));
  float trail = smoothstep(0.0055, 0.0035, tdist) * step(0.0, above) * smoothstep(0.32, 0.0, above) * live * step(0.45, h21(vec2(cid, tcell)));
  float wet = max(bead, max(drop, trail));
  float focus = 0.2 + 0.8 * exp(-pow((uv.x - A * 0.72) * 0.45, 2.0));
  vec3 col = bokeh(uv, t) * 0.55 * focus;
  vec3 refr = bokeh(uv - n * 0.08, t) * focus;
  col = mix(col, refr * 1.4 + vec3(0.06, 0.07, 0.08), wet);
  vec3 nn = normalize(vec3(n, 0.6));
  col += vec3(0.95) * wet * pow(max(0.0, dot(nn, normalize(vec3(-0.5, -0.6, 0.6)))), 12.0) * 0.8 * (0.4 + 0.6 * focus);
  col *= 1.0 - wet * 0.35 * smoothstep(0.65, 1.0, length(n));
  col *= smoothstep(0.0, 1.2, uv.x);
  col *= 1.0 - smoothstep(0.8, 1.02, uv.y);
  return col;
}`;

/* caustics: sunlight focusing through rippling water onto a pool floor */
const CAUSTICS = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec2 p = uv * 4.2 - 250.0;
  vec2 i = p;
  float c = 1.0;
  float inten = 0.005;
  for (int n = 0; n < 4; n++) {
    float tt = t * 0.28 * (1.0 - (3.5 / float(n + 1)));
    i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    c += 1.0 / length(vec2(p.x / (sin(i.x + tt) / inten), p.y / (cos(i.y + tt) / inten)));
  }
  c /= 4.0;
  c = 1.17 - pow(c, 1.4);
  float v = pow(abs(c), 8.0);
  vec3 col = vec3(0.25, 0.78, 0.9) * v * 0.75 + vec3(0.9, 1.0, 1.0) * pow(v, 3.0) * 0.45;
  float light = exp(-pow(length((uv - vec2(A * 0.7, 0.3)) * vec2(0.33, 0.9)), 2.0) * 1.2);
  col = col * (0.12 + 0.88 * light) + vec3(0.03, 0.12, 0.15) * light;
  col *= smoothstep(0.2, 1.8, uv.x);
  col *= 1.0 - smoothstep(0.78, 1.02, uv.y);
  return col;
}`;

/* fireflies: soft lights wandering and blinking at three depths */
const FIREFLIES = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec3 col = vec3(0.0);
  for (int l = 0; l < 3; l++) {
    float fl = float(l);
    float sc = 7.0 - fl * 1.8;
    vec2 p = uv * sc + vec2(fl * 5.7 + t * 0.03, fl * 2.3);
    vec2 id = floor(p);
    vec2 h = h22(id + fl * 31.0);
    vec2 o = 0.18 * vec2(sin(t * (0.25 + h.y * 0.35) + h.x * 20.0), cos(t * (0.2 + h.x * 0.3) + h.y * 30.0));
    vec2 fp = fract(p) - 0.5;
    float d = length(fp - o);
    float cellFade = smoothstep(0.5, 0.3, max(abs(fp.x), abs(fp.y)));
    float blink = smoothstep(0.15, 0.95, 0.5 + 0.5 * sin(t * (0.5 + h.y * 0.8) + h.x * 40.0));
    float glow = (exp(-d * (34.0 - fl * 9.0)) + 0.22 * exp(-d * (10.0 - fl * 2.0))) * cellFade;
    vec3 c = mix(vec3(0.75, 1.0, 0.38), vec3(1.0, 0.8, 0.38), h.y);
    col += c * glow * blink * step(0.5, h.x) * (0.4 + fl * 0.2);
  }
  col += vec3(0.4, 0.55, 0.2) * 0.06 * exp(-pow(length((uv - vec2(A * 0.72, 0.75)) * vec2(0.4, 1.4)), 2.0));
  col *= smoothstep(0.0, 1.3, uv.x);
  col *= 1.0 - smoothstep(0.8, 1.02, uv.y);
  return col;
}`;

/* tunnel: neon rings rushing toward the viewer down a ribbed tube */
const TUNNEL = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec2 c = vec2(A * 0.68, 0.44);
  vec2 d = uv - c;
  d.y *= 1.15;
  float r = max(length(d), 1e-3);
  float a = atan(d.y, d.x) / 6.2831853;
  float z = 0.24 / r;
  float zr = z + t * 0.42;
  float fr = 0.24 / (r * r * uRes.y);
  float er = abs(fract(zr + 0.5) - 0.5);
  float ring = 1.0 - smoothstep(0.0, 1.3, er / max(fr, 1e-4));
  float ringGlow = exp(-er * 7.0);
  float sa = a * 14.0;
  float fa = 14.0 / (6.2831853 * r * uRes.y);
  float ea = abs(fract(sa + 0.5) - 0.5);
  float rib = 1.0 - smoothstep(0.0, 1.2, ea / max(fa, 1e-4));
  float k = floor(zr + 0.5);
  vec3 cy = vec3(0.3, 0.9, 1.0);
  vec3 mg = vec3(1.0, 0.32, 0.85);
  vec3 rc = mix(cy, mg, 0.5 + 0.5 * sin(k * 1.3));
  float fog = exp(-z * 0.18) * smoothstep(0.02, 0.09, r);
  vec3 col = rc * (ring * 0.85 + ringGlow * 0.18) * fog;
  col += mix(mg, cy, 0.6) * rib * 0.28 * fog * (0.4 + 0.6 * ringGlow);
  col += vec3(1.0, 0.75, 0.95) * (0.25 * exp(-r * 12.0) + 0.05 * exp(-r * 2.5));
  col *= smoothstep(0.0, 1.3, uv.x);
  col *= 1.0 - smoothstep(0.8, 1.02, uv.y);
  return col;
}`;

/* ink: pale ink blooming down through still water */
const INK = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec2 p = (uv - vec2(A * 0.7, 0.0)) * 1.6;
  vec2 q = vec2(fbm3(p + vec2(0.0, -t * 0.06)), fbm3(p + vec2(5.2, 1.3) + t * 0.04));
  vec2 r = vec2(fbm3(p + 3.5 * q + vec2(1.7, 9.2) + t * 0.05), fbm3(p + 3.5 * q + vec2(8.3, 2.8) - t * 0.035));
  float n = fbm3(p + 3.0 * r);
  float spread = 0.45 + 1.1 * uv.y;
  float mask = exp(-pow((uv.x - A * 0.7 - 0.6 * (r.x - 0.5)) / spread, 2.0)) * smoothstep(1.05, 0.0, uv.y);
  float dens = smoothstep(0.28, 0.62, n) * mask;
  float fil = pow(clamp(1.0 - abs(n - 0.5) * 3.0, 0.0, 1.0), 5.0) * mask;
  vec3 ink = mix(vec3(0.5, 0.58, 0.85), vec3(0.95, 0.96, 1.0), smoothstep(0.45, 0.85, n));
  vec3 col = ink * (dens * 1.3 + fil * 0.7);
  col *= smoothstep(0.0, 1.3, uv.x);
  col *= 1.0 - smoothstep(0.8, 1.02, uv.y);
  return col;
}`;

/* flow: hairline streamlines of a slow current, with comets of light running along them */
const FLOW = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  float psi = uv.y * 1.1 + 0.32 * fbm3(vec2(uv.x * 0.7, uv.y * 1.3) + vec2(t * 0.03, -t * 0.015)) + 0.08 * sin(uv.x * 1.6 + t * 0.12);
  float k = psi * 46.0;
  float fw = max(fwidth(k), 1e-4);
  float line = 1.0 - smoothstep(0.0, 1.2, abs(fract(k) - 0.5) / fw);
  float hl = h21(vec2(floor(k), 2.0));
  float s = fract(uv.x * (0.3 + 0.3 * hl) - t * (0.05 + 0.05 * hl) + hl * 9.0);
  float comet = pow(s, 7.0) * smoothstep(1.0, 0.985, s) * step(0.35, hl);
  float light = exp(-pow(length((uv - vec2(A * 0.72, 0.35)) * vec2(0.33, 1.1)), 2.0) * 1.1);
  vec3 col = vec3(0.85, 0.9, 1.0) * line * ((0.1 + 0.1 * hl) * (0.3 + light) + comet * 1.2);
  col *= smoothstep(0.0, 1.4, uv.x);
  col *= 1.0 - smoothstep(0.75, 1.02, uv.y);
  return col;
}`;

/* planet: a ringed wireframe world turning slowly, a moon on a wide orbit */
const PLANET = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec2 c = vec2(A * 0.72, 0.46);
  float R = 0.29;
  vec2 q = (uv - c) / R;
  float rr = dot(q, q);
  float inS = 1.0 - smoothstep(1.0 - 2.0 / (R * uRes.y), 1.0, rr);
  float zf = sqrt(max(1.0 - rr, 0.0));
  float ang = t * 0.11;
  vec3 col = vec3(0.0);
  for (int s = 0; s < 2; s++) {
    float zs = s == 0 ? 1.0 : -1.0;
    vec3 p = vec3(q, zs * zf);
    p.yz = rot(0.4) * p.yz;
    float lon = atan(p.x, p.z) + ang;
    float lat = asin(clamp(p.y, -1.0, 1.0));
    float gl = lon / 6.2831853 * 16.0;
    float gt = lat / 3.14159265 * 9.0;
    float fl = max(min(fwidth(gl), fwidth(fract(gl + 0.5))), 1e-4);
    float ft = max(fwidth(gt), 1e-4);
    float lL = (1.0 - smoothstep(0.0, 1.2, abs(fract(gl + 0.5) - 0.5) / fl)) * smoothstep(0.08, 0.3, cos(lat));
    float lT = 1.0 - smoothstep(0.0, 1.2, abs(fract(gt + 0.5) - 0.5) / ft);
    float w = s == 0 ? 0.5 : 0.1;
    col += vec3(0.88, 0.92, 1.0) * max(lL, lT) * w * smoothstep(0.0, 0.12, zf) * inS;
  }
  col += vec3(0.05, 0.06, 0.08) * zf * inS * (0.5 + 0.5 * dot(normalize(vec3(q, zf)), normalize(vec3(0.6, -0.5, 0.6))));
  col += vec3(0.85, 0.9, 1.0) * hairline((sqrt(rr) - 1.0) * R * uRes.y, 0.8, 1.0) * 0.55;
  vec2 rq = rot(0.4) * q;
  float rd = sdEllipse(rq, vec2(1.75, 0.3)) * R * uRes.y;
  float behind = step(rq.y, 0.0) * step(rr, 1.0);
  col += vec3(0.9, 0.92, 1.0) * hairline(rd, 0.7, 0.6) * 0.5 * (1.0 - behind);
  col += vec3(0.9, 0.92, 1.0) * hairline(sdEllipse(rq, vec2(1.95, 0.34)) * R * uRes.y, 0.6, 0.2) * 0.22 * (1.0 - behind);
  float mt = t * 0.3;
  vec2 mp = vec2(cos(mt) * 2.4, sin(mt) * 0.55);
  vec2 mq = rot(-0.4) * mp;
  float hide = step(sin(mt), 0.0) * step(dot(mq, mq), 1.0);
  float md = length(q - mq) * R * uRes.y;
  col += vec3(1.0) * (exp(-md / 1.6) + 0.15 * exp(-md / 10.0)) * (1.0 - hide);
  col *= smoothstep(0.0, 1.3, uv.x);
  col *= 1.0 - smoothstep(0.82, 1.02, uv.y);
  return col;
}`;

/* sunset: a low sun, a violet-to-amber sky, clouds drifting across */
const SUNSET = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  float hz = 0.57;
  vec2 sp = vec2(A * 0.74, hz - 0.035);
  float px = 1.0 / uRes.y;
  float y = uv.y / hz;
  vec3 sky = mix(vec3(0.08, 0.06, 0.2), vec3(0.45, 0.16, 0.33), smoothstep(0.1, 0.75, y));
  sky = mix(sky, vec3(1.0, 0.5, 0.22), smoothstep(0.62, 1.0, y));
  float ds = length((uv - sp) * vec2(1.0, 1.4));
  sky *= 0.3 + 0.7 * exp(-pow((uv.x - sp.x) * 0.42, 2.0));
  vec3 col = sky * 0.55 + vec3(1.0, 0.7, 0.4) * exp(-ds * 3.2) * 0.5;
  float disc = 1.0 - smoothstep(0.07, 0.07 + 1.5 * px, length(uv - sp));
  col = mix(col, vec3(1.0, 0.86, 0.62), disc);
  vec2 cp = vec2(uv.x * 0.6 - t * 0.03, uv.y * 3.4);
  float cl = fbm(cp);
  float band = smoothstep(0.04, 0.22, uv.y) * smoothstep(0.56, 0.36, uv.y);
  float cloud = smoothstep(0.34, 0.6, cl) * band;
  float lit = clamp(exp(-ds * 1.4) * 1.3, 0.0, 1.0);
  vec3 cc = mix(vec3(0.34, 0.17, 0.32), vec3(1.0, 0.62, 0.48), lit) * (0.55 + 0.8 * smoothstep(0.45, 0.8, cl));
  col = mix(col, cc * (0.35 + 0.65 * exp(-pow((uv.x - sp.x) * 0.35, 2.0))), cloud * 0.92);
  float dy = uv.y - hz;
  float wv = 0.6 + 0.4 * vnoise(vec2(uv.x * 30.0, uv.y * 160.0 - t * 0.8));
  vec3 sea = vec3(1.0, 0.58, 0.3) * 0.45 * exp(-pow((uv.x - sp.x) / (0.05 + max(dy, 0.0) * 0.7), 2.0)) * wv;
  sea += vec3(0.25, 0.1, 0.18) * 0.25 * exp(-max(dy, 0.0) * 6.0) * exp(-pow((uv.x - sp.x) * 0.35, 2.0));
  col = mix(col, sea, smoothstep(hz - px, hz + px, uv.y));
  col *= smoothstep(0.0, 1.5, uv.x);
  col *= 1.0 - smoothstep(0.82, 1.02, uv.y);
  return col;
}`;

/* plasma: slow interference bands in violet, blue and teal */
const PLASMA = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec2 p = uv * 4.0;
  float tt = t * 0.2;
  float v = sin(p.x * 1.1 + tt)
          + sin(p.y * 1.6 + p.x * 0.5 - tt * 1.3)
          + sin(length(p - vec2(A * 2.2 + sin(tt * 0.7), 1.4 + cos(tt * 0.9))) * 2.0 - tt * 1.6)
          + sin(length(p - vec2(A * 1.6, -0.6)) * 1.5 + tt);
  float k = 0.5 + 0.5 * sin(v * 0.8 + t * 0.06);
  vec3 c = mix(vec3(0.5, 0.22, 1.0), vec3(0.12, 0.85, 0.82), k);
  c = mix(c, vec3(0.28, 0.38, 1.0), 0.4 * (0.5 + 0.5 * sin(v * 0.5 - 1.0)));
  float bands = pow(0.5 + 0.5 * sin(v * 3.0), 14.0);
  vec3 col = c * (bands * 0.7 + 0.03 + 0.05 * k);
  col *= exp(-pow(length((uv - vec2(A * 0.72, 0.4)) * vec2(0.42, 1.0)), 2.0) * 1.2);
  col *= smoothstep(0.0, 1.5, uv.x);
  col *= 1.0 - smoothstep(0.78, 1.02, uv.y);
  return col;
}`;

/* smoke: wisps curling upward into a light from the upper right */
const SMOKE = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  float rise = 1.1 - uv.y;
  vec2 p = vec2(uv.x * 1.6, uv.y * 1.2 + t * 0.09);
  p.x += 0.5 * (fbm3(vec2(uv.x * 0.8, uv.y * 0.9 + t * 0.05)) - 0.5) * rise;
  float n = fbm(p * 1.8);
  float sway = 0.15 * sin(uv.y * 3.0 + t * 0.25) * rise + 0.6 * (vnoise(vec2(uv.y * 1.5 + t * 0.06, 3.0)) - 0.5) * rise;
  float wd = 0.12 + 0.5 * rise * rise;
  float m = exp(-pow((uv.x - A * 0.72 - sway) / wd, 2.0)) * exp(-rise * 0.8);
  float dens = smoothstep(0.35, 0.85, n) * m;
  float wisp = pow(clamp(1.0 - abs(n - 0.55) * 4.0, 0.0, 1.0), 4.0) * m;
  float L = exp(-length((uv - vec2(A * 0.86, 0.0)) * vec2(0.4, 1.0)) * 1.5);
  vec3 col = vec3(0.88, 0.88, 0.9) * (dens * 0.6 + wisp * 0.4) * (0.45 + L);
  col *= smoothstep(0.0, 1.3, uv.x);
  col *= 1.0 - smoothstep(0.82, 1.02, uv.y);
  return col;
}`;

/* cascade: abstract glyph light falling in columns (ice blue, not green) */
const CASCADE = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec2 cell = vec2(0.046, 0.064);
  vec2 g = uv / cell;
  vec2 id = floor(g);
  vec2 f = fract(g);
  float hc = h21(vec2(id.x, 7.0));
  float head = fract(t * (0.04 + 0.07 * hc) + hc * 13.0) * 1.7 - 0.25;
  float dist = (head - (id.y + 0.5) * cell.y) / cell.y;
  float tail = 6.0 + 10.0 * h21(vec2(id.x, 3.0));
  float b = step(0.0, dist) * pow(1.0 - clamp(dist / tail, 0.0, 1.0), 1.8);
  float hot = exp(-abs(dist) * 1.6) * step(-0.5, dist);
  vec2 inner = (f - vec2(0.2, 0.14)) / vec2(0.6, 0.72);
  float inside = step(0.0, inner.x) * step(inner.x, 1.0) * step(0.0, inner.y) * step(inner.y, 1.0);
  vec2 bc = floor(inner * vec2(3.0, 5.0));
  float swap = floor(t * (0.4 + 1.2 * h21(id)) + h21(id + 3.3) * 10.0);
  float bit = step(0.46, h21(id * vec2(1.7, 3.1) + bc * vec2(17.3, 29.1) + swap * 0.731));
  float glyph = bit * inside;
  vec3 tint = vec3(0.58, 0.88, 1.0);
  vec3 col = tint * glyph * b * 0.6 + vec3(0.95, 1.0, 1.0) * glyph * hot * 0.75;
  col += tint * 0.04 * b;
  col *= step(0.22, hc) * (0.45 + 0.55 * h21(vec2(id.x, 11.0)));
  col *= 0.35 + 0.65 * exp(-pow(length((uv - vec2(A * 0.72, 0.3)) * vec2(0.32, 0.8)), 2.0));
  col *= smoothstep(0.0, 1.4, uv.x);
  col *= 1.0 - smoothstep(0.78, 1.02, uv.y);
  return col;
}`;

/* contour: a topographic map whose levels slowly climb over drifting peaks */
const CONTOUR = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec2 pk1 = vec2(A * 0.68 + 0.15 * sin(t * 0.07), 0.38 + 0.08 * cos(t * 0.09));
  vec2 pk2 = vec2(A * 0.86 + 0.1 * cos(t * 0.05), 0.2 + 0.06 * sin(t * 0.08));
  float e = 0.9 * exp(-dot(uv - pk1, uv - pk1) * 5.0) + 0.6 * exp(-dot(uv - pk2, uv - pk2) * 9.0);
  e += 0.45 * fbm3(uv * 1.4 + vec2(t * 0.02, -t * 0.015));
  float k = e * 22.0 - t * 0.16;
  float fw = max(fwidth(k), 1e-4);
  float line = 1.0 - smoothstep(0.0, 1.1, abs(fract(k + 0.5) - 0.5) / fw);
  float major = 1.0 - step(0.5, mod(floor(k + 0.5), 5.0));
  float light = exp(-pow(length((uv - vec2(A * 0.72, 0.32)) * vec2(0.33, 1.0)), 2.0) * 1.1);
  vec3 tint = mix(vec3(0.75, 0.82, 1.0), vec3(1.0, 0.93, 0.85), clamp(e, 0.0, 1.0));
  vec3 col = tint * line * mix(0.32, 0.85, major) * (0.2 + 0.8 * light);
  col += tint * 0.05 * e * light;
  col *= smoothstep(0.0, 1.4, uv.x);
  col *= 1.0 - smoothstep(0.78, 1.02, uv.y);
  return col;
}`;

/* crystal: drifting facets of cut glass, each refracting a sliding slice of the spectrum */
const CRYSTAL = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec2 p = uv * 4.0;
  vec2 ip = floor(p);
  vec2 fp = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  vec2 cid = vec2(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 b = vec2(float(i), float(j));
      vec2 o = 0.5 + 0.4 * sin(t * 0.22 + 6.2831853 * h22(ip + b));
      vec2 r = b + o - fp;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; cid = ip + b; } else if (d < d2) { d2 = d; }
    }
  }
  float edge = (sqrt(d2) - sqrt(d1)) * 0.5;
  float h = h21(cid);
  float phase = h + dot(uv, vec2(0.25, 0.6)) * 0.6 + t * 0.04;
  vec3 spec = mix(vec3(1.0), 0.5 + 0.5 * cos(6.2831853 * (phase + vec3(0.0, 0.33, 0.67))), 0.72);
  float sweep = 0.5 + 0.5 * sin(dot(cid, vec2(0.7, 1.3)) - t * 0.5);
  float facet = pow(h21(cid + 5.1), 4.0) * smoothstep(0.3, 1.0, sweep);
  float edgeL = hairline(edge * uRes.y / 4.0, 0.7, 0.5);
  float m = exp(-pow(length((uv - vec2(A * 0.72, 0.4)) * vec2(0.55, 1.1)), 2.0) * 1.4);
  vec3 col = spec * (facet * 0.4 * (0.45 + 0.55 * fp.y) + edgeL * (0.1 + 0.45 * sweep * sweep)) * m;
  col *= smoothstep(0.0, 1.3, uv.x);
  col *= 1.0 - smoothstep(0.78, 1.02, uv.y);
  return col;
}`;

/* eclipse: a black disc, a breathing corona, one bright bead creeping around the rim */
const ECLIPSE = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec2 c = vec2(A * 0.7, 0.42);
  vec2 q = uv - c;
  float r = length(q);
  float R = 0.14;
  float px = 1.0 / uRes.y;
  vec2 dir = q / max(r, 1e-4);
  float streak = pow(vnoise(dir * 9.0 + vec2(0.0, t * 0.12) - r * 2.5 + t * 0.05), 2.0) * 0.8 + 0.6 * vnoise(dir * 3.0 - vec2(t * 0.06) + 5.0);
  float breath = 0.85 + 0.15 * sin(t * 0.45);
  float fall = exp(-max(r - R, 0.0) * (6.0 - 3.0 * streak)) * breath;
  float disc = smoothstep(R + 0.75 * px, R - 0.75 * px, r);
  vec3 col = vec3(1.0, 0.96, 0.9) * fall * (0.3 + 0.7 * streak) * 0.65 * (1.0 - disc);
  col += vec3(1.0, 0.92, 0.88) * hairline((r - R) * uRes.y, 0.7, 1.2) * 0.75;
  float ba = t * 0.12 + 0.6;
  vec2 bp = c + R * vec2(cos(ba), sin(ba));
  float bd = length(uv - bp);
  col += vec3(1.0) * (exp(-bd / (2.0 * px)) + 0.3 * exp(-bd * 18.0)) * 0.9;
  col += vec3(0.8, 0.85, 1.0) * stars(uv, 70.0, 0.975, t) * 0.4 * smoothstep(0.25, 0.5, r);
  col *= smoothstep(0.0, 1.3, uv.x);
  col *= 1.0 - smoothstep(0.78, 1.02, uv.y);
  return col;
}`;

/* opal: thin-film iridescence swirling like oil on dark water */
const OPAL = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec2 p = uv * 1.8;
  vec2 q = vec2(fbm3(p + vec2(t * 0.04, 0.0)), fbm3(p + vec2(3.1, 7.4) - vec2(0.0, t * 0.035)));
  float th = fbm3(p + 2.5 * q + vec2(t * 0.03));
  vec3 film = 0.5 + 0.5 * cos(6.2831853 * (th * 4.0 + vec3(0.0, 0.33, 0.67) + t * 0.025));
  film = mix(vec3(dot(film, vec3(0.333))), film, 0.65);
  float fringe = pow(0.5 + 0.5 * cos(6.2831853 * th * 9.0 - t * 0.2), 3.0);
  float m = exp(-pow(length((uv - vec2(A * 0.7, 0.38)) * vec2(0.45, 1.0)), 2.0) * 1.3);
  vec3 col = film * (0.05 + 0.55 * fringe * smoothstep(0.3, 0.6, th)) * m;
  col *= smoothstep(0.0, 1.4, uv.x);
  col *= 1.0 - smoothstep(0.78, 1.02, uv.y);
  return col;
}`;

/* orbit: an orrery of hairline ellipses, each with a body on its way round */
const ORBIT = /* glsl */ `
vec3 art(vec2 uv, float A, float t) {
  vec2 c = vec2(A * 0.7, 0.42);
  vec2 q = rot(0.18) * (uv - c);
  float k = 3.2;
  vec2 e = vec2(q.x, q.y * k);
  float r = max(length(e), 1e-4);
  float gr = length(vec2(e.x, e.y * k)) / r;
  float cq = length(q);
  vec3 col = vec3(1.0, 0.97, 0.92) * (exp(-cq * uRes.y / 3.0) * 0.9 + exp(-cq * 9.0) * 0.22);
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    float R = 0.24 + fi * 0.2;
    float dpx = (r - R) / max(gr, 1e-4) * uRes.y;
    float ring = hairline(dpx, 0.6, 0.35) * (0.24 - fi * 0.025) * (0.55 + 0.45 * smoothstep(-0.6, 0.6, e.y / R));
    col += vec3(0.9, 0.93, 1.0) * ring;
    float w = 0.24 / pow(R / 0.24, 1.5);
    float ang = t * w + fi * 2.1;
    vec2 bp = vec2(cos(ang) * R, sin(ang) * R / k);
    float bd = length(q - bp) * uRes.y;
    float sz = 1.1 + 0.5 * mod(fi, 2.0);
    col += vec3(1.0) * (exp(-bd / sz) + 0.12 * exp(-bd / 9.0)) * 0.85;
  }
  col *= smoothstep(0.0, 1.3, uv.x);
  col *= 1.0 - smoothstep(0.8, 1.02, uv.y);
  return col;
}`;

export const ANIMATED_ART = {
  chrome: CHROME,
  borealis: BOREALIS,
  silk: SILK,
  synthwave: SYNTHWAVE,
  warp: WARP,
  ocean: OCEAN,
  lava: LAVA,
  galaxy: GALAXY,
  rain: RAIN,
  caustics: CAUSTICS,
  fireflies: FIREFLIES,
  tunnel: TUNNEL,
  ink: INK,
  flow: FLOW,
  planet: PLANET,
  sunset: SUNSET,
  plasma: PLASMA,
  smoke: SMOKE,
  cascade: CASCADE,
  contour: CONTOUR,
  crystal: CRYSTAL,
  eclipse: ECLIPSE,
  opal: OPAL,
  orbit: ORBIT,
} as const;
