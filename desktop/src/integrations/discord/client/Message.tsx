// One message: header (avatar, name, time), reply preview, content, attachments, embeds, stickers, reactions,
// and a hover toolbar (react, reply, edit, more). System messages render as a single line.
import { memo, useEffect, useRef, useState } from 'react';
import {
  ArrowRight, ArrowUpRight, ClipboardCopy, CircleCheckBig, CornerUpLeft, Download, FileText, Link2, MoreHorizontal, Pencil, Phone, Pin, SmilePlus,
  Trash2, UserPlus, UserMinus, Rocket, MessagesSquare, AlertCircle, Loader2, Volume2,
} from 'lucide-react';
import { bridge } from '@/lib/bridge';
import { Popover, Menu, type MenuItem } from '@/ui/Popover';
import { confirm } from '@/ui/Modal';
import { useDiscord } from '../state';
import { Markdown, CustomEmoji, openLink } from './Markdown';
import { EmojiPicker, type Picked } from './Emoji';
import { toPlain, parseMarkdown } from './mdparse';
import {
  avatarUrl, displayName, emojiUrl, fitBox, fmtBytes, isAudio, isImage, isVideo, safeMedia, sizedProxy, stickerUrl,
} from './media';
import {
  deleteMessage, dropFailed, editMessage, jumpTo, memberOf, roleColor, startReply, toggleReaction, useDc, useDcEq, setReveal, channelLabel,
} from './store';
import type { DAttachment, DEmbed, DMessage, DReaction } from './types';

const NORMAL = new Set([0, 19, 20, 23]);
const QUICK = ['👍', '❤️', '😂'];

export const isSystem = (m: DMessage) => !NORMAL.has(m.type);

function timeShort(iso: string) { return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); }
function timeLong(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const t = timeShort(iso);
  if (same(d, today)) return `Today at ${t}`;
  if (same(d, y)) return `Yesterday at ${t}`;
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} ${t}`;
}
const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;

export function useName(m: Pick<DMessage, 'author' | 'member'>, gid: string | undefined) {
  return useDcEq((s) => {
    const mem = m.member ?? memberOf(s, gid, m.author.id);
    return { name: displayName(s.users[m.author.id] ?? m.author, mem?.nick), color: roleColor(s, gid, mem?.roles) };
  }, (a, b) => a.name === b.name && a.color === b.color);
}

export function Avatar({ user, size = 40 }: { user: DMessage['author'] | undefined; size?: number }) {
  const [bad, setBad] = useState(false);
  const name = displayName(user);
  return (
    <span className="dav" style={{ width: size, height: size }}>
      {!bad ? <img src={avatarUrl(user, size * 2)} alt="" draggable={false} loading="lazy" onError={() => setBad(true)} /> : <span>{name.slice(0, 1).toUpperCase()}</span>}
    </span>
  );
}

export const Message = memo(function Message({ m, grouped, gid, highlight, mine }: { m: DMessage; grouped: boolean; gid: string; highlight: boolean; mine: boolean }) {
  const editing = useDc((s) => s.editing === m.id);
  const mentioned = useDc((s) => !!s.me && (m.mentions?.some((u) => u.id === s.me!.id) || m.mention_everyone || (m.mention_roles ?? []).some((r) => s.selfMembers[gid]?.roles?.includes(r))));
  const [hover, setHover] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  if (isSystem(m)) return <SystemMessage m={m} gid={gid} />;
  const showHead = !grouped || !!m.referenced_message || m.type === 19;
  return (
    <div
      className={`dm ${showHead ? 'head' : 'cont'} ${mentioned ? 'mention' : ''} ${highlight ? 'hl' : ''} ${m.pending ? 'pending' : ''} ${m.failed ? 'failed' : ''}`}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => { if (!menuOpen) setHover(false); }}
      id={`dm-${m.id}`}
    >
      {m.message_reference?.message_id && <ReplyPreview m={m} gid={gid} />}
      <div className="dm-row">
        <div className="dm-gutter">
          {showHead ? <Avatar user={m.author} /> : <time className="dm-hover-time" dateTime={m.timestamp} title={timeLong(m.timestamp)}>{timeShort(m.timestamp)}</time>}
        </div>
        <div className="dm-body">
          {showHead && <Head m={m} gid={gid} />}
          {editing ? <EditBox m={m} /> : (
            <>
              {m.content && <div className="dm-content"><Markdown text={m.content} guildId={gid} />{m.edited_timestamp && <span className="dm-edited" title={timeLong(m.edited_timestamp)}> (edited)</span>}</div>}
              {!!m.attachments?.length && <div className="dm-atts">{m.attachments.map((a) => <Attachment key={a.id} a={a} />)}</div>}
              {!!m.embeds?.length && <div className="dm-embeds">{m.embeds.map((e, i) => <Embed key={i} e={e} gid={gid} hideIfMediaOnly={!!m.content && e.type === 'image' && m.content.trim() === e.url} />)}</div>}
              {!!m.sticker_items?.length && <div className="dm-stickers">{m.sticker_items.map((s) => <Sticker key={s.id} id={s.id} name={s.name} format={s.format_type} />)}</div>}
              {m.thread && <div className="dm-thread"><MessagesSquare size={13} strokeWidth={1.7} /><span>{m.thread.name}</span><span className="dm-thread-n">{m.thread.message_count ?? 0} messages</span></div>}
              {!!m.reactions?.length && <Reactions m={m} />}
              {m.failed && (
                <div className="dm-fail">
                  <AlertCircle size={13} strokeWidth={1.8} /><span>{m.failed}</span>
                  <button onClick={() => { setReveal('error'); }}>Open in Discord</button>
                  <button onClick={() => dropFailed(m.channel_id, m.id)}>Dismiss</button>
                </div>
              )}
              {m.pending && <span className="dm-sending"><Loader2 size={11} className="dsc-spin" />Sending…</span>}
            </>
          )}
        </div>
      </div>
      {(hover || menuOpen) && !m.pending && !m.failed && !editing && <Toolbar m={m} gid={gid} mine={mine} onMenu={setMenuOpen} />}
    </div>
  );
});

function Head({ m, gid }: { m: DMessage; gid: string }) {
  const { name, color } = useName(m, gid);
  return (
    <div className="dm-head">
      <span className="dm-name" style={color ? { ['--role' as string]: hex(color) } : undefined} data-role={color ? '' : undefined}>{name}</span>
      {m.author.bot && <span className="dm-tag">{m.webhook_id ? 'WEBHOOK' : 'BOT'}</span>}
      <time className="dm-time" dateTime={m.timestamp} title={new Date(m.timestamp).toLocaleString()}>{timeLong(m.timestamp)}</time>
    </div>
  );
}

function ReplyPreview({ m, gid }: { m: DMessage; gid: string }) {
  const ref = m.referenced_message;
  if (!ref || !ref.author) {
    return <div className="dm-reply missing"><span className="dm-reply-spine" /><i>Original message was deleted</i></div>;
  }
  const text = ref.content ? toPlain(parseMarkdown(ref.content)).replace(/\s+/g, ' ').slice(0, 200) : ref.attachments?.length ? 'Click to see attachment' : ref.embeds?.length ? 'Embed' : '';
  return (
    <button className="dm-reply" onClick={() => void jumpTo(gid, m.channel_id, ref.id!)} title="Jump to message">
      <span className="dm-reply-spine" />
      <Avatar user={ref.author} size={16} />
      <ReplyName a={ref.author} gid={gid} />
      <span className="dm-reply-text">{text || <i>No text</i>}</span>
    </button>
  );
}
function ReplyName({ a, gid }: { a: DMessage['author']; gid: string }) {
  const { name, color } = useName({ author: a }, gid);
  return <span className="dm-reply-name" style={color ? { ['--role' as string]: hex(color) } : undefined} data-role={color ? '' : undefined}>@{name}</span>;
}

const JOINS = ['{u} joined the party.', '{u} is here.', 'Welcome, {u}. We hope you brought pizza.', 'A wild {u} appeared.', '{u} just landed.', '{u} just slid into the server.', '{u} just showed up!', 'Welcome {u}. Say hi!', '{u} hopped into the server.', 'Everyone welcome {u}!', 'Glad you’re here, {u}.', 'Good to see you, {u}.', 'Yay you made it, {u}!'];

function SystemMessage({ m, gid }: { m: DMessage; gid: string }) {
  const { name } = useName(m, gid);
  const other = m.mentions?.[0] ? displayName(m.mentions[0]) : 'someone';
  let icon = <ArrowRight size={14} strokeWidth={1.8} />, text: React.ReactNode = null;
  switch (m.type) {
    case 1: icon = <UserPlus size={14} />; text = <><b>{name}</b> added <b>{other}</b> to the group.</>; break;
    case 2: icon = <UserMinus size={14} />; text = m.mentions?.[0]?.id === m.author.id ? <><b>{name}</b> left the group.</> : <><b>{name}</b> removed <b>{other}</b> from the group.</>; break;
    case 3: icon = <Phone size={14} />; text = <><b>{name}</b> started a call.</>; break;
    case 4: icon = <Pencil size={14} />; text = <><b>{name}</b> changed the channel name: <b>{m.content}</b></>; break;
    case 5: icon = <Pencil size={14} />; text = <><b>{name}</b> changed the channel icon.</>; break;
    case 6: icon = <Pin size={14} />; text = <><b>{name}</b> pinned a message to this channel.</>; break;
    case 7: {
      let idx = 0;
      try { idx = Number(BigInt(m.id) >> 22n) % JOINS.length; } catch { idx = 0; }
      const [a, b] = JOINS[idx]!.split('{u}');
      text = <>{a}<b>{name}</b>{b}</>;
      break;
    }
    case 8: case 9: case 10: case 11: icon = <Rocket size={14} />; text = <><b>{name}</b> just boosted the server!</>; break;
    case 18: icon = <MessagesSquare size={14} />; text = <><b>{name}</b> started a thread: <b>{m.content}</b></>; break;
    case 21: icon = <MessagesSquare size={14} />; text = <>Thread started from a message.</>; break;
    default: text = <><b>{name}</b> {m.content || 'did something Discord-specific.'}</>;
  }
  return (
    <div className="dm sys" id={`dm-${m.id}`}>
      <div className="dm-row">
        <div className="dm-gutter sys">{icon}</div>
        <div className="dm-body"><span className="dm-sys-text">{text}</span><time className="dm-time" dateTime={m.timestamp}>{timeLong(m.timestamp)}</time></div>
      </div>
    </div>
  );
}

function Attachment({ a }: { a: DAttachment }) {
  const spoiler = a.filename.startsWith('SPOILER_');
  const [revealed, setRevealed] = useState(!spoiler);
  const url = safeMedia(a.url);
  if (isImage(a) && (url || a.url.startsWith('data:'))) {
    const box = fitBox(a.width, a.height, 420, 320);
    const src = sizedProxy(a, box.width, box.height) || url || '';
    return (
      <button className={`datt-img ${revealed ? '' : 'spoiler'}`} style={box} title={a.filename}
        onClick={() => (revealed ? useDc.setState({ lightbox: { src: safeMedia(a.url) ?? src, alt: a.filename, href: a.url } }) : setRevealed(true))}>
        <img src={src} alt={a.description ?? a.filename} loading="lazy" draggable={false} />
        {!revealed && <span className="datt-spoiler">Spoiler</span>}
      </button>
    );
  }
  if (isVideo(a) && url) {
    const box = fitBox(a.width, a.height, 420, 320);
    return <video className="datt-video" style={box} src={url} controls preload="metadata" />;
  }
  if (isAudio(a) && url) {
    return (
      <div className="datt-file audio">
        <Volume2 size={18} strokeWidth={1.6} />
        <div className="datt-meta"><span className="datt-name">{a.filename}</span><audio src={url} controls preload="none" /></div>
      </div>
    );
  }
  return (
    <div className="datt-file">
      <FileText size={22} strokeWidth={1.4} />
      <div className="datt-meta">
        <button className="datt-name" onClick={() => url && void bridge.win.openExternal(url)}>{a.filename}</button>
        <span className="datt-size">{fmtBytes(a.size)}</span>
      </div>
      {url && <button className="dsc-iconbtn" title="Download" onClick={() => void bridge.win.openExternal(url)}><Download size={16} strokeWidth={1.6} /></button>}
    </div>
  );
}

function Sticker({ id, name, format }: { id: string; name: string; format: number }) {
  const [bad, setBad] = useState(false);
  if (format === 3 || bad) return <span className="dm-sticker-alt">{name}</span>;
  return <img className="dm-sticker" src={stickerUrl(id, format)} alt={name} title={name} width={160} height={160} loading="lazy" onError={() => setBad(true)} />;
}

export function Embed({ e, gid, hideIfMediaOnly }: { e: DEmbed; gid: string; hideIfMediaOnly?: boolean }) {
  const thumb = e.thumbnail && (safeMedia(e.thumbnail.proxy_url) ?? safeMedia(e.thumbnail.url));
  const image = e.image && (safeMedia(e.image.proxy_url) ?? safeMedia(e.image.url));
  // Media-only embeds (a pasted image/gif link) show as plain media.
  if (e.type === 'image' && thumb) {
    const box = fitBox(e.thumbnail?.width, e.thumbnail?.height, 420, 320);
    return (
      <button className="datt-img" style={box} onClick={() => useDc.setState({ lightbox: { src: thumb, alt: e.title ?? 'Image', href: e.url ?? thumb } })}>
        <img src={thumb} alt="" loading="lazy" draggable={false} />
      </button>
    );
  }
  if (e.type === 'gifv' && e.video) {
    const src = safeMedia(e.video.proxy_url) ?? safeMedia(e.video.url);
    const box = fitBox(e.video.width, e.video.height, 420, 320);
    if (src) return <video className="datt-video gif" style={box} src={src} autoPlay loop muted playsInline />;
  }
  if (hideIfMediaOnly) return null;
  const color = e.color != null ? hex(e.color) : undefined;
  const video = e.type === 'video';
  const bigThumb = video || (thumb && !e.fields?.length && e.type !== 'rich' && (e.thumbnail?.width ?? 0) >= 300);
  return (
    <div className="demb" style={color ? { ['--emb' as string]: color } : undefined} data-color={color ? '' : undefined}>
      <div className="demb-main">
        {e.provider?.name && <div className="demb-provider">{e.provider.name}</div>}
        {e.author?.name && (
          <div className="demb-author">
            {safeMedia(e.author.proxy_icon_url ?? e.author.icon_url) && <img src={safeMedia(e.author.proxy_icon_url ?? e.author.icon_url)!} alt="" />}
            {e.author.url ? <a href={e.author.url} onClick={(ev) => { ev.preventDefault(); openLink(e.author!.url!); }}>{e.author.name}</a> : <span>{e.author.name}</span>}
          </div>
        )}
        {e.title && (
          <div className="demb-title">
            {e.url ? <a href={e.url} onClick={(ev) => { ev.preventDefault(); openLink(e.url!); }}><Markdown text={e.title} inline guildId={gid} /></a> : <Markdown text={e.title} inline guildId={gid} />}
          </div>
        )}
        {e.description && <div className="demb-desc"><Markdown text={e.description} guildId={gid} jumbo={false} /></div>}
        {!!e.fields?.length && (
          <div className="demb-fields">
            {e.fields.map((f, i) => (
              <div key={i} className={`demb-field ${f.inline ? 'inline' : ''}`}>
                <div className="demb-fname"><Markdown text={f.name} inline guildId={gid} /></div>
                <div className="demb-fval"><Markdown text={f.value} guildId={gid} jumbo={false} /></div>
              </div>
            ))}
          </div>
        )}
        {image && (
          <button className="demb-image" onClick={() => useDc.setState({ lightbox: { src: image, alt: e.title ?? 'Image', href: e.image?.url ?? image } })}>
            <img src={image} alt="" loading="lazy" style={fitBox(e.image?.width, e.image?.height, 400, 300)} />
          </button>
        )}
        {bigThumb && thumb && (
          <button className="demb-image video" onClick={() => (e.url ? openLink(e.url) : undefined)} title={video ? 'Play in browser' : undefined}>
            <img src={thumb} alt="" loading="lazy" style={fitBox(e.thumbnail?.width, e.thumbnail?.height, 400, 225)} />
            {video && <span className="demb-play"><ArrowUpRight size={18} /></span>}
          </button>
        )}
        {(e.footer?.text || e.timestamp) && (
          <div className="demb-footer">
            {safeMedia(e.footer?.proxy_icon_url ?? e.footer?.icon_url) && <img src={safeMedia(e.footer?.proxy_icon_url ?? e.footer?.icon_url)!} alt="" />}
            <span>{[e.footer?.text, e.timestamp ? new Date(e.timestamp).toLocaleString() : null].filter(Boolean).join(' • ')}</span>
          </div>
        )}
      </div>
      {thumb && !bigThumb && <img className="demb-thumb" src={thumb} alt="" loading="lazy" />}
    </div>
  );
}

function Reactions({ m }: { m: DMessage }) {
  return (
    <div className="drx">
      {m.reactions!.map((r) => <ReactionChip key={r.emoji.id ?? r.emoji.name} m={m} r={r} />)}
    </div>
  );
}

function ReactionChip({ m, r }: { m: DMessage; r: DReaction }) {
  const label = r.emoji.id ? `:${r.emoji.name}:` : r.emoji.name ?? '';
  return (
    <button className={`drx-chip ${r.me ? 'me' : ''}`} onClick={() => void toggleReaction(m, r.emoji)} title={`${label} · ${r.count}`} aria-pressed={!!r.me}>
      {r.emoji.id ? <CustomEmoji id={r.emoji.id} name={r.emoji.name ?? 'emoji'} animated={r.emoji.animated} size={48} /> : <span className="drx-uni">{r.emoji.name}</span>}
      <span className="drx-n">{r.count}</span>
    </button>
  );
}

function Toolbar({ m, gid, mine, onMenu }: { m: DMessage; gid: string; mine: boolean; onMenu: (open: boolean) => void }) {
  const [pickAt, setPickAt] = useState<DOMRect | null>(null);
  const [menuAt, setMenuAt] = useState<DOMRect | null>(null);
  const emojis = useDc((s) => s.guilds[gid]?.emojis ?? EMPTY);
  useEffect(() => { onMenu(!!pickAt || !!menuAt); }, [pickAt, menuAt, onMenu]);
  const link = `https://discord.com/channels/${gid}/${m.channel_id}/${m.id}`;
  const pick = (p: Picked) => {
    setPickAt(null);
    if (p.kind === 'unicode') void toggleReaction(m, { name: p.e }, p.slug);
    else void toggleReaction(m, { id: p.emoji.id, name: p.emoji.name, animated: p.emoji.animated }, p.emoji.name);
  };
  const items: MenuItem[] = [
    { id: 'reply', label: 'Reply', icon: CornerUpLeft, onSelect: () => startReply(m) },
    ...(mine ? [{ id: 'edit', label: 'Edit message', icon: Pencil, onSelect: () => useDc.setState({ editing: m.id }) }] : []),
    { id: 'task', label: 'Create Monolith task', icon: CircleCheckBig, separatorBefore: true, onSelect: () => useDiscord.setState({ task: { text: m.content, author: displayName(m.author, m.member?.nick), url: link } }) },
    { id: 'copy', label: 'Copy text', icon: ClipboardCopy, onSelect: () => void navigator.clipboard?.writeText(m.content) },
    { id: 'link', label: 'Copy message link', icon: Link2, onSelect: () => void navigator.clipboard?.writeText(link) },
    { id: 'discord', label: 'Show in Discord', icon: ArrowUpRight, onSelect: () => { setReveal('manual'); void jumpTo(gid, m.channel_id, m.id); } },
    ...(mine ? [{ id: 'delete', label: 'Delete message', icon: Trash2, danger: true, separatorBefore: true, onSelect: () => void (async () => {
      if (await confirm({ title: 'Delete message?', body: 'Deletes it in Discord for everyone. This can’t be undone.', confirm: 'Delete', danger: true })) void deleteMessage(m);
    })() }] : []),
  ];
  return (
    <div className="dm-tools" role="toolbar" aria-label="Message actions">
      {QUICK.map((q) => <button key={q} className="dm-tool emo" title={`React ${q}`} onClick={() => void toggleReaction(m, { name: q })}>{q}</button>)}
      <button className="dm-tool" title="Add reaction" onClick={(e) => setPickAt(e.currentTarget.getBoundingClientRect())}><SmilePlus size={16} strokeWidth={1.6} /></button>
      <button className="dm-tool" title="Reply" onClick={() => startReply(m)}><CornerUpLeft size={16} strokeWidth={1.6} /></button>
      {mine && <button className="dm-tool" title="Edit" onClick={() => useDc.setState({ editing: m.id })}><Pencil size={15} strokeWidth={1.6} /></button>}
      <button className="dm-tool" title="More" onClick={(e) => setMenuAt(e.currentTarget.getBoundingClientRect())}><MoreHorizontal size={16} strokeWidth={1.6} /></button>
      <Popover open={!!pickAt} anchor={pickAt} onClose={() => setPickAt(null)} placement="bottom-end" width={340}>
        <EmojiPicker custom={emojis} onPick={pick} />
      </Popover>
      <Popover open={!!menuAt} anchor={menuAt} onClose={() => setMenuAt(null)} placement="bottom-end">
        <Menu items={items} onClose={() => setMenuAt(null)} />
      </Popover>
    </div>
  );
}
const EMPTY: never[] = [];

function EditBox({ m }: { m: DMessage }) {
  const [text, setText] = useState(m.content);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const el = ref.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); autosize(el); } }, []);
  return (
    <div className="dm-edit">
      <textarea ref={ref} value={text} rows={1} onChange={(e) => { setText(e.target.value); autosize(e.target); }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); useDc.setState({ editing: null }); }
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (text.trim()) void editMessage(m, text); }
        }} />
      <div className="dm-edit-hint">escape to <button onClick={() => useDc.setState({ editing: null })}>cancel</button> • enter to <button onClick={() => text.trim() && void editMessage(m, text)}>save</button></div>
    </div>
  );
}

export function autosize(el: HTMLTextAreaElement, max = 320) {
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, max)}px`;
}

export function channelName(id: string) { return channelLabel(useDc.getState(), id); }
export { emojiUrl };
