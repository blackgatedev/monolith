// Universal search: one modal for pages, rows, databases, spaces, files, people, commands and settings.
// Mounted once (Shell). Opens from `ui.searchOpen` (Ctrl+Space / Ctrl+P / sidebar) or `openSearch(query)`.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowRight, Building2, CircleCheckBig, CornerDownLeft, FileText, Image as ImageIcon, LayoutGrid, Laptop, Paperclip, Search, Sparkle, Table2, X,
} from 'lucide-react';
import type { ID } from '@monolith/shared';
import { chipRaw, segments, tokenize, type HitRange } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { getState, navigate, useSettings, useUi } from '@/store';
import { IconView } from '@/ui/IconView';
import { Avatar } from '@/ui/Avatar';
import { Kbd } from '@/ui/Button';
import { relTime } from '@/app/format';
import * as devices from '@/store/devices';
import { closeSearch, toggleSearch, useSearchUi } from './state';
import { needlesFor, TABS, useSearch, type Group, type Item, type TabKey } from './useSearch';
import { Preview, type PreviewHandle } from './Preview';
import { installRevealListener, revealBlock } from './reveal';
import './search.css';
import { keyCaps, keys, usePhone } from '@/lib/platform';

const EASE = [0.22, 1, 0.36, 1] as const;
const EXAMPLES = ['Search everything…', 'status:bugged in:golf', '@john edited:week', 'is:task priority:high', '"exact phrase" has:image', 'Settings: shortcuts'];

export function UniversalSearch({ hotkeys = false }: { /** Bind Ctrl+Space / Ctrl+P itself (only when Shell doesn't). */ hotkeys?: boolean }) {
  const open = useUi((u) => u.searchOpen);
  const mode = useUi((u) => u.paletteMode);
  const settings = useSettings();
  const sysReduce = useReducedMotion();
  const reduce = !!(settings?.theme.reduceMotion || sysReduce);
  useEffect(() => { installRevealListener(); }, []);
  useEffect(() => {
    if (!hotkeys) return;
    const k = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (e.code === 'Space' || key === ' ' || key === 'p') { e.preventDefault(); toggleSearch(key === 'p' ? 'pages' : 'all'); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [hotkeys]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="us-root" key="us"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.12 } }}
          transition={{ duration: 0.16 }}
        >
          <div className="us-overlay" onPointerDown={closeSearch} />
          <motion.div
            className="us-panel" role="dialog" aria-label="Search"
            initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97, filter: 'blur(8px)' }}
            animate={reduce ? { opacity: 1 } : { opacity: 1, scale: 1, filter: 'blur(0px)' }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.985, filter: 'blur(4px)', transition: { duration: 0.12 } }}
            transition={{ duration: 0.2, ease: EASE }}
          >
            <Panel initialTab={mode === 'pages' ? 'pages' : 'all'} reduce={reduce} />
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// ── Heights for the virtualized list ────────────────────────────────────────
const H_HEAD = 30, H_SMALL = 42, H_PAGE = 54, H_SNIP = 74;
function rowHeight(it: Item): number {
  if (it.kind === 'more' || it.kind === 'command' || it.kind === 'setting') return H_SMALL;
  if (it.kind === 'person') return H_PAGE;
  return it.snippet || it.prop ? H_SNIP : H_PAGE;
}
type Row = { type: 'head'; group: Group; top: number; h: number; key: string } | { type: 'item'; item: Item; top: number; h: number; key: string; idx: number };

/** Pull completed operator tokens out of the typed text into chips. */
function extractChips(value: string): { text: string; chips: string[] } {
  const toks = tokenize(value);
  const chips: string[] = [];
  let text = value;
  for (let i = toks.length - 1; i >= 0; i--) {
    const t = toks[i]!;
    if ((t.kind === 'op' || t.kind === 'mention') && t.complete && t.value.trim()) {
      chips.unshift(chipRaw(t.op!, t.value.trim()));
      text = text.slice(0, t.start) + text.slice(t.end).replace(/^\s/, '');
    }
  }
  return { text, chips };
}

function Panel({ initialTab, reduce }: { initialTab: TabKey; reduce: boolean }) {
  const [text, setText] = useState('');
  const [chips, setChips] = useState<string[]>([]);
  const [tab, setTab] = useState<TabKey>(initialTab);
  const [selKey, setSelKey] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const phone = usePhone();
  const listRef = useRef<HTMLDivElement>(null);
  const preview = useRef<PreviewHandle>(null);
  const [previewCount, setPreviewCount] = useState(0);

  // seed from openSearch(initial)
  const nonce = useSearchUi((s) => s.nonce);
  useEffect(() => {
    const init = useSearchUi.getState().initial;
    if (!init) return;
    const r = extractChips(init);
    setChips(r.chips); setText(r.text);
  }, [nonce]);

  const s = useSearch(text, chips, tab, true);

  const onChange = (v: string) => {
    const r = extractChips(v);
    if (r.chips.length) setChips((c) => dedupeChips([...c, ...r.chips]));
    setText(r.text);
  };
  const removeChip = (i: number) => { setChips((c) => c.filter((_, j) => j !== i)); inputRef.current?.focus(); };
  const applySuggestion = (insert: string) => {
    const p = s.parsed.partial;
    const base = p ? text.slice(0, Math.max(0, p.start - (chips.length ? chips.join(' ').length + 1 : 0))) : text;
    onChange(base + insert);
    inputRef.current?.focus();
  };

  // ── rows (flattened, positioned) ──
  const rows = useMemo(() => {
    const out: Row[] = [];
    let top = 6, idx = 0;
    for (const g of s.groups) {
      out.push({ type: 'head', group: g, top, h: H_HEAD, key: `h:${g.key}:${g.label}` });
      top += H_HEAD;
      for (const it of g.items) {
        const h = rowHeight(it);
        out.push({ type: 'item', item: it, top, h, key: `${g.key}|${it.key}`, idx: idx++ });
        top += h;
      }
      top += 6;
    }
    return { list: out, height: top + 4, items: out.filter((r): r is Extract<Row, { type: 'item' }> => r.type === 'item') };
  }, [s.groups]);

  // Selection follows the top result until the user moves it; a new query hands control back.
  const queryKey = `${tab}|${chips.join(' ')}|${text}`;
  const movedFor = useRef('');
  const sel = (movedFor.current === queryKey ? rows.items.find((r) => r.key === selKey) : undefined) ?? rows.items[0];
  const selected = sel?.item;
  useEffect(() => { if (sel && sel.key !== selKey) setSelKey(sel.key); }, [sel, selKey]);
  const pick = useCallback((k: string) => { movedFor.current = queryKey; setSelKey(k); }, [queryKey]);

  // ── virtualization ──
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(480);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    setViewH(el.clientHeight);
    return () => ro.disconnect();
  }, []);
  const visible = useMemo(() => {
    const lo = scrollTop - 240, hi = scrollTop + viewH + 240;
    return rows.list.filter((r) => r.top + r.h >= lo && r.top <= hi);
  }, [rows, scrollTop, viewH]);

  // reset scroll when the result set changes shape
  const resultSig = s.groups.map((g) => g.key + g.items.length).join();
  useEffect(() => { listRef.current?.scrollTo({ top: 0 }); }, [tab, s.empty]);

  const ensureVisible = useCallback((r: Row | undefined) => {
    const el = listRef.current;
    if (!el || !r) return;
    const pad = 36;
    if (r.top - pad < el.scrollTop) el.scrollTop = Math.max(0, r.top - pad);
    else if (r.top + r.h + 8 > el.scrollTop + el.clientHeight) el.scrollTop = r.top + r.h + 8 - el.clientHeight;
  }, []);

  const move = (d: number) => {
    if (!rows.items.length) return;
    const i = sel ? rows.items.indexOf(sel) : -1;
    const next = rows.items[(i + d + rows.items.length) % rows.items.length]!;
    pick(next.key);
    ensureVisible(next);
  };

  // ── open ──
  const openItem = (it: Item | undefined, peek = false) => {
    if (!it) return;
    if (it.kind === 'more') { if (it.moreTab) setTab(it.moreTab); return; }
    if (it.kind === 'person' && it.person) { setChips((c) => dedupeChips([...c, chipRaw('assignee', it.person!.name.split(' ')[0]!)])); setText(''); setTab('all'); return; }
    const needles = needlesFor(it, s.parsed);
    closeSearch();
    if (it.command) { it.command.run(s.parsed.text); return; }
    if (it.kind === 'continue') {
      const mod = devices as unknown as { continueFrom?: (a: unknown) => void; otherActivities?: () => unknown[] };
      const a = mod.otherActivities?.()[0];
      if (a && mod.continueFrom) { mod.continueFrom(a); return; }
    }
    if (it.kind === 'space') { navigate({ name: 'space', id: it.hit?.id ?? it.key.split(':')[1]! }); return; }
    if (it.kind === 'workspace') { navigate({ name: 'workspace', id: it.hit!.id }); return; }
    if (it.kind === 'file' && it.hit) {
      const { id, title } = it.hit;
      if (bridge.kind === 'tauri') void bridge.win.openExternal(bridge.assets.url(id));
      else void import('@/lib/assetFetch').then(async ({ ensureAsset }) => {
        await ensureAsset(id);
        const bytes = await bridge.assets.read(id);
        if (bytes) await bridge.win.saveFile({ name: title, bytes });
      });
      return;
    }
    const pageId = it.pageId ?? it.hit?.id;
    if (!pageId) return;
    if (peek) {
      const ev = new CustomEvent('monolith:open-peek', { detail: { pageId }, cancelable: true });
      if (!window.dispatchEvent(ev)) return; // a peek/pane handler took it
    }
    navigate({ name: 'page', id: pageId });
    const body = it.snippet?.field === 'body' ? it.snippet : it.hit?.matches.find((m) => m.field === 'body');
    if (body && typeof body.blockIndex === 'number') revealBlock({ pageId, blockIndex: body.blockIndex, needles });
  };

  // ── keyboard ──
  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'PageDown') { e.preventDefault(); move(6); }
    else if (e.key === 'PageUp') { e.preventDefault(); move(-6); }
    else if (e.key === 'Enter') { e.preventDefault(); openItem(selected, mod); }
    else if (e.key === 'Tab') {
      e.preventDefault();
      if (s.suggestions[0] && !e.shiftKey) applySuggestion(s.suggestions[0].insert);
      else preview.current?.next(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Backspace' && !text && chips.length && (e.currentTarget.selectionStart ?? 0) === 0) {
      e.preventDefault(); setChips((c) => c.slice(0, -1));
    } else if (mod && /^[1-7]$/.test(e.key)) { e.preventDefault(); setTab(TABS[Number(e.key) - 1]!.key); }
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation(); e.preventDefault();
      if (text || chips.length) { setText(''); setChips([]); inputRef.current?.focus(); }
      else closeSearch();
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [text, chips.length]);

  const showPlaceholder = !text && !chips.length;
  const selTop = sel ? sel.top : 0;
  const total = s.counts.all;
  const showPreview = !!selected?.pageId && selected.kind !== 'continue' ? true : !!selected?.pageId;

  return (
    <div className="us" onPointerDown={(e) => { if (!(e.target as HTMLElement).closest('input,button,a')) requestAnimationFrame(() => inputRef.current?.focus()); }}>
      {/* ── input ── */}
      <div className="us-input">
        <Search size={18} strokeWidth={1.7} className="us-glyph" />
        <div className="us-field">
          {s.chipsParsed.chips.map((c, i) => (
            <span key={c.key + i} className={`us-chip ${c.invalid ? 'invalid' : ''}`} title={c.invalid ?? c.label}>
              {c.op === 'assignee' ? <span className="v">@{c.value}</span> : <><span className="k">{c.op}</span><span className="v">{c.value}</span></>}
              <button className="x" tabIndex={-1} aria-label={`Remove ${c.label}`} onClick={() => removeChip(i)}><X size={11} strokeWidth={2.2} /></button>
            </span>
          ))}
          <div className="us-inputwrap">
            <input
              ref={inputRef} autoFocus spellCheck={false} autoComplete="off" value={text}
              onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown}
              aria-label="Search" aria-autocomplete="list" aria-controls="us-list" aria-activedescendant={sel ? `us-opt-${sel.idx}` : undefined}
            />
            {showPlaceholder && <Placeholder reduce={reduce} />}
            {!showPlaceholder && !text && <span className="us-ph-inline">Add words or filters…</span>}
          </div>
        </div>
        {/* Phone: search fills the screen, and this is the way out of it. */}
        {phone ? <button className="us-cancel" onClick={closeSearch}>Cancel</button> : <Kbd>Esc</Kbd>}
        <div className={`us-progress ${s.loading ? 'on' : ''}`} />
        <button className="mono-iconbtn web-search-close" onClick={closeSearch} aria-label="Close search"><X size={18} /></button>
      </div>

      {/* ── operator suggestions ── */}
      {s.suggestions.length > 0 && (
        <div className="us-suggest">
          {s.suggestions.map((g, i) => (
            <button key={g.label} className={i === 0 ? 'first' : ''} onClick={() => applySuggestion(g.insert)}>
              <span className="mono">{g.label}</span>{g.hint && <span className="h">{g.hint}</span>}
            </button>
          ))}
          <span className="us-suggest-tip"><Kbd>Tab</Kbd> complete</span>
        </div>
      )}

      {/* ── tabs ── */}
      <div className="us-tabs" role="tablist">
        {TABS.map((t, i) => {
          const n = s.empty ? null : s.counts[t.key];
          return (
            <button key={t.key} role="tab" aria-selected={tab === t.key} className={`us-tab ${tab === t.key ? 'on' : ''} ${n === 0 && t.key !== 'all' ? 'zero' : ''}`} onClick={() => { setTab(t.key); inputRef.current?.focus(); }} title={keys(`Ctrl ${i + 1}`)}>
              {t.label}
              {n !== null && <span className="n">{n >= 80 && s.capped && t.key === 'all' ? '80+' : n}</span>}
              {tab === t.key && <motion.span layoutId="us-tab-line" className="us-tab-line" transition={reduce ? { duration: 0 } : { duration: 0.22, ease: EASE }} />}
            </button>
          );
        })}
      </div>

      {/* ── body ── */}
      <div className={`us-body ${showPreview ? '' : 'nopreview'}`}>
        <div className="us-list" ref={listRef} id="us-list" role="listbox" onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
          <div className="us-list-inner" style={{ height: rows.height }} data-sig={resultSig}>
            {sel && <div className="us-sel" style={{ transform: `translateY(${selTop}px)`, height: sel.h }} />}
            {visible.map((r) => r.type === 'head'
              ? <GroupHead key={r.key} group={r.group} top={r.top} />
              : <ResultRow key={r.key} item={r.item} idx={r.idx} top={r.top} h={r.h} selected={sel?.key === r.key} rowKey={r.key} onHover={pick} onOpen={openItem} />)}
          </div>
          {!s.groups.length && !s.loading && <NoResults query={s.parsed.raw} hasFilters={s.parsed.hasFilters} />}
        </div>
        <div className="us-preview">
          {selected?.pageId
            ? <Preview
              key={selected.pageId} pageId={selected.pageId} crumbs={selected.crumbs} people={s.people} reduce={reduce}
              needles={needlesFor(selected, s.parsed)} blockIndex={selected.tier === 'body' ? (selected.snippet?.blockIndex ?? selected.hit?.matches.find((m) => m.field === 'body')?.blockIndex) : undefined}
              handle={(h: PreviewHandle | null) => { (preview as { current: PreviewHandle | null }).current = h; if (h && h.count !== previewCount) setPreviewCount(h.count); }}
            />
            : <SideCard item={selected} empty={s.empty} onExample={(q) => onChange(q)} />}
        </div>
      </div>

      {/* ── footer ── */}
      <div className="us-foot">
        <span><Kbd>↑</Kbd><Kbd>↓</Kbd> select</span>
        <span><Kbd>↵</Kbd> open</span>
        <span><Kbd>Ctrl ↵</Kbd> peek</span>
        {previewCount > 0 && selected?.pageId && <span><Kbd>Tab</Kbd> next match</span>}
        <span className="fill" />
        {!s.empty && <span className="mono stat">{total}{s.capped ? '+' : ''} result{total === 1 ? '' : 's'}{s.ms !== null ? ` · ${s.ms} ms` : ''}</span>}
      </div>
    </div>
  );
}

function dedupeChips(c: string[]): string[] {
  const seen = new Set<string>();
  return c.filter((x) => { const k = x.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

// ── pieces ──────────────────────────────────────────────────────────────────
function Placeholder({ reduce }: { reduce: boolean }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((x) => (x + 1) % EXAMPLES.length), 2800);
    return () => clearInterval(t);
  }, []);
  return (
    <span className="us-ph" aria-hidden>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={i} className={i === 0 ? '' : 'mono'}
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8, filter: 'blur(4px)' }}
          animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, filter: 'blur(0px)' }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, y: -8, filter: 'blur(4px)' }}
          transition={{ duration: 0.32, ease: EASE }}
        >
          {i === 0 ? EXAMPLES[0] : <>Try <b>{EXAMPLES[i]}</b></>}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

const GroupHead = memo(function GroupHead({ group, top }: { group: Group; top: number }) {
  return (
    <div className="us-head" style={{ transform: `translateY(${top}px)` }}>
      <span>{group.label}</span>
      {group.total > 1 && <span className="mono n">{group.total}</span>}
    </div>
  );
});

function Hl({ text, ranges }: { text: string; ranges: HitRange[] }) {
  if (!ranges.length) return <>{text}</>;
  const thin = ranges.some(([a, b]) => b - a === 1); // scattered fuzzy letters: underline, not boxes
  return <>{segments(text, ranges).map((s, i) => (s.hit ? <mark key={i} className={`us-hl ${thin ? 'thin' : ''}`}>{s.text}</mark> : <span key={i}>{s.text}</span>))}</>;
}

/** Re-window a snippet so the first match sits near the start of the one-line row. */
function Snip({ text, ranges }: { text: string; ranges: HitRange[] }) {
  const s = useMemo(() => {
    const a = ranges[0]?.[0] ?? 0;
    if (a < 24) return { text, ranges };
    const cut = text.lastIndexOf(' ', a - 14);
    const start = cut > 0 ? cut + 1 : a - 14;
    return { text: '…' + text.slice(start), ranges: ranges.map(([x, y]) => [x - start + 1, y - start + 1] as HitRange).filter(([, y]) => y > 1) };
  }, [text, ranges]);
  return <Hl text={s.text} ranges={s.ranges} />;
}

function KindIcon({ item }: { item: Item }) {
  if (item.person) return <Avatar userId={item.person.id} name={item.person.name} assetId={item.person.avatarAssetId} size={22} />;
  if (item.command) { const I = item.command.icon; return <I size={16} strokeWidth={1.6} />; }
  const fb = item.kind === 'database' ? Table2 : item.kind === 'task' ? CircleCheckBig : item.kind === 'space' ? LayoutGrid : item.kind === 'workspace' ? Building2
    : item.kind === 'file' ? (/\.(png|jpe?g|gif|webp|svg|avif)$/i.test(item.title) ? ImageIcon : Paperclip) : item.kind === 'more' ? ArrowRight : item.kind === 'continue' ? Laptop : FileText;
  return <IconView icon={item.icon ?? null} size={17} fallback={fb} />;
}

const ResultRow = memo(function ResultRow({ item, idx, top, h, selected, rowKey, onHover, onOpen }: {
  item: Item; idx: number; top: number; h: number; selected: boolean; rowKey: string; onHover: (k: string) => void; onOpen: (it: Item, peek?: boolean) => void;
}) {
  const style: CSSProperties = { transform: `translateY(${top}px)`, height: h };
  const small = item.kind === 'command' || item.kind === 'setting' || item.kind === 'more';
  return (
    <div
      id={`us-opt-${idx}`} role="option" aria-selected={selected}
      className={`us-row ${small ? 'small' : ''} ${item.kind === 'more' ? 'more' : ''} ${selected ? 'sel' : ''}`} style={style}
      onMouseMove={() => { if (!selected) onHover(rowKey); }}
      onClick={(e) => onOpen(item, e.ctrlKey || e.metaKey)}
    >
      <span className={`us-ico ${item.kind}`}><KindIcon item={item} /></span>
      <span className="us-main">
        <span className="us-line1">
          <span className="us-title"><Hl text={item.title} ranges={item.titleRanges} /></span>
          {item.ai && <span className="us-ai" title={`${item.ai.agentLabel}: ${item.ai.status}`}><Sparkle size={11} strokeWidth={2} /> {item.ai.agentLabel}</span>}
          {item.kind === 'continue' && <span className="us-kind">from {item.deviceName}</span>}
          {item.kind === 'task' && item.tier === undefined && null}
        </span>
        {!small && item.crumbs.length > 0 && <span className="us-crumbs">{item.crumbs.map((c, i) => <span key={i}>{c}</span>)}</span>}
        {item.prop && (
          <span className="us-prop">
            <span className="pn">{item.prop.property}</span>
            <span className={`us-tag ${item.prop.color ? `tag-${item.prop.color}` : ''}`}><Hl text={item.prop.text} ranges={item.prop.ranges} /></span>
          </span>
        )}
        {item.snippet && !item.prop && (
          <span className="us-snip">
            {item.snippet.field === 'property' && <span className="pn">{item.snippet.property}</span>}
            <Snip text={item.snippet.text} ranges={item.snippet.ranges} />
          </span>
        )}
      </span>
      <span className="us-side">
        {small && item.crumbs[0] ? <span className="us-hint mono">{item.crumbs[0]}</span>
          : item.updatedAt ? <span className="us-time">{relTime(item.updatedAt)}</span> : null}
        {!small && item.updatedByName && <Avatar userId={item.updatedById} name={item.updatedByName} size={16} />}
        <CornerDownLeft size={13} className="us-enter" />
      </span>
    </div>
  );
});

function NoResults({ query, hasFilters }: { query: string; hasFilters: boolean }) {
  return (
    <div className="us-none">
      <div className="t">Nothing matches <span className="mono">“{query.trim()}”</span></div>
      <div className="s">{hasFilters ? 'Try removing a filter: Backspace drops the last one.' : 'Check the spelling, or try fewer words.'}</div>
    </div>
  );
}

function SideCard({ item, empty, onExample }: { item: Item | undefined; empty: boolean; onExample: (q: string) => void }) {
  if (item?.command) {
    const I = item.command.icon;
    return (
      <div className="us-card">
        <span className="us-card-ico"><I size={22} strokeWidth={1.5} /></span>
        <div className="us-card-title">{item.command.label}</div>
        {item.command.hint && <div className="us-card-kbd">{keyCaps(item.command.hint).map((k) => <Kbd key={k}>{k}</Kbd>)}</div>}
        <div className="us-card-sub">{item.kind === 'setting' ? 'Opens settings' : 'Runs the command'} <span className="mono">↵</span></div>
      </div>
    );
  }
  if (item?.person) {
    return (
      <div className="us-card">
        <Avatar userId={item.person.id} name={item.person.name} assetId={item.person.avatarAssetId} size={56} />
        <div className="us-card-title">{item.person.name}</div>
        {item.person.username && <div className="us-card-sub mono">@{item.person.username}</div>}
        <div className="us-card-sub">Press <span className="mono">↵</span> to see everything assigned to {item.person.name.split(' ')[0]}</div>
      </div>
    );
  }
  if (item?.kind === 'more') return <div className="us-card"><div className="us-card-sub">{item.title}</div></div>;
  return (
    <div className="us-tips">
      <div className="us-tips-title">{empty ? 'Search across every space' : 'Narrow it down'}</div>
      <p>Titles, page text, row properties, files, people and commands. Typos are fine.</p>
      <div className="us-tips-grid">
        {[
          ['in:golf', 'a space or database'], ['is:task', 'tasks, bugs, pages, files'], ['status:bugged', 'any row status'],
          ['@john', 'assigned to someone'], ['by:me', 'created by'], ['edited:week', 'today, week, 3d, 2026-11-30'],
          ['"exact words"', 'phrase match'], ['has:image', 'pages with images'],
        ].map(([q, d]) => (
          <button key={q} onClick={() => onExample(`${q} `)}><span className="mono">{q}</span><span>{d}</span></button>
        ))}
      </div>
    </div>
  );
}

export type { ID };
