// Virtualized message list: rows (day dividers, "new" divider, messages grouped by author within 7 min) are
// absolutely positioned from measured heights; only the visible window ± overscan is mounted. Sticks to the
// bottom while at present, keeps the reading position when older pages are prepended or rows resize, and
// asks the official app for the previous page (50) near the top.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowDown, Hash, Loader2, MessageCircle } from 'lucide-react';
import { Message, isSystem } from './Message';
import { jumpToPresent, loadOlder, useDc, channelById, dmName } from './store';
import { sfCmp } from './media';
import type { DMessage } from './types';

const EASE = [0.22, 1, 0.36, 1] as const;
const OVERSCAN = 800;
const GROUP_MS = 7 * 60_000;

type Row =
  | { key: string; kind: 'start' }
  | { key: string; kind: 'loading' }
  | { key: string; kind: 'day'; label: string }
  | { key: string; kind: 'new' }
  | { key: string; kind: 'msg'; m: DMessage; grouped: boolean };

const est = (r: Row) => (r.kind === 'msg' ? (r.grouped ? 28 : 68) + (r.m.attachments?.length ? 240 : 0) + (r.m.embeds?.length ? 160 : 0) : r.kind === 'start' ? 140 : r.kind === 'day' ? 44 : 28);

function dayLabel(d: Date) { return d.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }); }

function buildRows(list: DMessage[], newSince: string | null | undefined, hasMore: boolean, loadingOlder: boolean, meId: string | undefined): Row[] {
  const rows: Row[] = [];
  rows.push(hasMore ? { key: 'loading', kind: 'loading' } : { key: 'start', kind: 'start' });
  let prev: DMessage | null = null;
  let newPlaced = false;
  for (const m of list) {
    const d = new Date(m.timestamp);
    const pd = prev ? new Date(prev.timestamp) : null;
    if (!pd || pd.toDateString() !== d.toDateString()) rows.push({ key: `day:${d.toDateString()}`, kind: 'day', label: dayLabel(d) });
    let marked = false;
    if (newSince && !newPlaced && !m.pending && sfCmp(m.id, newSince) > 0 && m.author.id !== meId) { rows.push({ key: 'new', kind: 'new' }); newPlaced = true; marked = true; }
    const grouped = !!prev && !marked && !isSystem(prev) && !isSystem(m) && prev.author.id === m.author.id && m.type !== 19
      && d.getTime() - new Date(prev.timestamp).getTime() < GROUP_MS && pd?.toDateString() === d.toDateString();
    rows.push({ key: m.id, kind: 'msg', m, grouped });
    prev = m;
  }
  void loadingOlder;
  return rows;
}

export const MessageList = memo(function MessageList({ cid, gid }: { cid: string; gid: string }) {
  const ch = useDc((s) => s.msgs[cid]);
  const newSince = useDc((s) => s.newSince[cid]);
  const meId = useDc((s) => s.me?.id);
  const list = ch?.list ?? EMPTY;
  const rows = useMemo(() => buildRows(list, newSince, ch?.hasMore ?? true, ch?.loadingOlder ?? false, meId), [list, newSince, ch?.hasMore, ch?.loadingOlder, meId]);

  const sc = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const [ver, setVer] = useState(0);
  const [view, setView] = useState({ top: 0, h: 800 });
  const stick = useRef(true);
  const anchor = useRef<{ key: string; delta: number } | null>(null);
  const [far, setFar] = useState(false);

  const offsets = useMemo(() => {
    const o = new Array<number>(rows.length + 1);
    o[0] = 0;
    for (let i = 0; i < rows.length; i++) o[i + 1] = o[i]! + (heights.current.get(rows[i]!.key) ?? est(rows[i]!));
    return o;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, ver]);
  const total = offsets[rows.length]!;
  const indexOf = useMemo(() => new Map(rows.map((r, i) => [r.key, i])), [rows]);

  const find = (y: number) => {
    let lo = 0, hi = rows.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (offsets[mid]! <= y) lo = mid; else hi = mid - 1; }
    return lo;
  };
  const from = rows.length ? find(Math.max(0, view.top - OVERSCAN)) : 0;
  const to = rows.length ? find(view.top + view.h + OVERSCAN) : -1;

  const recordAnchor = useCallback(() => {
    const el = sc.current;
    if (!el || !rows.length) return;
    const i = find(el.scrollTop);
    const r = rows[i];
    if (r) anchor.current = { key: r.key, delta: el.scrollTop - offsets[i]! };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, offsets]);

  const onScroll = () => {
    const el = sc.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    stick.current = dist < 48 && (ch?.atPresent ?? true);
    setFar(dist > el.clientHeight * 1.5 || !(ch?.atPresent ?? true));
    recordAnchor();
    setView((v) => (Math.abs(v.top - el.scrollTop) < 40 && v.h === el.clientHeight ? v : { top: el.scrollTop, h: el.clientHeight }));
    if (el.scrollTop < 600 && ch?.hasMore && !ch.loadingOlder && ch.loaded) void loadOlder(cid);
  };

  // Keep position after any layout change: bottom when stuck, else the anchored row.
  useLayoutEffect(() => {
    const el = sc.current;
    if (!el) return;
    if (stick.current) el.scrollTop = el.scrollHeight;
    else if (anchor.current) {
      const i = indexOf.get(anchor.current.key);
      if (i !== undefined) {
        const want = offsets[i]! + anchor.current.delta;
        if (Math.abs(el.scrollTop - want) > 1) el.scrollTop = want;
      }
    }
    setView((v) => (v.top === el.scrollTop && v.h === el.clientHeight ? v : { top: el.scrollTop, h: el.clientHeight }));
  }, [offsets, indexOf]);

  // New channel: start at the bottom (or the "new messages" divider when it's far up).
  useLayoutEffect(() => { stick.current = true; anchor.current = null; heights.current.clear(); setVer((v) => v + 1); }, [cid]);

  // Jumped to a message (reply, pin, search): centre it and highlight.
  const jumped = ch?.jumpedTo ?? null;
  useEffect(() => {
    if (!jumped) return;
    const i = indexOf.get(jumped);
    const el = sc.current;
    if (i === undefined || !el) return;
    stick.current = false;
    el.scrollTop = Math.max(0, offsets[i]! - el.clientHeight / 2 + 40);
    recordAnchor();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumped, indexOf.size]);

  // Measure mounted rows (created lazily: row refs attach before effects run).
  const ro = useRef<ResizeObserver | null>(null);
  const getRo = () => (ro.current ??= new ResizeObserver((entries) => {
    let changed = false;
    for (const e of entries) {
      const key = (e.target as HTMLElement).dataset.key;
      if (!key) continue;
      const h = Math.ceil((e.target as HTMLElement).offsetHeight);
      if (h && heights.current.get(key) !== h) { heights.current.set(key, h); changed = true; }
    }
    if (changed) setVer((v) => v + 1);
  }));
  useEffect(() => () => { ro.current?.disconnect(); ro.current = null; }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const measureRef = useCallback((el: HTMLDivElement | null) => { if (!el) return; const r = getRo(); r.observe(el); return () => r.unobserve(el); }, []);

  useEffect(() => {
    const el = sc.current;
    if (!el) return;
    const r = new ResizeObserver(() => { if (stick.current) el.scrollTop = el.scrollHeight; setView({ top: el.scrollTop, h: el.clientHeight }); });
    r.observe(el);
    return () => r.disconnect();
  }, []);

  const newIdx = indexOf.get('new');
  const newAbove = newIdx !== undefined && offsets[newIdx]! < view.top - 8;

  const visible: Row[] = [];
  for (let i = from; i <= to && i < rows.length; i++) visible.push(rows[i]!);

  return (
    <div className="dml-wrap">
      <AnimatePresence>
        {newAbove && (
          <motion.button className="dml-newbar" onClick={() => { const el = sc.current; if (el && newIdx !== undefined) { stick.current = false; el.scrollTop = offsets[newIdx]! - 24; } }}
            initial={{ opacity: 0, transform: 'translateY(-6px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} exit={{ opacity: 0 }} transition={{ duration: 0.2, ease: EASE }}>
            New messages since {newSince ? new Date(Number((BigInt(newSince) >> 22n) + 1420070400000n)).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : ''}
            <span>Jump</span>
          </motion.button>
        )}
      </AnimatePresence>
      <div className="dml" ref={sc} onScroll={onScroll} role="log" aria-live="polite">
        <div className="dml-inner" style={{ height: total }}>
          {visible.map((r) => {
            const i = indexOf.get(r.key)!;
            return (
              <div key={r.key} className="dml-row" data-key={r.key} ref={measureRef} style={{ transform: `translateY(${offsets[i]}px)` }}>
                <RowView r={r} gid={gid} cid={cid} meId={meId} jumped={jumped} />
              </div>
            );
          })}
        </div>
        {!ch?.loaded && <Skeleton />}
      </div>
      <AnimatePresence>
        {far && ch?.loaded && (
          <motion.button className="dml-present" onClick={() => {
            const el = sc.current;
            if (!ch.atPresent) void jumpToPresent(cid);
            stick.current = true;
            if (el) el.scrollTop = el.scrollHeight;
          }}
            initial={{ opacity: 0, transform: 'translateY(6px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} exit={{ opacity: 0 }} transition={{ duration: 0.2, ease: EASE }}>
            {ch.atPresent ? 'Jump to latest' : 'You’re viewing older messages · Jump to present'}<ArrowDown size={13} strokeWidth={1.8} />
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
});

const EMPTY: DMessage[] = [];

function RowView({ r, gid, cid, meId, jumped }: { r: Row; gid: string; cid: string; meId?: string; jumped: string | null }) {
  switch (r.kind) {
    case 'msg': return <Message m={r.m} grouped={r.grouped} gid={gid} highlight={jumped === r.m.id} mine={!!meId && r.m.author.id === meId} />;
    case 'day': return <div className="dml-day"><span>{r.label}</span></div>;
    case 'new': return <div className="dml-new"><span>New</span></div>;
    case 'loading': return <div className="dml-loading"><Loader2 size={15} className="dsc-spin" /></div>;
    case 'start': return <ChannelStart cid={cid} />;
  }
}

function ChannelStart({ cid }: { cid: string }) {
  const label = useDc((s) => { const c = channelById(cid); return c ? (c.guild_id ? c.name ?? '' : dmName(s, c)) : ''; });
  const dm = !channelById(cid)?.guild_id;
  return (
    <div className="dml-start">
      <span className="dml-start-mark">{dm ? <MessageCircle size={26} strokeWidth={1.4} /> : <Hash size={28} strokeWidth={1.4} />}</span>
      <h2>{dm ? label : `Welcome to #${label}`}</h2>
      <p>{dm ? `This is the beginning of your conversation with ${label}.` : `This is the start of the #${label} channel.`}</p>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="dml-skel" aria-hidden>
      {[0.8, 0.55, 0.7, 0.4, 0.65].map((w, i) => (
        <div key={i} className="dml-skel-row"><span className="dml-skel-av" /><div><span style={{ width: `${30 + (i % 3) * 12}%` }} /><span style={{ width: `${w * 100}%` }} /></div></div>
      ))}
    </div>
  );
}
