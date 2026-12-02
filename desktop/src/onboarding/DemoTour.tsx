// Tour overlay: welcome bloom, fake cursor, spotlight, caption chip, controls, progress hairline, outro card.
// Mounted once (App). Renders nothing unless a tour is running.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, ChevronLeft, ChevronRight, LayoutTemplate, Pause, Play, Building2, Compass } from 'lucide-react';
import { setUi } from '@/store';
import { registerCursor, sceneProgress, useTour, type Note, type Rect, type Side } from './engine';
import { endDemoTour, goToScene, togglePause } from './tour';
import './tour.css';

const EASE = [0.22, 1, 0.36, 1] as const;
const STAR = 'M0 -1 C 0.07 -0.3, 0.3 -0.07, 1 0 C 0.3 0.07, 0.07 0.3, 0 1 C -0.07 0.3, -0.3 0.07, -1 0 C -0.3 -0.07, -0.07 -0.3, 0 -1 Z';

export function DemoTour() {
  const running = useTour((s) => s.running);
  if (!running) return null;
  return createPortal(<Overlay />, document.body);
}

function Overlay() {
  const closing = useTour((s) => s.closing);
  const outro = useTour((s) => s.outro);
  return (
    <div className={`tour-root ${closing ? 'closing' : ''}`} aria-live="polite">
      <div className="tour-catch" />
      <Spotlight />
      <Notes />
      <Welcome />
      <Cursor />
      <Keycap />
      <CaptionChip />
      {!outro && <Controls />}
      <Hairline />
      <AnimatePresence>{outro && !closing && <Outro key="outro" />}</AnimatePresence>
    </div>
  );
}

// ── Welcome bloom ───────────────────────────────────────────────────────────
function Welcome() {
  const text = useTour((s) => s.welcome);
  const words = text?.split(' ') ?? [];
  return (
    <AnimatePresence>
      {text && (
        <motion.div key="welcome" className="tour-welcome" initial={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.9, ease: EASE } }}>
          <motion.div className="tour-bloom-glow" initial={{ opacity: 0, transform: 'scale(0.4)' }} animate={{ opacity: [0, 0.55, 0.32], transform: 'scale(1)' }} transition={{ duration: 2.2, ease: EASE, times: [0, 0.45, 1] }} />
          <motion.svg className="tour-bloom-star" viewBox="-1.05 -1.05 2.1 2.1" aria-hidden
            initial={{ opacity: 0, transform: 'scale(0.55) rotate(-30deg)', filter: 'blur(10px)' }}
            animate={{ opacity: 1, transform: 'scale(1) rotate(0deg)', filter: 'blur(0px)' }}
            exit={{ opacity: 0, transform: 'scale(1.08) rotate(8deg)', transition: { duration: 0.7, ease: EASE } }}
            transition={{ duration: 1.3, ease: EASE }}>
            <path d={STAR} fill="currentColor" />
          </motion.svg>
          <h1 className="tour-welcome-text">
            {words.map((w, i) => (
              <motion.span key={i} initial={{ opacity: 0, filter: 'blur(8px)', transform: 'translateY(8px)' }} animate={{ opacity: 1, filter: 'blur(0px)', transform: 'translateY(0px)' }}
                transition={{ duration: 0.7, ease: EASE, delay: 0.55 + i * 0.08 }}>{w}{i < words.length - 1 ? ' ' : ''}</motion.span>
            ))}
          </h1>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// ── Cursor ──────────────────────────────────────────────────────────────────
function Cursor() {
  const ref = useRef<HTMLDivElement>(null);
  const ripples = useRef<HTMLDivElement>(null);
  const { visible, mode } = useTour((s) => s.cursor);
  useLayoutEffect(() => { registerCursor(ref.current, ripples.current); return () => registerCursor(null, null); }, []);
  return (
    <>
      <div className="tour-ripples" ref={ripples} />
      <div className={`tour-cursor ${visible ? 'on' : ''}`} ref={ref} aria-hidden>
        <div className="tour-cursor-glyph">
          {mode === 'text' ? (
            <svg width="22" height="26" viewBox="0 0 22 26" className="tour-ibeam"><path d="M7 3h3.2c.6 0 .8.3.8.8v18.4c0 .5-.2.8-.8.8H7M15 3h-3.2c-.6 0-.8.3-.8.8v18.4c0 .5.2.8.8.8H15" fill="none" stroke="#0a0a0a" strokeWidth="3.4" strokeLinecap="round" /><path d="M7 3h3.2c.6 0 .8.3.8.8v18.4c0 .5-.2.8-.8.8H7M15 3h-3.2c-.6 0-.8.3-.8.8v18.4c0 .5.2.8.8.8H15" fill="none" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" /></svg>
          ) : (
            <svg width="24" height="26" viewBox="0 0 24 26"><path d="M3.2 2.4 19.6 13.9c.6.4.4 1.3-.3 1.4l-6.4 1-3.4 5.7c-.4.6-1.3.5-1.5-.2L2 3.3c-.2-.7.6-1.3 1.2-.9Z" fill="#fafafa" stroke="#0a0a0a" strokeWidth="1.3" strokeLinejoin="round" /></svg>
          )}
        </div>
      </div>
    </>
  );
}

// ── Spotlight: a rounded cutout whose huge box-shadow dims everything else. Moves with FLIP
// (translate + scale), so it animates on the compositor with no per-frame repaint.
function Spotlight() {
  const spot = useTour((s) => s.spot);
  const ref = useRef<HTMLDivElement>(null);
  const prev = useRef<Rect | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!spot) { el.classList.remove('on'); return; }
    const p = prev.current;
    const wasOn = el.classList.contains('on');
    el.style.transition = 'none';
    el.style.width = `${spot.w}px`;
    el.style.height = `${spot.h}px`;
    if (p && wasOn) el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) scale(${p.w / spot.w}, ${p.h / spot.h})`;
    else el.style.transform = `translate3d(${spot.x}px, ${spot.y}px, 0)`;
    void el.offsetWidth;
    el.style.transition = '';
    el.style.transform = `translate3d(${spot.x}px, ${spot.y}px, 0)`;
    if (!wasOn) el.classList.add('on');
    prev.current = spot;
  }, [spot]);
  return <div ref={ref} className="tour-spot" />;
}

// ── Callout annotations: glass label + thin leader line to the feature ──────
function Notes() {
  const notes = useTour((s) => s.notes);
  return <AnimatePresence>{notes.map((n) => <NoteView key={n.id} n={n} />)}</AnimatePresence>;
}

function NoteView({ n }: { n: Note }) {
  const W = innerWidth, H = innerHeight, GAP = 44, r = n.rect;
  let side: Side = n.side;
  if (side === 'top' && r.y < 120) side = 'bottom';
  else if (side === 'bottom' && r.y + r.h > H - 150) side = 'top';
  else if (side === 'right' && r.x + r.w > W - 330) side = 'left';
  else if (side === 'left' && r.x < 330) side = 'right';
  const vertical = side === 'top' || side === 'bottom';
  const ax = side === 'left' ? r.x : side === 'right' ? r.x + r.w : r.x + r.w / 2;
  const ay = side === 'top' ? r.y : side === 'bottom' ? r.y + r.h : r.y + r.h / 2;
  const line: React.CSSProperties = vertical
    ? { left: ax - 0.5, top: side === 'top' ? ay - GAP : ay, width: 1, height: GAP, transformOrigin: side === 'top' ? '50% 100%' : '50% 0' }
    : { left: side === 'left' ? ax - GAP : ax, top: ay - 0.5, width: GAP, height: 1, transformOrigin: side === 'left' ? '100% 50%' : '0 50%' };
  const chipX = vertical ? Math.min(W - 170, Math.max(170, ax)) : side === 'left' ? ax - GAP : ax + GAP;
  const chipY = vertical ? (side === 'top' ? ay - GAP : ay + GAP) : Math.min(H - 60, Math.max(60, ay));
  const base = side === 'top' ? 'translate(-50%, -100%)' : side === 'bottom' ? 'translate(-50%, 0)' : side === 'left' ? 'translate(-100%, -50%)' : 'translate(0, -50%)';
  const nudge = side === 'top' ? 'translateY(-6px)' : side === 'bottom' ? 'translateY(6px)' : side === 'left' ? 'translateX(-6px)' : 'translateX(6px)';
  return (
    <>
      <motion.span className="tour-note-dot" style={{ left: ax - 3, top: ay - 3 }} initial={{ opacity: 0, transform: 'scale(0.4)' }} animate={{ opacity: 1, transform: 'scale(1)' }} exit={{ opacity: 0, transition: { duration: 0.15 } }} transition={{ duration: 0.3, ease: EASE }} />
      <motion.span className="tour-note-line" style={line} initial={{ opacity: 0, transform: vertical ? 'scaleY(0)' : 'scaleX(0)' }} animate={{ opacity: 1, transform: vertical ? 'scaleY(1)' : 'scaleX(1)' }} exit={{ opacity: 0, transition: { duration: 0.15 } }} transition={{ duration: 0.36, ease: EASE, delay: 0.05 }} />
      <motion.div className="tour-note" style={{ left: chipX, top: chipY }}
        initial={{ opacity: 0, filter: 'blur(6px)', transform: `${base} ${nudge}` }} animate={{ opacity: 1, filter: 'blur(0px)', transform: `${base} translate(0px, 0px)` }}
        exit={{ opacity: 0, filter: 'blur(4px)', transition: { duration: 0.18 } }} transition={{ duration: 0.42, ease: EASE, delay: 0.22 }}>
        <div className="tour-note-label">{n.label}</div>
        {n.sub && <div className="tour-note-sub">{n.sub}</div>}
      </motion.div>
    </>
  );
}

// ── Caption chip ────────────────────────────────────────────────────────────
function CaptionChip() {
  const cap = useTour((s) => s.caption);
  const scene = useTour((s) => s.scene);
  const total = useTour((s) => s.total);
  const raised = useTour((s) => s.raised);
  const paused = useTour((s) => s.paused);
  return (
    <AnimatePresence>
      {cap && (
        <motion.div key="cap" className={`tour-caption tour-ui ${raised ? 'raised' : ''}`}
          initial={{ opacity: 0, transform: 'translate(-50%, 14px) scale(0.98)' }} animate={{ opacity: 1, transform: 'translate(-50%, 0px) scale(1)' }}
          exit={{ opacity: 0, transform: 'translate(-50%, 8px) scale(0.98)', transition: { duration: 0.2 } }} transition={{ duration: 0.5, ease: EASE }}>
          <svg className={`tour-caption-star ${paused ? '' : 'live'}`} viewBox="-1.05 -1.05 2.1 2.1" aria-hidden><path d={STAR} fill="currentColor" /></svg>
          <div className="tour-caption-text">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.div key={cap.key} className="tour-caption-lines"
                initial={{ opacity: 0, filter: 'blur(6px)', transform: 'translateY(6px)' }} animate={{ opacity: 1, filter: 'blur(0px)', transform: 'translateY(0px)' }}
                exit={{ opacity: 0, filter: 'blur(4px)', transform: 'translateY(-4px)', transition: { duration: 0.16 } }} transition={{ duration: 0.42, ease: EASE }}>
                <div className="tour-caption-title">{cap.title}</div>
                <div className="tour-caption-body">{cap.body}</div>
              </motion.div>
            </AnimatePresence>
          </div>
          <div className="tour-dots" aria-label={`Step ${scene + 1} of ${total}`}>
            {Array.from({ length: total - 1 }, (_, i) => <span key={i} className={`tour-dot ${i === scene ? 'cur' : i < scene ? 'done' : ''}`} />)}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function Keycap() {
  const k = useTour((s) => s.keycap);
  return (
    <AnimatePresence>
      {k && (
        <motion.div key={k} className="tour-keycap" initial={{ opacity: 0, transform: 'translate(-50%, 8px) scale(0.96)' }} animate={{ opacity: 1, transform: 'translate(-50%, 0px) scale(1)' }}
          exit={{ opacity: 0, transform: 'translate(-50%, -6px) scale(0.98)', transition: { duration: 0.18 } }} transition={{ duration: 0.3, ease: EASE }}>
          {k.split(' ').map((x, i) => <kbd key={i} style={{ animationDelay: `${120 + i * 140}ms` }}>{x}</kbd>)}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// ── Controls + hairline ─────────────────────────────────────────────────────
function Controls() {
  const paused = useTour((s) => s.paused);
  const scene = useTour((s) => s.scene);
  const total = useTour((s) => s.total);
  return (
    <motion.div className="tour-controls tour-ui" initial={{ opacity: 0, transform: 'translateY(-6px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} transition={{ duration: 0.4, ease: EASE, delay: 0.2 }}>
      <button className="tour-btn" onClick={() => goToScene(scene - 1)} disabled={scene === 0} aria-label="Previous step" title="Previous (←)"><ChevronLeft size={15} strokeWidth={1.8} /></button>
      <button className="tour-btn" onClick={togglePause} aria-label={paused ? 'Play' : 'Pause'} title={paused ? 'Play (Space)' : 'Pause (Space)'}>
        {paused ? <Play size={13} strokeWidth={2} /> : <Pause size={13} strokeWidth={2} />}
      </button>
      <button className="tour-btn" onClick={() => goToScene(scene + 1)} disabled={scene >= total - 1} aria-label="Next step" title="Next (→)"><ChevronRight size={15} strokeWidth={1.8} /></button>
      <span className="tour-sep" />
      <button className="tour-skip" onClick={() => void endDemoTour()}>Skip tour <kbd>Esc</kbd></button>
    </motion.div>
  );
}

function Hairline() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let id = 0;
    const loop = () => {
      const s = useTour.getState();
      const steps = s.total - 1; // the outro is not a timed step
      const p = s.outro ? 1 : Math.min(1, (s.scene + sceneProgress()) / steps);
      if (ref.current) ref.current.style.transform = `scaleX(${p})`;
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, []);
  return <div className="tour-hairline"><div ref={ref} /></div>;
}

// ── Outro ───────────────────────────────────────────────────────────────────
const templatesModule = import.meta.glob('/src/templates/index.{ts,tsx}');
async function openTemplates() {
  const load = Object.values(templatesModule)[0];
  if (!load) return false;
  try {
    const m = (await load()) as { openTemplateGallery?: () => void };
    if (typeof m.openTemplateGallery !== 'function') return false;
    m.openTemplateGallery();
    return true;
  } catch (e) { console.error('[tour] template gallery unavailable', e); return false; }
}

function Outro() {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => { const t = setTimeout(() => first.current?.focus({ preventScroll: true }), 450); return () => clearTimeout(t); }, []);
  return (
    <motion.div className="tour-outro-wrap tour-ui" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.2 } }} transition={{ duration: 0.4 }}>
      <motion.div className="tour-outro" role="dialog" aria-label="Your turn"
        initial={{ opacity: 0, transform: 'translateY(16px) scale(0.97)', filter: 'blur(6px)' }} animate={{ opacity: 1, transform: 'translateY(0px) scale(1)', filter: 'blur(0px)' }}
        transition={{ duration: 0.56, ease: EASE }}>
        <svg className="tour-outro-star" viewBox="-1.05 -1.05 2.1 2.1" aria-hidden><path d={STAR} fill="currentColor" /></svg>
        <h2>Your turn.</h2>
        <p>That was a sandbox: nothing from the tour was saved. Start with a template, set up your team, or just look around.</p>
        <div className="tour-outro-actions">
          <button ref={first} className="tour-act primary" onClick={() => void endDemoTour(async () => { if (!(await openTemplates())) setUi({ searchOpen: true, paletteMode: 'all' }); })}>
            <LayoutTemplate size={15} strokeWidth={1.8} /> Start from a template <ArrowRight size={14} className="tour-act-arrow" />
          </button>
          <button className="tour-act" onClick={() => void endDemoTour(() => setUi({ createWorkspaceOpen: true }))}><Building2 size={15} strokeWidth={1.8} /> Create a workspace</button>
          <button className="tour-act ghost" onClick={() => void endDemoTour()}><Compass size={15} strokeWidth={1.8} /> Explore on my own</button>
        </div>
        <button className="tour-replay" onClick={() => goToScene(0)}>Watch again</button>
      </motion.div>
    </motion.div>
  );
}
