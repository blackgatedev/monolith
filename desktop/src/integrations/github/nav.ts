// Navigation into the GitHub view (eager-safe: no heavy imports).
import { getState, navigate, useStore } from '@/store';

/** Opens a github.com path ("owner/repo/pull/1") in the viewer. `replace` swaps the current entry (filters, tabs). */
export function goGh(path: string, opts: { replace?: boolean } = {}) {
  const clean = path.replace(/^\/+/, '');
  const cur = getState().route;
  if (opts.replace && cur.name === 'github') {
    if ((cur.path ?? '') !== clean) useStore.setState({ route: { name: 'github', path: clean } });
    return;
  }
  navigate({ name: 'github', path: clean });
}

export function currentGhPath(): string {
  const r = getState().route;
  return r.name === 'github' ? r.path ?? '' : '';
}
