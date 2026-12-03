// Format conversion for OneDrive files: markdown ⇄ page body, DOCX → page body (mammoth, lazy chunk).
import { bridge } from '@/lib/bridge';
import { loadEditor, loadMarkdown } from '@/app/external';

type Conv = { md2pm: (md: string) => unknown; pm2md: (json: unknown) => string };
let conv: Promise<Conv> | null = null;

function converters(): Promise<Conv> {
  return (conv ??= (async () => {
    const ed = await loadEditor();
    const sh = ed?.markdownToEditor && ed.editorToMarkdown ? null : await loadMarkdown();
    const md2pm = ed?.markdownToEditor ?? sh?.markdownToEditor;
    const pm2md = ed?.editorToMarkdown ?? sh?.editorToMarkdown;
    if (!md2pm || !pm2md) throw new Error('Markdown support isn’t available in this build');
    return { md2pm, pm2md };
  })());
}

export async function markdownToContent(md: string): Promise<unknown> {
  return (await converters()).md2pm(md.replace(/^﻿/, '').replace(/\r\n?/g, '\n'));
}

export async function contentToMarkdown(content: unknown): Promise<string> {
  if (!content) return '';
  const md = (await converters()).pm2md(content);
  return md.endsWith('\n') ? md : `${md}\n`;
}

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp',
  avif: 'image/avif', heic: 'image/heic', ico: 'image/x-icon', pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', zip: 'application/zip', mp4: 'video/mp4', mp3: 'audio/mpeg',
};
export const mimeOf = (ext: string) => MIME[ext.toLowerCase()] ?? 'application/octet-stream';

/** DOCX → page body. Embedded images become space assets. */
export async function docxToContent(bytes: Uint8Array, spaceId: string): Promise<{ content: unknown; warnings: number }> {
  const mammoth = (await import('mammoth')).default as typeof import('mammoth');
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  let n = 0;
  const res = await (mammoth as unknown as {
    convertToMarkdown: (input: { arrayBuffer: ArrayBuffer }, opts: object) => Promise<{ value: string; messages: unknown[] }>;
  }).convertToMarkdown({ arrayBuffer: ab }, {
    convertImage: mammoth.images.imgElement(async (img) => {
      const b64 = await img.readAsBase64String();
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const ext = img.contentType.split('/')[1] ?? 'png';
      const a = await bridge.assets.put({ spaceId, name: `image-${++n}.${ext}`, mime: img.contentType, bytes: bin });
      return { src: `monolith://asset/${a.id}` };
    }),
  });
  // mammoth escapes punctuation aggressively for markdown; that's fine for our parser.
  return { content: await markdownToContent(res.value), warnings: res.messages.length };
}
