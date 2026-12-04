// Local fallbacks used until/unless the intro agent's <Intro>/<AuthScreen> are available.
import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { createLocalProfile, DEFAULT_SERVER_URL, login } from '@/lib/api';
import { Button } from '@/ui/Button';
import { Mark, WordmarkText } from './external';

export function FallbackIntro({ onDone, short }: { onDone: () => void; short?: boolean }) {
  useEffect(() => {
    const t = setTimeout(onDone, short ? 600 : 1400);
    return () => clearTimeout(t);
  }, [onDone, short]);
  return (
    <div className="boot-intro">
      <motion.div
        initial={{ opacity: 0, scale: 0.92, filter: 'blur(8px)' }}
        animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
        transition={{ duration: short ? 0.35 : 0.8, ease: [0.22, 1, 0.36, 1] }}
        className="boot-lockup"
      >
        <Mark size={38} glow />
        <WordmarkText size={30} />
      </motion.div>
    </div>
  );
}

export function FallbackAuth({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<'local' | 'signin'>('local');
  const [name, setName] = useState('');
  const [loginId, setLoginId] = useState('');
  const [pw, setPw] = useState('');
  const [server, setServer] = useState(DEFAULT_SERVER_URL);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      if (mode === 'local') {
        const n = name.trim() || 'Me';
        await createLocalProfile({ name: n, username: n.toLowerCase().replace(/[^a-z0-9_.]/g, '') || 'me', email: '' });
      } else {
        await login(server, { login: loginId, password: pw });
      }
      onDone();
    } catch (e2) {
      const code = (e2 as { code?: string }).code;
      setErr(code === 'invalid_credentials' ? 'That username or password is wrong.' : code === 'network' ? 'Can’t reach the server. Check the URL or continue offline.' : 'Something went wrong. Try again.');
    } finally { setBusy(false); }
  };

  return (
    <div className="boot-auth">
      <motion.form
        onSubmit={submit} className="boot-auth-card"
        initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="boot-lockup small"><Mark size={22} /><WordmarkText size={20} /></div>
        <h1>{mode === 'local' ? 'Make it yours.' : 'Welcome back.'}</h1>
        <p>{mode === 'local' ? 'Everything stays on this device. You can connect a server later.' : 'Sign in to sync your cloud spaces.'}</p>
        {mode === 'local' ? (
          <input className="mono-input" autoFocus placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} />
        ) : (
          <>
            <input className="mono-input" placeholder="Server URL" value={server} onChange={(e) => setServer(e.target.value)} spellCheck={false} autoCapitalize="none" autoCorrect="off" inputMode="url" />
            <input className="mono-input" autoFocus placeholder="Username or email" value={loginId} onChange={(e) => setLoginId(e.target.value)} spellCheck={false} autoCapitalize="none" autoCorrect="off" autoComplete="username" />
            <input className="mono-input" type="password" placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} />
          </>
        )}
        {err && <div className="boot-err">{err}</div>}
        <Button variant="primary" size="lg" type="submit" loading={busy}>{mode === 'local' ? 'Continue offline' : 'Sign in'}</Button>
        <button type="button" className="boot-switch" onClick={() => { setMode(mode === 'local' ? 'signin' : 'local'); setErr(null); }}>
          {mode === 'local' ? 'I have an account' : 'Use Monolith offline instead'}
        </button>
      </motion.form>
    </div>
  );
}
