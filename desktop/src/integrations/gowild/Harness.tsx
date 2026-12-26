// TEMP dev harness (?gowild | &demo): GoWild on its own in the browser preview.
// `&demo` seeds one sample fare board (dev only, labelled as an imported page) to exercise the map and fare list.
import { createRoot } from 'react-dom/client';
import { bridge } from '@/lib/bridge';
import { Toaster } from '@/ui/Toast';
import { localDate } from './fares';
import GoWildView from './GoWildView';
import '@/app/app.css';

export async function mountGoWildHarness() {
  const q = new URLSearchParams(location.search);
  if (q.has('demo')) {
    const date = localDate(1);
    const at = (h: number, m: number) => `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
    await bridge.kv.set('gowild.boards.v1:' + JSON.stringify([undefined, undefined, undefined]), [{
      query: { origin: 'DEN', destination: 'MCO', date }, capturedAt: Date.now(), source: 'Imported page',
      fares: [
        { id: 'a', kind: 'gowild', departure: at(6, 5), arrival: at(11, 52), path: ['DEN', 'MCO'], duration: '3h 47m', stops: 'Nonstop', price: 14.98, seats: 4 },
        { id: 'b', kind: 'gowild', departure: at(9, 40), arrival: at(18, 15), path: ['DEN', 'ATL', 'MCO'], duration: '6h 35m', stops: '1 Stop', price: 29.96, seats: null },
        { id: 'c', kind: 'standard', departure: at(13, 20), arrival: at(19, 2), path: ['DEN', 'MCO'], duration: '3h 42m', stops: 'Nonstop', price: 89, seats: null },
      ],
    }]);
  }
  const el = document.getElementById('root')!;
  el.style.cssText = 'position:fixed;inset:0;background:var(--bg);--titlebar-h:0px';
  createRoot(el).render(<><GoWildView /><Toaster /></>);
}
