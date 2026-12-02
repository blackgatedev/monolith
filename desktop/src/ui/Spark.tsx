import { memo } from 'react';
import { SPARK_VIEWBOX, STAR_D } from '@/art/spark';
import './ai.css';

const VB = `${SPARK_VIEWBOX.minX} ${SPARK_VIEWBOX.minY} ${SPARK_VIEWBOX.width} ${SPARK_VIEWBOX.height}`;
/** Symmetric four-point spark for tiny sizes, where the brand's long asymmetric arms read as an "x". */
const SMALL_D = 'M0 -1 C 0.08 -0.28, 0.28 -0.08, 1 0 C 0.28 0.08, 0.08 0.28, 0 1 C -0.08 0.28, -0.28 0.08, -1 0 C -0.28 -0.08, -0.08 -0.28, 0 -1 Z';

/** The brand spark as an inline glyph. `spin` = slow rotation, `pulse` = breathing glow. */
export const Spark = memo(function Spark({ size = 14, spin, pulse, className }: { size?: number; spin?: boolean; pulse?: boolean; className?: string }) {
  const small = size <= 16;
  return (
    <svg
      className={`mn-spark ${spin ? 'spin' : ''} ${pulse ? 'pulse' : ''} ${className ?? ''}`}
      width={size} height={size} viewBox={small ? '-1.05 -1.05 2.1 2.1' : VB} aria-hidden fill="currentColor"
    >
      <path d={small ? SMALL_D : STAR_D} />
    </svg>
  );
});
