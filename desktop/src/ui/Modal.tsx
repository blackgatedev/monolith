import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { X } from 'lucide-react';
import { create } from 'zustand';
import { Button } from './Button';
import './ui.css';

const EASE = [0.22, 1, 0.36, 1] as const;

export function Modal({ open, onClose, children, width = 520, title, description, className, padded = true }: {
  open: boolean; onClose: () => void; children: ReactNode; width?: number; title?: ReactNode; description?: ReactNode; className?: string; padded?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.mono-popover')) { e.stopPropagation(); closeRef.current(); }
    };
    window.addEventListener('keydown', key);
    requestAnimationFrame(() => {
      const f = panel.current?.querySelector<HTMLElement>('[autofocus], input:not([type=hidden]), textarea');
      (f ?? panel.current)?.focus({ preventScroll: true });
    });
    return () => { window.removeEventListener('keydown', key); prev?.focus?.({ preventScroll: true }); };
  }, [open]);

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div className="mono-modal-root" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.16 } }} transition={{ duration: 0.2 }}>
          <div className="mono-modal-overlay" onPointerDown={() => closeRef.current()} />
          <motion.div
            ref={panel}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            className={`mono-modal ${padded ? 'padded' : ''} ${className ?? ''}`}
            style={{ width }}
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 4, transition: { duration: 0.14 } }}
            transition={{ duration: 0.28, ease: EASE }}
          >
            {(title || description) && (
              <header className="mono-modal-head">
                {title && <h2>{title}</h2>}
                {description && <p>{description}</p>}
                <button className="mono-iconbtn mono-modal-x" onClick={() => closeRef.current()} aria-label="Close"><X size={16} strokeWidth={1.6} /></button>
              </header>
            )}
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

// ── Promise-based confirm: `if (await confirm({...}))` — render <ConfirmHost/> once. ──
interface ConfirmReq { title: string; body?: ReactNode; confirm?: string; danger?: boolean; resolve: (v: boolean) => void }
const useConfirm = create<{ req: ConfirmReq | null }>(() => ({ req: null }));

export function confirm(opts: Omit<ConfirmReq, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => useConfirm.setState({ req: { ...opts, resolve } }));
}

export function ConfirmHost() {
  const req = useConfirm((s) => s.req);
  const done = (v: boolean) => { req?.resolve(v); useConfirm.setState({ req: null }); };
  return (
    <Modal open={!!req} onClose={() => done(false)} width={420} title={req?.title} description={req?.body}>
      <div className="mono-modal-actions">
        <Button variant="ghost" onClick={() => done(false)}>Cancel</Button>
        <Button variant={req?.danger ? 'danger' : 'primary'} onClick={() => done(true)} autoFocus>{req?.confirm ?? 'Confirm'}</Button>
      </div>
    </Modal>
  );
}
