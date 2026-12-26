// Pointer-based drag helpers (HTML5 DnD is unreliable inside the Tauri webview on Windows).
import { useCallback, useRef, useState, type CSSProperties } from 'react';
import { IS_TOUCH } from '@/lib/platform';

const THRESHOLD = 4;

/**
 * Sortable list along one axis. Items render with `getStyle(i)` and carry `data-reorder` on
 * their root; siblings shift with a transform transition while the dragged item follows the pointer.
 */
export function useReorder(axis: 'x' | 'y', onReorder: (from: number, to: number) => void) {
  const [st, setSt] = useState<{ from: number; over: number; delta: number; size: number } | null>(null);
  const rects = useRef<DOMRect[]>([]);
  const start = useCallback((e: React.PointerEvent, index: number, container: HTMLElement | null) => {
    // A finger that moves is scrolling (and the browser then cancels the pointer, which nothing here
    // listens for): drags are for a mouse or pen.
    if (e.button !== 0 || (IS_TOUCH && e.pointerType === 'touch') || !container) return;
    const startPos = axis === 'x' ? e.clientX : e.clientY;
    const els = [...container.querySelectorAll<HTMLElement>(':scope [data-reorder]')].filter((el) => el.closest('[data-reorder-root]') === container);
    rects.current = els.map((el) => el.getBoundingClientRect());
    const r = rects.current[index]; if (!r) return;
    const size = axis === 'x' ? r.width : r.height;
    let active = false;
    let latest = { from: index, over: index, delta: 0, size };
    const move = (ev: PointerEvent) => {
      const delta = (axis === 'x' ? ev.clientX : ev.clientY) - startPos;
      if (!active && Math.abs(delta) < THRESHOLD) return;
      active = true;
      document.body.classList.add('db-dragging');
      const center = (axis === 'x' ? r.left + r.width / 2 : r.top + r.height / 2) + delta;
      let over = index;
      rects.current.forEach((rr, i) => {
        const c = axis === 'x' ? rr.left + rr.width / 2 : rr.top + rr.height / 2;
        if (i > index && center > c) over = Math.max(over, i);
        if (i < index && center < c) over = Math.min(over, i);
      });
      latest = { from: index, over, delta, size };
      setSt(latest);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('db-dragging');
      setSt(null);
      if (active && latest.over !== latest.from) onReorder(latest.from, latest.over);
      if (active) suppressClick();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, [axis, onReorder]);

  const getStyle = (i: number): CSSProperties | undefined => {
    if (!st) return undefined;
    const t = (v: number) => (axis === 'x' ? `translateX(${v}px)` : `translateY(${v}px)`);
    if (i === st.from) return { transform: t(st.delta), zIndex: 5, position: 'relative', transition: 'none', opacity: 0.92 };
    if (st.from < i && i <= st.over) return { transform: t(-st.size), transition: 'transform 200ms var(--ease-out)' };
    if (st.over <= i && i < st.from) return { transform: t(st.size), transition: 'transform 200ms var(--ease-out)' };
    return { transform: 'none', transition: 'transform 200ms var(--ease-out)' };
  };
  return { start, getStyle, dragging: st };
}

/** Swallow the click that follows a drag release. */
export function suppressClick() {
  const h = (e: MouseEvent) => { e.stopPropagation(); e.preventDefault(); };
  window.addEventListener('click', h, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', h, { capture: true }), 0);
}

export interface DragSession<P> { payload: P; x: number; y: number; offsetX: number; offsetY: number; width: number; height: number }

/** Free drag with a ghost: returns the live session (render your own ghost) and a starter. */
export function useFreeDrag<P>(handlers: { onMove?: (s: DragSession<P>, ev: PointerEvent) => void; onDrop: (s: DragSession<P>, ev: PointerEvent) => void; onCancel?: () => void }) {
  const [session, setSession] = useState<DragSession<P> | null>(null);
  const h = useRef(handlers); h.current = handlers;
  const start = useCallback((e: React.PointerEvent, payload: P, el: HTMLElement) => {
    if (e.button !== 0 || (IS_TOUCH && e.pointerType === 'touch')) return;
    const r = el.getBoundingClientRect();
    const sx = e.clientX, sy = e.clientY;
    let active = false;
    let cur: DragSession<P> = { payload, x: sx, y: sy, offsetX: sx - r.left, offsetY: sy - r.top, width: r.width, height: r.height };
    const move = (ev: PointerEvent) => {
      if (!active && Math.hypot(ev.clientX - sx, ev.clientY - sy) < THRESHOLD) return;
      active = true;
      document.body.classList.add('db-dragging');
      cur = { ...cur, x: ev.clientX, y: ev.clientY };
      setSession(cur);
      h.current.onMove?.(cur, ev);
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('keydown', key, true);
      document.body.classList.remove('db-dragging');
      setSession(null);
      if (active) { suppressClick(); h.current.onDrop(cur, ev); }
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      active = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('keydown', key, true);
      document.body.classList.remove('db-dragging');
      setSession(null);
      h.current.onCancel?.();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('keydown', key, true);
  }, []);
  return { session, start };
}

export function reorder<T>(arr: T[], from: number, to: number): T[] {
  const a = arr.slice(); const [x] = a.splice(from, 1); if (x !== undefined) a.splice(to, 0, x); return a;
}
