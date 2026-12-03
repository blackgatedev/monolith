import { create } from 'zustand';
import { AnimatePresence, motion } from 'motion/react';
import { createPortal } from 'react-dom';
import { Check, AlertCircle, Info, X } from 'lucide-react';
import { Avatar } from './Avatar';
import { Spark } from './Spark';
import './ui.css';

export interface NoticeSpec {
  title: string; body: string; actorName?: string | null; actorId?: string | null; avatarAssetId?: string | null; agentLabel?: string | null;
  accent?: 'default' | 'ai' | 'success' | 'warning' | 'danger'; onClick?: () => void;
}
export interface ToastItem {
  id: number; message: string; kind: 'info' | 'success' | 'error' | 'notice';
  action?: { label: string; onClick: () => void }; notice?: NoticeSpec;
  /** total lifetime in ms; drives the drain bar */
  duration: number;
}
/** Notification toasts always live exactly this long (user requirement): no hover/focus pausing. */
export const NOTICE_DURATION = 30_000;
const useToasts = create<{ items: ToastItem[] }>(() => ({ items: [] }));
let seq = 0;
const timers = new Map<number, ReturnType<typeof setTimeout>>();

type Opts = { kind?: 'info' | 'success' | 'error'; action?: ToastItem['action']; duration?: number };

function schedule(id: number, ms: number) {
  timers.set(id, setTimeout(() => dismiss(id), ms));
}

export function toast(message: string, opts: Opts = {}) {
  const id = ++seq;
  const duration = opts.duration ?? 3800;
  useToasts.setState((s) => ({ items: [...s.items.slice(-3), { id, message, kind: opts.kind ?? 'info', action: opts.action, duration }] }));
  schedule(id, duration);
  return id;
}
toast.success = (m: string, o?: Opts) => toast(m, { ...o, kind: 'success' });
toast.error = (m: string, o?: Opts) => toast(m, { ...o, kind: 'error', duration: o?.duration ?? 5200 });
/** Rich notification toast, styled like Monolith's desktop popups. */
toast.notice = (n: NoticeSpec) => {
  const id = ++seq;
  useToasts.setState((s) => ({ items: [...s.items.slice(-3), { id, message: n.title, kind: 'notice', notice: n, duration: NOTICE_DURATION }] }));
  schedule(id, NOTICE_DURATION);
  return id;
};

export function dismiss(id: number) {
  const t = timers.get(id);
  if (t) clearTimeout(t);
  timers.delete(id);
  useToasts.setState((s) => ({ items: s.items.filter((t) => t.id !== id) }));
}

const ICON = { info: Info, success: Check, error: AlertCircle };

export function Toaster() {
  const items = useToasts((s) => s.items);
  return createPortal(
    <div className="mono-toaster" aria-live="polite">
      <AnimatePresence initial={false}>
        {items.map((t) => (
          <motion.div
            key={t.id} layout className="mono-toast-shell"
            initial={{ opacity: 0, y: 16, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, x: 40, scale: 0.98, transition: { duration: 0.16 } }}
            transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
            drag="x" dragConstraints={{ left: 0, right: 0 }} dragElastic={{ left: 0.1, right: 0.6 }}
            onDragEnd={(_, info) => { if (info.offset.x > 90 || info.velocity.x > 500) dismiss(t.id); }}
          >
            {t.kind === 'notice' && t.notice ? <Notice id={t.id} n={t.notice} /> : <Plain t={t} />}
            <span className="mono-toast-drain" style={{ animationDuration: `${t.duration}ms` }} aria-hidden />
          </motion.div>
        ))}
      </AnimatePresence>
    </div>,
    document.body,
  );
}

function Plain({ t }: { t: ToastItem }) {
  const I = ICON[t.kind as 'info'];
  return (
    <div className={`mono-toast ${t.kind}`}>
      <I size={15} strokeWidth={1.8} />
      <span className="mono-toast-msg">{t.message}</span>
      {t.action && <button className="mono-toast-action" onClick={() => { t.action!.onClick(); dismiss(t.id); }}>{t.action.label}</button>}
    </div>
  );
}

function Notice({ id, n }: { id: number; n: NoticeSpec }) {
  const ai = n.accent === 'ai';
  return (
    <div
      className={`mono-notice accent-${n.accent ?? 'default'} ${n.onClick ? 'clickable' : ''}`}
      role={n.onClick ? 'button' : undefined}
      onClick={() => { if (n.onClick) { n.onClick(); dismiss(id); } }}
    >
      <div className="mono-notice-media">
        {n.actorName ? <Avatar userId={n.actorId} name={n.actorName} assetId={n.avatarAssetId} size={34} /> : <span className="mono-notice-icon"><Spark size={16} /></span>}
        {ai && <span className="mono-notice-badge"><Spark size={9} /></span>}
      </div>
      <div className="mono-notice-text">
        <div className="mono-notice-top">
          <span className="mono-notice-title">{n.title}</span>
          {n.agentLabel && <span className="mono-notice-agent">{n.agentLabel}</span>}
        </div>
        <div className="mono-notice-body">{n.body}</div>
      </div>
      <button className="mono-notice-x" aria-label="Dismiss" onClick={(e) => { e.stopPropagation(); dismiss(id); }}><X size={13} /></button>
    </div>
  );
}
