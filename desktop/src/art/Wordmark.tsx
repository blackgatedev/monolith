import { memo, type CSSProperties } from 'react';
import { LOCKUP_SLASH_D, LOCKUP_STAR_D, WORDMARK_LETTERS_D } from './brandPaths';
import './art.css';

/** Wordmark letters are 204 source units tall; at `size` px they render 0.72·size tall (cap height of a font at that size). */
const LETTER_H = 204;
const k = (size: number) => (0.72 * size) / LETTER_H;

const WORD_VB = { x: 746, y: 192, w: 1116, h: 216 } as const;
const LOCKUP_VB = { x: 79, y: 81, w: 1783, h: 439 } as const;
const WORD_D = WORDMARK_LETTERS_D.join('');

export interface WordmarkProps {
  /** Size in px, like a font size (letters are ~0.72× this tall). Default 20. */
  size?: number;
  glow?: boolean;
  className?: string;
  style?: CSSProperties;
}

/** "monolith" from the official lockup artwork. Inherits color via currentColor. */
export const Wordmark = memo(function Wordmark({ size = 20, glow, className, style }: WordmarkProps) {
  const s = k(size);
  return (
    <svg
      className={['mn-wordmark', glow && 'mn-wordmark--glow', className].filter(Boolean).join(' ')}
      width={WORD_VB.w * s}
      height={WORD_VB.h * s}
      viewBox={`${WORD_VB.x} ${WORD_VB.y} ${WORD_VB.w} ${WORD_VB.h}`}
      fill="currentColor"
      role="img"
      aria-label="monolith"
      style={style}
    >
      <path d={WORD_D} />
    </svg>
  );
});

export interface LockupProps {
  /** Wordmark size in px (like a font size); spark and slash scale with it. Default 20. */
  size?: number;
  glow?: boolean;
  /** Hide the slash for tight spaces. */
  slash?: boolean;
  /** Accepted for API symmetry with MonolithMark; the lockup is static. */
  animated?: boolean;
  className?: string;
  style?: CSSProperties;
}

/** spark / monolith, exactly as the official lockup. */
export const Lockup = memo(function Lockup({ size = 20, glow, slash = true, className, style }: LockupProps) {
  const s = k(size);
  return (
    <svg
      className={['mn-lockup', glow && 'mn-wordmark--glow', className].filter(Boolean).join(' ')}
      width={LOCKUP_VB.w * s}
      height={LOCKUP_VB.h * s}
      viewBox={`${LOCKUP_VB.x} ${LOCKUP_VB.y} ${LOCKUP_VB.w} ${LOCKUP_VB.h}`}
      fill="currentColor"
      role="img"
      aria-label="monolith"
      style={style}
    >
      <path d={LOCKUP_STAR_D} />
      {slash && <path d={LOCKUP_SLASH_D} />}
      <path d={WORD_D} />
    </svg>
  );
});
