// Open/close API. The shell's existing `ui.searchOpen` flag is the source of truth, so the
// sidebar row and Ctrl+Space/Ctrl+P handlers in Shell keep working unchanged.
import { create } from 'zustand';
import { getState, setUi } from '@/store';

interface SearchUiState {
  /** Query to seed the input with on the next open. */
  initial: string;
  /** Bumped on every open so the panel re-seeds even if `initial` didn't change. */
  nonce: number;
}
export const useSearchUi = create<SearchUiState>(() => ({ initial: '', nonce: 0 }));

/** Open universal search, optionally pre-filled (e.g. `openSearch('in:golf ')`). */
export function openSearch(initialQuery = '', mode: 'all' | 'pages' = 'all') {
  useSearchUi.setState((s) => ({ initial: initialQuery, nonce: s.nonce + 1 }));
  setUi({ searchOpen: true, paletteMode: mode });
}
export function closeSearch() { setUi({ searchOpen: false }); }
export function toggleSearch(mode: 'all' | 'pages' = 'all') {
  if (getState().ui.searchOpen) closeSearch(); else openSearch('', mode);
}
