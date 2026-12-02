import { memo, useId, type CSSProperties } from 'react';
import { SPARK_VIEWBOX, STAR_D } from './spark';
import './art.css';

export interface MonolithMarkProps {
  /** Rendered height in px (width follows the emblem's aspect). Default 24. */
  size?: number;
  /** Soft light bloom around the emblem. */
  glow?: boolean;
  /** Slow light sheen across the emblem (disabled under reduced motion). */
  animated?: boolean;
  /** Fill; defaults to currentColor so it inherits text color. */
  color?: string;
  className?: string;
  style?: CSSProperties;
  title?: string;
}

const PATH = STAR_D;
const B = SPARK_VIEWBOX;
const ASPECT = B.width / B.height;

/** The monolith four-point spark (official vector artwork). */
export const MonolithMark = memo(function MonolithMark({
  size = 24,
  glow = false,
  animated = false,
  color = 'currentColor',
  className,
  style,
  title,
}: MonolithMarkProps) {
  const id = useId().replace(/:/g, '');
  return (
    <svg
      className={['mn-mark', glow && 'mn-mark--glow', className].filter(Boolean).join(' ')}
      width={size * ASPECT}
      height={size}
      viewBox={`${B.minX} ${B.minY} ${B.width} ${B.height}`}
      fill="none"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      style={style}
    >
      <path d={PATH} fill={color} />
      {animated && (
        <>
          <defs>
            <linearGradient id={`sh${id}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0.35" stopColor="#fff" stopOpacity="0" />
              <stop offset="0.5" stopColor="#fff" stopOpacity="0.95" />
              <stop offset="0.65" stopColor="#fff" stopOpacity="0" />
              <animateTransform
                attributeName="gradientTransform"
                type="translate"
                values="-1 -1; 1 1; 1 1"
                keyTimes="0; 0.45; 1"
                dur="5.5s"
                repeatCount="indefinite"
                calcMode="spline"
                keySplines="0.65 0 0.35 1; 0 0 1 1"
              />
            </linearGradient>
            <radialGradient id={`dim${id}`} cx="0.5" cy="0.5" r="0.6">
              <stop offset="0" stopColor="#000" stopOpacity="0" />
              <stop offset="1" stopColor="#000" stopOpacity="0.28" />
            </radialGradient>
          </defs>
          {/* tips dim slightly so the sheen reads as light passing through */}
          <path d={PATH} fill={`url(#dim${id})`} className="mn-mark__sheen" />
          <path d={PATH} fill={`url(#sh${id})`} className="mn-mark__sheen" style={{ mixBlendMode: 'screen' }} />
        </>
      )}
    </svg>
  );
});
