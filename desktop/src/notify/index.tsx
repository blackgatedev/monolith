// Entry for a desktop popup card window (index.html?notify&slot=N). Owner: core agent.
import { createRoot } from 'react-dom/client';
import { NotifyCard } from './NotifyStack';
import './notify.css';

export function mountNotify() {
  document.documentElement.classList.add('mn-notify');
  document.title = 'Monolith notification';
  const slot = Number(new URLSearchParams(location.search).get('slot') ?? 0) || 0;
  createRoot(document.getElementById('root')!).render(<NotifyCard slot={slot} />);
}
