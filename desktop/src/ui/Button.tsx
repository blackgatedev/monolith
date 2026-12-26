import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import './ui.css';
import { keys } from '@/lib/platform';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  icon?: React.ComponentType<{ size?: number; strokeWidth?: number }>;
  iconRight?: ReactNode;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon: I, iconRight, loading, className, children, disabled, ...rest }, ref,
) {
  const s = size === 'sm' ? 14 : 16;
  return (
    <button ref={ref} className={`mono-btn mono-btn-${variant} mono-btn-${size} ${className ?? ''}`} disabled={disabled || loading} {...rest}>
      {loading ? <Loader2 size={s} className="mono-spin" /> : I ? <I size={s} strokeWidth={1.7} /> : null}
      {children != null && <span className="mono-btn-label">{children}</span>}
      {iconRight}
    </button>
  );
});

/** Square icon-only button. Pair with <Tooltip>. */
export const IconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>; size?: number; active?: boolean;
}>(function IconButton({ icon: I, size = 16, active, className, ...rest }, ref) {
  return (
    <button ref={ref} className={`mono-iconbtn ${active ? 'active' : ''} ${className ?? ''}`} {...rest}>
      <I size={size} strokeWidth={1.6} />
    </button>
  );
});

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="mono-kbd">{typeof children === 'string' ? keys(children) : children}</kbd>;
}
