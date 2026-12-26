import { strFromU8, strToU8, unzipSync, zip } from 'fflate';
import type { AnyRecord } from '@monolith/shared';

export interface DocRow { id: number; data: string; dirty: boolean }
export interface BrowserSnapshot {
  records: AnyRecord[];
  docs: [string, DocRow[]][];
  assets: [string, Blob][];
}

const FORMAT = 'monolith-web/1';
const LIMIT = 512 * 1024 * 1024;

export async function encodeWebBackup(snapshot: BrowserSnapshot): Promise<Uint8Array> {
  const assets = snapshot.assets.map(([id, blob]) => ({ id, type: blob.type }));
  const entries = await Promise.all(snapshot.assets.map(async ([, blob], i) => [`files/${i}`, new Uint8Array(await blob.arrayBuffer())] as const));
  const manifest = strToU8(JSON.stringify({ format: FORMAT, records: snapshot.records, docs: snapshot.docs, assets }));
  if (manifest.byteLength + entries.reduce((size, [, bytes]) => size + bytes.byteLength, 0) > LIMIT) {
    throw new Error('This backup exceeds the 512 MB export limit.');
  }
  return new Promise((resolve, reject) => {
    zip({ 'manifest.json': manifest, ...Object.fromEntries(entries) }, (error, bytes) => error ? reject(error) : resolve(bytes));
  });
}

export function decodeWebBackup(bytes: Uint8Array): BrowserSnapshot {
  let size = 0;
  const files = unzipSync(bytes, { filter: (file) => {
    if (file.name !== 'manifest.json' && !/^files\/\d+$/.test(file.name)) return false;
    size += file.originalSize;
    if (size > LIMIT) throw new Error('This backup exceeds the 512 MB import limit.');
    return true;
  } });
  const invalid = () => new Error('Choose a valid Monolith web backup.');
  const manifest = files['manifest.json'];
  if (!manifest) throw invalid();
  const data = JSON.parse(strFromU8(manifest)) as { format?: string; records?: unknown; docs?: unknown; assets?: unknown };
  if (!data || data.format !== FORMAT || !Array.isArray(data.records) || !Array.isArray(data.docs) || !Array.isArray(data.assets)) throw invalid();
  if (!data.records.every((r) => r && typeof r.id === 'string' && typeof r.spaceId === 'string' && typeof r.type === 'string')) throw invalid();
  if (!data.docs.every((entry) => Array.isArray(entry) && typeof entry[0] === 'string' && Array.isArray(entry[1]) &&
    entry[1].every((r) => r && Number.isSafeInteger(r.id) && typeof r.data === 'string' && typeof r.dirty === 'boolean'))) throw invalid();
  const assets = data.assets.map((entry, i): [string, Blob] => {
    const contents = files[`files/${i}`];
    if (!entry || typeof entry.id !== 'string' || typeof entry.type !== 'string' || !contents) throw invalid();
    return [entry.id, new Blob([contents as BlobPart], { type: entry.type })];
  });
  return { records: data.records, docs: data.docs, assets };
}
