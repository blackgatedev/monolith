// The phone form of every floating panel: a sheet that rises from the bottom edge, where the thumb is.
// Popover (menus, pickers, property editors) renders through this while the phone layout applies;
// Modal uses the same grip and gesture. Drag the grip down, or tap outside, to dismiss.
import { type ReactNode } from 'react';
import { motion, useDragControls, type PanInfo } from 'motion/react';
import './sheet.css';

export const SHEET_EASE = [0.22, 1, 0.36, 1] as const;

/** Past this the sheet lets go: a short flick or a longer pull. */
export function sheetShouldClose(info: PanInfo): boolean {
  return info.offset.y > 96 || info.velocity.y > 620;
}

/** The handle at the top of a sheet. `onPointerDown` starts the drag of the sheet it sits in. */
export function SheetGrip({ onPointerDown }: { onPointerDown: (e: React.PointerEvent) => void }) {
  return <div className="mono-sheet-grip" onPointerDown={onPointerDown} aria-hidden><span /></div>;
}

export function Sheet({ onClose, children, className, sheetRef }: {
  onClose: () => void; children: ReactNode; className?: string; sheetRef?: React.Ref<HTMLDivElement>;
}) {
  const drag = useDragControls();
  return (
    <motion.div
      className="mono-sheet-root"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.2 } }}
      transition={{ duration: 0.22 }}
    >
      {/* Closes on the tap itself (the click), not on finger-down: closed any earlier, the lift would
          land on whatever is under the scrim and press it. A portal's events still bubble through its
          React parents, so the tap is also kept from counting as a click on the row or card the sheet
          was opened from. */}
      <div
        className="mono-sheet-scrim"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => { e.stopPropagation(); onClose(); }}
      />
      <motion.div
        ref={sheetRef}
        className={`mono-popover mono-sheet ${className ?? ''}`}
        role="dialog" aria-modal="true"
        initial={{ y: '100%' }} animate={{ y: 0 }}
        exit={{ y: '100%', transition: { duration: 0.22, ease: [0.4, 0, 1, 1] } }}
        transition={{ duration: 0.36, ease: SHEET_EASE }}
        drag="y" dragControls={drag} dragListener={false}
        dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0, bottom: 0.72 }}
        onDragEnd={(_, info) => { if (sheetShouldClose(info)) onClose(); }}
      >
        <SheetGrip onPointerDown={(e) => drag.start(e)} />
        <div className="mono-sheet-body">{children}</div>
      </motion.div>
    </motion.div>
  );
}
