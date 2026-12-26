// Top-down narrow-body airliner, nose toward +x, ~100 units long. Shared by the
// sky backdrop's traffic and the takeoff sequence.
export const PLANE_BODY = 'M50 0C50-2.4 47.6-3.7 42.5-3.9L-36-3.7C-43-3.5-47.5-1.6-51 0-47.5 1.6-43 3.5-36 3.7L42.5 3.9C47.6 3.7 50 2.4 50 0Z';
export const PLANE_WINGS = 'M15-3.6 -15.5-44.5-17.5-47.5-21-47.5-12.5-15-14-3.6ZM15 3.6-15.5 44.5-17.5 47.5-21 47.5-12.5 15-14 3.6Z';
export const PLANE_TAIL = 'M-34-3.2-46.5-17-49.5-17.4-45-3.2ZM-34 3.2-46.5 17-49.5 17.4-45 3.2Z';
export const PLANE_ENGINES = 'M13-15.2C13-17.4 11.6-18.4 5-18.4S-3-17.4-3-15.2-1.6-12 5-12 13-13 13-15.2ZM13 15.2C13 17.4 11.6 18.4 5 18.4S-3 17.4-3 15.2-1.6 12 5 12 13 13 13 15.2Z';
/** Engine exhaust points (where contrails start). */
export const ENGINE_EXHAUST: readonly [number, number][] = [[-3, -15.2], [-3, 15.2]];
export const WINGTIPS: readonly [number, number][] = [[-19, -47.5], [-19, 47.5]];

let cached: Path2D | undefined;
export function planePath(): Path2D {
  if (cached) return cached;
  cached = new Path2D();
  for (const d of [PLANE_WINGS, PLANE_TAIL, PLANE_ENGINES, PLANE_BODY]) cached.addPath(new Path2D(d));
  return cached;
}
