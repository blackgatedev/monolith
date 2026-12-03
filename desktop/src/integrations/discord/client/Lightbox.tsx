// Full-size image viewer (Monolith overlay; Escape or click to close).
import { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUpRight, X } from 'lucide-react';
import { bridge } from '@/lib/bridge';
import { useDc } from './store';

const EASE = [0.22, 1, 0.36, 1] as const;

export function Lightbox() {
  const lb = useDc((s) => s.lightbox);
  const close = () => useDc.setState({ lightbox: null });
  useEffect(() => {
    if (!lb) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [lb]);
  return (
    <AnimatePresence>
      {lb && (
        <motion.div className="dlb" role="dialog" aria-label="Image viewer" onClick={close}
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2, ease: EASE }}>
          <motion.img src={lb.src} alt={lb.alt} onClick={(e) => e.stopPropagation()}
            initial={{ opacity: 0, transform: 'scale(0.96)' }} animate={{ opacity: 1, transform: 'scale(1)' }} exit={{ opacity: 0, transform: 'scale(0.98)' }} transition={{ duration: 0.32, ease: EASE }} />
          <div className="dlb-bar" onClick={(e) => e.stopPropagation()}>
            <span>{lb.alt}</span>
            <button className="dsc-iconbtn" title="Open original" onClick={() => void bridge.win.openExternal(lb.href)}><ArrowUpRight size={16} strokeWidth={1.6} /></button>
            <button className="dsc-iconbtn" title="Close (Esc)" onClick={close}><X size={16} strokeWidth={1.6} /></button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
