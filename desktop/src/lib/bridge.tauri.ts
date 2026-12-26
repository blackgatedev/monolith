// OWNER: core (Rust) agent. Implements MonolithBridge via @tauri-apps/api invoke/listen.
// Command names are snake_case "<group>_<method>" (see desktop/src-tauri/README.md).
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { getVersion } from '@tauri-apps/api/app';
import { openUrl } from '@tauri-apps/plugin-opener';
import { MCP_TOOL_DEFS } from '@monolith/shared';
import type {
  AiAgentKind, AiEndpointConfig, AiHookSettings, AiToolStatus, AnyRecord, AppNotification, AssetRecord, BackupInfo, DbChangeEvent,
  DbQuery, DesktopNotice, FocusState, McpCallEvent, McpStatus, McpToolDef, MonolithBridge, Mutation, OutboxEntry,
  SearchHit as UniversalHit, SearchRequest, IcsFetchResult,
  OneDriveChange, OneDriveEntry, OneDriveRoot, OneDriveStat,
} from '@monolith/shared';

type PowerEvent = 'suspend' | 'resume' | 'lock' | 'unlock';
type NoticeClick = { id: string; action: boolean; target: AppNotification['target'] };
type NotifyResult = Awaited<ReturnType<MonolithBridge['notify']['show']>>;

type SearchHit = { id: string; title: string; snippet: string; spaceId: string };
type McpResult = { ok: true; value: unknown } | { ok: false; error: string };

const IS_WINDOWS = typeof navigator !== 'undefined' && /windows/i.test(navigator.userAgent);
const ASSET_BASE = IS_WINDOWS ? 'http://monolith.localhost/asset/' : 'monolith://localhost/asset/';

/** One native listener per event, fanned out to JS subscribers (so unsubscribe is synchronous). */
function fanout<T>(event: string) {
  const subs = new Set<(p: T) => void>();
  let ready: Promise<UnlistenFn> | null = null;
  const ensure = () => {
    ready ??= listen<T>(event, (e) => {
      for (const s of subs) {
        try { s(e.payload); } catch (err) { console.error(`[bridge] ${event} handler failed`, err); }
      }
    });
    return ready;
  };
  return {
    ensure,
    on(cb: (p: T) => void): () => void {
      subs.add(cb);
      void ensure();
      return () => { subs.delete(cb); };
    },
  };
}

function toBytes(v: unknown): Uint8Array {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (Array.isArray(v)) return Uint8Array.from(v as number[]);
  throw new Error('unexpected binary payload');
}

function metaHeader(meta: unknown): Record<string, string> {
  return { 'x-monolith-meta': encodeURIComponent(JSON.stringify(meta)) };
}

/** Internal: cache MCP tool definitions in Rust for `tools/list`. */
export function mcpRegisterTools(defs: McpToolDef[]): Promise<void> {
  return invoke('mcp_register_tools', { defs });
}

/**
 * Opt-in IPC trace: `localStorage.monolithTraceIpc = '1'` then reload. Every invoke (bridge commands,
 * plugin calls, event listen/unlisten) is counted and logged once per second by command, because each
 * one is handled on the native UI thread. `__mn.ipcTrace()` returns the running totals.
 */
function installIpcTrace() {
  let on = false;
  try { on = !!localStorage.getItem('monolithTraceIpc'); } catch { /* storage unavailable */ }
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke: (cmd: string, ...rest: unknown[]) => unknown } }).__TAURI_INTERNALS__;
  if (!on || !internals || (internals.invoke as { __traced?: boolean }).__traced) return;
  const orig = internals.invoke.bind(internals);
  const sec: Record<string, number> = {};
  const total: Record<string, number> = {};
  const traced = (cmd: string, ...rest: unknown[]) => {
    sec[cmd] = (sec[cmd] ?? 0) + 1;
    total[cmd] = (total[cmd] ?? 0) + 1;
    return orig(cmd, ...rest);
  };
  (traced as { __traced?: boolean }).__traced = true;
  internals.invoke = traced;
  setInterval(() => {
    const keys = Object.keys(sec);
    if (!keys.length) return;
    const n = keys.reduce((a, k) => a + sec[k]!, 0);
    console.info(`[ipc] ${n}/s`, Object.fromEntries(keys.sort((a, b) => sec[b]! - sec[a]!).map((k) => [k, sec[k]])));
    for (const k of keys) delete sec[k];
  }, 1000);
  const w = window as unknown as { __mn?: Record<string, unknown> };
  w.__mn ??= {};
  w.__mn.ipcTrace = () => ({ ...total });
}

export function createTauriBridge(): MonolithBridge {
  installIpcTrace();
  const changes = fanout<DbChangeEvent>('db://changes');
  const mcpCalls = fanout<McpCallEvent>('mcp://call');
  const revealed = fanout<null>('app://revealed');
  const onedriveChanged = fanout<OneDriveChange>('onedrive://changed');
  const trayActions = fanout<'syncNow' | 'pauseNotifications' | 'resumeNotifications'>('tray://action');
  // Real quit (tray): let collab + sync flush (same waitUntil protocol as before-update), then ack.
  void listen('app://quit-requested', async () => {
    const waits: Promise<unknown>[] = [];
    window.dispatchEvent(new CustomEvent('monolith:before-update', { detail: { reason: 'quit', waitUntil: (p: Promise<unknown>) => waits.push(p) } }));
    await Promise.race([Promise.allSettled(waits), new Promise((r) => setTimeout(r, 7500))]);
    void invoke('app_quit_ready').catch(() => {});
  });
  const power = fanout<PowerEvent>('power://event');

  // Popup clicks are emitted to the main window only; listen window-scoped.
  const noticeClicks = new Set<(e: NoticeClick) => void>();
  let noticeReady: Promise<UnlistenFn> | null = null;
  const ensureNoticeListener = () => {
    noticeReady ??= getCurrentWebviewWindow().listen<NoticeClick>('notify://click', (e) => {
      for (const cb of noticeClicks) {
        try { cb(e.payload); } catch (err) { console.error('[bridge] notify click handler failed', err); }
      }
    });
    return noticeReady;
  };
  // Subscribe to db changes immediately so no event is lost between boot and first onChange.
  void changes.ensure();

  let toolsRegistered = false;
  const registerTools = () => {
    if (toolsRegistered) return;
    toolsRegistered = true;
    mcpRegisterTools(MCP_TOOL_DEFS).catch((e) => { toolsRegistered = false; console.warn('[bridge] mcp_register_tools', e); });
  };

  const win = getCurrentWindow();

  // Reveal the (initially hidden, #070707) window once the first frame has painted.
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(() => { void invoke('win_show').catch(() => {}); }));
  }

  const mcp: MonolithBridge['mcp'] & { registerTools(defs: McpToolDef[]): Promise<void> } = {
    status: () => invoke<McpStatus>('mcp_status'),
    async setEnabled(enabled) {
      if (enabled) registerTools();
      return invoke<McpStatus>('mcp_set_enabled', { enabled });
    },
    onCall(cb) {
      registerTools();
      return mcpCalls.on((e) => {
        // Rust only asks for the tool list when nothing was registered; answer it here.
        if (e.tool === '__list__') {
          void invoke('mcp_reply', { callId: e.callId, result: { ok: true, value: MCP_TOOL_DEFS } });
          return;
        }
        cb(e);
      });
    },
    reply: (callId: string, result: McpResult) => invoke<void>('mcp_reply', { callId, result }),
    registerTools: (defs) => { toolsRegistered = true; return mcpRegisterTools(defs); },
  };

  const bridge: MonolithBridge = {
    kind: 'tauri',

    onedrive: {
      roots: () => invoke<OneDriveRoot[]>('onedrive_roots'),
      list: (path) => invoke<OneDriveEntry[]>('onedrive_list', { path }),
      stat: (path) => invoke<OneDriveStat>('onedrive_stat', { path }),
      read: async (path) => toBytes(await invoke<ArrayBuffer>('onedrive_read', { path })),
      write: (path, bytes) => invoke<OneDriveStat>('onedrive_write', bytes, { headers: { 'x-monolith-path': encodeURIComponent(path) } }),
      watch: (paths) => invoke<number>('onedrive_watch', { paths }),
      onChange: (cb) => onedriveChanged.on(cb),
      reveal: (path) => invoke<void>('onedrive_reveal', { path }),
      open: (path) => invoke<void>('onedrive_open', { path }),
    },

    calendar: {
      fetchIcs: (r) => invoke<IcsFetchResult>('ics_fetch', { url: r.url, etag: r.etag ?? null, lastModified: r.lastModified ?? null }),
    },

    db: {
      query: (q: DbQuery) => invoke<AnyRecord[]>('db_query', { q }),
      get: (id) => invoke<AnyRecord | null>('db_get', { id }),
      mutate: (mutations: Mutation[], source = 'local') => invoke<AnyRecord[]>('db_mutate', { mutations, source }),
      applyRemote: (records) => invoke<void>('db_apply_remote', { records }),
      onChange: (cb) => changes.on(cb),
      search: (text, limit = 20) => invoke<SearchHit[]>('db_search', { text, limit }),
    },

    outbox: {
      peek: (limit) => invoke<OutboxEntry[]>('outbox_peek', { limit }),
      ack: (mids) => invoke<void>('outbox_ack', { mids }),
      fail: (mids) => invoke<void>('outbox_fail', { mids }),
      count: () => invoke<number>('outbox_count'),
    },

    kv: {
      get: <T = unknown>(key: string) => invoke<T | null>('kv_get', { key }),
      set: (key, value) => invoke<void>('kv_set', { key, value: value === undefined ? null : value }),
    },

    secrets: {
      get: (key) => invoke<string | null>('secrets_get', { key }),
      set: (key, value) => invoke<void>('secrets_set', { key, value }),
      delete: (key) => invoke<void>('secrets_delete', { key }),
    },

    assets: {
      put: ({ spaceId, name, mime, bytes, id }) =>
        invoke<AssetRecord>('assets_put', bytes, { headers: metaHeader({ spaceId, name, mime, id: id ?? null }) }),
      url: (assetId) => ASSET_BASE + encodeURIComponent(assetId),
      async read(assetId) {
        try {
          return toBytes(await invoke<ArrayBuffer>('assets_read', { assetId }));
        } catch (e) {
          if (String(e).includes('not_found')) return null;
          throw e;
        }
      },
      has: (assetId) => invoke<boolean>('assets_has', { assetId }),
      putBytes: (assetId, bytes) => invoke<void>('assets_put_bytes', bytes, { headers: metaHeader({ id: assetId }) }),
      missing: () => invoke<string[]>('assets_missing'),
    },

    docs: {
      load: (pageId) => invoke<{ updates: string[]; upto: number; dirty: boolean } | null>('docs_load', { pageId }),
      append: (pageId, update, dirty) => invoke<number>('docs_append', { pageId, update, dirty }),
      compact: (pageId, update, upto) => invoke<void>('docs_compact', { pageId, update, upto }),
      markClean: (pageId, upto) => invoke<void>('docs_mark_clean', { pageId, upto }),
      dirty: () => invoke<string[]>('docs_dirty'),
      remove: (pageId) => invoke<void>('docs_remove', { pageId }),
    },

    backup: {
      list: () => invoke<BackupInfo[]>('backup_list'),
      create: (kind = 'manual') => invoke<BackupInfo>('backup_create', { kind }),
      restore: (id) => invoke<{ records: number; assets: number }>('backup_restore', { id }),
      exportFile: (path) => invoke<string | null>('backup_export_file', { path: path ?? null }),
      importFile: (path) => invoke<{ records: number; assets: number } | null>('backup_import_file', { path: path ?? null }),
      delete: (id) => invoke<void>('backup_delete', { id }),
      dir: () => invoke<string>('backup_dir'),
    },

    mcp,

    search: {
      query: (req: SearchRequest) => invoke<UniversalHit[]>('search_query', { req }),
      reindex: () => invoke<{ records: number; ms: number }>('search_reindex'),
    },

    notify: {
      show: (n: DesktopNotice, opts: { respectFocus: boolean }) => invoke<NotifyResult>('notify_show', { n, opts }),
      focusState: () => invoke<FocusState>('notify_focus_state'),
      onClick(cb) {
        noticeClicks.add(cb);
        void ensureNoticeListener();
        return () => { noticeClicks.delete(cb); };
      },
      dismissAll: () => invoke<void>('notify_dismiss_all'),
    },

    aiTools: {
      detect: () => invoke<AiToolStatus[]>('ai_tools_detect'),
      install: (opts: { tools: AiAgentKind[]; endpoints: AiEndpointConfig[] }) =>
        invoke<AiToolStatus[]>('ai_tools_install', { tools: opts.tools, endpoints: opts.endpoints }),
      uninstall: (tools: AiAgentKind[]) => invoke<AiToolStatus[]>('ai_tools_uninstall', { tools }),
      hooksGet: () => invoke<AiHookSettings>('ai_hooks_get'),
      hooksSet: (settings: AiHookSettings) => invoke<AiToolStatus[]>('ai_hooks_set', { settings }),
    },

    oauth: {
      async loopback(authUrl) {
        let unlisten: UnlistenFn | null = null;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          let port = 0;
          const early: { code?: string | null; error?: string | null; port: number }[] = [];
          let deliver: ((p: { code?: string | null; error?: string | null; port: number }) => void) | null = null;
          unlisten = await listen<{ code?: string | null; error?: string | null; port: number }>('oauth://code', (e) => {
            if (deliver) deliver(e.payload); else early.push(e.payload);
          });
          port = await invoke<number>('oauth_loopback_start');
          const redirectUri = `http://127.0.0.1:${port}`;
          const result = new Promise<{ code: string; redirectUri: string }>((resolve, reject) => {
            deliver = (p) => {
              if (p.port !== port) return;
              if (p.code) resolve({ code: p.code, redirectUri });
              else reject(new Error(p.error === 'timeout' ? 'Sign-in timed out' : `Sign-in failed: ${p.error ?? 'unknown error'}`));
            };
            early.splice(0).forEach((p) => deliver!(p));
            timer = setTimeout(() => reject(new Error('Sign-in timed out')), 5 * 60_000 + 5_000);
          });
          await openUrl(authUrl(redirectUri));
          return await result;
        } finally {
          if (timer) clearTimeout(timer);
          unlisten?.();
        }
      },
    },

    win: {
      minimize: () => win.minimize(),
      toggleMaximize: () => win.toggleMaximize(),
      close: () => win.close(),
      isMaximized: () => win.isMaximized(),
      onResize(cb) {
        let un: UnlistenFn | null = null;
        let dead = false;
        void win.onResized(() => cb()).then((u) => { if (dead) u(); else un = u; });
        return () => { dead = true; un?.(); };
      },
      startDrag: () => win.startDragging(),
      openExternal: (url) => openUrl(url),
      async pickFile({ accept, multiple }) {
        const picked = await invoke<{ token: string; name: string; mime: string; size: number }[]>('win_pick_file', { accept, multiple: !!multiple });
        return Promise.all(picked.map(async (f) => ({
          name: f.name,
          mime: f.mime,
          bytes: toBytes(await invoke<ArrayBuffer>('win_take_file', { token: f.token })),
        })));
      },
      async pickFolder({ accept }) {
        const picked = await invoke<{ name: string; truncated: boolean; files: { token: string; path: string; name: string; mime: string; size: number }[] } | null>('win_pick_folder', { accept });
        if (!picked) return null;
        const files = [];
        for (const f of picked.files) {
          files.push({ path: f.path, name: f.name, mime: f.mime, bytes: toBytes(await invoke<ArrayBuffer>('win_take_file', { token: f.token })) });
        }
        return { name: picked.name, truncated: picked.truncated, files };
      },
      saveFile({ name, bytes, filters, title }) {
        return invoke<string | null>('win_save_file', bytes, {
          headers: {
            'x-name': encodeURIComponent(name),
            'x-title': encodeURIComponent(title ?? 'Export'),
            'x-filters': encodeURIComponent(JSON.stringify(filters ?? [])),
          },
        });
      },
      printToPdf: ({ name, page }) => invoke<string | null>('win_print_pdf', { name, page: page ?? null }),
    },

    app: {
      version: () => getVersion(),
      platform: () => invoke<'windows' | 'macos' | 'linux' | 'ios'>('app_platform'),
      deviceName: () => invoke<string>('app_device_name'),
      onPower: (cb) => power.on(cb),
      autostart: {
        get: () => invoke<boolean>('app_autostart_get'),
        set: (on: boolean) => invoke<boolean>('app_autostart_set', { on }),
      },
      tray: {
        get: () => invoke<boolean>('app_tray_get'),
        set: (on: boolean) => invoke<boolean>('app_tray_set', { on }),
        setTooltip: (text: string) => invoke<void>('app_tray_tooltip', { text }),
      },
      launchedHidden: () => invoke<boolean>('app_launched_hidden'),
      onRevealed: (cb) => revealed.on(() => cb()),
      onTrayAction: (cb) => trayActions.on(cb),
      quit: () => invoke<void>('app_quit'),
    },
  };

  // Dev hook: `__mn.notify()` in devtools pops a sample notice (bypasses focus rules).
  if (import.meta.env.DEV && typeof window !== 'undefined') {
    const w = window as unknown as { __mn?: Record<string, unknown> };
    w.__mn ??= {};
    w.__mn.bridge = bridge;
    w.__mn.notify = (n?: Partial<DesktopNotice>) => bridge.notify.show({
      id: crypto.randomUUID(), title: 'Claude Code finished', body: 'Fix login loop · implemented, tests passing · 14m',
      agentLabel: 'Claude Code', accent: 'ai', actionLabel: 'Open', sound: true, ...n,
    }, { respectFocus: false });
  }

  return bridge;
}