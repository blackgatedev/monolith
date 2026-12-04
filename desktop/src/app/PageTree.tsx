// Space nodes + infinitely nested page tree. Pointer-based drag & drop (works inside Tauri's webview,
// where HTML5 DnD is intercepted), fractional keys via keyBetween, inline rename, animated expand.
import { memo, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { create } from 'zustand';
import { ChevronRight, MoreHorizontal, Plus, Folder, Table2, LayoutDashboard, Settings2, Users, Cloud, Trash2, FileUp, FolderUp, Import } from 'lucide-react';
import { keyBetween, keysAfter, type ID, type PageRecord, type SpaceRecord } from '@monolith/shared';
import { getState, mutateMany, navigate, selectChildren, selectWorkspaceSpaces, setUi, softDelete, updatePage, updateSpace, useChildren, usePage, useSpace, useStore } from '@/store';
import { useSyncStore } from '@/lib/sync';
import { toast } from '@/ui/Toast';
import { beginReorder, moveInList, reorderKey, stepInList, useReorderRow, type ReorderPos } from '@/ui/reorder';
import { IconView } from '@/ui/IconView';
import { AvatarStack } from '@/ui/Avatar';
import { useMenu } from '@/ui/Popover';
import { useContextMenu } from '@/ui/ContextMenu';
import { confirm } from '@/ui/Modal';
import { movePage, openNew } from './actions';
import { pageMenuItems } from './PageMenu';
import { startRename, setExpanded, toggleExpanded, useExpanded, useTree } from './treeState';
import { useMembers } from './members';
import { AiDot } from '@/ui/AiPresence';
import { useAiStore, isActive } from '@/store/ai';
import { IS_TOUCH } from '@/lib/platform';

/** Active AI on this page, or (for databases) on any of its rows. */
function useAiInSubtree(id: ID, isDb: boolean) {
  return useAiStore((s) => Object.values(s.sessions).some((x) => isActive(x) && x.pageId && (x.pageId === id || (isDb && (getState().records.get(x.pageId) as PageRecord | undefined)?.parentId === id))));
}

const EASE = [0.22, 1, 0.36, 1] as const;
const INDENT = 14;

// ── Drag state ──────────────────────────────────────────────────────────────
type DropPos = 'before' | 'after' | 'inside';
interface DragState { dragId: ID | null; targetId: string | null; pos: DropPos | null; x: number; y: number; label: string }
const useDrag = create<DragState>(() => ({ dragId: null, targetId: null, pos: null, x: 0, y: 0, label: '' }));

function beginPointerDrag(e: React.PointerEvent, page: PageRecord) {
  // A finger that moves is scrolling the tree: on touch a page is moved from its menu ("Move to").
  if (e.button !== 0 || (IS_TOUCH && e.pointerType === 'touch')) return;
  const sx = e.clientX, sy = e.clientY;
  let started = false;
  const move = (ev: PointerEvent) => {
    if (!started) {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
      started = true;
      document.body.classList.add('tree-dragging');
      useDrag.setState({ dragId: page.id, label: page.title || 'Untitled' });
    }
    const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
    const row = el?.closest<HTMLElement>('[data-drop-id]');
    let targetId: string | null = null, pos: DropPos | null = null;
    if (row && row.dataset.dropId !== page.id) {
      const r = row.getBoundingClientRect();
      const rel = (ev.clientY - r.top) / r.height;
      targetId = row.dataset.dropId!;
      if (row.dataset.dropKind === 'space') pos = 'inside';
      else if (row.dataset.acceptsInside === 'true') pos = rel < 0.28 ? 'before' : rel > 0.72 ? 'after' : 'inside';
      else pos = rel < 0.5 ? 'before' : 'after';
      // don't allow dropping into own subtree
      if (isDescendant(targetId, page.id)) { targetId = null; pos = null; }
    }
    useDrag.setState({ targetId, pos, x: ev.clientX, y: ev.clientY });
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    document.body.classList.remove('tree-dragging');
    const { targetId, pos } = useDrag.getState();
    useDrag.setState({ dragId: null, targetId: null, pos: null });
    if (!started) return;
    // swallow the click that follows a drag
    const swallow = (ce: MouseEvent) => { ce.stopPropagation(); ce.preventDefault(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
    if (targetId && pos) void drop(page.id, targetId, pos);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

function isDescendant(id: ID, ancestor: ID): boolean {
  const recs = getState().records;
  let cur = recs.get(id) as PageRecord | undefined;
  const seen = new Set<ID>();
  while (cur && cur.type === 'page' && cur.parentId && !seen.has(cur.id)) {
    if (cur.parentId === ancestor) return true;
    seen.add(cur.id);
    cur = recs.get(cur.parentId) as PageRecord | undefined;
  }
  return false;
}

async function drop(dragId: ID, targetId: string, pos: DropPos) {
  const s = getState();
  const page = s.records.get(dragId) as PageRecord | undefined;
  if (!page) return;
  if (targetId.startsWith('space:')) {
    const spaceId = targetId.slice(6);
    await movePage(page, spaceId, null);
    setExpanded(targetId, true);
    return;
  }
  const target = s.records.get(targetId) as PageRecord | undefined;
  if (!target || target.type !== 'page') return;
  if (pos === 'inside') {
    await movePage(page, target.spaceId, target.id);
    setExpanded(target.id, true);
    return;
  }
  const sib = selectChildren(s, target.spaceId, target.parentId).filter((x) => x.id !== page.id);
  const i = sib.findIndex((x) => x.id === target.id);
  const prev = pos === 'before' ? sib[i - 1]?.sortKey ?? null : target.sortKey;
  const next = pos === 'before' ? target.sortKey : sib[i + 1]?.sortKey ?? null;
  await movePage(page, target.spaceId, target.parentId, { prev, next });
}

export function DragGhost() {
  const d = useDrag();
  if (!d.dragId) return null;
  return <div className="tree-ghost" style={{ transform: `translate(${d.x + 12}px, ${d.y + 6}px)` }}>{d.label}</div>;
}

// ── Space reordering (fractional sortKey, like pages) ───────────────────────
/** Spaces shown alongside `space` in the sidebar (same workspace), in order. */
const siblingSpaces = (space: SpaceRecord) => selectWorkspaceSpaces(getState(), space.workspaceId ?? null);
/** Reordering writes the space record: local spaces, or cloud spaces I administer (the order is shared). */
const canReorderSpace = (space: SpaceRecord, role: string | undefined) => space.storage === 'local' || role === 'owner' || role === 'admin';

async function placeSpace(dragId: ID, order: ID[]) {
  const recs = getState().records;
  const list = order.map((id) => recs.get(id) as SpaceRecord | undefined).filter((x): x is SpaceRecord => !!x && x.type === 'space');
  const i = list.findIndex((x) => x.id === dragId);
  const me = list[i];
  if (!me) return;
  const prev = list[i - 1]?.sortKey ?? null, next = list[i + 1]?.sortKey ?? null;
  if (prev === null || next === null || prev < next) {
    await updateSpace(me, { sortKey: keyBetween(prev, next) });
    return;
  }
  // Equal neighbour keys (older spaces can share one): re-key the list in its new order.
  const roles = useSyncStore.getState().roles;
  if (!list.every((x) => canReorderSpace(x, roles[x.id]))) { toast('Only workspace admins can reorder these spaces'); return; }
  const keys = keysAfter(null, list.length);
  await mutateMany(list.map((x, j) => ({ type: 'space' as const, id: x.id, spaceId: x.spaceId, patch: { sortKey: keys[j]! } })));
}
function dropSpace(dragId: ID, targetId: ID, pos: ReorderPos) {
  const space = getState().records.get(dragId) as SpaceRecord | undefined;
  if (!space) return;
  const ids = siblingSpaces(space).map((x) => x.id);
  void placeSpace(dragId, moveInList(ids, dragId, targetId, pos));
}
function stepSpace(space: SpaceRecord, dir: -1 | 1) {
  const ids = siblingSpaces(space).map((x) => x.id);
  const n = stepInList(ids, ids, space.id, dir);
  if (n) void placeSpace(space.id, n);
}

// ── Space node ──────────────────────────────────────────────────────────────
export const SpaceNode = memo(function SpaceNode({ id }: { id: ID }) {
  const space = useSpace(id);
  const key = `space:${id}`;
  const expanded = useExpanded(key);
  const drop = useDrag((s) => (s.targetId === key ? s.pos : null));
  const active = useStore((s) => s.route.name === 'space' && s.route.id === id);
  const members = useMembers(space?.storage === 'cloud' ? id : null);
  const role = useSyncStore((s) => s.roles[id]);
  const reorderCls = useReorderRow('spaces', id);
  const menu = useMenu();
  const cm = useContextMenu();
  const more = useRef<HTMLButtonElement>(null);
  if (!space) return null;
  const sortable = canReorderSpace(space, role);

  const items = [
    { id: 'open', label: 'Space overview', icon: LayoutDashboard, onSelect: () => navigate({ name: 'space', id }) },
    { id: 'new', label: 'New page', icon: Plus, onSelect: () => void openNew({ spaceId: id }) },
    {
      id: 'import', label: 'Import', icon: Import, submenu: [
        { id: 'md', label: 'Markdown files…', icon: FileUp, onSelect: () => void import('./importers').then((m) => m.pickAndImportMarkdown({ spaceId: id })) },
        { id: 'folder', label: 'Markdown folder…', icon: FolderUp, onSelect: () => void import('./importers').then((m) => m.pickAndImportFolder({ spaceId: id })) },
      ],
    },
    ...(space.storage === 'cloud' ? [{ id: 'members', label: 'Members', icon: Users, onSelect: () => navigate({ name: 'space', id, tab: 'members' }) }] : []),
    { id: 'settings', label: 'Space settings', icon: Settings2, onSelect: () => navigate({ name: 'space', id, tab: 'settings' }) },
    {
      id: 'del', label: 'Delete space', icon: Trash2, danger: true, separatorBefore: true,
      onSelect: async () => {
        if (await confirm({ title: `Delete “${space.name}”?`, body: 'Every page in this space will be deleted. A backup is kept under Settings → Backups.', confirm: 'Delete space', danger: true })) {
          await softDelete(space);
          if (getState().route.name === 'space') navigate({ name: 'home' });
        }
      },
    },
  ];

  return (
    <div className="tree-space">
      <div
        className={`sb-row space-row ${active ? 'active' : ''} ${drop ? 'drop-inside' : ''} ${reorderCls}`}
        data-drop-id={key} data-drop-kind="space"
        {...(sortable ? { 'data-reorder-group': 'spaces', 'data-reorder-id': id, 'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown' } : {})}
        role="treeitem" aria-expanded={expanded} tabIndex={0}
        onPointerDown={sortable ? (e) => beginReorder(e, { group: 'spaces', id, onDrop: dropSpace }) : undefined}
        onClick={() => toggleExpanded(key)}
        onDoubleClick={() => navigate({ name: 'space', id })}
        onKeyDown={(e) => {
          if (sortable && reorderKey(e, 'spaces', id, (dir) => stepSpace(space, dir))) return;
          if (e.key === 'Enter') toggleExpanded(key);
        }}
        onContextMenu={cm.onContextMenu}
        style={{ paddingLeft: 6 }}
      >
        <span className={`tree-chev ${expanded ? 'open' : ''}`}><ChevronRight size={13} strokeWidth={2} /></span>
        <span className="sb-row-icon"><IconView icon={space.icon} size={16} fallback={Folder} /></span>
        <span className="sb-row-title">{space.name}</span>
        {space.storage === 'cloud' && members.length > 1 && <AvatarStack users={members.map((m) => ({ id: m.userId, name: m.user?.name ?? '?', avatarAssetId: m.user?.avatarAssetId }))} size={16} />}
        {space.storage === 'cloud' && members.length <= 1 && <Cloud size={12} strokeWidth={1.7} className="sb-row-meta" />}
        <span className="sb-row-actions">
          <button ref={more} className="mono-iconbtn xs" aria-label="Space options" onClick={(e) => { e.stopPropagation(); more.current && menu.open(more.current); }}><MoreHorizontal size={14} /></button>
          <button className="mono-iconbtn xs" aria-label="New page" onClick={(e) => { e.stopPropagation(); void openNew({ spaceId: id }); }}><Plus size={14} /></button>
        </span>
      </div>
      <Collapse open={expanded}>
        <Children spaceId={id} parentId={null} depth={1} />
      </Collapse>
      {menu.render(items)}
      {cm.render(items)}
    </div>
  );
});

function Collapse({ open, children }: { open: boolean; children: React.ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          className="tree-collapse"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ height: { duration: 0.24, ease: EASE }, opacity: { duration: 0.18 } }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

const Children = memo(function Children({ spaceId, parentId, depth }: { spaceId: string; parentId: ID | null; depth: number }) {
  const all = useChildren(spaceId, parentId);
  const kids = all.some((k) => k.isTemplate) ? all.filter((k) => !k.isTemplate) : all;
  if (!kids.length) {
    return (
      <div className="sb-row tree-empty" style={{ paddingLeft: 6 + depth * INDENT + 20 }}>
        {parentId ? 'No pages inside' : <button className="tree-empty-btn" onClick={() => void openNew({ spaceId })}><Plus size={13} /> Add a page</button>}
      </div>
    );
  }
  return <>{kids.map((k) => <TreeRow key={k.id} id={k.id} depth={depth} />)}</>;
});

const TreeRow = memo(function TreeRow({ id, depth }: { id: ID; depth: number }) {
  const page = usePage(id);
  const expanded = useExpanded(id);
  const active = useStore((s) => s.route.name === 'page' && s.route.id === id);
  const hasKids = useStore((s) => (page?.kind === 'page' ? selectChildren(s, page.spaceId, id).length > 0 : false));
  const drop = useDrag((s) => (s.targetId === id ? s.pos : null));
  const dragging = useDrag((s) => s.dragId === id);
  const renaming = useTree((s) => s.renaming === id);
  const aiHere = useAiInSubtree(id, page?.kind === 'database');
  const menu = useMenu();
  const cm = useContextMenu();
  const more = useRef<HTMLButtonElement>(null);
  if (!page) return null;
  const isDb = page.kind === 'database';

  return (
    <div className="tree-node">
      <div
        className={`sb-row ${active ? 'active' : ''} ${drop ? `drop-${drop}` : ''} ${dragging ? 'dragging' : ''}`}
        data-drop-id={id} data-drop-kind="page" data-accepts-inside={!isDb}
        role="treeitem" aria-expanded={isDb ? undefined : expanded} aria-selected={active} tabIndex={0}
        style={{ paddingLeft: 6 + depth * INDENT, ['--indent' as string]: `${6 + depth * INDENT}px` }}
        onPointerDown={(e) => { if (!renaming && !(e.target as HTMLElement).closest('button')) beginPointerDrag(e, page); }}
        onClick={() => navigate({ name: 'page', id })}
        onDoubleClick={(e) => { e.preventDefault(); startRename(id); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') navigate({ name: 'page', id });
          else if (e.key === 'F2') startRename(id);
          else if (e.key === 'ArrowRight' && !isDb) setExpanded(id, true);
          else if (e.key === 'ArrowLeft') setExpanded(id, false);
        }}
        onContextMenu={cm.onContextMenu}
      >
        <button
          className={`tree-chev ${expanded ? 'open' : ''} ${!hasKids && !isDb ? 'empty' : ''} ${isDb ? 'hidden' : ''}`}
          onClick={(e) => { e.stopPropagation(); toggleExpanded(id); }}
          aria-label={expanded ? 'Collapse' : 'Expand'} tabIndex={-1}
        >
          <ChevronRight size={13} strokeWidth={2} />
        </button>
        <span className="sb-row-icon"><IconView icon={page.icon} size={16} fallback={isDb ? Table2 : undefined} /></span>
        {renaming ? <RenameInput page={page} /> : <span className="sb-row-title">{page.title || 'Untitled'}</span>}
        {aiHere && <AiDot />}
        <span className="sb-row-actions">
          <button ref={more} className="mono-iconbtn xs" aria-label="Page options" onClick={(e) => { e.stopPropagation(); more.current && menu.open(more.current); }}><MoreHorizontal size={14} /></button>
          {!isDb && <button className="mono-iconbtn xs" aria-label="Add subpage" onClick={(e) => { e.stopPropagation(); void openNew({ spaceId: page.spaceId, parentId: id }); }}><Plus size={14} /></button>}
        </span>
      </div>
      {!isDb && (
        <Collapse open={expanded}>
          <Children spaceId={page.spaceId} parentId={id} depth={depth + 1} />
        </Collapse>
      )}
      {menu.isOpen && menu.render(pageMenuItems(page, { inSidebar: true }))}
      {cm.isOpen && cm.render(pageMenuItems(page, { inSidebar: true }))}
    </div>
  );
});

function RenameInput({ page }: { page: PageRecord }) {
  const [v, setV] = useState(page.title);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const commit = () => { if (v !== page.title) void updatePage(page, { title: v }); startRename(null); };
  return (
    <input
      ref={ref} className="tree-rename" value={v}
      onChange={(e) => setV(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commit(); else if (e.key === 'Escape') startRename(null); }}
      onBlur={commit}
    />
  );
}

/** Opens the create-space modal (exported for palette). */
export const openCreateSpace = () => setUi({ createSpaceOpen: true });
