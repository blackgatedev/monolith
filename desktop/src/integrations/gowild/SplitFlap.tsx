import { memo, useEffect, useRef, useState } from 'react';
import { reducedMotion } from './geo';

// The drum order of a Solari board: a letter always rolls forward through these.
const DRUM = " ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789$.,:/-'&→·";
const STEP_MS = 46;
const MAX_STEPS = 7;

function drumPath(from: string, to: string) {
  const a = Math.max(0, DRUM.indexOf(from)), b = DRUM.indexOf(to);
  if (b < 0) return [to];
  const steps: string[] = [];
  for (let i = a; i !== b; i = (i + 1) % DRUM.length) steps.push(DRUM[(i + 1) % DRUM.length]!);
  // A real drum would take a while for far letters; keep typing snappy by
  // skipping ahead and only showing the last few flaps.
  return steps.length > MAX_STEPS ? steps.slice(-MAX_STEPS) : steps;
}

/** One flap cell. Changing `char` rolls the drum forward to it, one flap per step. */
export const Flap = memo(function Flap({ char, delay = 0, dim, caret, selected }: { char: string; delay?: number; dim?: boolean; caret?: boolean; selected?: boolean }) {
  const [state, setState] = useState({ shown: char, prev: char, flip: 0 });
  const current = useRef(char);
  const timer = useRef(0);

  useEffect(() => {
    window.clearTimeout(timer.current);
    if (current.current === char) return;
    if (reducedMotion()) { current.current = char; setState((s) => ({ shown: char, prev: char, flip: s.flip })); return; }
    const queue = drumPath(current.current, char);
    const step = () => {
      const next = queue.shift();
      if (next === undefined) return;
      const prev = current.current;
      current.current = next;
      setState((s) => ({ shown: next, prev, flip: s.flip + 1 }));
      if (queue.length) timer.current = window.setTimeout(step, STEP_MS);
    };
    timer.current = window.setTimeout(step, delay);
    return () => window.clearTimeout(timer.current);
  }, [char, delay]);

  const { shown, prev, flip } = state;
  return <span className="gw-flap" data-dim={dim || undefined} data-caret={caret || undefined} data-selected={selected || undefined}>
    <span className="gw-flap-half gw-flap-top"><span>{shown}</span></span>
    <span className="gw-flap-half gw-flap-bottom"><span>{flip ? prev : shown}</span></span>
    {flip > 0 && <>
      <span key={'t' + flip} className="gw-flap-half gw-flap-top gw-flap-leaf-top"><span>{prev}</span></span>
      <span key={'b' + flip} className="gw-flap-half gw-flap-bottom gw-flap-leaf-bottom"><span>{shown}</span></span>
    </>}
  </span>;
});

const SHORTEN: [RegExp, string][] = [
  [/\bFORT\b/g, 'FT'], [/\bSAINT\b/g, 'ST'], [/\bSAN JOSE DEL CABO\b/g, 'LOS CABOS'], [/\bINTERNATIONAL\b/g, 'INTL'],
  [/\bNORTH\b/g, 'N'], [/\bSOUTH\b/g, 'S'], [/\bWEST\b/g, 'W'], [/\bEAST\b/g, 'E'], [/\bCITY\b/g, ''],
];
/** Fits text to a board of `cells`, abbreviating like real departure boards do. */
export function boardText(text: string, cells: number) {
  let out = text.toUpperCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
  for (const [pattern, short] of SHORTEN) {
    if (out.length <= cells) break;
    out = out.replace(pattern, short).replace(/\s+/g, ' ').trim();
  }
  return out.length > cells ? out.slice(0, cells) : out;
}

/** A row of flaps. `stagger` ripples changes left to right like a real board. */
export function FlapRow({ text, cells, dim, caret = -1, selection, stagger = 28, className }: {
  text: string; cells: number; dim?: boolean; caret?: number; selection?: [number, number]; stagger?: number; className?: string;
}) {
  const chars = Array.from(text.padEnd(cells).slice(0, cells));
  return <span className={'gw-flaprow ' + (className ?? '')} aria-hidden="true">
    {chars.map((c, i) => <Flap key={i} char={c} delay={i * stagger} dim={dim} caret={i === caret}
      selected={!!selection && i >= selection[0] && i < selection[1]} />)}
  </span>;
}
