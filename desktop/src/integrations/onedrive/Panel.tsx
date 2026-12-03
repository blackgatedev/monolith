// Settings → Integrations → OneDrive: detected accounts, "keep linked files in sync", linked pages.
import { useEffect, useState } from 'react';
import { FolderOpen, Link2, ArrowUpRight } from 'lucide-react';
import type { OneDriveRoot } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { setUi, useStore } from '@/store';
import { Switch } from '@/ui/Switch';
import { useOneDrive, loadPrefs, setPrefs, openOneDriveBrowser } from './state';
import { NoOneDrive, RootIcon, groupSharePoint } from './Browser';
import { OneDriveGlyph } from './Glyph';
import { OS } from '@/lib/platform';
import './onedrive.css';

export function OneDrivePanel() {
  const [roots, setRoots] = useState<OneDriveRoot[] | null>(null);
  const keep = useOneDrive((s) => s.prefs.keepInSync);
  const me = useStore((s) => s.clientId);
  const linked = useStore((s) => {
    let n = 0;
    for (const r of s.records.values()) if (r.type === 'page' && !r.deleted && r.external?.provider === 'onedrive' && r.external.clientId === me) n++;
    return n;
  });
  useEffect(() => { void loadPrefs(); bridge.onedrive.roots().then(setRoots).catch(() => setRoots([])); }, []);

  const browse = () => { setUi({ settingsOpen: false }); openOneDriveBrowser(); };

  return (
    <div className="odx-set">
      <header className="odx-set-head">
        <div className="odx-set-logo"><OneDriveGlyph size={20} /></div>
        <div className="odx-set-text">
          <h2>OneDrive</h2>
          <p>Open files from your OneDrive in Monolith. Markdown stays in sync both ways; Word documents import as pages.</p>
        </div>
        <span className={`odx-pill ${roots?.length ? 'ok' : ''}`}><span className="odx-pill-dot" />{roots === null ? 'Checking…' : roots.length ? `${roots.length} folder${roots.length === 1 ? '' : 's'}` : 'Not found'}</span>
      </header>

      {roots !== null && !roots.length ? (
        <section className="odx-card"><NoOneDrive compact /></section>
      ) : (
        <section className="odx-card">
          {[...(roots ?? []).filter((r) => r.kind !== 'sharepoint'), ...groupSharePoint(roots ?? []).flatMap(([, libs]) => libs)].map((r) => (
            <div key={r.id} className="odx-acct">
              <span className="odx-acct-ic"><RootIcon kind={r.kind} /></span>
              <div className="odx-grow">
                <div className="odx-acct-name">{r.kind === 'sharepoint' ? <><span className="odx-acct-org">SharePoint · {r.group ?? 'Library'}</span> {r.label}</> : r.label}</div>
                <div className="odx-acct-path odx-ellipsis" title={r.path}>{r.path}</div>
              </div>
              <button className="odx-iconbtn" onClick={() => void bridge.onedrive.reveal(r.path).catch(() => {})} aria-label={`Show in ${OS.fileManager}`} title={`Show in ${OS.fileManager}`}><FolderOpen size={14} strokeWidth={1.7} /></button>
            </div>
          ))}
          <div className="odx-set-row">
            <div className="odx-grow">
              <div className="odx-acct-name">Keep linked files in sync</div>
              <div className="odx-set-sub">Edits in Monolith save back to the file, and changes made in OneDrive show up in the page. Only this device writes the files it linked.</div>
            </div>
            <Switch checked={keep} onChange={(v) => void setPrefs({ keepInSync: v })} label="Keep linked files in sync" />
          </div>
          <div className="odx-set-actions">
            <button className="odx-btn primary" onClick={browse}><OneDriveGlyph size={14} /> Browse OneDrive</button>
            {linked > 0 && <span className="odx-set-sub"><Link2 size={12} /> {linked} linked page{linked === 1 ? '' : 's'} on this device</span>}
            <button className="odx-btn ghost odx-ml" onClick={() => void bridge.win.openExternal('https://onedrive.live.com')}>OneDrive on the web <ArrowUpRight size={12} /></button>
          </div>
        </section>
      )}
    </div>
  );
}
