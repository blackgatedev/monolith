// "Import calendar URL…" dialog, opened from the New gallery or a database's New ▾ menu.
// Mount <IcsImportHost/> once (the template gallery does); open with openIcsImport({...}).
import { create } from 'zustand';
import { navigate } from '@/store';
import { Modal } from '@/ui/Modal';
import { toast } from '@/ui/Toast';
import { AddFeed } from './AddFeed';
import './ics.css';

interface ImportOpts { spaceId?: string | null; databaseId?: string | null; at: number }
const useImport = create<{ opts: ImportOpts | null }>(() => ({ opts: null }));

export function openIcsImport(o: { spaceId?: string | null; databaseId?: string | null } = {}) {
  useImport.setState({ opts: { ...o, at: Date.now() } });
}
const close = () => useImport.setState({ opts: null });

export function IcsImportHost() {
  const opts = useImport((s) => s.opts);
  return (
    <Modal open={!!opts} onClose={close} width={600} className="icsx-modal" title="Import calendar URL"
      description="Paste an iCal / ICS / webcal link. Subscribe to keep it updated, or import a one-time copy.">
      {opts && (
        <AddFeed key={opts.at} compact databaseId={opts.databaseId ?? null} spaceId={opts.spaceId ?? null} onCancel={close}
          onDone={(r) => {
            close();
            const n = r.result?.created ?? 0;
            toast.success(`${r.subscribed ? 'Subscribed' : 'Imported'}: ${n} item${n === 1 ? '' : 's'}`);
            if (r.databaseId && r.databaseId !== opts.databaseId) navigate({ name: 'page', id: r.databaseId });
          }} />
      )}
    </Modal>
  );
}
