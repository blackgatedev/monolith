// CDN URLs (no auth; loaded directly by the main webview, CSP is off) and snowflake helpers.
import type { DAttachment, DReactionEmoji, DUser } from './types';

const CDN = 'https://cdn.discordapp.com';
const EPOCH = 1420070400000n;

/** Snowflake order: shorter is smaller, then lexicographic. */
export function sfCmp(a: string | null | undefined, b: string | null | undefined): number {
  if (!a) return b ? -1 : 0;
  if (!b) return 1;
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}
export const sfTime = (id: string): number => { try { return Number((BigInt(id) >> 22n) + EPOCH); } catch { return 0; } };

export function avatarUrl(u: Pick<DUser, 'id' | 'avatar' | 'discriminator'> | null | undefined, size = 80): string {
  if (!u) return `${CDN}/embed/avatars/0.png`;
  if (u.avatar) return `${CDN}/avatars/${u.id}/${u.avatar}.webp?size=${size}`;
  let idx = 0;
  try { idx = u.discriminator && u.discriminator !== '0' ? Number(u.discriminator) % 5 : Number((BigInt(u.id) >> 22n) % 6n); } catch { idx = 0; }
  return `${CDN}/embed/avatars/${idx}.png`;
}
export const guildIconUrl = (id: string, hash: string | null | undefined, size = 96) => (hash ? `${CDN}/icons/${id}/${hash}.webp?size=${size}` : null);
export const channelIconUrl = (id: string, hash: string | null | undefined) => (hash ? `${CDN}/channel-icons/${id}/${hash}.webp?size=80` : null);
export const emojiUrl = (id: string, animated = false, size = 48) => `${CDN}/emojis/${id}.${animated ? 'gif' : 'webp'}?size=${size}&quality=lossless`;
export const stickerUrl = (id: string, format: number) => `https://media.discordapp.net/stickers/${id}.${format === 4 ? 'gif' : 'png'}?size=160`;
export const reactionKey = (e: DReactionEmoji) => e.id ?? e.name ?? '';

export function displayName(u: DUser | null | undefined, nick?: string | null): string {
  return nick || u?.global_name || u?.username || 'Unknown';
}

/** Only https Discord CDN/media URLs are loaded; anything else → null. */
export function safeMedia(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^data:image\/(svg\+xml|png|webp|gif|jpeg);/.test(url)) return url;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return null;
    const h = u.hostname;
    if (h === 'cdn.discordapp.com' || h === 'media.discordapp.net' || h.endsWith('.discordapp.net') || h.endsWith('.discordapp.com')) return u.toString();
    return null;
  } catch { return null; }
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function fitBox(w: number | null | undefined, h: number | null | undefined, maxW: number, maxH: number): { width: number; height: number } {
  const W = w || maxW, H = h || maxH * 0.6;
  const s = Math.min(1, maxW / W, maxH / H);
  return { width: Math.max(16, Math.round(W * s)), height: Math.max(16, Math.round(H * s)) };
}

export const isImage = (a: DAttachment) => (a.content_type ?? '').startsWith('image/') || /\.(png|jpe?g|gif|webp|avif)$/i.test(a.filename);
export const isVideo = (a: DAttachment) => (a.content_type ?? '').startsWith('video/') || /\.(mp4|webm|mov)$/i.test(a.filename);
export const isAudio = (a: DAttachment) => (a.content_type ?? '').startsWith('audio/') || /\.(mp3|ogg|wav|m4a|flac)$/i.test(a.filename);

/** Sized proxy URL for an image attachment. */
export function sizedProxy(a: { url: string; proxy_url?: string }, width: number, height: number): string {
  const base = safeMedia(a.proxy_url) ?? safeMedia(a.url) ?? '';
  if (!base) return '';
  try {
    const u = new URL(base);
    if (u.hostname === 'media.discordapp.net') { u.searchParams.set('width', String(Math.round(width * 2))); u.searchParams.set('height', String(Math.round(height * 2))); u.searchParams.set('format', 'webp'); }
    return u.toString();
  } catch { return base; }
}

/** Snowflake for "now" (optimistic message ids). */
export function nowSnowflake(): string {
  return ((BigInt(Date.now()) - EPOCH) << 22n).toString();
}
