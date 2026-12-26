/**
 * Spark emblem geometry, measured from the official artwork (public/brand/star.png).
 * "Emblem units": the star's center is (0,0) and its vertical half-height is ~1;
 * +y points down (SVG space). 1 emblem unit = 466 source px of star.svg/star.png.
 */
import { STAR_D } from './brandPaths';

export type Vec2 = readonly [number, number];

/** Center of the spark in star.svg / star.png pixel coordinates. */
export const STAR_CENTER = [641, 622] as const;
/** Source px per emblem unit. */
export const STAR_UNIT = 466;
/** star.png size (texture). */
export const STAR_IMAGE = { width: 1224, height: 1237, url: import.meta.env.BASE_URL + 'brand/star.png' } as const;

/** Tip positions in emblem units (intersection of the two axes is the origin). */
export const SPARK_TIPS = {
  left: [-1.026, 0.034],
  top: [0.399, -1.015],
  right: [0.963, -0.032],
  bottom: [-0.386, 0.985],
} as const satisfies Record<string, Vec2>;

/** viewBox (source px) that frames the spark with a small margin. */
export const SPARK_VIEWBOX = { minX: 150, minY: 136, width: 954, height: 959 } as const;

/** The same frame expressed in emblem units (used to place the WebGL spark under the SVG). */
export const SPARK_BOUNDS = {
  minX: (SPARK_VIEWBOX.minX - STAR_CENTER[0]) / STAR_UNIT,
  minY: (SPARK_VIEWBOX.minY - STAR_CENTER[1]) / STAR_UNIT,
  width: SPARK_VIEWBOX.width / STAR_UNIT,
  height: SPARK_VIEWBOX.height / STAR_UNIT,
} as const;

export { STAR_D };
