// ─────────────────────────────────────────────────────────────────────────────
// Desktop bridge: the ONLY way the UI touches native capabilities.
// Real impl: desktop/src/lib/bridge.tauri.ts  → Tauri commands in src-tauri.
// Mock impl: desktop/src/lib/bridge.mock.ts   → in-browser (IndexedDB) for `vite` dev.
// Rust command names are snake_case of "<group>_<method>" e.g. db.mutate → `db_mutate`.
// Rust events: 'db://changes' (payload DbChangeEvent), 'sync://status', 'mcp://call', 'oauth://code'.
// ─────────────────────────────────────────────────────────────────────────────
import type { AnyRecord, AssetRecord, ID, Millis, RecordType, User, AiAgentKind, AppNotification } from './types';
import type { Mutation } from './protocol';

export interface DbQuery {
  type?: RecordType;
  spaceId?: string;
  ids?: ID[];
  includeDeleted?: boolean;
  /** Only records changed after this local revision. */
  sinceRev?: number;
}

export interface DbChangeEvent {
  records: AnyRecord[];
  /** 'local' = this window's mutation, 'remote' = arrived from sync, 'mcp' = local MCP tool, 'restore' = backup restore */
  source: 'local' | 'remote' | 'mcp' | 'restore';
  rev: number;
}

// ── Universal search (local index; works offline) ───────────────────────────
// Rust maintains an FTS5 index (trigram tokenizer for substring/typo tolerance + unicode61 for
// word ranking) over: page titles, page/row body text (per top-level block, so hits can jump to
// a block), row property values rendered as text (option NAMES, people names, dates as
// "2026-12-02 Dec 2 December"), space/workspace names+descriptions, asset names.
// Candidate retrieval + bm25 happens in Rust; final ranking/merging with commands, people
// and settings happens in JS (packages/shared/src/search.ts).
export interface SearchRequest {
  text: string; // free text after operators are stripped
  phrases?: string[]; // exact "quoted" phrases
  kinds?: ('page' | 'row' | 'database' | 'space' | 'workspace' | 'file')[];
  spaceIds?: string[];
  workspaceId?: ID | null; // undefined = all
  createdBy?: ID[];
  updatedAfter?: Millis;
  updatedBefore?: Millis;
  /** Restrict rows to these databases. */
  databaseIds?: ID[];
  /** Row property filters by property NAME or ROLE (labels/assignee/priority/status/due), case-insensitive → value text. */
  props?: Record<string, string>;
  hasImage?: boolean;
  limit?: number; // default 50
}

export interface SearchMatch {
  field: 'title' | 'body' | 'property' | 'name' | 'description';
  /** For property matches: the property name. */
  property?: string;
  /** Snippet text with match ranges (UTF-16 offsets into `text`). */
  text: string;
  ranges: [number, number][];
  /** For body matches: index of the top-level block in the ProseMirror doc (to scroll + flash). */
  blockIndex?: number;
}

export interface SearchHit {
  id: ID;
  kind: 'page' | 'row' | 'database' | 'space' | 'workspace' | 'file';
  title: string;
  spaceId: string;
  parentId: ID | null; // row → database id
  score: number; // bm25-derived, higher = better (already includes title boost)
  matches: SearchMatch[]; // best first, max 3
  updatedAt: Millis;
  updatedBy: ID;
}

export interface OutboxEntry extends Mutation { attempts: number; queuedAt: Millis }

export interface Session {
  /** 'cloud' = has server account; 'local' = offline-only profile. */
  mode: 'cloud' | 'local';
  user: User;
  serverUrl: string | null;
  /** Access token for the JS sync engine (Rust stores refresh token in OS keyring). */
  accessToken: string | null;
  expiresAt: Millis | null;
}

export interface BackupInfo {
  id: string; // filename stem
  createdAt: Millis;
  bytes: number;
  spaceIds: string[];
  records: number;
  assets: number;
  kind: 'auto' | 'manual' | 'pre-restore' | 'pre-update';
}

export interface McpStatus { enabled: boolean; url: string | null; token: string | null; port: number | null }

/** Request from local MCP HTTP server, executed by the UI's shared MCP tool impl. */
export interface McpCallEvent {
  callId: string; tool: string; args: unknown;
  /** MCP initialize clientInfo of the calling AI client, when known (e.g. { name: 'claude-code', version }). */
  client?: { name: string; version: string } | null;
}

/** Custom desktop popup (Monolith-styled window, never an OS toast). */
export interface DesktopNotice {
  id: string;
  title: string;
  body: string;
  /** asset/http URLs; avatar wins over icon */
  avatarUrl?: string | null;
  iconUrl?: string | null;
  /** short agent label for AI notices, e.g. "Claude Code" */
  agentLabel?: string | null;
  accent?: 'default' | 'ai' | 'success' | 'warning' | 'danger';
  actionLabel?: string | null;
  target?: AppNotification['target'];
  /** Fixed lifetime: ALWAYS auto-dismisses after 30 000 ms regardless of hover/focus (user requirement).
   *  A hairline progress bar drains over the lifetime. Ignored if larger than 30 000. */
  durationMs?: number; // default 30000
  sound?: boolean;
}

export interface FocusState {
  focusAssist: 'off' | 'priority' | 'alarms' | 'unknown';
  fullscreen: boolean; // another app is fullscreen (game/video)
  presentation: boolean; // presentation mode / screen sharing hint
  appFocused: boolean; // Monolith main window focused (then show in-app instead)
}

export interface AiToolStatus {
  tool: AiAgentKind;
  label: string;
  detected: boolean; // tool appears installed on this machine
  installed: boolean; // Monolith skill/MCP config present
  skillVersion: string | null;
  configPaths: string[];
  error?: string;
}

export interface AiEndpointConfig {
  /** 'monolith' = cloud server endpoint (PAT), 'monolith-local' = desktop local endpoint */
  name: 'monolith' | 'monolith-local';
  url: string;
  token: string;
}

export interface MonolithBridge {
  readonly kind: 'tauri' | 'mock';

  db: {
    query(q: DbQuery): Promise<AnyRecord[]>;
    get(id: ID): Promise<AnyRecord | null>;
    /**
     * Apply field patches locally (merge into existing record; full record on create).
     * Records in cloud spaces are also appended to the outbox. Emits db://changes.
     */
    mutate(mutations: Mutation[], source?: DbChangeEvent['source']): Promise<AnyRecord[]>;
    /** Apply server state verbatim (sync engine only). Does NOT touch outbox. */
    applyRemote(records: AnyRecord[]): Promise<void>;
    onChange(cb: (e: DbChangeEvent) => void): () => void;
    /** Simple full-text search (kept for MCP/back-compat). Prefer `search.query`. */
    search(text: string, limit?: number): Promise<{ id: ID; title: string; snippet: string; spaceId: string }[]>;
  };

  search: {
    query(req: SearchRequest): Promise<SearchHit[]>;
    /** Rebuild the whole index (also runs automatically on schema/version change). */
    reindex(): Promise<{ records: number; ms: number }>;
  };

  outbox: {
    peek(limit: number): Promise<OutboxEntry[]>;
    ack(mids: ID[]): Promise<void>;
    fail(mids: ID[]): Promise<void>;
    count(): Promise<number>;
  };

  kv: {
    // small persistent key/value (sync cursors, client id, UI prefs, google tokens meta)
    get<T = unknown>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<void>;
  };

  secrets: {
    // OS keyring (Windows Credential Manager). Never synced.
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
  };

  assets: {
    put(input: { spaceId: string; name: string; mime: string; bytes: Uint8Array; id?: ID }): Promise<AssetRecord>;
    /** URL usable in <img src>. Tauri: `http://monolith.localhost/asset/<id>` / `monolith://localhost/asset/<id>`. */
    url(assetId: ID): string;
    read(assetId: ID): Promise<Uint8Array | null>;
    has(assetId: ID): Promise<boolean>;
    /** Store bytes downloaded from server for an existing record. */
    putBytes(assetId: ID, bytes: Uint8Array): Promise<void>;
    missing(): Promise<ID[]>; // asset records whose bytes aren't on disk yet
  };

  backup: {
    list(): Promise<BackupInfo[]>;
    create(kind?: 'auto' | 'manual' | 'pre-update'): Promise<BackupInfo>;
    /** Restores 1:1 (records + assets). Makes a 'pre-restore' backup first. */
    restore(id: string): Promise<{ records: number; assets: number }>;
    /** Export/import a portable .monolith file (zstd tar). Paths chosen via native dialog when omitted. */
    exportFile(path?: string): Promise<string | null>;
    importFile(path?: string): Promise<{ records: number; assets: number } | null>;
    delete(id: string): Promise<void>;
    dir(): Promise<string>;
  };

  mcp: {
    status(): Promise<McpStatus>;
    setEnabled(enabled: boolean): Promise<McpStatus>;
    onCall(cb: (e: McpCallEvent) => void): () => void;
    reply(callId: string, result: { ok: true; value: unknown } | { ok: false; error: string }): Promise<void>;
  };

  notify: {
    /** Show a custom popup unless suppressed. Suppression reasons are reported, not thrown. */
    show(n: DesktopNotice, opts: { respectFocus: boolean }): Promise<{ shown: boolean; reason?: 'focusAssist' | 'fullscreen' | 'presentation' | 'appFocused' | 'disabled' }>;
    focusState(): Promise<FocusState>;
    /** Fired in the MAIN window when a popup (or its action) is clicked. */
    onClick(cb: (e: { id: string; action: boolean; target: AppNotification['target'] }) => void): () => void;
    dismissAll(): Promise<void>;
  };

  aiTools: {
    /** Which AI clients exist on this machine and whether Monolith's skill + MCP config are installed. */
    detect(): Promise<AiToolStatus[]>;
    /** Writes global skill files + MCP server entries (backs up any file it modifies). Idempotent. */
    install(opts: { tools: AiAgentKind[]; endpoints: AiEndpointConfig[] }): Promise<AiToolStatus[]>;
    uninstall(tools: AiAgentKind[]): Promise<AiToolStatus[]>;
  };

  oauth: {
    /** Starts a 127.0.0.1 loopback listener, opens the browser to `authUrl(redirectUri)`, resolves with the `code`. */
    loopback(authUrl: (redirectUri: string) => string): Promise<{ code: string; redirectUri: string }>;
  };

  win: {
    minimize(): Promise<void>;
    toggleMaximize(): Promise<void>;
    close(): Promise<void>;
    isMaximized(): Promise<boolean>;
    onResize(cb: () => void): () => void;
    startDrag(): Promise<void>;
    openExternal(url: string): Promise<void>;
    pickFile(opts: { accept: string[]; multiple?: boolean }): Promise<{ name: string; mime: string; bytes: Uint8Array }[]>;
  };

  app: {
    version(): Promise<string>;
    platform(): Promise<'windows' | 'macos' | 'linux' | 'web'>;
    /** Machine hostname, for the default device name. */
    deviceName(): Promise<string>;
    /** Fires when the OS is about to suspend/lock or resumes (flush outbox / show handoff). */
    onPower(cb: (e: 'suspend' | 'resume' | 'lock' | 'unlock') => void): () => void;
  };
}
