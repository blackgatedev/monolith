// Pointer-driven reordering for short vertical lists (pins, spaces, workspaces). Pointer events rather than
// HTML5 drag and drop, which Tauri's webview intercepts. Rows opt in with `data-reorder-group` +
// `data-reorder-id`; while dragging, each row reads its own drop indicator from `useReorderRow`.
// Keyboard: `reorderKey(e, …)` maps Alt+↑ / Alt+↓ to a one-step move for accessibility.
import { create } from 'zustand';
import { IS_TOUCH } from '@/lib/platform';

export type ReorderPos = 'before' | 'after';

interface ReorderState { group: string | null; dragId: string | null; targetId: string | null; pos: ReorderPos | null }
const useReorder = create<ReorderState>(() => ({ group: null, dragId: null, targetId: null, pos: null }));

/** This row's live drag state: `'dragging'`, `'drop-before'`, `'drop-after'` or `''` (a class name). */
export function useReorderRow(group: string, id: string): string {
  return useReorder((s) => {
    if (s.group !== group) return '';
    if (s.dragId === id) return 'dragging';
    return s.targetId === id && s.pos ? `drop-${s.pos}` : '';
  });
}

/** `list` with `dragId` moved before/after `targetId` (unchanged when either is missing or they're equal). */
export function moveInList(list: readonly string[], dragId: string, targetId: string, pos: ReorderPos): string[] {
  if (dragId === targetId || !list.includes(dragId) || !list.includes(targetId)) return [...list];
  const out = list.filter((x) => x !== dragId);
  const i = out.indexOf(targetId);
  out.splice(pos === 'before' ? i : i + 1, 0, dragId);
  return out;
}

/** One step up (-1) or down (+1) among `visible` ids, applied to the full `list` (hidden ids keep their slots). */
export function stepInList(list: readonly string[], visible: readonly string[], id: string, dir: -1 | 1): string[] | null {
  const i = visible.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= visible.length) return null;
  return moveInList(list, id, visible[j]!, dir < 0 ? 'before' : 'after');
}

/** Ordered view of `items`: ids in `order` first (in that order), then everything else in its default order. */
export function applyOrder<T extends { id: string }>(items: readonly T[], order: readonly string[] | undefined | null): T[] {
  if (!order?.length) return [...items];
  const rank = new Map(order.map((id, i) => [id, i]));
  const known = items.filter((x) => rank.has(x.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  return [...known, ...items.filter((x) => !rank.has(x.id))];
}

/** Alt+↑ / Alt+↓ on a focused row: calls `move(-1 | 1)` and keeps focus on the row after it re-renders. */
export function reorderKey(e: React.KeyboardEvent, group: string, id: string, move: (dir: -1 | 1) => void): boolean {
  if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return false;
  e.preventDefault();
  e.stopPropagation();
  move(e.key === 'ArrowUp' ? -1 : 1);
  refocus(group, id);
  return true;
}

function refocus(group: string, id: string) {
  const sel = `[data-reorder-group="${CSS.escape(group)}"][data-reorder-id="${CSS.escape(id)}"]`;
  // twice: once after React commits the optimistic order, once after the persisted record lands
  for (const ms of [0, 120]) setTimeout(() => (document.querySelector<HTMLElement>(sel))?.focus({ preventScroll: false }), ms);
}

/**
 * Start a (potential) drag from a row's pointerdown. Nothing happens until the pointer travels 5px, so plain
 * clicks still click; after a real drag the trailing click is swallowed. `onDrop` gets the drop target.
 */
export function beginReorder(e: React.PointerEvent, opts: { group: string; id: string; onDrop: (dragId: string, targetId: string, pos: ReorderPos) => void }) {
  // A finger that moves is scrolling the list: on touch, order is changed from the row's menu instead.
  if (e.button !== 0 || (IS_TOUCH && e.pointerType === 'touch') || (e.target as HTMLElement).closest('button:not([data-reorder-id]), input, [data-no-drag]')) return;
  const { group, id } = opts;
  const sx = e.clientX, sy = e.clientY;
  let started = false;
  const move = (ev: PointerEvent) => {
    if (!started) {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
      started = true;
      document.body.classList.add('reorder-dragging');
      useReorder.setState({ group, dragId: id, targetId: null, pos: null });
    }
    const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
    const row = el?.closest<HTMLElement>(`[data-reorder-group="${CSS.escape(group)}"]`);
    const targetId = row?.dataset.reorderId ?? null;
    if (!row || !targetId || targetId === id) { useReorder.setState({ targetId: null, pos: null }); return; }
    const r = row.getBoundingClientRect();
    useReorder.setState({ targetId, pos: ev.clientY < r.top + r.height / 2 ? 'before' : 'after' });
  };
  const end = (commit: boolean) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', esc, true);
    document.body.classList.remove('reorder-dragging');
    const { targetId, pos } = useReorder.getState();
    useReorder.setState({ group: null, dragId: null, targetId: null, pos: null });
    if (!started) return;
    const swallow = (ce: MouseEvent) => { ce.stopPropagation(); ce.preventDefault(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
    if (commit && targetId && pos) opts.onDrop(id, targetId, pos);
  };
  const up = () => end(true);
  const cancel = () => end(false);
  const esc = (ke: KeyboardEvent) => { if (ke.key === 'Escape' && started) { ke.stopPropagation(); end(false); } };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('keydown', esc, true);
}
