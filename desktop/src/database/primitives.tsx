import { createContext, memo, useContext, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { icons, type LucideIcon } from 'lucide-react';
import type { Color, DatabaseSchema, ID, PageRecord, PropertyDef, QueryContext, ViewDef } from '@monolith/shared';
import { IconView, useAssetUrl } from '@/ui/IconView';
import { typeIconName } from './model';
import { initials, type Person } from './people';

export const EASE = [0.22, 1, 0.36, 1] as const;

// ── Context ─────────────────────────────────────────────────────────────────
export interface DbCtx {
  db: PageRecord;
  schema: DatabaseSchema;
  view: ViewDef;
  people: Person[];
  q: QueryContext;
  readOnly: boolean;
  openRow: (id: ID, how?: 'peek' | 'page') => void;
}
export const DatabaseContext = createContext<DbCtx | null>(null);
export function useDb(): DbCtx {
  const c = useContext(DatabaseContext);
  if (!c) throw new Error('useDb outside DatabaseView');
  return c;
}

// ── Icons ───────────────────────────────────────────────────────────────────
export function Lucide({ name, size = 14, strokeWidth = 1.7, className }: { name: string; size?: number; strokeWidth?: number; className?: string }) {
  const L = (icons as Record<string, LucideIcon>)[name] ?? icons.Circle;
  return <L size={size} strokeWidth={strokeWidth} className={className} />;
}

export const PropIcon = memo(function PropIcon({ prop, size = 14 }: { prop: Pick<PropertyDef, 'icon' | 'type'>; size?: number }) {
  if (prop.icon) return <IconView icon={prop.icon} size={size} />;
  return <span className="db-propicon"><Lucide name={typeIconName(prop.type)} size={size} /></span>;
});

// ── Tag ─────────────────────────────────────────────────────────────────────
export function Tag({ color, children, onRemove, dot, className }: { color: Color; children: ReactNode; onRemove?: () => void; dot?: boolean; className?: string }) {
  return (
    <span className={`db-tag ${className ?? ''}`} style={{ background: `var(--tag-${color}-bg)`, color: `var(--tag-${color}-fg)` }}>
      {dot && <span className="db-tag-dot" style={{ background: `var(--tag-${color}-fg)` }} />}
      <span className="db-tag-label">{children}</span>
      {onRemove && (
        <button className="db-tag-x" onClick={(e) => { e.stopPropagation(); onRemove(); }} aria-label="Remove">
          <Lucide name="X" size={11} strokeWidth={2.2} />
        </button>
      )}
    </span>
  );
}

// ── Checkbox (animated check path) ──────────────────────────────────────────
export function Checkbox({ checked, onChange, size = 16, disabled }: { checked: boolean; onChange?: (v: boolean) => void; size?: number; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      className={`db-check ${checked ? 'on' : ''}`}
      style={{ width: size, height: size }}
      onClick={(e) => { e.stopPropagation(); onChange?.(!checked); }}
    >
      <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden>
        <motion.path
          d="M4 8.4 6.8 11 12 5.4"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={false}
          animate={{ pathLength: checked ? 1 : 0, opacity: checked ? 1 : 0 }}
          transition={{ duration: checked ? 0.22 : 0.1, ease: EASE }}
        />
      </svg>
    </button>
  );
}

// ── Avatar ──────────────────────────────────────────────────────────────────
export function Avatar({ person, size = 18 }: { person: Pick<Person, 'name' | 'avatarAssetId'>; size?: number }) {
  const url = useAssetUrl(person.avatarAssetId ?? null);
  if (url) return <img className="db-avatar" src={url} width={size} height={size} alt="" draggable={false} />;
  return <span className="db-avatar" style={{ width: size, height: size, fontSize: Math.max(8, size * 0.42) }}>{initials(person.name)}</span>;
}

export function IconButton({ icon, label, onClick, active, className, size = 15, children }: { icon: string; label: string; onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void; active?: boolean; className?: string; size?: number; children?: ReactNode }) {
  return (
    <button type="button" className={`db-iconbtn ${active ? 'active' : ''} ${className ?? ''}`} onClick={onClick} title={label} aria-label={label}>
      <Lucide name={icon} size={size} />
      {children}
    </button>
  );
}

/** Tiny empty state used inside views. */
export function Empty({ icon, title, hint, action }: { icon: string; title: string; hint?: string; action?: ReactNode }) {
  return (
    <motion.div className="db-empty" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.32, ease: EASE }}>
      <span className="db-empty-icon"><Lucide name={icon} size={20} strokeWidth={1.5} /></span>
      <div className="db-empty-title">{title}</div>
      {hint && <div className="db-empty-hint">{hint}</div>}
      {action}
    </motion.div>
  );
}

export function RowIcon({ row, size = 16 }: { row: PageRecord; size?: number }) {
  return <IconView icon={row.icon} size={size} fallback={null} />;
}
