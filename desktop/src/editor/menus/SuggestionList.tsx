// Generic keyboard-driven suggestion popup (slash menu, mentions, emoji).
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';

export interface SuggestItem {
  id: string;
  title: string;
  description?: string;
  icon?: ReactNode;
  hint?: string;
  group?: string;
  run: () => void;
}

export interface SuggestListHandle { onKeyDown: (e: KeyboardEvent) => boolean }
export interface SuggestListProps { items: SuggestItem[]; variant?: 'slash' | 'compact'; empty?: string; query?: string }

export const SuggestionList = forwardRef<SuggestListHandle, SuggestListProps>(function SuggestionList({ items, variant = 'compact', empty = 'No results', query }, ref) {
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const viaKeys = useRef(false);

  useEffect(() => { setActive(0); }, [items]);

  useLayoutEffect(() => {
    if (!viaKeys.current) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  useImperativeHandle(ref, () => ({
    onKeyDown: (e) => {
      if (!items.length) return false;
      if (e.key === 'ArrowDown' || (e.key === 'n' && e.ctrlKey)) { viaKeys.current = true; setActive((a) => (a + 1) % items.length); return true; }
      if (e.key === 'ArrowUp' || (e.key === 'p' && e.ctrlKey)) { viaKeys.current = true; setActive((a) => (a - 1 + items.length) % items.length); return true; }
      if (e.key === 'Enter' || e.key === 'Tab') { items[active]?.run(); return true; }
      return false;
    },
  }), [items, active]);

  let lastGroup: string | undefined;
  return (
    <motion.div
      className={`mn-suggest mn-suggest-${variant}`}
      initial={{ opacity: 0, transform: 'translateY(-2px) scale(0.99)' }}
      animate={{ opacity: 1, transform: 'translateY(0px) scale(1)' }}
      transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="mn-suggest-scroll" ref={listRef}>
        {items.length === 0 && <div className="mn-suggest-empty">{empty}{query ? <> for “{query}”</> : null}</div>}
        {items.map((it, i) => {
          const header = it.group && it.group !== lastGroup ? it.group : null;
          lastGroup = it.group;
          return (
            <div key={it.id}>
              {header && <div className="mn-suggest-group">{header}</div>}
              <button
                type="button"
                data-idx={i}
                className={`mn-suggest-item ${i === active ? 'is-active' : ''}`}
                onPointerMove={() => { if (active !== i) { viaKeys.current = false; setActive(i); } }}
                onClick={() => it.run()}
              >
                {it.icon !== undefined && <span className="mn-suggest-icon">{it.icon}</span>}
                <span className="mn-suggest-text">
                  <span className="mn-suggest-title">{it.title}</span>
                  {variant === 'slash' && it.description && <span className="mn-suggest-desc">{it.description}</span>}
                </span>
                {it.hint && <span className="mn-suggest-hint">{it.hint}</span>}
              </button>
            </div>
          );
        })}
      </div>
      {variant === 'slash' && (
        <div className="mn-suggest-foot"><span><kbd>↑</kbd><kbd>↓</kbd> navigate</span><span><kbd>↵</kbd> insert</span><span><kbd>esc</kbd> close</span></div>
      )}
    </motion.div>
  );
});
