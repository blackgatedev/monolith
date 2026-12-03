// Auto-update via GitHub Releases (tauri-plugin-updater). Owner: core agent.
//
// Flow: check 10 s after launch, then every 6 h. When an update exists it downloads in the
// background right away (unless auto-download is off). "Restart to update" installs it now.
// Otherwise it is installed on the next quit, or on the next launch (state persisted in kv).
// Before any install: flush the sync outbox (`monolith:before-update`, with waitUntil acks) and
// write a `pre-update` backup. No-op in the browser mock.
// "On quit" means the real quit (tray Quit), since closing the window only hides it to the tray.
import { create } from 'zustand';
import { bridge, isTauri } from './bridge';

export type UpdateStatus =
  | 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'installing' | 'error' | 'upToDate';

export interface UpdaterState {
  status: UpdateStatus;
  current: string;
  version: string | null;
  notes: string; // markdown (GitHub release body)
  date: string | null;
  progress: number; // 0..1 while downloading
  error: string | null;
  dismissed: string | null; // version the user chose "Later" for (chip hidden)
  autoDownload: boolean;
  lastChecked: number | null;
}

export const RELEASES_URL = 'https://github.com/blackgatedev/monolith/releases';
const CHECK_DELAY_MS = 0; // check immediately on launch
const CHECK_EVERY_MS = 10 * 60 * 1000; // then every 10 minutes, whatever screen or window state
const FLUSH_TIMEOUT_MS = 6_000;
const MIN_FLUSH_MS = 1_500;

const K = {
  ready: 'updater.ready', // { version, notes } persisted when downloaded but not installed
  dismissed: 'updater.dismissed',
  auto: 'updater.autoDownload',
  lastVersion: 'updater.lastVersion', // last app version that ran (for the "Updated to" toast)
  lastNotes: 'updater.lastNotes',
} as const;

export const useUpdater = create<UpdaterState>(() => ({
  status: 'idle', current: '', version: null, notes: '', date: null, progress: 0, error: null,
  dismissed: null, autoDownload: true, lastChecked: null,
}));
const set = useUpdater.setState;

type UpdateHandle = Awaited<ReturnType<typeof import('@tauri-apps/plugin-updater').check>>;
let pending: NonNullable<UpdateHandle> | null = null;
let downloaded = false;
let busy: Promise<unknown> | null = null;

async function plugin() {
  return import('@tauri-apps/plugin-updater');
}

function errText(e: unknown) {
  const s = e instanceof Error ? e.message : String(e);
  return /network|dns|connect|timed out|offline|request/i.test(s) ? 'Couldn’t reach GitHub. Check your connection.' : s;
}

/** Check GitHub for a newer release; auto-downloads when enabled. */
export async function checkNow(opts: { silent?: boolean } = {}): Promise<UpdateStatus> {
  if (!isTauri) return 'upToDate';
  if (busy) { await busy.catch(() => {}); }
  const st = useUpdater.getState();
  if (st.status === 'ready' || st.status === 'downloading' || st.status === 'installing') return st.status;
  if (!opts.silent) set({ status: 'checking', error: null });
  try {
    const { check } = await plugin();
    const update = await check();
    set({ lastChecked: Date.now() });
    if (!update) {
      pending = null;
      set({ status: 'upToDate', version: null, notes: '', error: null });
      return 'upToDate';
    }
    pending = update;
    downloaded = false;
    set({ status: 'available', version: update.version, notes: update.body ?? '', date: update.date ?? null, error: null });
    if (useUpdater.getState().autoDownload) await download();
    return useUpdater.getState().status;
  } catch (e) {
    // Silent background checks don't surface transient failures.
    set(opts.silent ? { status: useUpdater.getState().status === 'checking' ? 'idle' : useUpdater.getState().status } : { status: 'error', error: errText(e) });
    return 'error';
  }
}

/** Download the pending update in the background (progress in the store). */
export async function download(): Promise<void> {
  if (!pending || downloaded) return;
  const update = pending;
  const run = (async () => {
    let total = 0;
    let got = 0;
    set({ status: 'downloading', progress: 0, error: null });
    try {
      await update.download((ev) => {
        if (ev.event === 'Started') total = ev.data.contentLength ?? 0;
        else if (ev.event === 'Progress') {
          got += ev.data.chunkLength;
          // one event per network chunk (thousands per download): re-render only per whole percent
          if (total) {
            const p = Math.min(1, Math.floor((got / total) * 100) / 100);
            if (p !== useUpdater.getState().progress) set({ progress: p });
          }
        } else if (ev.event === 'Finished') set({ progress: 1 });
      });
      downloaded = true;
      set({ status: 'ready', progress: 1 });
      await bridge.kv.set(K.ready, { version: update.version, notes: update.body ?? '' });
    } catch (e) {
      set({ status: 'error', error: errText(e) });
    }
  })();
  busy = run;
  try { await run; } finally { busy = null; }
}

/** Ask the sync engine (and anyone else) to flush; resolves when acked or after the timeout. */
async function flushBeforeUpdate() {
  const waits: Promise<unknown>[] = [];
  window.dispatchEvent(new CustomEvent('monolith:before-update', { detail: { waitUntil: (p: Promise<unknown>) => waits.push(p) } }));
  const acked = Promise.allSettled(waits);
  const floor = new Promise((r) => setTimeout(r, waits.length ? 0 : MIN_FLUSH_MS));
  await Promise.race([Promise.all([acked, floor]), new Promise((r) => setTimeout(r, FLUSH_TIMEOUT_MS))]);
}

/** Data safety first (flush + pre-update backup), then install. Windows exits the app for the installer. */
async function installPending(restart: boolean) {
  if (!pending) return;
  if (!downloaded) await download();
  if (!downloaded) return;
  set({ status: 'installing', error: null });
  try {
    await flushBeforeUpdate();
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('backup_create', { kind: 'pre-update' });
    await bridge.kv.set(K.lastNotes, { version: pending.version, notes: pending.body ?? '' });
    await bridge.kv.set(K.ready, null);
    await pending.install();
    if (restart) {
      const { relaunch } = await import('@tauri-apps/plugin-process');
      await relaunch();
    }
  } catch (e) {
    set({ status: 'error', error: `Update failed: ${errText(e)}. Nothing was changed.` });
  }
}

export function installAndRestart(): Promise<void> {
  return installPending(true);
}

/** "Later": hide the chip for this version (it still installs on the next quit/launch). */
export function dismiss(version: string | null = useUpdater.getState().version) {
  set({ dismissed: version });
  void bridge.kv.set(K.dismissed, version);
}

export function setAutoDownload(on: boolean) {
  set({ autoDownload: on });
  void bridge.kv.set(K.auto, on);
  if (on && useUpdater.getState().status === 'available') void download();
}

/** What changed in the version that is now running, once (for the "Updated to vX" toast). */
export async function consumeJustUpdated(): Promise<{ version: string; notes: string } | null> {
  if (!isTauri) return null;
  const current = await bridge.app.version();
  const last = await bridge.kv.get<string>(K.lastVersion);
  await bridge.kv.set(K.lastVersion, current);
  if (!last || last === current) return null;
  const saved = await bridge.kv.get<{ version: string; notes: string }>(K.lastNotes);
  return { version: current, notes: saved?.version === current ? saved.notes : '' };
}

let started = false;
/** Call once from app boot. */
export function startUpdater(): () => void {
  if (!isTauri || started) return () => {};
  started = true;
  const timers: ReturnType<typeof setTimeout>[] = [];
  let unlistenClose: (() => void) | null = null;

  void (async () => {
    const [current, dismissed, auto, ready] = await Promise.all([
      bridge.app.version(),
      bridge.kv.get<string>(K.dismissed),
      bridge.kv.get<boolean>(K.auto),
      bridge.kv.get<{ version: string; notes: string }>(K.ready),
    ]);
    set({ current, dismissed: dismissed ?? null, autoDownload: auto ?? true });

    // An update was downloaded last session but never installed: finish it now.
    if (ready?.version && ready.version !== current) {
      await checkNow({ silent: true });
      if (pending?.version === ready.version) { await installPending(true); return; }
    } else if (ready) {
      await bridge.kv.set(K.ready, null);
    }

    // Install on the real quit (tray "Quit") when an update is ready. Not a JS close-requested
    // listener: that would take over the window close and defeat close-to-tray in Rust.
    const onQuit = (ev: Event) => {
      const d = (ev as CustomEvent<{ reason?: string; waitUntil?: (p: Promise<unknown>) => void }>).detail;
      if (d?.reason !== 'quit' || useUpdater.getState().status !== 'ready') return;
      d.waitUntil?.(installPending(false));
    };
    window.addEventListener('monolith:before-update', onQuit);
    unlistenClose = () => window.removeEventListener('monolith:before-update', onQuit);

    timers.push(setTimeout(() => void checkNow({ silent: true }), CHECK_DELAY_MS));
    const every = setInterval(() => void checkNow({ silent: true }), CHECK_EVERY_MS);
    timers.push(every as unknown as ReturnType<typeof setTimeout>);
  })();

  return () => {
    timers.forEach((t) => { clearTimeout(t); clearInterval(t as unknown as ReturnType<typeof setInterval>); });
    unlistenClose?.();
    started = false;
  };
}
