// `monolith:reveal` — after navigating to a page, scroll the matched top-level block into view,
// play a soft highlight sweep over it, and paint the matched text with the CSS Highlight API.
//   window.dispatchEvent(new CustomEvent('monolith:reveal', { detail: { pageId, blockIndex, ranges, needles } }))
// `ranges` are offsets into the block's plain text; `needles` (folded strings) are used when present.
import { fold } from '@monolith/shared';
import { getState } from '@/store';

export interface RevealDetail { pageId: string; blockIndex: number; ranges?: [number, number][]; needles?: string[] }

const HL_NAME = 'monolith-reveal';
let installed = false;
let pending = 0;

export function revealBlock(d: RevealDetail) { window.dispatchEvent(new CustomEvent<RevealDetail>('monolith:reveal', { detail: d })); }

export function installRevealListener() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('monolith:reveal', (e) => {
    const d = (e as CustomEvent<RevealDetail>).detail;
    if (!d || typeof d.blockIndex !== 'number') return;
    const my = ++pending;
    let tries = 0;
    const attempt = () => {
      if (my !== pending) return;
      const route = getState().route;
      const editor = document.querySelector<HTMLElement>('.route:last-child .ProseMirror') ?? document.querySelector<HTMLElement>('.ProseMirror');
      const el = editor?.children.item(d.blockIndex) as HTMLElement | null;
      const onPage = route.name === 'page' && route.id === d.pageId;
      if ((!onPage || !el) && tries++ < 40) { setTimeout(attempt, 75); return; }
      if (!el) return;
      flash(el, d);
    };
    setTimeout(attempt, 60);
  });
}

function reduced() {
  return document.documentElement.dataset.reduceMotion === 'true' || matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function flash(el: HTMLElement, d: RevealDetail) {
  const reduce = reduced();
  el.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
  // Sweep: a light band travels across the block, then the tint fades. WAAPI keeps ProseMirror's DOM untouched.
  const radius = getComputedStyle(el).borderRadius;
  el.animate(
    reduce
      ? [{ backgroundColor: 'rgba(255,255,255,0.10)' }, { backgroundColor: 'rgba(255,255,255,0)' }]
      : [
        { backgroundImage: 'linear-gradient(100deg, transparent 30%, rgba(255,255,255,0.16) 50%, transparent 70%)', backgroundSize: '250% 100%', backgroundPosition: '120% 0', backgroundColor: 'rgba(255,255,255,0.0)', boxShadow: '0 0 0 6px rgba(255,255,255,0)' },
        { backgroundPosition: '-20% 0', backgroundColor: 'rgba(255,255,255,0.07)', boxShadow: '0 0 0 6px rgba(255,255,255,0.07)', offset: 0.45 },
        { backgroundImage: 'linear-gradient(100deg, transparent 30%, rgba(255,255,255,0) 50%, transparent 70%)', backgroundSize: '250% 100%', backgroundPosition: '-20% 0', backgroundColor: 'rgba(255,255,255,0)', boxShadow: '0 0 0 6px rgba(255,255,255,0)' },
      ],
    { duration: reduce ? 900 : 1600, delay: reduce ? 0 : 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
  );
  if (radius === '0px') { el.style.borderRadius = '6px'; setTimeout(() => { el.style.borderRadius = ''; }, 2000); }
  paintRanges(el, d);
}

/** CSS Custom Highlight API: paint matched text without touching the DOM (Chromium/WebView2). */
function paintRanges(el: HTMLElement, d: RevealDetail) {
  const reg = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  const HighlightCtor = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  if (!reg || !HighlightCtor) return;
  // Map plain-text offsets to DOM ranges by walking text nodes.
  const texts: { node: Text; start: number }[] = [];
  let full = '';
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) { texts.push({ node: n as Text, start: full.length }); full += (n as Text).data; }
  const folded = fold(full);
  let spans: [number, number][] = [];
  if (d.needles?.length) {
    for (const nd of d.needles) { let i = folded.indexOf(nd); while (i >= 0) { spans.push([i, i + nd.length]); i = folded.indexOf(nd, i + nd.length); } }
  } else if (d.ranges) spans = d.ranges;
  const domRanges: Range[] = [];
  const locate = (off: number) => {
    for (let i = texts.length - 1; i >= 0; i--) if (texts[i]!.start <= off) return { node: texts[i]!.node, offset: Math.min(off - texts[i]!.start, texts[i]!.node.length) };
    return null;
  };
  for (const [a, b] of spans) {
    const s = locate(a), e = locate(b);
    if (!s || !e) continue;
    const r = document.createRange();
    try { r.setStart(s.node, s.offset); r.setEnd(e.node, e.offset); domRanges.push(r); } catch { /* stale */ }
  }
  if (!domRanges.length) return;
  reg.set(HL_NAME, new HighlightCtor(...domRanges));
  setTimeout(() => { reg.delete(HL_NAME); }, 2600);
}
