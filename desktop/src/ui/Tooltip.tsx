import { cloneElement, isValidElement, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './ui.css';
import { keys } from '@/lib/platform';

// Shared warm-up: once one tooltip has shown, neighbours open instantly (no delay, no animation).
let warmUntil = 0;

type Handler = ((e: React.PointerEvent) => void) | undefined;

export function Tooltip({ content, shortcut, children, side = 'bottom', delay = 450 }: {
  content: ReactNode; shortcut?: string; children: ReactElement; side?: 'bottom' | 'top' | 'right' | 'left'; delay?: number;
}) {
  const [tip, setTip] = useState<{ x: number; y: number; instant: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const el = useRef<HTMLElement | null>(null);

  const place = (instant: boolean) => {
    const r = el.current?.getBoundingClientRect();
    if (!r || !el.current?.isConnected) return;
    const x = side === 'right' ? r.right + 8 : side === 'left' ? r.left - 8 : r.left + r.width / 2;
    const y = side === 'bottom' ? r.bottom + 8 : side === 'top' ? r.top - 8 : r.top + r.height / 2;
    setTip({ x, y, instant });
  };
  const show = () => {
    if (timer.current) clearTimeout(timer.current);
    if (Date.now() < warmUntil) place(true);
    else timer.current = setTimeout(() => place(false), delay);
  };
  const hide = () => {
    if (timer.current) clearTimeout(timer.current);
    setTip((t) => { if (t) warmUntil = Date.now() + 400; return null; });
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  if (!isValidElement(children)) return children;
  const props = children.props as Record<string, unknown>;
  const child = cloneElement(children as ReactElement<Record<string, unknown>>, {
    ref: (n: HTMLElement | null) => {
      el.current = n;
      const r = (children as unknown as { props: { ref?: unknown } }).props.ref;
      if (typeof r === 'function') r(n); else if (r && typeof r === 'object') (r as { current: unknown }).current = n;
    },
    // A hint is for a pointer that can hover: under a finger it would stick after the tap.
    onPointerEnter: (e: React.PointerEvent) => { (props.onPointerEnter as Handler)?.(e); if (e.pointerType === 'mouse') show(); },
    onPointerLeave: (e: React.PointerEvent) => { (props.onPointerLeave as Handler)?.(e); hide(); },
    onPointerDown: (e: React.PointerEvent) => { (props.onPointerDown as Handler)?.(e); hide(); },
  });
  return (
    <>
      {child}
      {tip && createPortal(
        <div className={`mono-tooltip side-${side} ${tip.instant ? 'instant' : ''}`} style={{ left: tip.x, top: tip.y }} role="tooltip">
          <span>{content}</span>
          {shortcut && <span className="mono-tooltip-kbd">{keys(shortcut)}</span>}
        </div>,
        document.body,
      )}
    </>
  );
}
