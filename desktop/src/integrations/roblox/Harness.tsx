// TEMP dev harness (?roblox | &showcase | &connect): Roblox analytics on sample data in the browser.
import { createRoot } from 'react-dom/client';
import { Toaster } from '@/ui/Toast';
import { ConfirmHost } from '@/ui/Modal';
import { useDemoBackend } from './api';
import { mockBackend } from './mock';
import RobloxView from './RobloxView';
import { useRoblox } from './store';
import '@/app/app.css';

export async function mountRobloxHarness() {
  const q = new URLSearchParams(location.search);
  await useDemoBackend();
  if (q.has('connect')) await mockBackend.deleteGame('demo');
  if (q.has('showcase')) useRoblox.setState({ showcase: 'demo' });
  const el = document.getElementById('root')!;
  el.style.cssText = 'position:fixed;inset:0;background:var(--bg);--titlebar-h:0px';
  createRoot(el).render(<><RobloxView /><Toaster /><ConfirmHost /></>);
}
