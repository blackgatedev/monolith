import { useRef } from 'react';
import { MoreHorizontal, Maximize2, Type, Pin, PinOff, CopyPlus, FolderInput, FileDown, Trash2, PencilLine, Link2, FilePlus, LayoutTemplate, FileText, FileType, Printer, Import, FileUp, FolderUp } from 'lucide-react';
import type { PageRecord } from '@monolith/shared';
import { getState, selectSettings, selectSpaces, updatePage, usePage } from '@/store';
import { useSyncStore } from '@/lib/sync';
import { featureAllowedIn } from '@/lib/features';
import { useMenu, type MenuItem } from '@/ui/Popover';
import { Tooltip } from '@/ui/Tooltip';
import { copyText, deletePage, duplicatePage, exportMarkdown, movePage, openNew, togglePin } from './actions';
import { startRename } from './treeState';

export function pageMenuItems(page: PageRecord, opts: { inSidebar?: boolean } = {}): MenuItem[] {
  const s = getState();
  const pinned = selectSettings(s)?.pinned.includes(page.id) ?? false;
  const spaces = selectSpaces(s);
  const items: MenuItem[] = [];
  // Workspace feature toggles (owner/admin-controlled): shown disabled with the reason, never silently missing.
  const canExport = featureAllowedIn('export', page.spaceId);
  const canTemplate = featureAllowedIn('memberTemplates', page.spaceId) && (page.kind !== 'database' || featureAllowedIn('memberDatabases', page.spaceId));
  if (opts.inSidebar) {
    items.push({ id: 'rename', label: 'Rename', icon: PencilLine, onSelect: () => startRename(page.id) });
    if (page.kind === 'page') items.push({ id: 'sub', label: 'Add subpage', icon: FilePlus, onSelect: () => void openNew({ spaceId: page.spaceId, parentId: page.id }) });
    if (page.kind === 'page') items.push({
      id: 'import', label: 'Import into page', icon: Import, submenu: [
        { id: 'md', label: 'Markdown files…', icon: FileUp, onSelect: () => void import('./importers').then((m) => m.pickAndImportMarkdown({ spaceId: page.spaceId, parentId: page.id })) },
        { id: 'folder', label: 'Markdown folder…', icon: FolderUp, onSelect: () => void import('./importers').then((m) => m.pickAndImportFolder({ spaceId: page.spaceId, parentId: page.id })) },
      ],
    });
  } else {
    items.push(
      { id: 'full', label: 'Full width', icon: Maximize2, checked: page.fullWidth, onSelect: () => void updatePage(page, { fullWidth: !page.fullWidth }) },
      {
        id: 'font', label: 'Font', icon: Type, submenu: (['sans', 'serif', 'mono'] as const).map((f) => ({
          id: f, label: f === 'sans' ? 'Sans · Geist' : f === 'serif' ? 'Serif · Fraunces' : 'Mono · JetBrains', checked: page.font === f, onSelect: () => void updatePage(page, { font: f }),
        })),
      },
    );
  }
  items.push(
    { id: 'pin', label: pinned ? 'Unpin' : 'Pin to sidebar', icon: pinned ? PinOff : Pin, separatorBefore: !opts.inSidebar, onSelect: () => togglePin(page.id) },
    { id: 'dup', label: 'Duplicate', icon: CopyPlus, onSelect: () => void duplicatePage(page) },
    {
      id: 'move', label: 'Move to', icon: FolderInput,
      submenu: spaces.map((sp) => {
        // Viewers can't receive pages: shown, but refused up front.
        const viewOnly = sp.storage === 'cloud' && useSyncStore.getState().roles[sp.id] === 'viewer';
        return {
          id: sp.id, label: sp.name, icon: sp.icon ?? undefined, checked: sp.id === page.spaceId && !page.parentId,
          disabled: viewOnly, hint: viewOnly ? 'View only' : undefined,
          onSelect: () => void movePage(page, sp.id, null),
        };
      }),
    },
    { id: 'link', label: 'Copy page ID', icon: Link2, onSelect: () => void copyText(`monolith://page/${page.id}`, 'Page link copied') },
    !canExport ? { id: 'export', label: 'Export', icon: FileDown, disabled: true, hint: 'Disabled by admin', onSelect: () => {} } : {
      id: 'export', label: 'Export', icon: FileDown, submenu: [
        { id: 'md', label: 'Markdown (.md)', icon: FileText, onSelect: () => void exportMarkdown(page) },
        { id: 'docx', label: 'Word (.docx)', icon: FileType, onSelect: () => void import('./export').then((m) => m.exportDocx(page)) },
        { id: 'pdf', label: 'PDF', icon: Printer, onSelect: () => void import('./export').then((m) => m.exportPdf(page)) },
      ],
    },
    { id: 'tpl', label: 'Save as template', icon: LayoutTemplate, disabled: !canTemplate, hint: canTemplate ? undefined : 'Disabled by admin', onSelect: () => void import('@/templates').then((m) => m.openSaveAsTemplate(page)) },
    { id: 'del', label: 'Delete', icon: Trash2, danger: true, separatorBefore: true, onSelect: () => void deletePage(page) },
  );
  return items;
}

export function PageMenuButton({ id }: { id: string }) {
  const page = usePage(id);
  const menu = useMenu();
  const btn = useRef<HTMLButtonElement>(null);
  if (!page) return null;
  return (
    <>
      <Tooltip content="Page options">
        <button ref={btn} className="mono-iconbtn" aria-label="Page options" onClick={() => btn.current && menu.open(btn.current)}>
          <MoreHorizontal size={17} strokeWidth={1.6} />
        </button>
      </Tooltip>
      {menu.render(pageMenuItems(page), 'bottom-end')}
    </>
  );
}
