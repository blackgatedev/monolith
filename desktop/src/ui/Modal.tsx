import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useDragControls } from 'motion/react';
import { X } from 'lucide-react';
import { create } from 'zustand';
import { Button } from './Button';
import { IS_TOUCH, usePhone } from '@/lib/platform';
import { SHEET_EASE, SheetGrip, sheetShouldClose } from './Sheet';
import './ui.css';

const EASE = [0.22, 1, 0.36, 1] as const;

export function Modal({ open, onClose, children, width = 520, title, description, className, padded = true }: {
  open: boolean; onClose: () => void; children: ReactNode; width?: number; title?: ReactNode; description?: ReactNode; className?: string; padded?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Phone layout: the dialog is a sheet from the bottom edge (same grip and gesture as ui/Sheet.tsx).
  const phone = usePhone();
  const drag = useDragControls();
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.mono-popover')) { e.stopPropagation(); closeRef.current(); }
    };
    window.addEventListener('keydown', key);
    requestAnimationFrame(() => {
      // With a finger, focusing a field means the keyboard covers half the dialog before it was read.
      const f = IS_TOUCH ? null : panel.current?.querySelector<HTMLElement>('[autofocus], input:not([type=hidden]), textarea');
      (f ?? panel.current)?.focus({ preventScroll: true });
    });
    return () => { window.removeEventListener('keydown', key); prev?.focus?.({ preventScroll: true }); };
  }, [open]);

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div className={`mono-modal-root${phone ? ' as-sheet' : ''}`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: phone ? 0.2 : 0.16 } }} transition={{ duration: 0.2 }}>
          {/* Phone: closes on the tap itself, so the lifting finger cannot press what is underneath. */}
          <div className="mono-modal-overlay" onPointerDown={phone ? undefined : () => closeRef.current()} onClick={phone ? () => closeRef.current() : undefined} />
          <motion.div
            ref={panel}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            className={`mono-modal ${padded ? 'padded' : ''} ${phone ? 'sheet' : ''} ${className ?? ''}`}
            style={phone ? undefined : { width }}
            {...(phone ? {
              initial: { y: '100%' }, animate: { y: 0 },
              exit: { y: '100%', transition: { duration: 0.22, ease: [0.4, 0, 1, 1] as const } },
              transition: { duration: 0.36, ease: SHEET_EASE },
              drag: 'y' as const, dragControls: drag, dragListener: false,
              dragConstraints: { top: 0, bottom: 0 }, dragElastic: { top: 0, bottom: 0.72 },
              onDragEnd: (_: unknown, info: Parameters<typeof sheetShouldClose>[0]) => { if (sheetShouldClose(info)) closeRef.current(); },
            } : {
              initial: { opacity: 0, scale: 0.96, y: 8 }, animate: { opacity: 1, scale: 1, y: 0 },
              exit: { opacity: 0, scale: 0.98, y: 4, transition: { duration: 0.14 } },
              transition: { duration: 0.28, ease: EASE },
            })}
          >
            {phone && <SheetGrip onPointerDown={(e) => drag.start(e)} />}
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
