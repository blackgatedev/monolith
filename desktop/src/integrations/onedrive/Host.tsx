// Mounted once by the Shell: loads the OneDrive browser chunk only when it is opened.
import { lazy, Suspense, useEffect, useState } from 'react';
import { useOneDrive } from './state';

const Browser = lazy(() => import('./Browser').then((m) => ({ default: m.OneDriveBrowser })));

export function OneDriveHost() {
  const open = useOneDrive((s) => s.browserOpen);
  const [used, setUsed] = useState(false);
  useEffect(() => { if (open) setUsed(true); }, [open]);
  // keep it mounted after first use so the exit animation plays
  return used || open ? <Suspense fallback={null}><Browser /></Suspense> : null;
}
