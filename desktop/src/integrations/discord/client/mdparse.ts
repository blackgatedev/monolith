// Discord-flavoured markdown → a small AST (rendered by Markdown.tsx). Pure, no DOM; tested in
// desktop/test/discord-markdown.test.ts.
//
// Blocks (at line start): ```code blocks```, `> ` / `>>> ` quotes, `#`/`##`/`###` headers, `-# ` subtext,
// `- `/`* `/`1. ` lists. Inline: \escapes, `code`, **bold**, __underline__, *italic*/_italic_, ~~strike~~,
// ||spoilers||, [masked](https://links), <https://autolinks>, bare URLs, <@user>, <@!user>, <@&role>, <#channel>,
// @everyone/@here, <:custom:emoji>/<a:animated:emoji>, <t:unix:style> timestamps, </slash:command>.

export type MdNode =
  | { t: 'text'; v: string }
  | { t: 'br' }
  | { t: 'b' | 'i' | 'u' | 's' | 'spoiler'; c: MdNode[] }
  | { t: 'code'; v: string }
  | { t: 'codeblock'; lang: string; v: string }
  | { t: 'quote'; c: MdNode[] }
  | { t: 'h'; level: 1 | 2 | 3; c: MdNode[] }
  | { t: 'sub'; c: MdNode[] }
  | { t: 'list'; ordered: boolean; start: number; items: MdNode[][] }
  | { t: 'link'; url: string; c: MdNode[] | null }
  | { t: 'user'; id: string }
  | { t: 'role'; id: string }
  | { t: 'channel'; id: string }
  | { t: 'everyone' | 'here' }
  | { t: 'emoji'; name: string; id: string; animated: boolean }
  | { t: 'ts'; ts: number; style: string }
  | { t: 'cmd'; name: string; id: string };

interface St { lineStart: boolean; inQuote: boolean; inline: boolean; depth: number }

const URL_RE = /^https?:\/\/[^\s<]+[^<.,:;"')\]\s]/;
const MAX_DEPTH = 12;

type Rule = (src: string, st: St) => { node: MdNode | null; len: number } | null;

const safeUrl = (u: string) => /^https?:\/\//i.test(u) ? u : null;

const inlineRules: Rule[] = [
  // escape
  (s) => { const m = /^\\([^0-9A-Za-z\s])/.exec(s); return m ? { node: { t: 'text', v: m[1]! }, len: m[0].length } : null; },
  // code block (also allowed mid-line, like Discord)
  (s) => {
    const m = /^```(?:([\w+\-.#]+)?\n)?([\s\S]*?)```/.exec(s);
    if (!m) return null;
    const body = m[2] ?? '';
    if (!m[1] && !body.trim()) return null;
    return { node: { t: 'codeblock', lang: (m[1] ?? '').toLowerCase(), v: body.replace(/\n$/, '') }, len: m[0].length };
  },
  // inline code
  (s) => { const m = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(s); return m ? { node: { t: 'code', v: m[2]!.replace(/^ (.*) $/, '$1') }, len: m[0].length } : null; },
  // mentions & friends
  (s) => { const m = /^<@!?(\d{1,20})>/.exec(s); return m ? { node: { t: 'user', id: m[1]! }, len: m[0].length } : null; },
  (s) => { const m = /^<@&(\d{1,20})>/.exec(s); return m ? { node: { t: 'role', id: m[1]! }, len: m[0].length } : null; },
  (s) => { const m = /^<#(\d{1,20})>/.exec(s); return m ? { node: { t: 'channel', id: m[1]! }, len: m[0].length } : null; },
  (s) => { const m = /^<(a?):(\w{1,32}):(\d{1,20})>/.exec(s); return m ? { node: { t: 'emoji', animated: m[1] === 'a', name: m[2]!, id: m[3]! }, len: m[0].length } : null; },
  (s) => { const m = /^<t:(-?\d{1,13})(?::([tTdDfFR]))?>/.exec(s); return m ? { node: { t: 'ts', ts: Number(m[1]), style: m[2] ?? 'f' }, len: m[0].length } : null; },
  (s) => { const m = /^<\/([\w\- ]{1,64}):(\d{1,20})>/.exec(s); return m ? { node: { t: 'cmd', name: m[1]!, id: m[2]! }, len: m[0].length } : null; },
  (s) => { const m = /^@(everyone|here)\b/.exec(s); return m ? { node: { t: m[1] as 'everyone' | 'here' }, len: m[0].length } : null; },
  // links
  (s) => { const m = /^<(https?:\/\/[^\s>]+)>/.exec(s); return m ? { node: { t: 'link', url: m[1]!, c: null }, len: m[0].length } : null; },
  (s, st) => {
    const m = /^\[((?:\\.|[^\[\]\\])+)\]\(<?(https?:\/\/[^\s)>]+)>?\)/.exec(s);
    if (!m) return null;
    const url = safeUrl(m[2]!);
    if (!url) return null;
    return { node: { t: 'link', url, c: parseInline(m[1]!, { ...st, lineStart: false }) }, len: m[0].length };
  },
  (s) => { const m = URL_RE.exec(s); return m ? { node: { t: 'link', url: m[0], c: null }, len: m[0].length } : null; },
  // emphasis
  (s, st) => wrapRule(s, st, /^\*\*([\s\S]+?)\*\*(?!\*)/, 'b'),
  (s, st) => wrapRule(s, st, /^__([\s\S]+?)__(?!_)/, 'u'),
  (s, st) => wrapRule(s, st, /^\*(?=\S)((?:\*\*[\s\S]+?\*\*|\\[\s\S]|[^\\*])+?)\*(?!\*)/, 'i'),
  (s, st) => wrapRule(s, st, /^_((?:__|\\[\s\S]|[^\\_])+?)_(?![A-Za-z0-9_])/, 'i'),
  (s, st) => wrapRule(s, st, /^~~([\s\S]+?)~~/, 's'),
  (s, st) => wrapRule(s, st, /^\|\|([\s\S]+?)\|\|/, 'spoiler'),
];

function wrapRule(s: string, st: St, re: RegExp, t: 'b' | 'i' | 'u' | 's' | 'spoiler') {
  const m = re.exec(s);
  if (!m) return null;
  return { node: { t, c: parseInline(m[1]!, { ...st, lineStart: false }) } as MdNode, len: m[0].length };
}

const blockRules: Rule[] = [
  // block quote: ">>> rest of message" or consecutive "> " lines
  (s, st) => {
    if (st.inQuote) return null;
    let m = /^>>> ?([\s\S]*)/.exec(s);
    if (m) return { node: { t: 'quote', c: parseBlocks(m[1]!, { ...st, inQuote: true }) }, len: m[0].length };
    m = /^(?:>(?: [^\n]*)?(?:\n|$))+/.exec(s);
    if (!m || !s.startsWith('> ')) return null;
    const body = m[0].replace(/\n$/, '').split('\n').map((l) => l.replace(/^> ?/, '')).join('\n');
    return { node: { t: 'quote', c: parseBlocks(body, { ...st, inQuote: true }) }, len: m[0].length };
  },
  (s, st) => {
    const m = /^(#{1,3}) +([^\n]+)(?:\n|$)/.exec(s);
    return m ? { node: { t: 'h', level: m[1]!.length as 1 | 2 | 3, c: parseInline(m[2]!.trim(), { ...st, lineStart: false }) }, len: m[0].length } : null;
  },
  (s, st) => { const m = /^-# +([^\n]+)(?:\n|$)/.exec(s); return m ? { node: { t: 'sub', c: parseInline(m[1]!, { ...st, lineStart: false }) }, len: m[0].length } : null; },
  (s, st) => {
    const m = /^(?:[ \t]*(?:[*-]|\d{1,9}\.) +[^\n]+(?:\n|$))+/.exec(s);
    if (!m) return null;
    const lines = m[0].replace(/\n$/, '').split('\n');
    const first = /^[ \t]*(\d{1,9})\./.exec(lines[0]!);
    const ordered = !!first;
    const items: MdNode[][] = [];
    for (const l of lines) {
      const it = /^([ \t]*)(?:[*-]|\d{1,9}\.) +(.*)$/.exec(l);
      if (!it) continue;
      const nested = it[1]!.length >= 2 && items.length > 0;
      const content = parseInline(it[2]!, { ...st, lineStart: false });
      if (nested) items[items.length - 1]!.push({ t: 'list', ordered: /^\s*\d/.test(l), start: 1, items: [content] });
      else items.push(content);
    }
    return { node: { t: 'list', ordered, start: first ? Number(first[1]) : 1, items }, len: m[0].length };
  },
];

const TEXT_RE = /^[\s\S]+?(?=[\\<\[*_~|`@\n#>-]|https?:\/\/|$)/;

function parseInline(src: string, st: St): MdNode[] {
  return parse(src, { ...st, inline: true });
}

function parseBlocks(src: string, st: St): MdNode[] {
  return parse(src, { ...st, inline: false, lineStart: true });
}

function parse(src: string, st0: St): MdNode[] {
  const st: St = { ...st0, depth: st0.depth + 1 };
  if (st.depth > MAX_DEPTH) return src ? [{ t: 'text', v: src }] : [];
  const out: MdNode[] = [];
  let i = 0;
  let lineStart = st.lineStart;
  const push = (n: MdNode) => {
    const last = out[out.length - 1];
    if (n.t === 'text' && last?.t === 'text') last.v += n.v;
    else out.push(n);
  };
  while (i < src.length) {
    const rest = src.slice(i);
    let hit: { node: MdNode | null; len: number } | null = null;
    if (lineStart && !st.inline) {
      for (const r of blockRules) { hit = r(rest, st); if (hit) break; }
    }
    if (!hit) {
      for (const r of inlineRules) { hit = r(rest, { ...st, lineStart }); if (hit) break; }
    }
    if (hit && hit.len > 0) {
      if (hit.node) push(hit.node);
      i += hit.len;
      // Block nodes consume their trailing newline.
      lineStart = !!hit.node && ['quote', 'h', 'sub', 'list', 'codeblock'].includes(hit.node.t) ? true : false;
      if (hit.node?.t === 'codeblock' && src[i] === '\n') { i++; }
      continue;
    }
    if (rest[0] === '\n') { push({ t: 'br' }); i++; lineStart = true; continue; }
    const m = TEXT_RE.exec(rest);
    const len = m && m[0].length > 0 ? m[0].length : 1;
    push({ t: 'text', v: rest.slice(0, len) });
    i += len;
    lineStart = false;
  }
  return out;
}

export function parseMarkdown(src: string): MdNode[] {
  return parseBlocks(src.replace(/\r\n?/g, '\n'), { lineStart: true, inQuote: false, inline: false, depth: 0 });
}

/** Inline-only parse (channel topics, embed titles): no headers/lists/quotes. */
export function parseInlineMarkdown(src: string): MdNode[] {
  return parseInline(src.replace(/\r\n?/g, '\n'), { lineStart: false, inQuote: false, inline: true, depth: 0 });
}

const EMOJI_RE = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|‍|️|\p{Emoji_Modifier}|[\u{E0020}-\u{E007F}]|⃣|[#*0-9](?=️?⃣))+$/u;

/** Jumbo emoji: the message is only emoji (custom or unicode) and whitespace, at most 30 of them. */
export function isJumbo(nodes: MdNode[]): boolean {
  let n = 0;
  for (const x of nodes) {
    if (x.t === 'emoji') { n++; continue; }
    if (x.t === 'br') continue;
    if (x.t !== 'text') return false;
    const s = x.v.replace(/\s+/g, '');
    if (!s) continue;
    if (!EMOJI_RE.test(s)) return false;
    n += [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].length;
  }
  return n > 0 && n <= 30;
}

/** Plain text of a node list (previews, task titles, notifications). */
export function toPlain(nodes: MdNode[], names?: { user?: (id: string) => string; channel?: (id: string) => string; role?: (id: string) => string }): string {
  let s = '';
  for (const n of nodes) {
    switch (n.t) {
      case 'text': s += n.v; break;
      case 'br': s += '\n'; break;
      case 'code': s += n.v; break;
      case 'codeblock': s += n.v + '\n'; break;
      case 'quote': case 'h': case 'sub': s += toPlain(n.c, names) + '\n'; break;
      case 'user': s += `@${names?.user?.(n.id) ?? 'user'}`; break;
      case 'role': s += `@${names?.role?.(n.id) ?? 'role'}`; break;
      case 'channel': s += `#${names?.channel?.(n.id) ?? 'channel'}`; break;
      case 'everyone': s += '@everyone'; break;
      case 'here': s += '@here'; break;
      case 'emoji': s += `:${n.name}:`; break;
      case 'ts': s += formatTimestamp(n.ts, n.style); break;
      case 'cmd': s += `/${n.name}`; break;
      case 'link': s += n.c ? toPlain(n.c, names) : n.url; break;
      case 'list': s += n.items.map((it) => `• ${toPlain(it, names)}`).join('\n') + '\n'; break;
      case 'spoiler': s += '▮▮▮'; break;
      default: s += toPlain(n.c, names);
    }
  }
  return s;
}

/** `<t:…:style>` formatting (t, T, d, D, f, F, R). */
export function formatTimestamp(unix: number, style: string, now = Date.now()): string {
  const d = new Date(unix * 1000);
  if (Number.isNaN(d.getTime())) return String(unix);
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, o).format(d);
  switch (style) {
    case 't': return f({ hour: 'numeric', minute: '2-digit' });
    case 'T': return f({ hour: 'numeric', minute: '2-digit', second: '2-digit' });
    case 'd': return f({ year: 'numeric', month: '2-digit', day: '2-digit' });
    case 'D': return f({ year: 'numeric', month: 'long', day: 'numeric' });
    case 'F': return f({ weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    case 'R': {
      const diff = (d.getTime() - now) / 1000;
      const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
      const units: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]];
      for (const [u, secs] of units) if (Math.abs(diff) >= secs || u === 'second') return rtf.format(Math.round(diff / secs), u);
      return '';
    }
    default: return f({ year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
}
