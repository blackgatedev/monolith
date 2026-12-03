// Emoji data (lazy) + a simple picker: the server's custom emoji, then unicode groups, with search.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { emojiUrl } from './media';
import type { DEmoji } from './types';

export interface UEmoji { e: string; n: string; slug: string }
export interface UGroup { name: string; slug: string; items: UEmoji[] }

let cache: Promise<UGroup[]> | null = null;
let loaded: UGroup[] | null = null;
export function loadEmoji(): Promise<UGroup[]> {
  cache ??= import('unicode-emoji-json/data-by-group.json').then((m) => {
    const raw = ((m as { default?: unknown }).default ?? m) as { name: string; slug: string; emojis: { emoji: string; name: string; slug: string }[] }[];
    return (loaded = raw.filter((g) => g.slug !== 'component').map((g) => ({ name: g.name, slug: g.slug, items: g.emojis.map((x) => ({ e: x.emoji, n: x.name, slug: x.slug })) })));
  });
  return cache;
}
export const emojiNow = () => loaded;

export function useEmojiData(): UGroup[] | null {
  const [d, setD] = useState<UGroup[] | null>(loaded);
  useEffect(() => { if (!d) void loadEmoji().then(setD); }, [d]);
  return d;
}

export type Picked = { kind: 'unicode'; e: string; slug: string } | { kind: 'custom'; emoji: DEmoji };

export const EmojiPicker = memo(function EmojiPicker({ custom, onPick, autoFocus = true }: { custom: DEmoji[]; onPick: (p: Picked) => void; autoFocus?: boolean }) {
  const data = useEmojiData();
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (autoFocus) input.current?.focus(); }, [autoFocus]);
  const query = q.trim().toLowerCase().replace(/^:|:$/g, '');
  const groups = useMemo(() => {
    if (!data) return [];
    if (!query) return data;
    return [{ name: 'Results', slug: 'results', items: data.flatMap((g) => g.items).filter((x) => x.slug.includes(query.replace(/\s+/g, '_')) || x.n.includes(query)).slice(0, 160) }];
  }, [data, query]);
  const customs = useMemo(() => custom.filter((e) => e.available !== false && (!query || e.name.toLowerCase().includes(query))).slice(0, 120), [custom, query]);
  return (
    <div className="dep">
      <label className="dep-search"><Search size={13} strokeWidth={1.7} /><input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an emoji" aria-label="Find an emoji" /></label>
      <div className="dep-scroll">
        {customs.length > 0 && (
          <section>
            <h4>This server</h4>
            <div className="dep-grid">
              {customs.map((e) => (
                <button key={e.id} type="button" className="dep-cell" title={`:${e.name}:`} onClick={() => onPick({ kind: 'custom', emoji: e })}>
                  <img src={emojiUrl(e.id, e.animated, 48)} alt={`:${e.name}:`} loading="lazy" draggable={false} />
                </button>
              ))}
            </div>
          </section>
        )}
        {!data && <div className="dep-empty">Loading…</div>}
        {groups.map((g) => g.items.length > 0 && (
          <section key={g.slug}>
            <h4>{g.name}</h4>
            <div className="dep-grid">
              {g.items.map((x) => (
                <button key={x.e} type="button" className="dep-cell" title={`:${x.slug}:`} onClick={() => onPick({ kind: 'unicode', e: x.e, slug: x.slug })}>{x.e}</button>
              ))}
            </div>
          </section>
        ))}
        {data && query && !groups[0]?.items.length && !customs.length && <div className="dep-empty">No emoji match “{q}”.</div>}
      </div>
    </div>
  );
});
