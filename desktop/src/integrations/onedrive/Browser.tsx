// OneDrive browser: accounts → folders (breadcrumbs), filter, file-type icons, "Open in Monolith".
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUpRight, Building2, ChevronRight, Cloud, CloudDownload, ExternalLink, File, FileArchive, FileAudio, FileCode, FileImage, FileSpreadsheet,
  FileText, FileVideo, Folder, FolderOpen, Library, Link2, Loader2, Presentation, RefreshCw, Search, X, AlertCircle, FileType2, CornerDownLeft,
} from 'lucide-react';
import type { OneDriveEntry, OneDriveRoot } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { useStore } from '@/store';
import { toast } from '@/ui/Toast';
import { Tooltip } from '@/ui/Tooltip';
import { relTime } from '@/app/format';
import { fileKind, formatBytes, joinPath, matchesFilter, relativeSegments, samePath } from './logic';
import { closeOneDriveBrowser, useOneDrive } from './state';
import { findLinkedPage, importAsAttachment, openEntry } from './engine';
import { OneDriveGlyph } from './Glyph';
import { IS_MAC, OS } from '@/lib/platform';
import './onedrive.css';

const EASE = [0.22, 1, 0.36, 1] as const;
type Icon = React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;

const EXT_ICON: Record<string, Icon> = {
  md: FileText, markdown: FileText, txt: FileText, docx: FileType2, doc: FileType2, rtf: FileType2, odt: FileType2,
  xlsx: FileSpreadsheet, xls: FileSpreadsheet, csv: FileSpreadsheet, ods: FileSpreadsheet,
  pptx: Presentation, ppt: Presentation, key: Presentation, pdf: FileText,
  zip: FileArchive, '7z': FileArchive, rar: FileArchive, tar: FileArchive, gz: FileArchive,
  mp4: FileVideo, mov: FileVideo, mkv: FileVideo, webm: FileVideo, mp3: FileAudio, wav: FileAudio, m4a: FileAudio, flac: FileAudio,
  js: FileCode, ts: FileCode, tsx: FileCode, py: FileCode, rs: FileCode, json: FileCode, html: FileCode, css: FileCode, c: FileCode, cpp: FileCode, java: FileCode,
};
export function iconFor(e: { isDir: boolean; ext: string }): Icon {
  if (e.isDir) return Folder;
  if (fileKind(e.ext) === 'image') return FileImage;
  return EXT_ICON[e.ext] ?? File;
}
function actionLabel(e: OneDriveEntry): string {
  if (e.isDir) return 'Open folder';
  const k = fileKind(e.ext);
  if (k === 'markdown') return findLinkedPage(e.path) ? 'Go to page' : 'Open in Monolith';
  if (k === 'docx') return findLinkedPage(e.path) ? 'Go to page' : 'Import as page';
  if (k === 'image') return 'Add as page';
  return 'Open';
}
function kindNote(e: OneDriveEntry): string | null {
  const k = fileKind(e.ext);
  if (k === 'markdown') return 'Two-way sync';
  if (k === 'docx') return 'One-way import';
  return null;
}

export function OneDriveBrowser() {
  const open = useOneDrive((s) => s.browserOpen);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.mono-popover')) { e.stopPropagation(); closeOneDriveBrowser(); } };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [open]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="odx-root" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.18 } }} transition={{ duration: 0.2 }}>
          <div className="odx-overlay" onPointerDown={() => closeOneDriveBrowser()} />
          <motion.div
            role="dialog" aria-modal="true" aria-label="Open from OneDrive" className="odx-panel"
            initial={{ opacity: 0, scale: 0.97, y: 10 }} animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 6, transition: { duration: 0.16 } }} transition={{ duration: 0.32, ease: EASE }}
          >
            <BrowserBody />
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function BrowserBody() {
  const [roots, setRoots] = useState<OneDriveRoot[] | null>(null);
  const [root, setRoot] = useState<OneDriveRoot | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<OneDriveEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [sel, setSel] = useState(0);
  const [opening, setOpening] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const target = useOneDrive((s) => s.target);
  const spaceName = useStore((s) => {
    const r = s.route;
    const id = target?.spaceId ?? (r.name === 'page' ? s.records.get(r.id)?.spaceId : r.name === 'space' ? r.id : undefined);
    const sp = id ? s.records.get(id) : undefined;
    return sp?.type === 'space' ? sp.name : null;
  });

  useEffect(() => {
    let dead = false;
    bridge.onedrive.roots().then((r) => {
      if (dead) return;
      setRoots(r);
      const last = localGet('onedrive.lastPath');
      const lr = last ? r.find((x) => samePath(x.path, last) || last.toLowerCase().startsWith(x.path.toLowerCase() + '\\')) : undefined;
      const first = lr ?? r[0] ?? null;
      setRoot(first);
      setPath(lr && last ? last : first?.path ?? null);
    }).catch((e) => { if (!dead) { setRoots([]); setError(String(e)); } });
    return () => { dead = true; };
  }, []);

  useEffect(() => {
    if (!path) return;
    let dead = false;
    setError(null);
    const t = setTimeout(() => { if (!dead) setEntries(null); }, 120); // only flash the loader on slow folders
    bridge.onedrive.list(path).then((l) => {
      if (dead) return;
      clearTimeout(t);
      setEntries(l); setSel(0); localSet('onedrive.lastPath', path);
    }).catch((e) => {
      if (dead) return;
      clearTimeout(t);
      setEntries([]); setError(e instanceof Error ? e.message : String(e));
      // the remembered folder vanished: fall back to the account root
      if (root && !samePath(path, root.path)) setPath(root.path);
    });
    return () => { dead = true; clearTimeout(t); };
  }, [path, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setFilter(''); }, [path]);
  useEffect(() => { requestAnimationFrame(() => input.current?.focus({ preventScroll: true })); }, [path]);

  const shown = useMemo(() => (entries ?? []).filter((e) => !filter || matchesFilter(e.name, filter)), [entries, filter]);
  const segs = root && path ? relativeSegments(root.path, path) : [];

  const activate = useCallback(async (e: OneDriveEntry) => {
    if (e.isDir) { setPath(e.path); return; }
    setOpening(e.path);
    try {
      const page = await openEntry(e);
      if (page) closeOneDriveBrowser();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Couldn’t open ${e.name}`);
    } finally { setOpening(null); }
  }, []);

  const secondary = useCallback(async (e: OneDriveEntry) => {
    const k = fileKind(e.ext);
    try {
      if (k === 'image' || k === 'pdf' || k === 'other') await bridge.onedrive.open(e.path);
      else await bridge.onedrive.reveal(e.path);
    } catch (err) { toast.error(err instanceof Error ? err.message : String(err)); }
  }, []);
  const attach = useCallback(async (e: OneDriveEntry) => {
    setOpening(e.path);
    try { await importAsAttachment(e); closeOneDriveBrowser(); } catch (err) { toast.error(err instanceof Error ? err.message : String(err)); } finally { setOpening(null); }
  }, []);

  const goUp = () => { if (root && segs.length) setPath(joinPath(root.path, segs.slice(0, -1))); };

  const onKey = (ev: React.KeyboardEvent) => {
    if (ev.key === 'ArrowDown') { ev.preventDefault(); setSel((i) => Math.min(shown.length - 1, i + 1)); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); setSel((i) => Math.max(0, i - 1)); }
    else if (ev.key === 'Enter') { const e = shown[sel]; if (e) { ev.preventDefault(); void activate(e); } }
    else if (ev.key === 'Backspace' && !filter) { ev.preventDefault(); goUp(); }
  };
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const noOneDrive = roots !== null && roots.length === 0;

  return (
    <div className="odx" onKeyDown={onKey}>
      <aside className="odx-rail">
        <div className="odx-rail-title"><OneDriveGlyph size={16} /> OneDrive</div>
        <nav className="odx-rail-group">
          {roots === null && <div className="odx-rail-skel" />}
          {roots?.filter((r) => r.kind !== 'sharepoint').map((r) => (
            <RootItem key={r.id} r={r} active={root?.id === r.id} onPick={() => { setRoot(r); setPath(r.path); }} />
          ))}
        </nav>
        {groupSharePoint(roots ?? []).map(([org, libs]) => (
          <div key={org} className="odx-rail-org">
            <div className="odx-rail-label"><Library size={12} strokeWidth={1.8} /> SharePoint · {org}</div>
            <nav className="odx-rail-group">
              {libs.map((r) => <RootItem key={r.id} r={r} active={root?.id === r.id} onPick={() => { setRoot(r); setPath(r.path); }} />)}
            </nav>
          </div>
        ))}
        <LinkedList />
        <div className="odx-rail-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> Browse</span><span><kbd>↵</kbd> Open</span><span><kbd>⌫</kbd> Up</span>
        </div>
      </aside>

      <section className="odx-main">
        <header className="odx-head">
          <nav className="odx-crumbs" aria-label="Folder">
            {root && (
              <button className={`odx-crumb ${segs.length ? '' : 'current'}`} onClick={() => setPath(root.path)}>
                <RootIcon kind={root.kind} size={14} />{root.kind === 'sharepoint' && root.group ? `${root.group} · ${root.label}` : root.label}
              </button>
            )}
            {segs.map((s, i) => (
              <span key={i} className="odx-crumb-wrap">
                <ChevronRight size={13} className="odx-crumb-sep" />
                <button className={`odx-crumb ${i === segs.length - 1 ? 'current' : ''}`} onClick={() => root && setPath(joinPath(root.path, segs.slice(0, i + 1)))}>{s}</button>
              </span>
            ))}
          </nav>
          <div className="odx-head-tools">
            <Tooltip content="Refresh"><button className="odx-iconbtn" onClick={() => setReload((n) => n + 1)} aria-label="Refresh" disabled={!path}><RefreshCw size={14} strokeWidth={1.7} /></button></Tooltip>
            <Tooltip content="Close" shortcut="Esc"><button className="odx-iconbtn" onClick={() => closeOneDriveBrowser()} aria-label="Close"><X size={15} strokeWidth={1.7} /></button></Tooltip>
          </div>
        </header>

        {!noOneDrive && (
          <div className="odx-search">
            <Search size={15} strokeWidth={1.7} />
            <input ref={input} value={filter} onChange={(e) => { setFilter(e.target.value); setSel(0); }} placeholder={segs.length ? `Filter ${segs[segs.length - 1]}` : 'Filter this folder'} spellCheck={false} aria-label="Filter files" />
            {filter && <button className="odx-clear" onClick={() => { setFilter(''); input.current?.focus(); }} aria-label="Clear filter"><X size={13} /></button>}
          </div>
        )}

        <div className="odx-list scroll" ref={list} role="listbox" aria-label="Files">
          {noOneDrive ? <NoOneDrive error={error} /> : entries === null ? <Skeleton /> : (
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={path ?? ''} initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, transition: { duration: 0.08 } }} transition={{ duration: 0.2, ease: EASE }}>
                {error && <div className="odx-error"><AlertCircle size={15} /> {error}</div>}
                {shown.map((e, i) => (
                  <Row key={e.path} e={e} i={i} selected={i === sel} busy={opening === e.path} onHover={setSel} onOpen={activate} onSecondary={secondary} onAttach={attach} />
                ))}
                {!error && !shown.length && (
                  <div className="odx-empty">
                    {filter ? <Search size={22} strokeWidth={1.3} /> : <FolderOpen size={22} strokeWidth={1.3} />}
                    <strong>{filter ? 'Nothing matches' : 'This folder is empty'}</strong>
                    <span>{filter ? <>No files named like “{filter}” in this folder.</> : 'Files you add in OneDrive show up here.'}</span>
                  </div>
                )}
              </motion.div>
            </AnimatePresence>
          )}
        </div>

        {!noOneDrive && (
          <footer className="odx-foot">
            <span className="odx-foot-text">New pages go to <b>{spaceName ?? 'the current space'}</b>. Markdown stays in sync both ways; Word documents are imported.</span>
          </footer>
        )}
      </section>
    </div>
  );
}

const Row = memo(function Row({ e, i, selected, busy, onHover, onOpen, onSecondary, onAttach }: {
  e: OneDriveEntry; i: number; selected: boolean; busy: boolean;
  onHover: (i: number) => void; onOpen: (e: OneDriveEntry) => void; onSecondary: (e: OneDriveEntry) => void; onAttach: (e: OneDriveEntry) => void;
}) {
  const I = iconFor(e);
  const linked = !e.isDir && !!findLinkedPage(e.path);
  const k = fileKind(e.ext);
  const note = kindNote(e);
  return (
    <div
      className={`odx-row ${selected ? 'sel' : ''} ${e.isDir ? 'dir' : ''}`} data-i={i} role="option" aria-selected={selected}
      onPointerMove={() => { if (!selected) onHover(i); }} onDoubleClick={() => onOpen(e)}
    >
      <button className="odx-row-main" onClick={() => onOpen(e)} title={e.name}>
        <span className={`odx-ficon ${k}`}><I size={17} strokeWidth={1.5} /></span>
        <span className="odx-row-text">
          <span className="odx-row-name odx-ellipsis">{e.name}</span>
          <span className="odx-row-meta">
            {e.isDir ? 'Folder' : <>{relTime(e.mtime)} · {formatBytes(e.size)}</>}
            {note && <span className="odx-tag">{note}</span>}
            {linked && <span className="odx-tag on"><Link2 size={10.5} strokeWidth={2} /> Linked</span>}
            {e.cloudOnly && <Tooltip content="Online-only: downloads when opened"><span className="odx-cloud"><CloudDownload size={12.5} strokeWidth={1.7} /></span></Tooltip>}
          </span>
        </span>
      </button>
      <div className="odx-row-actions">
        {busy ? <span className="odx-busy"><Loader2 size={14} className="odx-spin" /> {e.cloudOnly ? 'Downloading…' : 'Opening…'}</span> : (
          <>
            {!e.isDir && (k === 'image' || k === 'pdf' || k === 'other') && (
              <Tooltip content="Open with the default app"><button className="odx-iconbtn" onClick={() => onSecondary(e)} aria-label="Open with the default app"><ExternalLink size={14} strokeWidth={1.7} /></button></Tooltip>
            )}
            {!e.isDir && (k === 'pdf' || k === 'other') && (
              <button className="odx-btn" onClick={() => onAttach(e)}>Attach to page</button>
            )}
            {!e.isDir && (k === 'markdown' || k === 'docx') && (
              <Tooltip content={`Show in ${OS.fileManager}`}><button className="odx-iconbtn" onClick={() => onSecondary(e)} aria-label={`Show in ${OS.fileManager}`}><FolderOpen size={14} strokeWidth={1.7} /></button></Tooltip>
            )}
            {e.isDir ? <ChevronRight size={15} className="odx-row-chev" /> : (k === 'pdf' || k === 'other') ? null : (
              <button className="odx-btn primary" onClick={() => onOpen(e)}>
                {actionLabel(e)} {selected ? <CornerDownLeft size={12} strokeWidth={2} /> : <ArrowUpRight size={12} strokeWidth={2} />}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
});

export function RootIcon({ kind, size = 15 }: { kind: OneDriveRoot['kind']; size?: number }) {
  if (kind === 'sharepoint') return <Library size={size} strokeWidth={1.6} />;
  if (kind === 'business') return <Building2 size={size} strokeWidth={1.6} />;
  return <Cloud size={size} strokeWidth={1.6} />;
}

/** SharePoint libraries grouped by organization, in detection order. */
export function groupSharePoint(roots: OneDriveRoot[]): [string, OneDriveRoot[]][] {
  const m = new Map<string, OneDriveRoot[]>();
  for (const r of roots) if (r.kind === 'sharepoint') { const k = r.group || 'SharePoint'; m.set(k, [...(m.get(k) ?? []), r]); }
  return [...m];
}

function RootItem({ r, active, onPick }: { r: OneDriveRoot; active: boolean; onPick: () => void }) {
  return (
    <button className={`odx-rail-item ${active ? 'active' : ''}`} onClick={onPick} title={r.path}>
      <RootIcon kind={r.kind} /><span className="odx-ellipsis">{r.label}</span>
    </button>
  );
}

function LinkedList() {
  const me = useStore((s) => s.clientId);
  const ids = useStore((s) => {
    const out: string[] = [];
    for (const r of s.records.values()) if (r.type === 'page' && !r.deleted && r.external?.provider === 'onedrive' && r.external.clientId === me) out.push(r.id);
    return out.join(',');
  });
  const list = ids ? ids.split(',') : [];
  if (!list.length) return null;
  return (
    <>
      <div className="odx-rail-sep" />
      <div className="odx-rail-label">Linked pages</div>
      <nav className="odx-rail-group odx-linked scroll">
        {list.slice(0, 30).map((id) => <LinkedItem key={id} id={id} />)}
      </nav>
    </>
  );
}
function LinkedItem({ id }: { id: string }) {
  const page = useStore((s) => s.records.get(id));
  if (page?.type !== 'page' || !page.external) return null;
  return (
    <button className="odx-rail-item" title={page.external.path} onClick={() => { closeOneDriveBrowser(); void import('@/store').then((m) => m.navigate({ name: 'page', id })); }}>
      <Link2 size={14} strokeWidth={1.6} /><span className="odx-ellipsis">{page.title || page.external.name}</span>
    </button>
  );
}

function Skeleton() {
  return <div className="odx-skel">{Array.from({ length: 7 }, (_, i) => <div key={i} className="odx-skel-row" style={{ animationDelay: `${i * 60}ms` }} />)}</div>;
}

export function NoOneDrive({ error, compact }: { error?: string | null; compact?: boolean }) {
  const web = bridge.kind !== 'tauri';
  return (
    <div className={`odx-none ${compact ? 'compact' : ''}`}>
      <div className="odx-none-art" aria-hidden><span className="odx-none-ring" /><OneDriveGlyph size={compact ? 26 : 34} /></div>
      <strong>{web ? 'OneDrive works in the desktop app' : 'No OneDrive folder found'}</strong>
      <p>
        {web
          ? 'Monolith opens OneDrive files through the OneDrive app on your computer, so this needs the Monolith desktop app.'
          : IS_MAC
            ? <>Monolith uses the <b>OneDrive app</b> for Mac. Install it, sign in with your Microsoft account and let it set up your OneDrive folder, then come back here.</>
            : <>Monolith uses the <b>OneDrive app</b> that comes with Windows. Open OneDrive from the Start menu, sign in with your Microsoft account and let it set up your OneDrive folder, then come back here.</>}
      </p>
      {!web && <button className="odx-btn" onClick={() => void bridge.win.openExternal('https://www.microsoft.com/microsoft-365/onedrive/download')}>Get the OneDrive app <ArrowUpRight size={12} /></button>}
      {error && <span className="odx-none-err">{error}</span>}
    </div>
  );
}

function localGet(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } }
function localSet(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }
