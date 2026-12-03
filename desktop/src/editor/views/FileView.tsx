import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { File, FileArchive, FileAudio, FileCode, FileSpreadsheet, FileText, FileVideo, ArrowUpRight } from 'lucide-react';
import { ensureAsset } from '@/lib/assetFetch';
import { bridge } from '@/lib/bridge';
import { formatBytes } from '../lib/context';

function iconFor(mime: string | null, name: string) {
  const m = mime ?? '';
  if (m.startsWith('video/')) return FileVideo;
  if (m.startsWith('audio/')) return FileAudio;
  if (/zip|tar|rar|7z|compressed/.test(m)) return FileArchive;
  if (/sheet|csv|excel/.test(m) || /\.(xlsx?|csv)$/i.test(name)) return FileSpreadsheet;
  if (/json|javascript|typescript|xml|html/.test(m) || /\.(ts|js|py|rs|go|json)$/i.test(name)) return FileCode;
  if (m.startsWith('text/') || /pdf|document|word/.test(m)) return FileText;
  return File;
}

export function FileView({ node, selected }: ReactNodeViewProps) {
  const { assetId, name, size, mime } = node.attrs as { assetId: string | null; name: string; size: number | null; mime: string | null };
  const I = iconFor(mime, name);
  const open = async () => {
    if (!assetId) return;
    await ensureAsset(assetId); // bytes may only be on the server so far
    const url = bridge.assets.url(assetId);
    if (bridge.kind === 'mock') {
      const bytes = await bridge.assets.read(assetId);
      if (!bytes) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime ?? 'application/octet-stream' }));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } else {
      void bridge.win.openExternal(url);
    }
  };
  return (
    <NodeViewWrapper className={`mn-file ${selected ? 'is-selected' : ''}`} data-drag-handle="">
      <div className="mn-file-card" contentEditable={false} onDoubleClick={open}>
        <span className="mn-file-icon"><I size={18} strokeWidth={1.6} /></span>
        <span className="mn-file-meta">
          <span className="mn-file-name">{name}</span>
          <span className="mn-file-size">{formatBytes(size)}{mime ? ` · ${mime.split('/')[1]?.toUpperCase() ?? mime}` : ''}</span>
        </span>
        <button type="button" className="mn-file-open" onClick={open} aria-label="Open file"><ArrowUpRight size={15} /></button>
      </div>
    </NodeViewWrapper>
  );
}
