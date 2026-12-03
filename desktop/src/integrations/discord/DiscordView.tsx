// The Discord route. The official Discord app runs hidden; this view shows Monolith's own client built from
// what that app loads. The real app is revealed over the stage only for sign-in, challenges (captcha,
// verification), "Show in Discord", calls (video/screen share) and when an action couldn't be completed.
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, ArrowLeft, Eye, Loader2, ShieldCheck } from 'lucide-react';
import { isTauri } from '@/lib/bridge';
import { openSettings } from '@/store';
import { FeatureGate } from '@/app/FeatureGate';
import { DiscordIcon } from './icon';
import { useDiscord } from './state';
import { attachStage, startDiscord } from './controller';
import { setReveal, useDc } from './client/store';
import { Main } from './client/Main';
import { Lightbox } from './client/Lightbox';
import './discord.css';

const EASE = [0.22, 1, 0.36, 1] as const;

export default function DiscordView() {
  return (
    <FeatureGate feature="discord" title="Discord">
      <View />
    </FeatureGate>
  );
}

function View() {
  const enabled = useDiscord((s) => s.prefs.enabled);
  useEffect(() => { if (enabled) void startDiscord(); }, [enabled]);
  const status = useDc((s) => s.status);
  const ready = useDc((s) => s.ready);
  const reveal = useDc((s) => s.reveal);
  const preview = useDc((s) => s.preview);

  if (!enabled) {
    return (
      <div className="dsc"><div className="dsc-empty">
        <span className="dsc-mark"><DiscordIcon size={22} /></span>
        <h2>Discord is turned off</h2>
        <p>Turn it back on in Settings → Integrations.</p>
        <button className="dsc-btn" onClick={() => openSettings('integrations')}>Open settings</button>
      </div></div>
    );
  }

  const revealed = isTauri && (reveal || status.needsLogin);
  return (
    <div className="dsc">
      {revealed ? <RealApp mode={status.needsLogin ? 'login' : reveal!} /> : ready ? <Main /> : <Connecting />}
      {preview && <span className="dsc-preview" title="Browser preview: fictional data, no Discord connection">Preview data</span>}
      <ActionError />
      <Lightbox />
    </div>
  );
}

function Connecting() {
  const created = useDc((s) => s.status.created);
  const slow = useSlow(9000);
  return (
    <div className="dsc-loading">
      <motion.span className="dsc-mark big" initial={{ scale: 0.92, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 0.56, ease: EASE }}>
        <DiscordIcon size={30} /><span className="dsc-ring" />
      </motion.span>
      <div className="dsc-loading-text">{created ? 'Connecting to Discord…' : 'Starting Discord…'}</div>
      <div className="dsc-loading-sub">Monolith shows your Discord in its own interface by reading what the official Discord app loads.</div>
      {slow && isTauri && <button className="dsc-btn ghost sm" onClick={() => setReveal('manual')}><Eye size={13} />Show Discord</button>}
    </div>
  );
}

function useSlow(ms: number) {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(true), ms); return () => clearTimeout(t); }, [ms]);
  return slow;
}

const COPY: Record<string, { title: string; sub: string }> = {
  login: { title: 'Sign in to Discord', sub: 'This is the official Discord sign-in (QR code or email, 2FA and captchas work as usual). Once you’re in, Monolith switches to its own interface.' },
  manual: { title: 'Official Discord app', sub: 'You’re looking at the real Discord app. Anything you do here is done by Discord itself.' },
  call: { title: 'Call', sub: 'Video, screen share and call controls from the official Discord app.' },
  error: { title: 'Finish this in Discord', sub: 'Monolith couldn’t complete that action. You can do it here in the official app.' },
};

function RealApp({ mode }: { mode: string }) {
  const stage = useRef<HTMLDivElement>(null);
  const ready = useDc((s) => s.ready);
  useEffect(() => { attachStage(stage.current); return () => attachStage(null); }, []);
  const c = COPY[mode] ?? COPY.manual!;
  return (
    <>
      <header className="dsc-head real">
        <div className="dsc-title">
          {mode === 'login' ? <ShieldCheck size={16} strokeWidth={1.7} /> : <DiscordIcon size={16} />}
          <h1>{c.title}</h1>
          <span className="dsc-topic">{c.sub}</span>
        </div>
        {mode !== 'login' && ready && (
          <div className="dsc-tools">
            <button className="dsc-btn sm" onClick={() => setReveal(null)}><ArrowLeft size={13} />Back to Monolith view</button>
          </div>
        )}
      </header>
      <div className="dsc-stage" ref={stage}>
        <div className="dsc-loading"><Loader2 size={18} className="dsc-spin" /><div className="dsc-loading-sub">Opening Discord…</div></div>
      </div>
    </>
  );
}

function ActionError() {
  const err = useDc((s) => s.actionError);
  useEffect(() => {
    if (!err) return;
    const t = setTimeout(() => useDc.setState({ actionError: null }), 8000);
    return () => clearTimeout(t);
  }, [err]);
  return (
    <AnimatePresence>
      {err && (
        <motion.div className="dsc-err" role="status" initial={{ opacity: 0, transform: 'translateY(8px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} exit={{ opacity: 0 }} transition={{ duration: 0.2, ease: EASE }}>
          <AlertCircle size={14} strokeWidth={1.8} />
          <span>{err.text}</span>
          {isTauri && <button onClick={() => { useDc.setState({ actionError: null }); setReveal('error'); }}>Open in Discord</button>}
          <button onClick={() => useDc.setState({ actionError: null })} aria-label="Dismiss">Dismiss</button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
