// Titlebar update chip + popover, Settings → About updates block, and the "Updated to vX" toast.
// Owner: core agent (logic in @/lib/updater).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { bridge, isTauri } from '@/lib/bridge';
import {
  RELEASES_URL, checkNow, consumeJustUpdated, dismiss, download, installAndRestart, setAutoDownload, startUpdater, useUpdater,
} from '@/lib/updater';
import { Popover } from '@/ui/Popover';
import { Spark } from '@/ui/Spark';
import { Switch } from '@/ui/Switch';
import { Button } from '@/ui/Button';
import { Tooltip } from '@/ui/Tooltip';
import { toast } from '@/ui/Toast';
import './update.css';

// ── Tiny markdown (release notes): headings, bullets, paragraphs, **bold**, `code`, [links](url).
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith('**')) out.push(<strong key={`${key}-${i++}`}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith('`')) out.push(<code key={`${key}-${i++}`}>{t.slice(1, -1)}</code>);
    else {
      const lm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(t);
      const href = lm?.[2] ?? '';
      out.push(
        <a key={`${key}-${i++}`} href={href} onClick={(e) => { e.preventDefault(); if (/^https?:/.test(href)) void bridge.win.openExternal(href); }}>
          {lm?.[1] ?? t}
        </a>,
      );
    }
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) blocks.push(<ul key={`ul${blocks.length}`}>{list.map((l, i) => <li key={i}>{inline(l, `li${blocks.length}-${i}`)}</li>)}</ul>);
    list = [];
  };
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    const bullet = /^[-*+]\s+(.*)$/.exec(line);
    if (bullet) { list.push(bullet[1] ?? ''); continue; }
    flush();
    if (!line) continue;
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) blocks.push(<div key={`h${blocks.length}`} className="upd-md-h">{inline(h[2] ?? '', `h${blocks.length}`)}</div>);
    else blocks.push(<p key={`p${blocks.length}`}>{inline(line, `p${blocks.length}`)}</p>);
  }
  flush();
  return <div className="upd-md selectable">{blocks.length ? blocks : <p className="upd-md-empty">Bug fixes and improvements.</p>}</div>;
}

function Ring({ value }: { value: number }) {
  const r = 6;
  const c = 2 * Math.PI * r;
  return (
    <svg className="upd-ring" width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <circle cx="8" cy="8" r={r} className="upd-ring-track" />
      <circle cx="8" cy="8" r={r} className="upd-ring-fill" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0.04, value))} />
    </svg>
  );
}

function UpdatePanel({ onLater }: { onLater: () => void }) {
  const { version, notes, status, current, error } = useUpdater();
  return (
    <div className="upd-panel">
      <div className="upd-head">
        <span className="upd-spark"><Spark size={14} pulse /></span>
        <div>
          <div className="upd-title">Monolith {version}</div>
          <div className="upd-sub">You have {current || 'an older version'}</div>
        </div>
      </div>
      <div className="upd-notes"><Markdown text={notes} /></div>
      {error && <div className="upd-err">{error}</div>}
      <div className="upd-actions">
        <button className="upd-btn ghost" onClick={onLater}>Later</button>
        <button
          className="upd-btn primary"
          disabled={status === 'installing' || status === 'downloading'}
          onClick={() => void installAndRestart()}
        >
          {status === 'installing' ? 'Restarting…' : status === 'downloading' ? 'Downloading…' : 'Restart to update'}
        </button>
      </div>
      <div className="upd-foot">Your notes are synced and backed up before the update.</div>
    </div>
  );
}

/** Titlebar chip (next to the sync pill). Also boots the updater and the post-update toast. */
export function UpdateChip() {
  const { status, version, progress, dismissed } = useUpdater();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isTauri) return;
    const stop = startUpdater(); // no-op when App already started it
    void consumeJustUpdated().then((u) => {
      if (!u) return;
      toast.success(`Updated to v${u.version}`, {
        duration: 8000,
        action: { label: 'What’s new', onClick: () => void bridge.win.openExternal(`${RELEASES_URL}/tag/v${u.version}`) },
      });
    });
    return stop;
  }, []);

  const visible = (status === 'downloading' || status === 'ready' || status === 'installing') && version !== dismissed;
  return (
    <>
      <AnimatePresence initial={false}>
        {visible && (
          <motion.span
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.9 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            style={{ display: 'inline-flex' }}
          >
            <Tooltip content={status === 'downloading' ? `Downloading update · ${Math.round(progress * 100)}%` : `Monolith ${version} is ready`}>
              <button ref={ref} className={`upd-chip s-${status}`} onClick={() => setOpen((o) => !o)} aria-label="Update ready">
                {status === 'downloading' ? <Ring value={progress} /> : <Spark size={12} pulse />}
                {status !== 'downloading' && <span>{status === 'installing' ? 'Updating…' : 'Update ready'}</span>}
              </button>
            </Tooltip>
          </motion.span>
        )}
      </AnimatePresence>
      <Popover open={open && visible} onClose={() => setOpen(false)} anchor={ref.current} placement="bottom-end" width={340} className="upd-pop">
        <UpdatePanel onLater={() => { setOpen(false); dismiss(version); }} />
      </Popover>
    </>
  );
}

/** Settings → About: version, check button with result states, auto-download switch, releases link. */
export function AboutUpdates() {
  const { status, version, current, progress, error, autoDownload, lastChecked } = useUpdater();
  if (!isTauri) return <div className="upd-about"><div className="upd-about-row"><span>Updates are available in the desktop app.</span></div></div>;
  const line = {
    idle: lastChecked ? 'Up to date' : 'Not checked yet',
    checking: 'Checking for updates…',
    upToDate: `You’re on the latest version (${current}).`,
    available: `Version ${version} is available.`,
    downloading: `Downloading ${version} · ${Math.round(progress * 100)}%`,
    ready: `Version ${version} is ready. Restart to finish.`,
    installing: 'Installing…',
    error: error ?? 'Couldn’t check for updates.',
  }[status];
  return (
    <div className="upd-about">
      <div className="upd-about-row">
        <div className="upd-about-text">
          <div className="upd-about-title">{status === 'downloading' ? <Ring value={progress} /> : <Spark size={12} pulse={status === 'ready'} />} Updates</div>
          <div className={`upd-about-sub ${status === 'error' ? 'err' : ''}`}>{line}</div>
        </div>
        {status === 'ready' ? (
          <Button size="sm" variant="primary" onClick={() => void installAndRestart()}>Restart to update</Button>
        ) : status === 'available' && !autoDownload ? (
          <Button size="sm" variant="primary" onClick={() => void download()}>Download</Button>
        ) : (
          <Button size="sm" variant="secondary" icon={RefreshCw} loading={status === 'checking'} disabled={status === 'downloading' || status === 'installing'} onClick={() => void checkNow()}>
            Check for updates
          </Button>
        )}
      </div>
      <div className="upd-about-row">
        <span>Automatically download updates</span>
        <Switch checked={autoDownload} onChange={setAutoDownload} label="Automatically download updates" />
      </div>
      <button className="upd-link" onClick={() => void bridge.win.openExternal(RELEASES_URL)}>
        Release notes on GitHub <ExternalLink size={12} />
      </button>
    </div>
  );
}

