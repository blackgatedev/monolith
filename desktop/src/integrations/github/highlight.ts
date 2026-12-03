// Syntax highlighting for diffs and the file viewer: lowlight (lazy) → per-line token lists, so a highlighted
// block can be split across virtualized rows. Multi-line constructs (comments, strings) keep their class on
// every line they span.
import { useEffect, useState } from 'react';
import { languageOf } from './diff';

export interface Tok { t: string; c?: string }
export type Lines = Tok[][];

type Lowlight = { highlight: (lang: string, code: string) => HastRoot; registered: (lang: string) => boolean };
interface HastText { type: 'text'; value: string }
interface HastEl { type: 'element'; properties?: { className?: string[] }; children: HastNode[] }
type HastNode = HastText | HastEl | { type: string; children?: HastNode[] };
interface HastRoot { type: 'root'; children: HastNode[] }

let ll: Lowlight | null = null;
let loading: Promise<Lowlight> | null = null;
export function loadHighlighter(): Promise<Lowlight> {
  return (loading ??= import('lowlight').then((m) => (ll = m.createLowlight(m.common) as unknown as Lowlight)));
}

/** Returns the highlighter once loaded (re-renders the caller when it arrives). */
export function useHighlighter(): Lowlight | null {
  const [h, setH] = useState<Lowlight | null>(ll);
  useEffect(() => { if (!h) void loadHighlighter().then(setH); }, [h]);
  return h;
}

const MAX_CHARS = 400_000;

/** Highlights `code` (lines joined by \n) and splits the result into lines of tokens. Falls back to plain text. */
export function tokenize(hl: Lowlight | null, code: string, path: string): Lines {
  const plain = () => code.split('\n').map((t) => (t ? [{ t }] : []));
  const lang = languageOf(path);
  if (!hl || !lang || code.length > MAX_CHARS) return plain();
  try {
    if (!hl.registered(lang)) return plain();
    const tree = hl.highlight(lang, code);
    const lines: Lines = [[]];
    const walk = (nodes: HastNode[], cls: string | undefined) => {
      for (const n of nodes) {
        if (n.type === 'text') {
          const parts = (n as HastText).value.split('\n');
          parts.forEach((p, i) => {
            if (i > 0) lines.push([]);
            if (p) lines[lines.length - 1]!.push(cls ? { t: p, c: cls } : { t: p });
          });
        } else if (n.type === 'element') {
          const el = n as HastEl;
          const own = el.properties?.className?.join(' ');
          walk(el.children, own ? (cls ? `${cls} ${own}` : own) : cls);
        } else if ('children' in n && n.children) walk(n.children, cls);
      }
    };
    walk(tree.children, undefined);
    return lines;
  } catch {
    return plain();
  }
}
