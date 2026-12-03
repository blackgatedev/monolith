// Which AI session the details popover shows (one at a time, app-wide) and the props that make a
// row open it. Kept apart from AiDetails.tsx so rows can import it without an import cycle.
import type { KeyboardEvent, MouseEvent } from 'react';
import { create } from 'zustand';
import type { AiLastActive, AiSession } from '@monolith/shared';

export type AiDetailsSource = AiSession | AiLastActive;

interface DetailsState {
  /** session id (AiLastActive.sessionId for last-active entries) */
  id: string | null;
  /** snapshot shown when the live store no longer has the session */
  source: AiDetailsSource | null;
  anchor: HTMLElement | null;
}
export const useAiDetails = create<DetailsState>(() => ({ id: null, source: null, anchor: null }));

export const detailsIdOf = (x: AiDetailsSource) => ('sessionId' in x ? x.sessionId : x.id);

// The popover closes on pointerdown outside it, which includes the row that opened it; the click that
// follows must not reopen it (a second click on the same row toggles it off).
let lastClose: { anchor: HTMLElement | null; at: number } = { anchor: null, at: 0 };

/** Open (or toggle off, when it's already showing this session) the details popover. */
export function openAiDetails(x: AiDetailsSource, anchor: HTMLElement) {
  const id = detailsIdOf(x);
  const cur = useAiDetails.getState();
  if (cur.id === id && cur.anchor === anchor) { closeAiDetails(); return; }
  if (!cur.id && lastClose.anchor === anchor && Date.now() - lastClose.at < 400) return;
  useAiDetails.setState({ id, source: x, anchor });
}
export function closeAiDetails() {
  lastClose = { anchor: useAiDetails.getState().anchor, at: Date.now() };
  useAiDetails.setState({ id: null, source: null, anchor: null });
}

/** Props for a row that opens the details popover: click, Enter/Space, ARIA. */
export function detailsTrigger(x: AiDetailsSource, opts: { anchor?: () => HTMLElement | null; before?: () => void } = {}) {
  const open = (el: HTMLElement) => { opts.before?.(); openAiDetails(x, opts.anchor?.() ?? el); };
  return {
    role: 'button' as const,
    tabIndex: 0,
    'aria-haspopup': 'dialog' as const,
    onClick: (e: MouseEvent<HTMLElement>) => {
      // Inner links/buttons keep their own action.
      if ((e.target as HTMLElement).closest('a, button, [data-no-details]') && e.target !== e.currentTarget) return;
      e.stopPropagation();
      open(e.currentTarget);
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      e.stopPropagation();
      open(e.currentTarget);
    },
  };
}
