import { Extension, type Editor } from '@tiptap/core';
import type { JSONContent } from '@tiptap/core';
import { bridge } from '@/lib/bridge';

export interface MonolithCtx { pageId: string; spaceId: string }

export const MonolithContext = Extension.create<MonolithCtx, MonolithCtx>({
  name: 'monolith',
  addOptions() { return { pageId: '', spaceId: '' }; },
  addStorage() { return { pageId: this.options.pageId, spaceId: this.options.spaceId }; },
});

export function getCtx(editor: Editor): MonolithCtx {
  return ((editor.storage as unknown as Record<string, MonolithCtx>).monolith) ?? { pageId: '', spaceId: '' };
}

export interface FileInput { name: string; mime: string; bytes: Uint8Array }

export async function fileToInput(f: File): Promise<FileInput> {
  return { name: f.name || 'file', mime: f.type || 'application/octet-stream', bytes: new Uint8Array(await f.arrayBuffer()) };
}

function imageSize(bytes: Uint8Array, mime: string): Promise<{ w: number; h: number } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
    const img = new window.Image();
    img.onload = () => { resolve({ w: img.naturalWidth, h: img.naturalHeight }); URL.revokeObjectURL(url); };
    img.onerror = () => { resolve(null); URL.revokeObjectURL(url); };
    img.src = url;
  });
}

/** Stores files as assets in the page's space and returns nodes (image or fileAttachment). */
export async function filesToNodes(editor: Editor, files: FileInput[]): Promise<JSONContent[]> {
  const { spaceId } = getCtx(editor);
  const out: JSONContent[] = [];
  for (const f of files) {
    const asset = await bridge.assets.put({ spaceId, name: f.name, mime: f.mime, bytes: f.bytes });
    if (f.mime.startsWith('image/')) {
      const size = await imageSize(f.bytes, f.mime);
      out.push({ type: 'image', attrs: { assetId: asset.id, alt: null, width: size && size.w < 720 ? size.w : null, align: 'center' } });
    } else {
      out.push({ type: 'fileAttachment', attrs: { assetId: asset.id, name: f.name, size: f.bytes.byteLength, mime: f.mime } });
    }
  }
  return out;
}

export async function pickAndInsert(editor: Editor, kind: 'image' | 'file') {
  const files = await bridge.win.pickFile({ accept: kind === 'image' ? ['image/*'] : ['*/*'], multiple: true });
  if (!files.length) return;
  const nodes = await filesToNodes(editor, files);
  editor.chain().focus().insertContent(nodes).run();
}

export function formatBytes(n: number | null | undefined): string {
  if (!n && n !== 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
