// Composer: Enter sends, Shift+Enter newline, ↑ on empty edits your last message, Esc cancels a reply.
// Attachments via button, paste or drag-drop (handed to the app's own file input). @user / #channel / :emoji:
// autocomplete; friendly "@Name" text is turned into Discord's <@id> syntax on send. The draft is mirrored
// into the official app's composer (debounced), so Discord itself sends the typing indicator.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { AnimatePresence, motion } from 'motion/react';
import { FileText, Plus, Smile, X, CornerUpLeft } from 'lucide-react';
import { Popover } from '@/ui/Popover';
import { fold } from '@monolith/shared';
import { EmojiPicker, emojiNow, loadEmoji, type Picked } from './Emoji';
import { autosize, useName, Avatar } from './Message';
import { avatarUrl, displayName, emojiUrl, fmtBytes } from './media';
import { channelById, dmName, guildTree, sendDraft, sendMessage, useDc, useDcEq } from './store';
import { isTextLike, isVoice, type DEmoji, type DMessage, type DUser } from './types';
import { P, can } from './perms';

const EASE = [0.22, 1, 0.36, 1] as const;
export const MAX_FILES = 10;

export const useComposer = create<{ files: File[]; text: Record<string, string> }>(() => ({ files: [], text: {} }));
export function addFiles(list: FileList | File[]) {
  const files = [...useComposer.getState().files, ...Array.from(list)].slice(0, MAX_FILES);
  useComposer.setState({ files });
}

type Suggest =
  | { kind: 'user'; id: string; label: string; sub: string; user: DUser }
  | { kind: 'channel'; id: string; label: string; sub: string }
  | { kind: 'emoji'; id: string; label: string; sub: string; custom?: DEmoji; char?: string };

export const Composer = memo(function Composer({ cid, gid }: { cid: string; gid: string }) {
  const text = useComposer((s) => s.text[cid] ?? '');
  const files = useComposer((s) => s.files);
  const reply = useDc((s) => (s.reply?.channelId === cid ? s.reply.message : null));
  const me = useDc((s) => s.me);
  const canSend = useDc((s) => {
    const ch = channelById(cid);
    if (!ch?.guild_id || !s.me) return true;
    const tree = guildTree(s, ch.guild_id);
    return tree ? can(tree.perms(ch), P.SEND) : true;
  });
  const label = useDc((s) => { const c = channelById(cid); return c ? (c.guild_id ? `#${c.name ?? ''}` : `@${dmName(s, c)}`) : ''; });
  const emojis = useDc((s) => s.guilds[gid]?.emojis ?? EMPTY_E);
  const ta = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [sel, setSel] = useState(0);
  const [pickAt, setPickAt] = useState<DOMRect | null>(null);
  const draftT = useRef(0);
  const lastDraft = useRef('');
  const mentionMap = useRef(new Map<string, string>());
  const fileInput = useRef<HTMLInputElement>(null);

  const setText = (v: string) => useComposer.setState((s) => ({ text: { ...s.text, [cid]: v } }));

  useEffect(() => { ta.current?.focus(); }, [cid, reply]);
  useEffect(() => { if (ta.current) autosize(ta.current, 260); }, [text]);
  useEffect(() => () => clearTimeout(draftT.current), []);

  // Autocomplete trigger before the caret.
  const trig = useMemo(() => {
    const before = text.slice(0, caret);
    const m = /(?:^|\s)([@#:])([^\s@#:]{0,32})$/.exec(before);
    if (!m) return null;
    if (m[1] === ':' && m[2]!.length < 2) return null;
    return { ch: m[1] as '@' | '#' | ':', q: m[2]!, start: before.length - m[2]!.length - 1 };
  }, [text, caret]);

  const suggestions = useSuggestions(trig, gid, cid);
  useEffect(() => { setSel(0); }, [trig?.ch, trig?.q]);

  const insert = (s: Suggest) => {
    if (!trig) return;
    let ins = '';
    if (s.kind === 'user') { ins = `@${s.label}`; mentionMap.current.set(ins, `<@${s.id}>`); }
    else if (s.kind === 'channel') { ins = `#${s.label}`; mentionMap.current.set(ins, `<#${s.id}>`); }
    else if (s.custom) { ins = `:${s.custom.name}:`; mentionMap.current.set(ins, `<${s.custom.animated ? 'a' : ''}:${s.custom.name}:${s.custom.id}>`); }
    else ins = s.char ?? '';
    const next = text.slice(0, trig.start) + ins + ' ' + text.slice(caret);
    setText(next);
    const pos = trig.start + ins.length + 1;
    requestAnimationFrame(() => { ta.current?.setSelectionRange(pos, pos); setCaret(pos); });
  };

  const pickEmoji = (p: Picked) => {
    setPickAt(null);
    let ins: string;
    if (p.kind === 'unicode') ins = p.e;
    else { ins = `:${p.emoji.name}:`; mentionMap.current.set(ins, `<${p.emoji.animated ? 'a' : ''}:${p.emoji.name}:${p.emoji.id}>`); }
    const el = ta.current;
    const pos = el?.selectionStart ?? text.length;
    setText(text.slice(0, pos) + ins + text.slice(pos));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(pos + ins.length, pos + ins.length); });
  };

  const toWire = (t: string) => {
    let out = t;
    // Longest first so "@Jane Doe" wins over "@Jane".
    for (const [k, v] of [...mentionMap.current.entries()].sort((a, b) => b[0].length - a[0].length)) out = out.split(k).join(v);
    return out;
  };

  const send = () => {
    const t = text.trim() ? text.replace(/\s+$/, '') : '';
    if (!t && !files.length) return;
    clearTimeout(draftT.current);
    lastDraft.current = '';
    void sendMessage(toWire(t), files);
    setText('');
    useComposer.setState({ files: [] });
    mentionMap.current.clear();
  };

  const onChange = (v: string, pos: number) => {
    setText(v);
    setCaret(pos);
    // Mirror into the app's composer so Discord sends typing itself (throttled like the client: ~8 s).
    clearTimeout(draftT.current);
    if (v.trim() && v !== lastDraft.current) {
      draftT.current = window.setTimeout(() => { lastDraft.current = v; sendDraft(toWire(v)); }, 1500);
    }
  };

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length && trig) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSel((x) => (x + 1) % suggestions.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSel((x) => (x - 1 + suggestions.length) % suggestions.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); insert(suggestions[sel]!); return; }
      if (e.key === 'Escape') { e.preventDefault(); setCaret(-1); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); return; }
    if (e.key === 'Escape' && reply) { e.preventDefault(); useDc.setState({ reply: null }); return; }
    if (e.key === 'ArrowUp' && !text) {
      const list = useDc.getState().msgs[cid]?.list ?? [];
      const last = [...list].reverse().find((m) => m.author.id === me?.id && !m.pending && !m.failed && (m.type === 0 || m.type === 19));
      if (last) { e.preventDefault(); useDc.setState({ editing: last.id }); }
    }
  };

  if (!canSend) return <div className="dcm-locked">You don’t have permission to send messages in this channel.</div>;

  return (
    <div className="dcm">
      <AnimatePresence initial={false}>
        {reply && <ReplyBar key="r" m={reply} gid={gid} />}
      </AnimatePresence>
      {files.length > 0 && (
        <div className="dcm-files">
          {files.map((f, i) => <FileChip key={`${f.name}:${i}`} f={f} onRemove={() => useComposer.setState({ files: files.filter((_, k) => k !== i) })} />)}
        </div>
      )}
      <div className={`dcm-box ${reply || files.length ? 'attached' : ''}`}>
        <button className="dcm-btn" title="Upload a file" onClick={() => fileInput.current?.click()}><Plus size={17} strokeWidth={1.7} /></button>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
        <textarea
          ref={ta} className="dcm-input" rows={1} value={text} placeholder={`Message ${label}`} aria-label={`Message ${label}`} maxLength={4000}
          onChange={(e) => onChange(e.target.value, e.target.selectionStart)}
          onSelect={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart)}
          onKeyDown={onKey}
          onPaste={(e) => { const fs = [...e.clipboardData.files]; if (fs.length) { e.preventDefault(); addFiles(fs); } }}
        />
        <button className="dcm-btn" title="Emoji" onClick={(e) => setPickAt(e.currentTarget.getBoundingClientRect())}><Smile size={17} strokeWidth={1.7} /></button>
        <Popover open={!!pickAt} anchor={pickAt} onClose={() => setPickAt(null)} placement="top-start" width={340}>
          <EmojiPicker custom={emojis} onPick={pickEmoji} />
        </Popover>
      </div>
      <AnimatePresence>
        {trig && suggestions.length > 0 && caret >= 0 && (
          <motion.div className="dcm-ac" role="listbox" initial={{ opacity: 0, transform: 'translateY(4px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} exit={{ opacity: 0 }} transition={{ duration: 0.12, ease: EASE }}>
            <div className="dcm-ac-head">{trig.ch === '@' ? 'Members' : trig.ch === '#' ? 'Channels' : 'Emoji'} matching <b>{trig.ch}{trig.q}</b></div>
            {suggestions.map((s, i) => (
              <button key={`${s.kind}:${s.id}`} role="option" aria-selected={i === sel} className={`dcm-ac-row ${i === sel ? 'on' : ''}`} onMouseEnter={() => setSel(i)} onMouseDown={(e) => { e.preventDefault(); insert(s); }}>
                {s.kind === 'user' ? <img className="dcm-ac-av" src={avatarUrl(s.user, 40)} alt="" /> : s.kind === 'emoji' ? (s.custom ? <img className="dcm-ac-emoji" src={emojiUrl(s.custom.id, s.custom.animated, 32)} alt="" /> : <span className="dcm-ac-char">{s.char}</span>) : <span className="dcm-ac-hash">#</span>}
                <span className="dcm-ac-label">{s.label}</span>
                <span className="dcm-ac-sub">{s.sub}</span>
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
      <Typing cid={cid} gid={gid} />
    </div>
  );
});
const EMPTY_E: DEmoji[] = [];

function ReplyBar({ m, gid }: { m: DMessage; gid: string }) {
  const { name } = useName(m, gid);
  return (
    <motion.div className="dcm-reply" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.2, ease: EASE }}>
      <CornerUpLeft size={13} strokeWidth={1.7} /><span>Replying to <b>{name}</b></span>
      <button className="dsc-iconbtn sm" onClick={() => useDc.setState({ reply: null })} title="Cancel reply (Esc)"><X size={13} /></button>
    </motion.div>
  );
}

function FileChip({ f, onRemove }: { f: File; onRemove: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!f.type.startsWith('image/')) return;
    const u = URL.createObjectURL(f);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [f]);
  return (
    <div className="dcm-file">
      {url ? <img src={url} alt="" /> : <span className="dcm-file-ico"><FileText size={22} strokeWidth={1.4} /></span>}
      <span className="dcm-file-name" title={f.name}>{f.name}</span>
      <span className="dcm-file-size">{fmtBytes(f.size)}</span>
      <button className="dcm-file-x" onClick={onRemove} title="Remove"><X size={12} /></button>
    </div>
  );
}

function useSuggestions(trig: { ch: '@' | '#' | ':'; q: string } | null, gid: string, cid: string): Suggest[] {
  const [loadedN, force] = useState(0);
  useEffect(() => { if (trig?.ch === ':' && !emojiNow()) void loadEmoji().then(() => force((x) => x + 1)); }, [trig?.ch]);
  return useMemo(() => {
    if (!trig) return [];
    const s = useDc.getState();
    const q = fold(trig.q);
    if (trig.ch === '@') {
      const ids = new Set<string>();
      const ch = channelById(cid);
      for (const id of ch?.recipient_ids ?? []) ids.add(id);
      for (const m of s.msgs[cid]?.list ?? []) ids.add(m.author.id);
      for (const id of Object.keys(s.members[gid] ?? {})) ids.add(id);
      const out: Suggest[] = [];
      for (const id of ids) {
        const u = s.users[id];
        if (!u || id === s.me?.id) continue;
        const nick = s.members[gid]?.[id]?.nick;
        const name = displayName(u, nick);
        if (q && !fold(name).includes(q) && !fold(u.username).includes(q)) continue;
        out.push({ kind: 'user', id, label: name, sub: u.username, user: u });
        if (out.length >= 8) break;
      }
      return out;
    }
    if (trig.ch === '#') {
      if (gid === '@me') return [];
      const tree = guildTree(s, gid);
      const out: Suggest[] = [];
      for (const c of tree?.categories ?? []) for (const x of c.channels) {
        if (!isTextLike(x.type) || isVoice(x.type) || (q && !fold(x.name ?? '').includes(q))) continue;
        out.push({ kind: 'channel', id: x.id, label: x.name ?? '', sub: c.cat?.name ?? '' });
        if (out.length >= 8) return out;
      }
      return out;
    }
    const out: Suggest[] = [];
    for (const e of s.guilds[gid]?.emojis ?? []) {
      if (!fold(e.name).includes(q)) continue;
      out.push({ kind: 'emoji', id: e.id, label: `:${e.name}:`, sub: 'This server', custom: e });
      if (out.length >= 4) break;
    }
    for (const g of emojiNow() ?? []) for (const x of g.items) {
      if (out.length >= 9) break;
      if (x.slug.startsWith(q.replace(/\s+/g, '_')) || x.slug.includes(`_${q}`)) out.push({ kind: 'emoji', id: x.e, label: `:${x.slug}:`, sub: '', char: x.e });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trig?.ch, trig?.q, gid, cid, loadedN]);
}

function Typing({ cid, gid }: { cid: string; gid: string }) {
  const typers = useDc((s) => s.typing[cid]);
  const names = useDcEq((s) => Object.keys(typers ?? {}).map((u) => displayName(s.users[u], s.members[gid]?.[u]?.nick)), (a, b) => a.join() === b.join());
  const users = useDcEq((s) => Object.keys(typers ?? {}).slice(0, 3).map((u) => s.users[u]), (a, b) => a.length === b.length && a.every((u, i) => u === b[i]));
  const text = names.length === 0 ? '' : names.length === 1 ? <><b>{names[0]}</b> is typing…</> : names.length === 2 ? <><b>{names[0]}</b> and <b>{names[1]}</b> are typing…</> : names.length === 3 ? <><b>{names[0]}</b>, <b>{names[1]}</b> and <b>{names[2]}</b> are typing…</> : 'Several people are typing…';
  return (
    <div className="dcm-typing" aria-live="polite">
      {names.length > 0 && (
        <>
          <span className="dcm-dots"><i /><i /><i /></span>
          <span className="dcm-typers">{users.map((u, i) => u && <Avatar key={i} user={u} size={14} />)}</span>
          <span>{text}</span>
        </>
      )}
    </div>
  );
}
