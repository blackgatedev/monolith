// Syntax highlighting for diffs, the file viewer and rendered markdown: lowlight (lazy) → per-line token lists,
// so a highlighted block can be split across virtualized rows. Multi-line constructs (comments, strings) keep
// their class on every line they span. Colors: styles/syntax.css (`--syn-*`).
import { useEffect, useState } from 'react';
import { AUTO_SUBSET, langFromScope, loadExtraGrammars, registerSyntax, type LowlightLike } from '@/lib/syntax';
import { languageOf } from './diff';

export interface Tok { t: string; c?: string }
export type Lines = Tok[][];

type Lowlight = LowlightLike & {
  highlight: (lang: string, code: string) => HastRoot;
  highlightAuto: (code: string, opts?: { subset?: string[] }) => HastRoot;
};
interface HastText { type: 'text'; value: string }
interface HastEl { type: 'element'; properties?: { className?: string[] }; children: HastNode[] }
type HastNode = HastText | HastEl | { type: string; children?: HastNode[] };
interface HastRoot { type: 'root'; children: HastNode[]; data?: { language?: string; relevance?: number } }

let ll: Lowlight | null = null;
let loading: Promise<Lowlight> | null = null;
export function loadHighlighter(): Promise<Lowlight> {
  return (loading ??= import('lowlight').then(async (m) => {
    const h = m.createLowlight(m.common) as unknown as Lowlight;
    registerSyntax(h);
    await loadExtraGrammars(h); // dockerfile, powershell, …: small parallel chunks; resolve before first paint of tokens
    return (ll = h);
  }));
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

// ── Rendered markdown: (re)highlight <pre> blocks GitHub didn't highlight ────────────────────────────

/** Unlabeled fences are auto-detected only when short (cheap, and long prose/log output stays plain). */
const AUTO_MAX_CHARS = 2_000;
const AUTO_MAX_LINES = 60;
const AUTO_MIN_RELEVANCE = 5;
const BLOCK_MAX_CHARS = 100_000;

function blockLang(pre: HTMLElement, code: HTMLElement | null): string | null {
  const attr = pre.getAttribute('lang');
  if (attr) return langFromScope(attr);
  for (const c of code?.classList ?? []) if (c.startsWith('language-')) return langFromScope(c.slice(9));
  const wrap = pre.parentElement?.closest('.highlight');
  for (const c of wrap?.classList ?? []) if (c.startsWith('highlight-source-') || c.startsWith('highlight-text-')) return langFromScope(c);
  return null;
}

function toDom(nodes: HastNode[], parent: Node) {
  for (const n of nodes) {
    if (n.type === 'text') parent.appendChild(document.createTextNode((n as HastText).value));
    else if (n.type === 'element') {
      const el = n as HastEl;
      const span = document.createElement('span');
      const cls = el.properties?.className;
      if (cls?.length) span.className = cls.join(' ');
      toDom(el.children, span);
      parent.appendChild(span);
    } else if ('children' in n && n.children) toDom(n.children, parent);
  }
}

function highlightBlocksNow(hl: Lowlight, root: HTMLElement) {
  for (const pre of root.querySelectorAll<HTMLElement>('pre')) {
    if (pre.dataset.syn || pre.closest('.ghm-suggest')) continue;
    pre.dataset.syn = '1';
    if (pre.querySelector('[class^="pl-"], [class*=" pl-"]')) { pre.classList.add('ghm-pl'); continue; } // GitHub already did it
    const code = pre.querySelector<HTMLElement>(':scope > code') ?? (pre.children.length === 0 ? pre : null);
    if (!code || code.children.length) continue;
    const text = code.textContent ?? '';
    if (!text.trim() || text.length > BLOCK_MAX_CHARS) continue;
    const lang = blockLang(pre, code);
    let tree: HastRoot | null = null;
    try {
      if (lang && lang !== 'plaintext' && lang !== 'text' && hl.registered(lang)) tree = hl.highlight(lang, text);
      else if (!lang && text.length <= AUTO_MAX_CHARS && text.split('\n').length <= AUTO_MAX_LINES) {
        const auto = hl.highlightAuto(text, { subset: AUTO_SUBSET.filter((l) => hl.registered(l)) });
        if ((auto.data?.relevance ?? 0) >= AUTO_MIN_RELEVANCE) tree = auto;
      }
    } catch { tree = null; }
    if (!tree) continue;
    const frag = document.createDocumentFragment();
    toDom(tree.children, frag);
    code.replaceChildren(frag);
    code.classList.add('syn');
  }
}

/** Highlights code blocks inside sanitized markdown (`pre > code`), sync when lowlight is already loaded. */
export function highlightBlocks(root: HTMLElement): void {
  if (!root.querySelector('pre')) return;
  if (ll) { highlightBlocksNow(ll, root); return; }
  void loadHighlighter().then((h) => { if (root.isConnected) highlightBlocksNow(h, root); });
}
