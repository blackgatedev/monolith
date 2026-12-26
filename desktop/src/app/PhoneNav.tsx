// Phone layout: the tab bar along the bottom edge, where a thumb reaches, and the swipe from the left
// edge that opens the drawer (the sidebar's phone form, see Sidebar.tsx).
// Same vocabulary as the desktop sidebar: Home, Search, New, Inbox, and the sidebar itself.
import { useEffect } from 'react';
import { Home as HomeIcon, Inbox as InboxIcon, Search, Plus, PanelLeft } from 'lucide-react';
import { getState, navigate, setUi, useRoute, useStore, useUi } from '@/store';
import { useNotifications } from '@/store/notifications';
import { isPhone } from '@/lib/platform';
import { inboxCount } from './tasks';
import { openNew } from './actions';

type TabIcon = React.ComponentType<{ size?: number; strokeWidth?: number }>;

function Tab({ icon: I, label, active, badge, onClick }: { icon: TabIcon; label: string; active?: boolean; badge?: number; onClick: () => void }) {
  return (
    <button className={`mtab-item${active ? ' active' : ''}`} aria-current={active ? 'page' : undefined} onClick={onClick}>
      <span className="mtab-icon">
        <I size={22} strokeWidth={active ? 1.9 : 1.6} />
        {!!badge && <span className="mtab-badge">{badge > 99 ? '99+' : badge}</span>}
      </span>
      <span className="mtab-label">{label}</span>
    </button>
  );
}

/** Tapping the tab you are already on goes back to the top of it, as tab bars do. */
function scrollRouteToTop() {
  document.querySelector<HTMLElement>('.route .scroll, .route [data-scroll-root]')?.scrollTo({ top: 0, behavior: 'smooth' });
}

export function PhoneTabs() {
  const route = useRoute();
  const due = useStore((s) => inboxCount(s.records));
  const unread = useNotifications((s) => s.unread);
  const drawer = useUi((u) => u.drawerOpen);
  const go = (name: 'home' | 'inbox') => { if (route.name === name) scrollRouteToTop(); else navigate({ name }); };
  return (
    <nav className="mtab" aria-label="Main">
      <Tab icon={HomeIcon} label="Home" active={route.name === 'home' && !drawer} onClick={() => go('home')} />
      <Tab icon={Search} label="Search" onClick={() => setUi({ searchOpen: true, paletteMode: 'all' })} />
      <button className="mtab-new" aria-label="New page" onClick={() => void openNew()}><Plus size={21} strokeWidth={1.8} /></button>
      <Tab icon={InboxIcon} label="Inbox" active={route.name === 'inbox' && !drawer} badge={unread + due} onClick={() => go('inbox')} />
      <Tab icon={PanelLeft} label="Browse" active={drawer} onClick={() => setUi({ drawerOpen: !drawer })} />
    </nav>
  );
}

const EDGE = 24;      // how close to the left edge the finger has to start
const TRAVEL = 44;    // how far right it has to go

/** A swipe in from the left edge opens the drawer (while nothing else is open over the page). */
export function useEdgeSwipe(): void {
  useEffect(() => {
    let track: { x: number; y: number; id: number } | null = null;
    const down = (e: PointerEvent) => {
      track = null;
      if (e.pointerType !== 'touch' || !e.isPrimary || e.clientX > EDGE || !isPhone()) return;
      const ui = getState().ui;
      if (ui.drawerOpen || ui.searchOpen || ui.settingsOpen) return;
      if (document.querySelector('.mono-sheet-root, .mono-modal-root, .us-root')) return;
      track = { x: e.clientX, y: e.clientY, id: e.pointerId };
    };
    const move = (e: PointerEvent) => {
      if (!track || e.pointerId !== track.id) return;
      const dx = e.clientX - track.x, dy = Math.abs(e.clientY - track.y);
      if (dy > 36 && dy > dx) { track = null; return; }
      if (dx > TRAVEL && dx > dy * 1.4) { track = null; setUi({ drawerOpen: true }); }
    };
    const end = () => { track = null; };
    window.addEventListener('pointerdown', down, { capture: true, passive: true });
    window.addEventListener('pointermove', move, { capture: true, passive: true });
    window.addEventListener('pointerup', end, { capture: true, passive: true });
    window.addEventListener('pointercancel', end, { capture: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', down, { capture: true });
      window.removeEventListener('pointermove', move, { capture: true });
      window.removeEventListener('pointerup', end, { capture: true });
      window.removeEventListener('pointercancel', end, { capture: true });
    };
  }, []);
}
