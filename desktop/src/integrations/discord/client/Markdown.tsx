// Renders the Discord markdown AST. Links open externally (never navigate the Monolith webview); code blocks
// use Monolith's lowlight setup (lib/syntax.ts) with the shared --syn-* colours.
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { bridge } from '@/lib/bridge';
import { formatTimestamp, isJumbo, parseInlineMarkdown, parseMarkdown, type MdNode } from './mdparse';
import { emojiUrl } from './media';
import { channelLabel, useDc, openChannel, channelById } from './store';
import { displayName } from './media';

export function openLink(url: string) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return;
    // discord.com/channels links stay inside the client.
    const m = /^\/channels\/(@me|\d+)\/(\d+)(?:\/(\d+))?/.exec(u.pathname);
    if ((u.hostname === 'discord.com' || u.hostname.endsWith('.discord.com')) && m) {
      void import('./store').then((s) => (m[3] ? s.jumpTo(m[1]!, m[2]!, m[3]) : s.openChannel(m[1]!, m[2]!)));
      return;
    }
    void bridge.win.openExternal(u.toString());
  } catch { /* invalid */ }
}

export const Markdown = memo(function Markdown({ text, guildId, inline, jumbo = true }: { text: string; guildId?: string; inline?: boolean; jumbo?: boolean }) {
  const nodes = useMemo(() => (inline ? parseInlineMarkdown(text) : parseMarkdown(text)), [text, inline]);
  const big = jumbo && !inline && isJumbo(nodes);
  return <span className={`dmd ${big ? 'jumbo' : ''}`}>{render(nodes, guildId, 'r')}</span>;
});

function render(nodes: MdNode[], gid: string | undefined, kp: string): ReactNode[] {
  return nodes.map((n, i) => <Node key={`${kp}${i}`} n={n} gid={gid} k={`${kp}${i}.`} />);
}

function Node({ n, gid, k }: { n: MdNode; gid?: string; k: string }): ReactNode {
  switch (n.t) {
    case 'text': return n.v;
    case 'br': return <br />;
    case 'b': return <strong>{render(n.c, gid, k)}</strong>;
    case 'i': return <em>{render(n.c, gid, k)}</em>;
    case 'u': return <u>{render(n.c, gid, k)}</u>;
    case 's': return <s>{render(n.c, gid, k)}</s>;
    case 'spoiler': return <Spoiler>{render(n.c, gid, k)}</Spoiler>;
    case 'code': return <code className="dmd-code">{n.v}</code>;
    case 'codeblock': return <CodeBlock lang={n.lang} code={n.v} />;
    case 'quote': return <blockquote className="dmd-quote">{render(n.c, gid, k)}</blockquote>;
    case 'h': { const H = (`h${n.level}`) as 'h1' | 'h2' | 'h3'; return <H className="dmd-h">{render(n.c, gid, k)}</H>; }
    case 'sub': return <small className="dmd-sub">{render(n.c, gid, k)}</small>;
    case 'list': {
      const L = n.ordered ? 'ol' : 'ul';
      return <L className="dmd-list" start={n.ordered ? n.start : undefined}>{n.items.map((it, i) => <li key={i}>{render(it, gid, `${k}${i}.`)}</li>)}</L>;
    }
    case 'link': return (
      <a className="dmd-link" href={n.url} title={n.url} onClick={(e) => { e.preventDefault(); openLink(n.url); }}>{n.c ? render(n.c, gid, k) : n.url}</a>
    );
    case 'user': return <UserMention id={n.id} gid={gid} />;
    case 'role': return <RoleMention id={n.id} gid={gid} />;
    case 'channel': return <ChannelMention id={n.id} />;
    case 'everyone': return <span className="dmd-mention">@everyone</span>;
    case 'here': return <span className="dmd-mention">@here</span>;
    case 'emoji': return <CustomEmoji id={n.id} name={n.name} animated={n.animated} />;
    case 'ts': return <time className="dmd-ts" dateTime={new Date(n.ts * 1000).toISOString()} title={formatTimestamp(n.ts, 'F')}>{formatTimestamp(n.ts, n.style)}</time>;
    case 'cmd': return <span className="dmd-mention">/{n.name}</span>;
  }
}

export function CustomEmoji({ id, name, animated, size }: { id: string; name: string; animated?: boolean; size?: number }) {
  const [bad, setBad] = useState(false);
  if (bad) return <span className="dmd-emoji-alt">:{name}:</span>;
  return <img className="dmd-emoji" src={emojiUrl(id, animated, size ?? 96)} alt={`:${name}:`} title={`:${name}:`} draggable={false} loading="lazy" onError={() => setBad(true)} />;
}

function UserMention({ id, gid }: { id: string; gid?: string }) {
  const name = useDc((s) => displayName(s.users[id], gid ? s.members[gid]?.[id]?.nick : null));
  const me = useDc((s) => s.me?.id === id);
  return <span className={`dmd-mention ${me ? 'me' : ''}`}>@{name === 'Unknown' ? 'unknown-user' : name}</span>;
}

function RoleMention({ id, gid }: { id: string; gid?: string }) {
  const role = useDc((s) => (gid ? s.guilds[gid]?.roles.find((r) => r.id === id) : undefined));
  const color = role?.colors?.primary_color ?? role?.color;
  return <span className="dmd-mention role" style={color ? { ['--role' as string]: `#${color.toString(16).padStart(6, '0')}` } : undefined}>@{role?.name ?? 'role'}</span>;
}

function ChannelMention({ id }: { id: string }) {
  const label = useDc((s) => channelLabel(s, id));
  const go = () => { const ch = channelById(id); if (ch) void openChannel(ch.guild_id ?? '@me', id); };
  return <button type="button" className="dmd-mention chan" onClick={go}>#{label || 'unknown'}</button>;
}

function Spoiler({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span className={`dmd-spoiler ${open ? 'open' : ''}`} role="button" tabIndex={0} aria-label={open ? undefined : 'Spoiler'}
      onClick={() => setOpen(true)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setOpen(true); }}>
      {children}
    </span>
  );
}

// ── Code highlighting (lowlight, lazy) ─────────────────────────────────────

interface HastText { type: 'text'; value: string }
interface HastEl { type: 'element'; properties?: { className?: string[] }; children: HastNode[] }
type HastNode = HastText | HastEl | { type: string; children?: HastNode[] };
interface Lowlight { highlight: (lang: string, code: string) => { children: HastNode[] }; registered: (l: string) => boolean }

let ll: Lowlight | null = null;
let llP: Promise<Lowlight> | null = null;
function loadLowlight(): Promise<Lowlight> {
  return (llP ??= Promise.all([import('lowlight'), import('@/lib/syntax')]).then(async ([m, syn]) => {
    const h = m.createLowlight(m.common) as unknown as Lowlight & Parameters<typeof syn.registerSyntax>[0];
    syn.registerSyntax(h);
    await syn.loadExtraGrammars(h);
    return (ll = h);
  }));
}

function hast(nodes: HastNode[], k: string): ReactNode[] {
  return nodes.map((n, i) => {
    if (n.type === 'text') return (n as HastText).value;
    if (n.type === 'element') {
      const el = n as HastEl;
      return <span key={`${k}${i}`} className={el.properties?.className?.join(' ')}>{hast(el.children, `${k}${i}.`)}</span>;
    }
    return 'children' in n && n.children ? hast(n.children, `${k}${i}.`) : null;
  });
}

const CodeBlock = memo(function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [hl, setHl] = useState<Lowlight | null>(ll);
  useEffect(() => { if (!hl && lang) void loadLowlight().then(setHl); }, [hl, lang]);
  const out = useMemo(() => {
    if (!hl || !lang || code.length > 60_000) return null;
    try {
      // registerSyntax() adds the usual aliases (ts, tsx, rs, py, sh, ps1, luau, …).
      return hl.registered(lang) ? hast(hl.highlight(lang, code).children, 'c') : null;
    } catch { return null; }
  }, [hl, lang, code]);
  return (
    <pre className="dmd-pre">
      {lang && <span className="dmd-lang">{lang}</span>}
      <code className="syn">{out ?? code}</code>
    </pre>
  );
});
