// "Files changed": file tree, unified/split diff, syntax highlighting, viewed checkboxes, expandable context,
// inline review threads and new (single or review) comments. Big diffs stay fast: each file mounts lazily and
// its rows are rendered in chunks that mount/unmount with the scroll position (measured heights are kept).
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FileCode2, FilePlus2, FileMinus2, FileSymlink, Folder, FolderOpen, PanelLeftClose, PanelLeft, Plus, Search, ArrowUpFromLine, ArrowDownFromLine, UnfoldVertical, MessageSquare, Copy } from 'lucide-react';
import { toast } from '@/ui/Toast';
import { Tooltip } from '@/ui/Tooltip';
import { api, type PrFile, type ReviewThread } from '../api';
import { revalidate, peek } from '../client';
import {
  buildTree, gapLabel, parsePatch, splitRows, treeOrder, unifiedRows, type DiffLine, type Expansions, type Gap, type SplitRow, type TreeNode, type UnifiedRow,
} from '../diff';
import { tokenize, useHighlighter, type Tok } from '../highlight';
import { Composer } from '../markdown';
import { Diffstat, Empty, Seg } from '../ui';
import { ThreadCard, type ConvCtx } from './Timeline';
import { attempt } from './shared';

const CHUNK = 80;
const ROW_H = 20;

export interface ReviewCtx extends ConvCtx {
  prId: string;
  headSha: string;
  threads: ReviewThread[];
  viewed: Record<string, boolean>;
  setViewed: (path: string, on: boolean) => void;
}

type Mode = 'unified' | 'split';
const readMode = (): Mode => { try { return localStorage.getItem('gh.diffMode') === 'split' ? 'split' : 'unified'; } catch { return 'unified'; } };

export function DiffFiles({ files, owner, repo, headSha, review, emptyText = 'No changes' }: {
  files: PrFile[]; owner: string; repo: string; headSha: string; review?: ReviewCtx; emptyText?: string;
}) {
  const [mode, setModeState] = useState<Mode>(readMode);
  const setMode = (m: Mode) => { setModeState(m); try { localStorage.setItem('gh.diffMode', m); } catch { /* ignore */ } };
  const [treeOpen, setTreeOpen] = useState(files.length > 1);
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    for (const f of files) if (review?.viewed[f.filename]) init[f.filename] = true;
    return init;
  });
  const [current, setCurrent] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileEls = useRef(new Map<string, HTMLElement>());

  const tree = useMemo(() => buildTree(files.map((f) => f.filename)), [files]);
  const ordered = useMemo(() => {
    const byName = new Map(files.map((f) => [f.filename, f]));
    return treeOrder(tree).map((p) => byName.get(p)!).filter(Boolean);
  }, [files, tree]);
  const shown = useMemo(() => (filter ? ordered.filter((f) => f.filename.toLowerCase().includes(filter.toLowerCase())) : ordered), [ordered, filter]);
  const threadsByPath = useMemo(() => {
    const m = new Map<string, ReviewThread[]>();
    for (const t of review?.threads ?? []) m.set(t.path, [...(m.get(t.path) ?? []), t]);
    return m;
  }, [review?.threads]);
  const viewedCount = review ? files.filter((f) => review.viewed[f.filename]).length : 0;

  // track the file at the top of the viewport (for the tree highlight)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const top = el.getBoundingClientRect().top + 8;
        let cur: string | null = null;
        for (const f of shown) {
          const n = fileEls.current.get(f.filename);
          if (!n) continue;
          const r = n.getBoundingClientRect();
          if (r.bottom > top) { cur = f.filename; break; }
        }
        setCurrent(cur);
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => { el.removeEventListener('scroll', onScroll); cancelAnimationFrame(raf); };
  }, [shown]);

  const jump = useCallback((path: string) => {
    setCollapsed((c) => ({ ...c, [path]: false }));
    requestAnimationFrame(() => {
      const n = fileEls.current.get(path), sc = scrollRef.current;
      if (n && sc) sc.scrollTo({ top: n.offsetTop - 4, behavior: 'smooth' });
    });
  }, []);

  const toggleViewed = useCallback((path: string, on: boolean) => {
    review?.setViewed(path, on);
    setCollapsed((c) => ({ ...c, [path]: on }));
  }, [review]);

  // keyboard: j/k next/prev file
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== 'j' && e.key !== 'k') return;
      const i = shown.findIndex((f) => f.filename === current);
      const next = shown[Math.max(0, Math.min(shown.length - 1, i + (e.key === 'j' ? 1 : -1)))];
      if (next) { e.preventDefault(); jump(next.filename); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shown, current, jump]);

  if (!files.length) return <Empty icon={FileCode2} title={emptyText} />;
  const add = files.reduce((s, f) => s + f.additions, 0), del = files.reduce((s, f) => s + f.deletions, 0);

  return (
    <div className={`ghd ${treeOpen ? 'tree-open' : ''}`}>
      <div className="ghd-bar">
        <Tooltip content={treeOpen ? 'Hide file tree' : 'Show file tree'}>
          <button className="ghx-icon" onClick={() => setTreeOpen((v) => !v)} aria-label="Toggle file tree">{treeOpen ? <PanelLeftClose size={15} strokeWidth={1.6} /> : <PanelLeft size={15} strokeWidth={1.6} />}</button>
        </Tooltip>
        <span className="ghd-sum">{files.length} file{files.length === 1 ? '' : 's'} <Diffstat add={add} del={del} /></span>
        <span className="ghx-grow" />
        {review && (
          <span className="ghd-viewed-sum" title="Files you marked as viewed">
            <span className="ghd-progress"><i style={{ transform: `scaleX(${files.length ? viewedCount / files.length : 0})` }} /></span>
            {viewedCount} / {files.length} viewed
          </span>
        )}
        <button className="ghx-btn sm ghost" onClick={() => setCollapsed(Object.fromEntries(files.map((f) => [f.filename, !Object.values(collapsed).some(Boolean) || Object.values(collapsed).filter(Boolean).length < files.length])))}>
          {Object.values(collapsed).filter(Boolean).length === files.length ? 'Expand all' : 'Collapse all'}
        </button>
        <Seg size="sm" value={mode} onChange={setMode} options={[{ value: 'unified', label: 'Unified' }, { value: 'split', label: 'Split' }]} />
      </div>
      <div className="ghd-main">
        {treeOpen && (
          <aside className="ghd-tree">
            <label className="ghx-jump wide sm"><Search size={12} /><input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter files" /></label>
            <div className="ghd-tree-list">
              <Tree nodes={tree} depth={0} current={current} onPick={jump} viewed={review?.viewed} files={files} filter={filter} threads={threadsByPath} />
            </div>
          </aside>
        )}
        <div className="ghd-scroll" ref={scrollRef}>
          {shown.map((f) => (
            <FileBlock key={f.filename} file={f} owner={owner} repo={repo} headSha={headSha} mode={mode} root={scrollRef}
              collapsed={!!collapsed[f.filename]} onCollapse={(v) => setCollapsed((c) => ({ ...c, [f.filename]: v }))}
              review={review} threads={threadsByPath.get(f.filename)} viewed={!!review?.viewed[f.filename]} onViewed={toggleViewed}
              registerEl={(el) => { if (el) fileEls.current.set(f.filename, el); else fileEls.current.delete(f.filename); }} />
          ))}
          <div className="ghd-end">{shown.length === files.length ? 'End of changes' : `${files.length - shown.length} files hidden by the filter`}</div>
        </div>
      </div>
    </div>
  );
}

// ── Tree ────────────────────────────────────────────────────────────────────
function Tree({ nodes, depth, current, onPick, viewed, files, filter, threads }: {
  nodes: TreeNode[]; depth: number; current: string | null; onPick: (p: string) => void; viewed?: Record<string, boolean>; files: PrFile[]; filter: string; threads: Map<string, ReviewThread[]>;
}) {
  return <>{nodes.map((n) => <TreeItem key={n.path + (n.file ? ':f' : ':d')} n={n} depth={depth} current={current} onPick={onPick} viewed={viewed} files={files} filter={filter} threads={threads} />)}</>;
}

function TreeItem({ n, depth, current, onPick, viewed, files, filter, threads }: {
  n: TreeNode; depth: number; current: string | null; onPick: (p: string) => void; viewed?: Record<string, boolean>; files: PrFile[]; filter: string; threads: Map<string, ReviewThread[]>;
}) {
  const [open, setOpen] = useState(true);
  if (n.file) {
    if (filter && !n.file.toLowerCase().includes(filter.toLowerCase())) return null;
    const f = files.find((x) => x.filename === n.file);
    const I = f?.status === 'added' ? FilePlus2 : f?.status === 'removed' ? FileMinus2 : f?.status === 'renamed' ? FileSymlink : FileCode2;
    const t = threads.get(n.file)?.filter((x) => !x.isResolved).length ?? 0;
    return (
      <button className={`ghd-ti file ${current === n.file ? 'on' : ''} ${viewed?.[n.file] ? 'viewed' : ''} ${f?.status ?? ''}`} style={{ paddingLeft: 8 + depth * 12 }} onClick={() => onPick(n.file!)} title={n.file}>
        <I size={13} strokeWidth={1.7} /><span className="ghd-ti-name">{n.name}</span>
        {t > 0 && <span className="ghd-ti-cmt"><MessageSquare size={10} />{t}</span>}
        {f && <span className="ghd-ti-stat"><span className="add">{f.additions ? `+${f.additions}` : ''}</span><span className="del">{f.deletions ? `−${f.deletions}` : ''}</span></span>}
      </button>
    );
  }
  return (
    <>
      <button className="ghd-ti dir" style={{ paddingLeft: 8 + depth * 12 }} onClick={() => setOpen((v) => !v)}>
        {open ? <FolderOpen size={13} strokeWidth={1.7} /> : <Folder size={13} strokeWidth={1.7} />}<span className="ghd-ti-name">{n.name}</span>
      </button>
      {open && <Tree nodes={n.children} depth={depth + 1} current={current} onPick={onPick} viewed={viewed} files={files} filter={filter} threads={threads} />}
    </>
  );
}

// ── Lazy mounting ───────────────────────────────────────────────────────────
/** Renders children only near the viewport; remembers the measured height while unmounted. */
function Lazy({ root, estimate, children, eager }: { root: React.RefObject<HTMLDivElement | null>; estimate: number; children: () => React.ReactNode; eager?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(!!eager);
  const height = useRef(estimate);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) setOn(true);
        else { if (el.offsetHeight) height.current = el.offsetHeight; setOn(false); }
      }
    }, { root: root.current, rootMargin: '1600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);
  useLayoutEffect(() => { if (on && ref.current) height.current = ref.current.offsetHeight || height.current; });
  return <div ref={ref} style={on ? undefined : { height: height.current }}>{on ? children() : null}</div>;
}

// ── One file ────────────────────────────────────────────────────────────────
interface Draft { side: 'LEFT' | 'RIGHT'; line: number; startLine?: number }

const FileBlock = memo(function FileBlock({ file, owner, repo, headSha, mode, root, collapsed, onCollapse, review, threads, viewed, onViewed, registerEl }: {
  file: PrFile; owner: string; repo: string; headSha: string; mode: Mode; root: React.RefObject<HTMLDivElement | null>;
  collapsed: boolean; onCollapse: (v: boolean) => void; review?: ReviewCtx; threads?: ReviewThread[]; viewed: boolean; onViewed: (path: string, on: boolean) => void;
  registerEl: (el: HTMLElement | null) => void;
}) {
  const hunks = useMemo(() => parsePatch(file.patch), [file.patch]);
  const rowCount = useMemo(() => hunks.reduce((s, h) => s + h.lines.length + 1, 0), [hunks]);
  const [forceBig, setForceBig] = useState(false);
  const big = rowCount > 3000 && !forceBig;
  const status = file.status;
  const I = status === 'added' ? FilePlus2 : status === 'removed' ? FileMinus2 : status === 'renamed' ? FileSymlink : FileCode2;
  const open = (t: ReviewThread) => !t.isResolved;
  const unresolved = threads?.filter(open).length ?? 0;
  return (
    <section className={`ghd-file ${collapsed ? 'collapsed' : ''}`} ref={registerEl} data-path={file.filename}>
      <header className="ghd-fh">
        <button className="ghd-fh-toggle" onClick={() => onCollapse(!collapsed)} aria-label={collapsed ? 'Expand file' : 'Collapse file'}>{collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}</button>
        <I size={14} strokeWidth={1.7} className={`ghd-fh-ic ${status}`} />
        <span className="ghd-fh-name" title={file.filename}>
          {/* rtl container keeps the ellipsis on the left; the ltr isolate keeps ".github/…" punctuation in place */}
          <bdi dir="ltr">
            {file.previous_filename && file.previous_filename !== file.filename && <><span className="ghx-dim">{file.previous_filename}</span> → </>}
            {file.filename}
          </bdi>
        </span>
        <Tooltip content="Copy path"><button className="ghx-icon sm" onClick={() => void navigator.clipboard.writeText(file.filename).then(() => toast.success('Path copied'))} aria-label="Copy path"><Copy size={12} /></button></Tooltip>
        {unresolved > 0 && <span className="ghd-fh-cmt"><MessageSquare size={11} />{unresolved}</span>}
        <span className="ghx-grow" />
        <Diffstat add={file.additions} del={file.deletions} />
        {review && (
          <label className={`ghd-viewed ${viewed ? 'on' : ''}`}>
            <input type="checkbox" checked={viewed} onChange={(e) => onViewed(file.filename, e.target.checked)} />Viewed
          </label>
        )}
      </header>
      {!collapsed && (
        !file.patch ? (
          <div className="ghd-note">{status === 'removed' && !file.changes ? 'File removed.' : file.changes === 0 ? (status === 'renamed' ? 'File renamed without changes.' : 'No textual changes.') : 'Binary file or diff too large to display.'}</div>
        ) : big ? (
          <div className="ghd-note">Large diff ({rowCount.toLocaleString()} lines). <button className="ghx-link" onClick={() => setForceBig(true)}>Load diff</button></div>
        ) : (
          <Lazy root={root} estimate={rowCount * ROW_H + 8}>
            {() => <FileBody file={file} owner={owner} repo={repo} headSha={headSha} mode={mode} root={root} review={review} threads={threads} />}
          </Lazy>
        )
      )}
    </section>
  );
});

function FileBody({ file, owner, repo, headSha, mode, root, review, threads }: {
  file: PrFile; owner: string; repo: string; headSha: string; mode: Mode; root: React.RefObject<HTMLDivElement | null>; review?: ReviewCtx; threads?: ReviewThread[];
}) {
  const hl = useHighlighter();
  const hunks = useMemo(() => parsePatch(file.patch), [file.patch]);
  const rawKey = `raw:${owner}/${repo}/${headSha}/${file.filename}`;
  const [fileLines, setFileLines] = useState<string[] | null>(() => peek<string[]>(rawKey) ?? null);
  const [exp, setExp] = useState<Expansions>({});
  const [draft, setDraft] = useState<Draft | null>(null);
  const canExpand = file.status !== 'removed' && !!headSha;

  const expand = useCallback(async (gi: number, how: 'up' | 'down' | 'all') => {
    let lines = fileLines;
    if (!lines) {
      try {
        lines = await revalidate(rawKey, () => api.rawFile(owner, repo, file.filename, headSha).then((t) => t.replace(/\r\n/g, '\n').split('\n')));
        setFileLines(lines);
      } catch (e) { toast.error(e instanceof Error ? e.message : 'Couldn’t load the file'); return; }
    }
    setExp((cur) => {
      const c = cur[gi];
      if (how === 'all' || c === 'all') return { ...cur, [gi]: 'all' };
      const base = c ?? { top: 0, bottom: 0 };
      // "up" reveals lines just above the hunk (the bottom of the gap); "down" continues below the previous hunk
      return { ...cur, [gi]: how === 'up' ? { ...base, bottom: base.bottom + 20 } : { ...base, top: base.top + 20 } };
    });
  }, [fileLines, rawKey, owner, repo, file.filename, headSha]);

  const unified = useMemo(() => unifiedRows(hunks, fileLines, exp), [hunks, fileLines, exp]);
  const rows: (UnifiedRow | SplitRow)[] = useMemo(() => (mode === 'split' ? splitRows(unified) : unified), [mode, unified]);

  // tokens: highlight the old and the new side separately (each as one block, so multi-line syntax carries)
  const tokens = useMemo(() => {
    const m = new WeakMap<DiffLine, Tok[]>();
    const oldL: DiffLine[] = [], newL: DiffLine[] = [];
    for (const r of unified) if (r.kind === 'line') { if (r.line.type !== 'add') oldL.push(r.line); if (r.line.type !== 'del') newL.push(r.line); }
    const o = tokenize(hl, oldL.map((l) => l.text).join('\n'), file.filename);
    const n = tokenize(hl, newL.map((l) => l.text).join('\n'), file.filename);
    oldL.forEach((l, i) => { if (l.type === 'del') m.set(l, o[i] ?? [{ t: l.text }]); });
    newL.forEach((l, i) => m.set(l, n[i] ?? [{ t: l.text }]));
    return m;
  }, [unified, hl, file.filename]);

  // threads anchored at (side, line); outdated ones (no line) listed at the top
  const anchored = useMemo(() => {
    const m = new Map<string, ReviewThread[]>();
    const loose: ReviewThread[] = [];
    for (const t of threads ?? []) {
      if (t.line == null || t.subjectType === 'FILE') { loose.push(t); continue; }
      const k = `${t.diffSide}:${t.line}`;
      m.set(k, [...(m.get(k) ?? []), t]);
    }
    return { m, loose };
  }, [threads]);

  const chunks = useMemo(() => {
    const out: { start: number; rows: (UnifiedRow | SplitRow)[] }[] = [];
    for (let i = 0; i < rows.length; i += CHUNK) out.push({ start: i, rows: rows.slice(i, i + CHUNK) });
    return out;
  }, [rows]);

  const onLineClick = useCallback((side: 'LEFT' | 'RIGHT', line: number, shift: boolean) => {
    if (!review) return;
    setDraft((d) => (shift && d && d.side === side && line !== d.line ? { side, line: Math.max(line, d.startLine ?? d.line), startLine: Math.min(line, d.startLine ?? d.line) } : { side, line }));
  }, [review]);

  const draftKey = draft ? `${draft.side}:${draft.line}` : null;
  const cx: RowCtx = { tokens, anchored: anchored.m, review, draft, draftKey, setDraft, onLineClick, onExpand: canExpand ? expand : undefined, fileLen: fileLines?.length ?? null, file, headSha, unified };

  return (
    <div className={`ghd-body ${mode}`}>
      {anchored.loose.length > 0 && review && (
        <div className="ghd-loose">{anchored.loose.map((t) => <ThreadCard key={t.id} thread={t} ctx={review} showHunk />)}</div>
      )}
      {chunks.map((c, i) => {
        const keys = chunkKeys(c.rows);
        const hasDraft = !!draftKey && keys.has(draftKey);
        return (
          <Lazy key={`${mode}:${c.start}`} root={root} estimate={c.rows.length * ROW_H} eager={i === 0}>
            {() => <Chunk rows={c.rows} mode={mode} cx={cx} draftHere={hasDraft ? draftKey : null} />}
          </Lazy>
        );
      })}
    </div>
  );
}

function chunkKeys(rows: (UnifiedRow | SplitRow)[]): Set<string> {
  const s = new Set<string>();
  for (const r of rows) {
    if (r.kind === 'line') { if (r.line.new) s.add(`RIGHT:${r.line.new}`); if (r.line.old) s.add(`LEFT:${r.line.old}`); }
    else if (r.kind === 'pair') { if (r.right?.new) s.add(`RIGHT:${r.right.new}`); if (r.left?.old) s.add(`LEFT:${r.left.old}`); }
  }
  return s;
}

interface RowCtx {
  tokens: WeakMap<DiffLine, Tok[]>;
  anchored: Map<string, ReviewThread[]>;
  review?: ReviewCtx;
  draft: Draft | null;
  draftKey: string | null;
  setDraft: (d: Draft | null) => void;
  onLineClick: (side: 'LEFT' | 'RIGHT', line: number, shift: boolean) => void;
  onExpand?: (gi: number, how: 'up' | 'down' | 'all') => void;
  fileLen: number | null;
  file: PrFile;
  headSha: string;
  unified: UnifiedRow[];
}

const Chunk = memo(function Chunk({ rows, mode, cx }: { rows: (UnifiedRow | SplitRow)[]; mode: Mode; cx: RowCtx; draftHere: string | null }) {
  return (
    <>
      {rows.map((r) => {
        if (r.kind === 'hunk') return <HunkRow key={r.key} r={r} cx={cx} mode={mode} />;
        if (r.kind === 'line') return <UnifiedLine key={r.key} l={r.line} cx={cx} />;
        return <SplitLine key={r.key} p={r} cx={cx} />;
      })}
    </>
  );
}, (a, b) => a.rows === b.rows && a.mode === b.mode && a.draftHere === b.draftHere && a.cx.tokens === b.cx.tokens && a.cx.anchored === b.cx.anchored && a.cx.review === b.cx.review && a.cx.onExpand === b.cx.onExpand);

function Code({ toks, text }: { toks?: Tok[]; text: string }) {
  if (!toks) return <>{text || ' '}</>;
  if (!toks.length) return <>{' '}</>;
  return <>{toks.map((t, i) => (t.c ? <span key={i} className={t.c}>{t.t}</span> : t.t))}</>;
}

function HunkRow({ r, cx, mode }: { r: Extract<UnifiedRow, { kind: 'hunk' }>; cx: RowCtx; mode: Mode }) {
  const g: Gap | null = r.gap;
  const canUp = !!g && !!cx.onExpand;
  const label = g ? gapLabel(g, cx.fileLen) : '';
  const small = g && cx.fileLen != null && Number.isFinite(Math.min(g.toNew, cx.fileLen)) && Math.min(g.toNew, cx.fileLen) - g.fromNew < 20;
  const end = r.hunk > 0 && !r.header;
  return (
    <div className={`ghd-hunk ${mode}`}>
      <div className="ghd-hunk-exp">
        {canUp && (small || end ? (
          <button onClick={() => cx.onExpand!(r.hunk, 'all')} title="Expand"><UnfoldVertical size={12} /></button>
        ) : (
          <>
            {r.hunk > 0 && <button onClick={() => cx.onExpand!(r.hunk, 'down')} title="Expand down"><ArrowDownFromLine size={12} /></button>}
            <button onClick={() => cx.onExpand!(r.hunk, 'up')} title="Expand up"><ArrowUpFromLine size={12} /></button>
          </>
        ))}
      </div>
      <div className="ghd-hunk-text">{r.header ? <>{r.header.replace(/ @@.*$/, ' @@')}<span className="ghd-hunk-sec">{r.section}</span></> : null}{label && <span className="ghx-dim"> {r.header ? '·' : ''} {label}</span>}</div>
    </div>
  );
}

function Gutter({ n, side, cx, l }: { n?: number; side: 'LEFT' | 'RIGHT'; cx: RowCtx; l?: DiffLine }) {
  const sel = cx.draft && cx.draft.side === side && n != null && n <= cx.draft.line && n >= (cx.draft.startLine ?? cx.draft.line);
  return (
    <span className={`ghd-n ${sel ? 'sel' : ''}`} onClick={(e) => { if (n != null && cx.review && l && !l.expanded) cx.onLineClick(side, n, e.shiftKey); }}>
      {n ?? ''}
      {cx.review && n != null && l && !l.expanded && <button className="ghd-plus" tabIndex={-1} aria-label="Comment on this line" onClick={(e) => { e.stopPropagation(); cx.onLineClick(side, n, e.shiftKey); }}><Plus size={11} strokeWidth={2.4} /></button>}
    </span>
  );
}

function UnifiedLine({ l, cx }: { l: DiffLine; cx: RowCtx }) {
  const side: 'LEFT' | 'RIGHT' = l.type === 'del' ? 'LEFT' : 'RIGHT';
  const n = side === 'LEFT' ? l.old : l.new;
  const k = n != null ? `${side}:${n}` : null;
  const ts = k ? cx.anchored.get(k) : undefined;
  return (
    <>
      <div className={`ghd-row u ${l.type} ${l.expanded ? 'xp' : ''}`}>
        <Gutter n={l.old} side="LEFT" cx={cx} l={l.type === 'del' ? l : undefined} />
        <Gutter n={l.new} side="RIGHT" cx={cx} l={l.type !== 'del' ? l : undefined} />
        <span className="ghd-s">{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span>
        <code className="ghd-c syn"><Code toks={cx.tokens.get(l)} text={l.text} />{l.noEol && <span className="ghd-noeol" title="No newline at end of file">⊘</span>}</code>
      </div>
      {ts && cx.review && <div className="ghd-inline">{ts.map((t) => <ThreadCard key={t.id} thread={t} ctx={cx.review!} />)}</div>}
      {k && cx.draftKey === k && <DraftBox cx={cx} />}
    </>
  );
}

function SplitLine({ p, cx }: { p: Extract<SplitRow, { kind: 'pair' }>; cx: RowCtx }) {
  const L = p.left, R = p.right;
  const same = L && R && L === R;
  const kL = L?.old != null && L.type !== 'add' && !same ? `LEFT:${L.old}` : null;
  const kR = R?.new != null ? `RIGHT:${R.new}` : null;
  const ts = [...(kL ? cx.anchored.get(kL) ?? [] : []), ...(kR ? cx.anchored.get(kR) ?? [] : [])];
  return (
    <>
      <div className="ghd-row s">
        <div className={`ghd-half ${L ? (same ? 'ctx' : L.type) : 'empty'} ${L?.expanded ? 'xp' : ''}`}>
          <Gutter n={L?.old} side="LEFT" cx={cx} l={L && !same ? L : undefined} />
          <code className="ghd-c syn">{L && <Code toks={cx.tokens.get(L)} text={L.text} />}</code>
        </div>
        <div className={`ghd-half ${R ? (same ? 'ctx' : R.type) : 'empty'} ${R?.expanded ? 'xp' : ''}`}>
          <Gutter n={R?.new} side="RIGHT" cx={cx} l={R} />
          <code className="ghd-c syn">{R && <Code toks={cx.tokens.get(R)} text={R.text} />}</code>
        </div>
      </div>
      {ts.length > 0 && cx.review && <div className="ghd-inline">{ts.map((t) => <ThreadCard key={t.id} thread={t} ctx={cx.review!} />)}</div>}
      {((kL && cx.draftKey === kL) || (kR && cx.draftKey === kR)) && <DraftBox cx={cx} />}
    </>
  );
}

function DraftBox({ cx }: { cx: RowCtx }) {
  const d = cx.draft!;
  const rv = cx.review!;
  const lines = useMemo(() => {
    const out: string[] = [];
    for (const r of cx.unified) {
      if (r.kind !== 'line') continue;
      const n = d.side === 'LEFT' ? (r.line.type !== 'add' ? r.line.old : undefined) : (r.line.type !== 'del' ? r.line.new : undefined);
      if (n != null && n >= (d.startLine ?? d.line) && n <= d.line) out.push(r.line.text);
    }
    return out;
  }, [cx.unified, d]);
  const range = d.startLine && d.startLine !== d.line ? `lines ${d.startLine}–${d.line}` : `line ${d.line}`;
  const multi = d.startLine && d.startLine !== d.line ? { startLine: d.startLine, startSide: d.side } : {};
  const single = async (body: string) => {
    await api.reviewComment(rv.owner, rv.repo, rv.number, { body, commit_id: cx.headSha, path: cx.file.filename, line: d.line, side: d.side, ...(multi.startLine ? { start_line: multi.startLine, start_side: multi.startSide } : {}) });
    cx.setDraft(null);
    rv.refresh();
  };
  const toReview = async (body: string) => {
    const id = rv.pendingReviewId ?? (await api.startReview(rv.prId, cx.headSha));
    await api.addThread({ pullRequestReviewId: id, path: cx.file.filename, body, line: d.line, side: d.side, ...multi });
    cx.setDraft(null);
    rv.refresh();
  };
  return (
    <div className="ghd-draft">
      <div className="ghd-draft-head">Comment on {d.side === 'LEFT' ? 'the old version, ' : ''}{range} <span className="ghx-dim">· Shift-click another line to select a range</span></div>
      <Composer compact autoFocus context={`${rv.owner}/${rv.repo}`} suggestLines={d.side === 'RIGHT' ? lines : undefined}
        submitLabel={rv.pendingReviewId ? 'Add review comment' : 'Start a review'} onSubmit={(b) => attempt(() => toReview(b)).then((ok) => { if (!ok) throw new Error('Not saved'); })}
        secondary={[{ label: 'Add single comment', onClick: (b) => attempt(() => single(b)).then((ok) => { if (!ok) throw new Error('Not saved'); }) }]}
        onCancel={() => cx.setDraft(null)} />
    </div>
  );
}
