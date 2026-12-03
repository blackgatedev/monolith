// Page-header chip for pages linked to a OneDrive file: "OneDrive · synced 2m ago" + menu.
import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { FolderOpen, Link2Off, Loader2, RefreshCw, AlertTriangle, ArrowDownToLine, Pause } from 'lucide-react';
import type { PageRecord } from '@monolith/shared';
import { useStore } from '@/store';
import { useMenu, type MenuItem } from '@/ui/Popover';
import { relTime } from '@/app/format';
import { useOneDrive, loadPrefs, openOneDriveBrowser } from './state';
import { reimport, retry, reveal, syncFromFile, unlink } from './engine';
import { OneDriveGlyph } from './Glyph';
import { OS } from '@/lib/platform';
import './onedrive.css';

export function OneDriveChip({ page }: { page: PageRecord }) {
  const ext = page.external;
  const me = useStore((s) => s.clientId);
  const st = useOneDrive((s) => s.sync[page.id]);
  const busy = useOneDrive((s) => !!s.busy[page.id]);
  const keep = useOneDrive((s) => s.prefs.keepInSync);
  const menu = useMenu();
  const btn = useRef<HTMLButtonElement>(null);
  const [, tick] = useState(0);
  useEffect(() => { void loadPrefs(); const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  if (!ext || ext.provider !== 'onedrive') return null;

  const mine = ext.clientId === me;
  const sync = ext.mode === 'sync';
  let label: string;
  let tone: '' | 'warn' | 'muted' = '';
  if (!mine) { label = `Linked on ${ext.device || 'another device'}`; tone = 'muted'; }
  else if (!sync) label = `Imported ${relTime(ext.syncedAt).toLowerCase()}`;
  else if (st?.missing) { label = 'File missing'; tone = 'warn'; }
  else if (!keep) { label = 'Sync paused'; tone = 'muted'; }
  else if (busy) label = 'Syncing…';
  else label = `Synced ${relTime(st?.syncedAt ?? ext.syncedAt).toLowerCase()}`;

  const items: MenuItem[] = [
    { id: 'path', label: ext.name, disabled: true, section: mine ? (sync ? 'Two-way sync with OneDrive' : 'Imported from OneDrive') : `Linked on ${ext.device || 'another device'}` },
    ...(mine ? [
      { id: 'reveal', label: `Show in ${OS.fileManager}`, icon: FolderOpen, separatorBefore: true, onSelect: () => void reveal(page.id) },
      ...(sync
        ? [st?.missing
          ? { id: 'retry', label: 'Try again', icon: RefreshCw, onSelect: () => void retry(page.id) }
          : { id: 'sync', label: 'Sync now', icon: RefreshCw, disabled: !keep, hint: keep ? undefined : 'Paused', onSelect: () => void syncFromFile(page.id) }]
        : /\.(docx|md|markdown|txt)$/i.test(ext.name) ? [{ id: 'reimport', label: 'Re-import from OneDrive', icon: ArrowDownToLine, onSelect: () => void reimport(page.id) }] : []),
      { id: 'browse', label: 'Open another file…', icon: OneDriveIcon, onSelect: () => openOneDriveBrowser({ spaceId: page.spaceId, parentId: page.parentId }) },
    ] as MenuItem[] : []),
    { id: 'unlink', label: 'Unlink', icon: Link2Off, danger: true, separatorBefore: true, onSelect: () => void unlink(page.id) },
  ];

  return (
    <>
      <motion.button
        ref={btn} className={`odx-chip ${tone}`} onClick={() => btn.current && menu.open(btn.current)}
        initial={{ opacity: 0, y: -2 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
        title={mine ? ext.path : ext.name}
      >
        <OneDriveGlyph size={14} />
        <span className="odx-chip-brand">OneDrive</span>
        <span className="odx-chip-dot" />
        {busy ? <Loader2 size={11} className="odx-spin" /> : tone === 'warn' ? <AlertTriangle size={11} /> : tone === 'muted' && mine ? <Pause size={10} /> : null}
        <span>{label}</span>
      </motion.button>
      {menu.render(items, 'bottom-start')}
    </>
  );
}

function OneDriveIcon({ size = 15 }: { size?: number; strokeWidth?: number }) {
  return <OneDriveGlyph size={size} />;
}
