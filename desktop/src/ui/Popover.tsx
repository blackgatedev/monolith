// Shared floating primitives: Popover (anchored panel) and Menu (list of actions).
// Positioning: flips vertically when out of space; portals to body; closes on outside click / Esc.
// Phone layout: the same content rises as a sheet from the bottom instead (ui/Sheet.tsx), so every
// menu, picker and property editor in the app is within reach of a thumb without its own code.
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronRight } from 'lucide-react';
import type { Icon } from '@monolith/shared';
import { IconView } from './IconView';
import './popover.css';
import { keys, usePhone } from '@/lib/platform';
import { Sheet } from './Sheet';

export interface PopoverProps {
  open: boolean;
  onClose: () => void;
  anchor: HTMLElement | DOMRect | null;
  children: ReactNode;
  placement?: 'bottom-start' | 'bottom-end' | 'right-start' | 'top-start';
  offset?: number;
  width?: number | 'anchor';
  className?: string;
}

// Escape closes only the topmost open popover (a details popover opened from inside another one
// must not take its parent down with it).
const escLayers: object[] = [];

export function Popover({ open, onClose, anchor, children, placement = 'bottom-start', offset = 6, width, className }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number; origin: string } | null>(null);
  const phone = usePhone();

  useLayoutEffect(() => {
    if (!open || !anchor || phone) return;
    const r = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor;
    const el = ref.current;
    const w = el?.offsetWidth ?? 240, h = el?.offsetHeight ?? 200;
    const vw = window.innerWidth, vh = window.innerHeight;
    let x = placement === 'bottom-end' ? r.right - w : placement === 'right-start' ? r.right + offset : r.left;
    let y = placement === 'right-start' ? r.top : placement === 'top-start' ? r.top - h - offset : r.bottom + offset;
    let origin = 'top left';
    if (y + h > vh - 8 && placement !== 'top-start') { y = Math.max(8, (placement === 'right-start' ? r.bottom : r.top - offset) - h); origin = 'bottom left'; }
    if (x + w > vw - 8) x = Math.max(8, vw - w - 8);
    if (x < 8) x = 8;
    setPos({ x, y, origin });
  }, [open, anchor, placement, offset, children, phone]);

  // The layer lives as long as the popover is open (onClose/anchor changes must not reorder it).
  const layer = useRef<object>({});
  useLayoutEffect(() => {
    if (!open) return;
    const l = (layer.current = {});
    escLayers.push(l);
    return () => { const i = escLayers.indexOf(l); if (i >= 0) escLayers.splice(i, 1); };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      // A sheet covers the screen with its own scrim, which closes it (and only it, when sheets stack).
      if (phone) return;
      const t = e.target as Node;
      if (ref.current?.contains(t)) return;
      if (anchor instanceof HTMLElement && anchor.contains(t)) return;
      // don't close when clicking inside a nested popover
      if ((t as HTMLElement).closest?.('.mono-popover')) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || escLayers[escLayers.length - 1] !== layer.current) return;
      e.stopPropagation(); onClose();
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key, true);
    };
  }, [open, onClose, anchor, phone]);

  if (phone) {
    return createPortal(
      <AnimatePresence>
        {open && <Sheet sheetRef={ref} onClose={onClose} className={className}>{children}</Sheet>}
      </AnimatePresence>,
      document.body,
    );
  }

  const w = width === 'anchor' && anchor ? (anchor instanceof HTMLElement ? anchor.offsetWidth : anchor.width) : width;
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          ref={ref}
          className={`mono-popover ${className ?? ''}`}
          style={{ left: pos?.x ?? -9999, top: pos?.y ?? -9999, width: w, transformOrigin: pos?.origin }}
          initial={{ opacity: 0, scale: 0.96, y: -4 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.12 } }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

export interface MenuItem {
  id: string;
  label: string;
  icon?: Icon | React.ComponentType<{ size?: number; strokeWidth?: number }>;
  hint?: string; // right-aligned shortcut/meta
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
  submenu?: MenuItem[];
  separatorBefore?: boolean;
  section?: string; // section heading rendered before this item
}

/** Hints that are keyboard shortcuts ("Ctrl ,", "Alt ↑", "Del"), as opposed to notes ("Cloud only"). */
const SHORTCUT = /\b(Ctrl|Alt|Shift|Cmd)\b|^(Del|Delete|Enter|Esc|Tab|F\d{1,2})$/;

export function Menu({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  const [active, setActive] = useState(0);
  const [sub, setSub] = useState<{ idx: number; el: HTMLElement } | null>(null);
  const enabled = items.map((it, i) => (!it.disabled ? i : -1)).filter((i) => i >= 0);

  const onKey = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => enabled[(enabled.indexOf(a) + 1) % enabled.length] ?? a); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => enabled[(enabled.indexOf(a) - 1 + enabled.length) % enabled.length] ?? a); }
    else if (e.key === 'Enter') { e.preventDefault(); const it = items[active]; if (it && !it.submenu) { it.onSelect?.(); onClose(); } }
  }, [active, enabled, items, onClose]);

  return (
    <div className="mono-menu" tabIndex={-1} onKeyDown={onKey} ref={(el) => el?.focus({ preventScroll: true })}>
      {items.map((it, i) => (
        <div key={it.id}>
          {it.separatorBefore && <div className="mono-menu-sep" />}
          {it.section && <div className="mono-menu-section">{it.section}</div>}
          <button
            className={`mono-menu-item ${i === active ? 'active' : ''} ${it.danger ? 'danger' : ''}`}
            disabled={it.disabled}
            onPointerEnter={(e) => { setActive(i); if (it.submenu) setSub({ idx: i, el: e.currentTarget }); else setSub(null); }}
            onClick={(e) => { if (it.submenu) { setSub({ idx: i, el: e.currentTarget }); return; } it.onSelect?.(); onClose(); }}
          >
            {it.icon && <span className="mono-menu-icon">{renderIcon(it.icon)}</span>}
            <span className="mono-menu-label">{it.label}</span>
            {it.hint && <span className={`mono-menu-hint${typeof it.hint === 'string' && SHORTCUT.test(it.hint) ? ' is-keys' : ''}`}>{typeof it.hint === 'string' ? keys(it.hint) : it.hint}</span>}
            {it.checked && <Check size={14} strokeWidth={2} />}
            {it.submenu && <ChevronRight size={14} className="mono-menu-hint" />}
          </button>
        </div>
      ))}
      {sub && items[sub.idx]?.submenu && (
        <Popover open anchor={sub.el} placement="right-start" offset={4} onClose={() => setSub(null)}>
          <Menu items={items[sub.idx]!.submenu!} onClose={onClose} />
        </Popover>
      )}
    </div>
  );
}

function renderIcon(icon: NonNullable<MenuItem['icon']>) {
  if (typeof icon === 'function' || (typeof icon === 'object' && icon && '$$typeof' in icon)) {
    const C = icon as React.ComponentType<{ size?: number; strokeWidth?: number }>;
    return <C size={16} strokeWidth={1.6} />;
  }
  return <IconView icon={icon as Icon} size={16} />;
}

/** Convenience: button that opens a Menu. */
export function useMenu() {
  const [anchor, setAnchor] = useState<HTMLElement | DOMRect | null>(null);
  return {
    open: (a: HTMLElement | DOMRect) => setAnchor(a),
    close: () => setAnchor(null),
    isOpen: !!anchor,
    render: (items: MenuItem[], placement?: PopoverProps['placement']) => (
      <Popover open={!!anchor} anchor={anchor} onClose={() => setAnchor(null)} placement={placement}>
        <Menu items={items} onClose={() => setAnchor(null)} />
      </Popover>
    ),
  };
}
