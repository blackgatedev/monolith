// One popup card per native window (`notify-<slot>`). Rust owns the stack layout and window
// movement; this page renders the card, reports its height, runs the fixed 30 s lifetime and
// handles swipes. Windows are positioned once by Rust; every animation here is a CSS transform
// inside the webview (moving native windows per frame stalled the UI thread, see notify.rs).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import type { DesktopNotice } from '@monolith/shared';
import { MonolithMark } from '@/art';
import { chime } from './chime';

/** Requirement: every popup auto-dismisses after at most 30 s; nothing pauses it. */
const LIFETIME_MS = 30_000;
const SWIPE_DISMISS_PX = 90;

const ACCENT_DOT: Record<string, string | undefined> = {
  success: 'var(--ok)',
  warning: 'var(--warn)',
  danger: 'var(--danger)',
};

function Media({ n }: { n: DesktopNotice }) {
  const [broken, setBroken] = useState(false);
  const dot = n.accent ? ACCENT_DOT[n.accent] : undefined;
  let inner: React.ReactNode;
  let cls = 'mn-ncard__media';
  if (n.avatarUrl && !broken) {
    inner = <img src={n.avatarUrl} alt="" draggable={false} onError={() => setBroken(true)} />;
  } else if (n.iconUrl && !broken) {
    cls += ' mn-ncard__media--icon';
    inner = <img src={n.iconUrl} alt="" draggable={false} onError={() => setBroken(true)} />;
  } else if (n.accent === 'ai' || n.agentLabel) {
    cls += ' mn-ncard__media--ai';
    inner = <span className="mn-ncard__spark"><MonolithMark size={18} glow color="#fff" /></span>;
  } else {
    inner = <MonolithMark size={16} color="#fff" />;
  }
  return (
    <div className={cls}>
      {inner}
      {dot && <span className="mn-ncard__dot" style={{ background: dot }} />}
    </div>
  );
}

export function NotifyCard({ slot }: { slot: number }) {
  const [n, setN] = useState<DesktopNotice | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const lastSound = useRef<string | null>(null);

  const show = useCallback((next: DesktopNotice | null) => {
    setN(next);
    if (next?.sound && lastSound.current !== next.id) {
      lastSound.current = next.id;
      chime();
    }
  }, []);

  useEffect(() => {
    const w = getCurrentWebviewWindow();
    const sub = w.listen<DesktopNotice | null>('notify://card', (e) => show(e.payload));
    void sub.then(() => invoke<DesktopNotice | null>('notify_card_ready', { slot })).then((cur) => { if (cur) show(cur); });
    return () => { void sub.then((u) => u()); };
  }, [slot, show]);

  const [leaving, setLeaving] = useState(false);
  useEffect(() => { setLeaving(false); }, [n?.id]);
  /** Fade/slide out inside the window, then let Rust hide it. */
  const dismiss = useCallback(() => {
    if (!n || leaving) return;
    setLeaving(true);
    const id = n.id;
    setTimeout(() => void invoke('notify_card_dismiss', { slot, id }), 160);
  }, [n, slot, leaving]);

  // Fixed lifetime.
  useEffect(() => {
    if (!n) return;
    const ms = Math.min(LIFETIME_MS, Math.max(1500, n.durationMs ?? LIFETIME_MS));
    const t = setTimeout(() => void invoke('notify_card_dismiss', { slot, id: n.id }), ms);
    return () => clearTimeout(t);
  }, [n?.id, n?.durationMs, slot]); // eslint-disable-line react-hooks/exhaustive-deps

  // Report height (logical px) so Rust can size this window and stack the others.
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el || !n) return;
    const id = n.id;
    let last = -1;
    const report = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h !== last) { last = h; void invoke('notify_card_layout', { slot, id, height: h }); }
    };
    const ro = new ResizeObserver(report);
    ro.observe(el);
    report();
    return () => ro.disconnect();
  }, [n, slot]);

  // Swipe right: the card follows the pointer inside its window (no IPC while dragging).
  const drag = useRef<{ x: number; dx: number; moved: boolean } | null>(null);
  const setX = (dx: number, animate: boolean) => {
    const el = cardRef.current;
    if (!el) return;
    el.style.transition = animate ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none';
    el.style.transform = dx ? `translateX(${dx}px)` : '';
    el.style.opacity = dx > 0 ? String(Math.max(0.2, 1 - dx / 320)) : '';
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, dx: 0, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.dx = e.clientX - d.x;
    if (Math.abs(d.dx) > 4) d.moved = true;
    if (d.moved) setX(Math.max(-8, d.dx), false);
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d || !n) return;
    if (!d.moved) {
      void invoke('notify_clicked', { id: n.id, action: false, target: n.target ?? null });
    } else if (d.dx > SWIPE_DISMISS_PX) {
      setX(400, true);
      dismiss();
    } else {
      setX(0, true);
    }
  };

  if (!n) return null;
  const ms = Math.min(LIFETIME_MS, Math.max(1500, n.durationMs ?? LIFETIME_MS));
  return (
    <div
      key={n.id}
      ref={cardRef}
      className={`mn-ncard${n.accent === 'ai' ? ' mn-ncard--ai' : ''}${leaving ? ' is-leaving' : ''}`}
      role="status"
      aria-live="polite"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => { drag.current = null; setX(0, true); }}
      style={{ ['--mn-dur' as string]: `${ms}ms` }}
    >
      <div className="mn-ncard__row">
        <Media n={n} />
        <div className="mn-ncard__main">
          <div className="mn-ncard__meta">
            {n.agentLabel ? <span className="mn-ncard__chip">{n.agentLabel}</span> : <span className="mn-ncard__app">Monolith</span>}
          </div>
          <div className="mn-ncard__title" title={n.title}>{n.title}</div>
          {n.body && <div className="mn-ncard__body">{n.body}</div>}
          {n.actionLabel && (
            <button
              type="button"
              className="mn-ncard__action"
              onClick={() => void invoke('notify_clicked', { id: n.id, action: true, target: n.target ?? null })}
            >
              {n.actionLabel}
            </button>
          )}
        </div>
        <button type="button" className="mn-ncard__close" aria-label="Dismiss" title="Dismiss" onClick={dismiss}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      {/* Drains linearly over the fixed lifetime (GPU transform only). */}
      <div className="mn-ncard__timer" />
    </div>
  );
}
