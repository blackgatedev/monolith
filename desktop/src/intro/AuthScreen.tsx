import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AnimatePresence, motion, useAnimate } from 'motion/react';
import { ChevronDown, Eye, EyeOff, HardDrive } from 'lucide-react';
import { BannerArt } from '@/art/BannerArt';
import { Lockup } from '@/art/Wordmark';
import { MonolithMark } from '@/art/MonolithMark';
import { DEFAULT_SERVER_URL, checkServer, createLocalProfile, login, register } from '@/lib/api';
import { isWeb } from '@/lib/bridge';
import './auth.css';

export interface AuthScreenProps {
  /** Called after a session exists (the api functions call setSession) and the exit transition has played. */
  onDone: () => void;
}

type Tab = 'create' | 'signin' | 'offline';
type Reach = 'checking' | 'ok' | 'down';

const EASE = [0.22, 1, 0.36, 1] as const;
const SERVER_KEY = 'monolith.serverUrl';

const TABS: { id: Tab; label: string }[] = [
  { id: 'create', label: 'Create account' },
  { id: 'signin', label: 'Sign in' },
  { id: 'offline', label: 'Offline' },
];

const COPY: Record<Tab, { title: string; sub: string; cta: string; busy: string }> = {
  create: { title: 'Create your account', sub: 'Sync your spaces across devices. Everything keeps working offline.', cta: 'Create account', busy: 'Creating account' },
  signin: { title: 'Welcome back', sub: 'Sign in with your username or email.', cta: 'Sign in', busy: 'Signing in' },
  offline: { title: 'Use monolith offline', sub: 'A local profile. Your notes stay on this device, and you can connect a server later.', cta: 'Continue offline', busy: 'Setting up' },
};

/* ── validation ─────────────────────────────────────────────────────────── */
const USERNAME_RE = /^[a-z0-9_.]{3,32}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function vUsername(v: string) {
  if (!v) return 'Choose a username.';
  if (v.length < 3) return 'At least 3 characters.';
  if (!USERNAME_RE.test(v)) return 'Use lowercase letters, numbers, dots and underscores.';
  return null;
}
const vEmail = (v: string, optional = false) => (!v ? (optional ? null : 'Enter your email.') : EMAIL_RE.test(v) ? null : 'That doesn’t look like an email address.');
const vName = (v: string) => (v.trim() ? null : 'Enter your name.');
const vPassword = (v: string) => (!v ? 'Choose a password.' : v.length < 8 ? 'Use at least 8 characters.' : null);

function strength(pw: string): { score: 0 | 1 | 2 | 3 | 4; label: string } {
  if (!pw) return { score: 0, label: '' };
  let s = 0;
  if (pw.length >= 8) s++;
  if (pw.length >= 12) s++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
  if (/\d/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw)) s++;
  if (pw.length < 8) s = Math.min(s, 1);
  const score = Math.min(4, Math.max(1, s - (s === 5 ? 1 : 0))) as 1 | 2 | 3 | 4;
  return { score, label: pw.length < 8 ? 'Too short' : (['', 'Weak', 'Fair', 'Strong', 'Excellent'] as const)[score] };
}

function errorCode(e: unknown): string {
  const any = e as { code?: unknown; error?: unknown; message?: unknown; name?: unknown } | null;
  const raw = String(any?.code ?? any?.error ?? any?.message ?? '');
  if (/username_taken/.test(raw)) return 'username_taken';
  if (/email_taken/.test(raw)) return 'email_taken';
  if (/invalid_credentials|401/.test(raw)) return 'invalid_credentials';
  if (any?.name === 'TypeError' || /fetch|network|unreachable|ECONN|abort|timeout/i.test(raw)) return 'unreachable';
  return raw || 'unknown';
}

/* ── component ──────────────────────────────────────────────────────────── */
export function AuthScreen({ onDone }: AuthScreenProps) {
  const [tab, setTab] = useState<Tab>('create');
  const [f, setF] = useState({ username: '', email: '', name: '', password: '', login: '', loginPassword: '' });
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ text: string; offline?: boolean } | null>(null);
  const [serverErr, setServerErr] = useState<Partial<Record<'username' | 'email', string>>>({});
  const [leaving, setLeaving] = useState(false);
  const [showPw, setShowPw] = useState(false);

  const [serverOpen, setServerOpen] = useState(!DEFAULT_SERVER_URL);
  const [serverUrl, setServerUrl] = useState(() => {
    try {
      return localStorage.getItem(SERVER_KEY) || DEFAULT_SERVER_URL;
    } catch {
      return DEFAULT_SERVER_URL;
    }
  });
  const [reach, setReach] = useState<Reach>('checking');
  const [cardScope, animateCard] = useAnimate<HTMLDivElement>();
  const formRef = useRef<HTMLFormElement>(null);

  // live reachability, debounced while typing
  useEffect(() => {
    if (tab === 'offline') return;
    let alive = true;
    setReach('checking');
    const id = setTimeout(async () => {
      const ok = await checkServer(serverUrl).catch(() => false);
      if (alive) setReach(ok ? 'ok' : 'down');
    }, 450);
    return () => {
      alive = false;
      clearTimeout(id);
    };
  }, [serverUrl, tab]);

  // focus the first field when switching tabs
  useEffect(() => {
    if (isWeb && matchMedia('(max-width: 760px)').matches) return;
    const id = requestAnimationFrame(() => formRef.current?.querySelector<HTMLInputElement>('input')?.focus());
    return () => cancelAnimationFrame(id);
  }, [tab]);

  const set = (k: keyof typeof f) => (v: string) => {
    setF((p) => ({ ...p, [k]: k === 'username' ? v.toLowerCase().replace(/\s/g, '') : v }));
    if (k === 'username' || k === 'email') setServerErr((p) => ({ ...p, [k]: undefined }));
    if (banner) setBanner(null);
  };
  // validate on blur only once something was typed; empty fields wait for submit
  const blur = (k: keyof typeof f) => () => {
    if (f[k]) setTouched((p) => ({ ...p, [k]: true }));
  };

  const errors = useMemo((): Record<string, string | null> => {
    if (tab === 'create')
      return { username: serverErr.username ?? vUsername(f.username), email: serverErr.email ?? vEmail(f.email), name: vName(f.name), password: vPassword(f.password) };
    if (tab === 'signin') return { login: f.login.trim() ? null : 'Enter your username or email.', loginPassword: f.loginPassword ? null : 'Enter your password.' };
    return { name: vName(f.name), username: vUsername(f.username), email: vEmail(f.email, true) };
  }, [tab, f, serverErr]);
  const show = (k: string) => ((touched[k] || tried) && errors[k]) || null;

  const shake = useCallback(() => {
    if (cardScope.current) void animateCard(cardScope.current, { x: [0, -9, 8, -5, 3, 0] }, { duration: 0.42, ease: 'easeOut' });
  }, [animateCard, cardScope]);

  const finish = () => {
    setLeaving(true);
    setTimeout(onDone, 620);
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    setTried(true);
    if (Object.values(errors).some(Boolean)) {
      shake();
      return;
    }
    setBusy(true);
    setBanner(null);
    const url = serverUrl.trim().replace(/\/+$/, '');
    if (tab !== 'offline' && !url) {
      setServerOpen(true);
      setBanner({ text: 'Enter your Monolith sync server URL, or choose Offline.' });
      setBusy(false);
      return;
    }
    try {
      if (tab === 'create') await register(url, { username: f.username, email: f.email.trim(), name: f.name.trim(), password: f.password });
      else if (tab === 'signin') await login(url, { login: f.login.trim(), password: f.loginPassword });
      else await createLocalProfile({ name: f.name.trim(), username: f.username, email: f.email.trim() });
      try {
        if (tab !== 'offline') localStorage.setItem(SERVER_KEY, url);
      } catch {
        /* storage unavailable: not important */
      }
      finish();
    } catch (err) {
      const code = errorCode(err);
      if (code === 'username_taken') setServerErr({ username: 'That username is taken.' });
      else if (code === 'email_taken') setServerErr({ email: 'An account with this email already exists. Try signing in.' });
      else if (code === 'invalid_credentials') setBanner({ text: 'That username, email or password is incorrect.' });
      else if (code === 'unreachable') {
        setReach('down');
        setBanner({ text: `Can’t reach the server at ${url.replace(/^https?:\/\//, '')}.`, offline: true });
      } else setBanner({ text: 'Something went wrong. Try again in a moment.' });
      shake();
    } finally {
      setBusy(false);
    }
  };

  const goOffline = () => {
    // carry what they typed over to the local profile
    setF((p) => ({ ...p, username: p.username || (p.login.includes('@') ? '' : p.login.toLowerCase()), email: p.email || (p.login.includes('@') ? p.login : '') }));
    setBanner(null);
    setTried(false);
    setTab('offline');
  };

  const pw = strength(f.password);
  const copy = COPY[tab];

  return (
    <div className="mn-auth" data-leaving={leaving || undefined}>
      <div className="mn-auth__bg" aria-hidden>
        <BannerArt preset="monolith" height="100%" feather={false} />
      </div>
      <div className="mn-auth__vignette" aria-hidden />
      <motion.div
        className="mn-auth__flash"
        aria-hidden
        initial={{ opacity: 0 }}
        animate={{ opacity: leaving ? 1 : 0 }}
        transition={{ duration: 0.6, ease: EASE }}
      />

      <header className="mn-auth__top drag-region" data-tauri-drag-region>
        <Lockup size={17} />
      </header>

      <motion.main
        className="mn-auth__center"
        initial={{ opacity: 0, transform: 'translateY(14px) scale(0.985)', filter: 'blur(6px)' }}
        animate={
          leaving
            ? { opacity: 0, transform: 'translateY(-6px) scale(0.955)', filter: 'blur(8px)' }
            : { opacity: 1, transform: 'translateY(0px) scale(1)', filter: 'blur(0px)' }
        }
        transition={{ duration: leaving ? 0.42 : 0.7, ease: EASE, delay: leaving ? 0 : 0.08 }}
      >
        <div ref={cardScope} className="mn-auth__card">
          <div className="mn-auth__card-head">
            <MonolithMark size={22} glow animated />
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={tab}
                initial={{ opacity: 0, transform: 'translateY(4px)' }}
                animate={{ opacity: 1, transform: 'translateY(0px)' }}
                exit={{ opacity: 0, transform: 'translateY(-4px)' }}
                transition={{ duration: 0.18, ease: EASE }}
              >
                <h1 className="mn-auth__title">{copy.title}</h1>
                <p className="mn-auth__sub">{copy.sub}</p>
              </motion.div>
            </AnimatePresence>
          </div>

          <div className="mn-auth__tabs" role="tablist" aria-label="How do you want to start?">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className="mn-auth__tab"
                data-active={tab === t.id || undefined}
                onClick={() => {
                  setTab(t.id);
                  setTried(false);
                  setBanner(null);
                }}
              >
                {tab === t.id && <motion.span layoutId="mn-auth-tab" className="mn-auth__tab-pill" transition={{ type: 'spring', duration: 0.38, bounce: 0.12 }} />}
                <span className="mn-auth__tab-label">{t.label}</span>
              </button>
            ))}
          </div>

          <form ref={formRef} className="mn-auth__form" onSubmit={submit} noValidate>
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.div
                key={tab}
                className="mn-auth__fields"
                initial={{ opacity: 0, filter: 'blur(4px)' }}
                animate={{ opacity: 1, filter: 'blur(0px)' }}
                exit={{ opacity: 0, filter: 'blur(4px)' }}
                transition={{ duration: 0.2, ease: EASE }}
              >
                {tab === 'create' && (
                  <>
                    <div className="mn-auth__row">
                      <Field label="Name" value={f.name} onChange={set('name')} onBlur={blur('name')} error={show('name')} autoComplete="name" placeholder="Ada Lovelace" />
                      <Field label="Username" value={f.username} onChange={set('username')} onBlur={blur('username')} error={show('username')} autoComplete="username" placeholder="ada" prefix="@" />
                    </div>
                    <Field label="Email" type="email" value={f.email} onChange={set('email')} onBlur={blur('email')} error={show('email')} autoComplete="email" placeholder="ada@example.com" />
                    <Field
                      label="Password"
                      type={showPw ? 'text' : 'password'}
                      value={f.password}
                      onChange={set('password')}
                      onBlur={blur('password')}
                      error={show('password')}
                      autoComplete="new-password"
                      placeholder="At least 8 characters"
                      trailing={<PwToggle shown={showPw} onToggle={() => setShowPw((s) => !s)} />}
                      below={<Strength score={pw.score} label={pw.label} />}
                    />
                  </>
                )}
                {tab === 'signin' && (
                  <>
                    <Field label="Username or email" value={f.login} onChange={set('login')} onBlur={blur('login')} error={show('login')} autoComplete="username" placeholder="ada or ada@example.com" />
                    <Field
                      label="Password"
                      type={showPw ? 'text' : 'password'}
                      value={f.loginPassword}
                      onChange={set('loginPassword')}
                      onBlur={blur('loginPassword')}
                      error={show('loginPassword')}
                      autoComplete="current-password"
                      trailing={<PwToggle shown={showPw} onToggle={() => setShowPw((s) => !s)} />}
                    />
                  </>
                )}
                {tab === 'offline' && (
                  <>
                    <div className="mn-auth__row">
                      <Field label="Name" value={f.name} onChange={set('name')} onBlur={blur('name')} error={show('name')} autoComplete="name" placeholder="Ada Lovelace" />
                      <Field label="Username" value={f.username} onChange={set('username')} onBlur={blur('username')} error={show('username')} autoComplete="username" placeholder="ada" prefix="@" />
                    </div>
                    <Field label="Email" hint="Optional" type="email" value={f.email} onChange={set('email')} onBlur={blur('email')} error={show('email')} autoComplete="email" placeholder="ada@example.com" />
                    <p className="mn-auth__note">
                      <HardDrive size={14} strokeWidth={1.75} aria-hidden />
                      Data stays on this device. Nothing is sent anywhere.
                    </p>
                  </>
                )}
              </motion.div>
            </AnimatePresence>

            {tab !== 'offline' && (
              <div className="mn-auth__server" data-open={serverOpen || undefined}>
                <button type="button" className="mn-auth__server-toggle" onClick={() => setServerOpen((o) => !o)} aria-expanded={serverOpen}>
                  <span className="mn-auth__dot" data-state={reach} aria-hidden />
                  <span className="mn-auth__server-label">Server</span>
                  <span className="mn-auth__server-url">{serverUrl.replace(/^https?:\/\//, '') || 'Not set'}</span>
                  <span className="mn-auth__server-state">{reach === 'checking' ? 'Checking' : reach === 'ok' ? 'Reachable' : 'Unreachable'}</span>
                  <ChevronDown size={14} className="mn-auth__chev" aria-hidden />
                </button>
                <AnimatePresence initial={false}>
                  {serverOpen && (
                    <motion.div
                      className="mn-auth__server-body"
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.22, ease: EASE }}
                    >
                      <div className="mn-auth__server-inner">
                        <input
                          className="mn-auth__input"
                          value={serverUrl}
                          onChange={(e) => setServerUrl(e.target.value)}
                          spellCheck={false}
                          {...LITERAL}
                          inputMode="url"
                          aria-label="Server URL"
                          placeholder={DEFAULT_SERVER_URL || 'https://notes.example.com'}
                        />
                        {serverUrl !== DEFAULT_SERVER_URL && (
                          <button type="button" className="mn-auth__link" onClick={() => setServerUrl(DEFAULT_SERVER_URL)}>
                            Reset
                          </button>
                        )}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            )}

            <AnimatePresence initial={false}>
              {banner && (
                <motion.div
                  className="mn-auth__banner"
                  role="alert"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.22, ease: EASE }}
                >
                  <div className="mn-auth__banner-inner">
                    <span>{banner.text}</span>
                    {banner.offline && (
                      <button type="button" className="mn-auth__link" onClick={goOffline}>
                        Continue offline
                      </button>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <button type="submit" className="mn-auth__submit" disabled={busy} data-busy={busy || undefined}>
              <span className="mn-auth__submit-label">{busy ? copy.busy : copy.cta}</span>
              {busy && <span className="mn-auth__submit-sheen" aria-hidden />}
            </button>
          </form>
        </div>

        <p className="mn-auth__foot">
          {tab === 'offline' ? (
            <>
              Have an account?{' '}
              <button type="button" className="mn-auth__link" onClick={() => setTab('signin')}>
                Sign in
              </button>
            </>
          ) : (
            <>Local-first: notes are saved on this device before they sync.</>
          )}
        </p>
      </motion.main>
    </div>
  );
}

/* ── pieces ─────────────────────────────────────────────────────────────── */

/**
 * For text that must arrive exactly as typed (a username, an email, a server address): a phone
 * keyboard would otherwise capitalise the first letter and "correct" the rest.
 */
const LITERAL = { autoCapitalize: 'none', autoCorrect: 'off' } as const;

function Field(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  error?: string | null;
  type?: string;
  autoComplete?: string;
  placeholder?: string;
  prefix?: string;
  hint?: string;
  trailing?: ReactNode;
  below?: ReactNode;
}) {
  const id = useId();
  const err = props.error;
  return (
    <div className="mn-auth__field" data-invalid={err ? true : undefined}>
      <label className="mn-auth__label" htmlFor={id}>
        {props.label}
        {props.hint && <span className="mn-auth__hint">{props.hint}</span>}
      </label>
      <div className="mn-auth__control">
        {props.prefix && <span className="mn-auth__prefix">{props.prefix}</span>}
        <input
          id={id}
          className="mn-auth__input"
          type={props.type ?? 'text'}
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          onBlur={props.onBlur}
          autoComplete={props.autoComplete}
          placeholder={props.placeholder}
          spellCheck={false}
          {...(props.autoComplete === 'username' || props.autoComplete === 'email' ? LITERAL : null)}
          aria-invalid={!!err}
          aria-describedby={err ? `${id}-err` : undefined}
          data-prefixed={props.prefix ? true : undefined}
          data-trailing={props.trailing ? true : undefined}
        />
        {props.trailing}
      </div>
      {props.below}
      <AnimatePresence initial={false}>
        {err && (
          <motion.p
            id={`${id}-err`}
            className="mn-auth__err"
            initial={{ opacity: 0, height: 0, transform: 'translateY(-3px)' }}
            animate={{ opacity: 1, height: 'auto', transform: 'translateY(0px)' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18, ease: EASE }}
          >
            {err}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}

function PwToggle({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="mn-auth__eye" onClick={onToggle} aria-label={shown ? 'Hide password' : 'Show password'} title={shown ? 'Hide password' : 'Show password'}>
      {shown ? <EyeOff size={15} strokeWidth={1.75} /> : <Eye size={15} strokeWidth={1.75} />}
    </button>
  );
}

function Strength({ score, label }: { score: number; label: string }) {
  return (
    <div className="mn-auth__strength" data-score={score} aria-live="polite">
      <div className="mn-auth__bars" aria-hidden>
        {[1, 2, 3, 4].map((i) => (
          <span key={i} data-on={score >= i || undefined} />
        ))}
      </div>
      <span className="mn-auth__strength-label">{label}</span>
    </div>
  );
}
