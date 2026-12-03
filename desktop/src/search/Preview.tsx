// Read-only live preview: banner strip, icon, title, row properties, and the body rendered from
// ProseMirror JSON (no TipTap instance), with every match highlighted. Tab cycles matches; a
// match rail on the right edge shows where they sit in the document.
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import type { ID, PageRecord, PMNode, PropertyDef } from '@monolith/shared';
import { findAll, fold, formatPropertyValue, getOption, getValue, isComputed, SYSTEM_PROP_PREFIX } from '@monolith/shared';
import { Table2, Check, CircleCheckBig } from 'lucide-react';
import { bridge } from '@/lib/bridge';
import { getState } from '@/store';
import { BannerView } from '@/ui/Banner';
import { IconView } from '@/ui/IconView';
import { Avatar } from '@/ui/Avatar';
import { Kbd } from '@/ui/Button';
import { relTime } from '@/app/format';
import type { Person } from './sources';

export interface PreviewHandle { next(dir: 1 | -1): void; count: number }

const MAX_BLOCKS = 400;

export const Preview = memo(function Preview({ pageId, needles, blockIndex, crumbs, people, handle, reduce }: {
  pageId: ID; needles: string[]; blockIndex?: number; crumbs: string[]; people: Person[]; handle: Ref<PreviewHandle>; reduce: boolean;
}) {
  const page = getState().records.get(pageId) as PageRecord | undefined;
  const scroller = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [marks, setMarks] = useState<{ top: number; i: number }[]>([]);
  const [count, setCount] = useState(0);

  const parent = page?.parentId ? (getState().records.get(page.parentId) as PageRecord | undefined) : undefined;
  const schema = parent?.kind === 'database' ? parent.database : null;

  const body = useMemo(() => {
    if (!page) return null;
    const counter = { n: 0 };
    const doc = page.content as PMNode | null;
    const blocks = Array.isArray(doc?.content) ? doc!.content!.slice(0, MAX_BLOCKS) : [];
    const nodes = blocks.map((b, i) => <Block key={i} node={b} index={i} needles={needles} counter={counter} />);
    return { nodes, count: counter.n, truncated: (doc?.content?.length ?? 0) > MAX_BLOCKS };
  }, [page?.content, needles]);

  // title + property marks are counted too (they come first in reading order)
  const titleSegs = useMemo(() => hl(page?.title || 'Untitled', needles), [page?.title, needles]);

  // pick the initial match: first inside the hit's block, else the first one anywhere
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const all = [...el.querySelectorAll<HTMLElement>('mark.pv-hl')];
    all.forEach((m, i) => { m.dataset.i = String(i); });
    setCount(all.length);
    const h = el.scrollHeight || 1;
    setMarks(all.map((m, i) => ({ top: (m.offsetTop / h) * 100, i })));
    let start = 0;
    if (blockIndex !== undefined) {
      const inBlock = el.querySelector<HTMLElement>(`[data-b="${blockIndex}"] mark.pv-hl`);
      if (inBlock) start = Number(inBlock.dataset.i);
      else el.querySelector<HTMLElement>(`[data-b="${blockIndex}"]`)?.scrollIntoView({ block: 'center' });
    }
    setActive(start);
    if (!all.length) el.scrollTop = blockIndex !== undefined ? el.scrollTop : 0;
  }, [body, titleSegs, blockIndex, pageId]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    el.querySelectorAll('mark.pv-hl.on').forEach((m) => m.classList.remove('on'));
    const m = el.querySelector<HTMLElement>(`mark.pv-hl[data-i="${active}"]`);
    if (!m) return;
    m.classList.add('on');
    const top = m.offsetTop - el.clientHeight / 2 + m.offsetHeight / 2;
    el.scrollTo({ top: Math.max(0, top), behavior: reduce ? 'auto' : 'smooth' });
  }, [active, count, reduce]);

  const next = useCallback((dir: 1 | -1) => { if (count) setActive((a) => (a + dir + count) % count); }, [count]);
  useImperativeHandle(handle, () => ({ next, count }), [next, count]);

  if (!page) return <div className="pv-missing">This page isn’t available offline yet.</div>;
  const editor = people.find((p) => p.id === page.updatedBy)?.name;

  return (
    <div className="pv">
      <div className="pv-scroll" ref={scroller}>
        <div className={`pv-banner ${page.banner ? '' : 'none'}`}>{page.banner && <BannerView banner={page.banner} />}</div>
        <div className="pv-head">
          <div className="pv-icon"><IconView icon={page.icon} size={30} fallback={page.kind === 'database' ? Table2 : schema ? CircleCheckBig : undefined} /></div>
          <h2 className="pv-title">{titleSegs}</h2>
          <div className="pv-meta">
            {crumbs.length > 0 && <span className="pv-crumbs">{crumbs.join(' › ')}</span>}
            <span>Edited {relTime(page.updatedAt).toLowerCase()}{editor ? ` by ${editor}` : ''}</span>
          </div>
        </div>
        {schema && <Props row={page} props={schema.properties} needles={needles} people={people} />}
        {page.kind === 'database' && <DbSummary page={page} />}
        <div className="pv-body">
          {body?.nodes.length ? body.nodes : page.kind !== 'database' && <p className="pv-emptybody">Empty page</p>}
          {body?.truncated && <p className="pv-emptybody">Preview shows the first {MAX_BLOCKS} blocks.</p>}
        </div>
      </div>
      {count > 0 && (
        <>
          <div className="pv-rail" aria-hidden>
            {marks.map((m) => <span key={m.i} className={m.i === active ? 'on' : ''} style={{ top: `${Math.min(99, m.top)}%` }} />)}
          </div>
          <div className="pv-count">
            <span className="mono">{active + 1}<i>/</i>{count}</span>
            <Kbd>Tab</Kbd>
          </div>
        </>
      )}
    </div>
  );
});

function DbSummary({ page }: { page: PageRecord }) {
  const rows = [...getState().records.values()].filter((r) => r.type === 'page' && !r.deleted && r.parentId === page.id).length;
  const props = page.database?.properties.filter((p) => !p.hidden).map((p) => p.name) ?? [];
  return (
    <div className="pv-db">
      <span className="mono">{rows}</span> rows · {props.slice(0, 6).join(' · ')}{props.length > 6 ? ' …' : ''}
    </div>
  );
}

function Props({ row, props, needles, people }: { row: PageRecord; props: PropertyDef[]; needles: string[]; people: Person[] }) {
  const records = getState().records;
  const shown = props.filter((p) => p.type !== 'title' && !p.hidden && !p.id.startsWith(SYSTEM_PROP_PREFIX) && !isComputed(p));
  const cells = shown.map((p) => {
    const v = getValue(row, p);
    const text = formatPropertyValue(v, p, { userName: (id) => people.find((x) => x.id === id)?.name, pageTitle: (id) => (records.get(id) as PageRecord | undefined)?.title });
    if (!text) return null;
    let val: ReactNode = hl(text, needles);
    if (p.type === 'select' || p.type === 'status') {
      const o = getOption(p, v);
      if (o) val = <span className={`pv-tag tag-${o.color}`}>{p.type === 'status' && <i className="pv-dot" />}{hl(o.name, needles)}</span>;
    } else if (p.type === 'multiSelect' && Array.isArray(v)) {
      val = <span className="pv-tags">{v.map((id) => { const o = getOption(p, id); return o ? <span key={id} className={`pv-tag tag-${o.color}`}>{hl(o.name, needles)}</span> : null; })}</span>;
    } else if ((p.type === 'person' || p.type === 'createdBy' || p.type === 'updatedBy') && Array.isArray(v)) {
      val = <span className="pv-people">{v.map((id) => { const who = people.find((x) => x.id === id); return <span key={id} className="pv-person"><Avatar userId={id} name={who?.name ?? '?'} assetId={who?.avatarAssetId} size={16} />{hl(who?.name ?? 'Someone', needles)}</span>; })}</span>;
    } else if (p.type === 'checkbox') val = v ? <span className="pv-check"><Check size={11} strokeWidth={2.4} /></span> : null;
    if (!val) return null;
    return <div key={p.id} className="pv-prop"><span className="pv-pname">{p.name}</span><span className="pv-pval">{val}</span></div>;
  }).filter(Boolean);
  if (!cells.length) return null;
  return <div className="pv-props">{cells}</div>;
}

// ── PM → React (lightweight) ────────────────────────────────────────────────
type Counter = { n: number };

function hl(text: string, needles: string[]): ReactNode {
  if (!needles.length || !text) return text;
  const ranges = findAll(text, needles, fold(text));
  if (!ranges.length) return text;
  const out: ReactNode[] = [];
  let pos = 0;
  ranges.forEach(([a, b], i) => {
    if (a > pos) out.push(text.slice(pos, a));
    out.push(<mark key={i} className="pv-hl">{text.slice(a, b)}</mark>);
    pos = b;
  });
  if (pos < text.length) out.push(text.slice(pos));
  return out;
}

function Inline({ nodes, needles, counter }: { nodes: PMNode[] | undefined; needles: string[]; counter: Counter }): ReactNode {
  if (!nodes) return null;
  return nodes.map((n, i) => {
    if (n.type === 'hardBreak') return <br key={i} />;
    if (n.type === 'pageMention') return <span key={i} className="pv-mention">{hl(String(n.attrs?.title ?? 'Untitled'), needles)}</span>;
    if (n.type === 'dateMention') return <span key={i} className="pv-mention">@{String(n.attrs?.date ?? '')}</span>;
    if (n.type === 'inlineMath') return <code key={i}>{String(n.attrs?.latex ?? '')}</code>;
    if (n.type !== 'text') return <Inline key={i} nodes={n.content} needles={needles} counter={counter} />;
    let el: ReactNode = hl(n.text ?? '', needles);
    for (const m of n.marks ?? []) {
      if (m.type === 'bold') el = <strong>{el}</strong>;
      else if (m.type === 'italic') el = <em>{el}</em>;
      else if (m.type === 'strike') el = <s>{el}</s>;
      else if (m.type === 'code') el = <code>{el}</code>;
      else if (m.type === 'underline') el = <u>{el}</u>;
      else if (m.type === 'highlight') el = <span className="pv-texthl">{el}</span>;
      else if (m.type === 'link') el = <span className="pv-link">{el}</span>;
    }
    return <span key={i}>{el}</span>;
  });
}

const Block = memo(function Block({ node, index, needles, counter }: { node: PMNode; index?: number; needles: string[]; counter: Counter }) {
  const b = index !== undefined ? { 'data-b': index } : {};
  const kids = (nodes: PMNode[] | undefined) => nodes?.map((c, i) => <Block key={i} node={c} needles={needles} counter={counter} />);
  const inline = <Inline nodes={node.content} needles={needles} counter={counter} />;
  switch (node.type) {
    case 'paragraph': return <p {...b}>{node.content?.length ? inline : <br />}</p>;
    case 'heading': {
      const lvl = Math.min(3, Math.max(1, Number(node.attrs?.level ?? 2)));
      return lvl === 1 ? <h3 {...b} className="pv-h1">{inline}</h3> : lvl === 2 ? <h4 {...b} className="pv-h2">{inline}</h4> : <h5 {...b} className="pv-h3">{inline}</h5>;
    }
    case 'bulletList': return <ul {...b}>{kids(node.content)}</ul>;
    case 'orderedList': return <ol {...b} start={Number(node.attrs?.start ?? 1)}>{kids(node.content)}</ol>;
    case 'listItem': return <li {...b}>{kids(node.content)}</li>;
    case 'taskList': return <ul {...b} className="pv-tasks">{kids(node.content)}</ul>;
    case 'taskItem': return (
      <li {...b} className={node.attrs?.checked ? 'done' : ''}>
        <span className="pv-box">{node.attrs?.checked ? <Check size={10} strokeWidth={3} /> : null}</span>
        <div>{kids(node.content)}</div>
      </li>
    );
    case 'blockquote': return <blockquote {...b}>{kids(node.content)}</blockquote>;
    case 'callout': return <div {...b} className="pv-callout">{kids(node.content)}</div>;
    case 'codeBlock': return <pre {...b}><code>{hl((node.content ?? []).map((t) => t.text ?? '').join(''), needles)}</code></pre>;
    case 'horizontalRule': return <hr {...b} />;
    case 'blockMath': return <pre {...b} className="pv-math">{String(node.attrs?.latex ?? '')}</pre>;
    case 'image': return <PvImage {...b} src={String(node.attrs?.src ?? '')} alt={String(node.attrs?.alt ?? '')} />;
    case 'table': return (
      <div {...b} className="pv-table"><table><tbody>{node.content?.map((r, i) => (
        <tr key={i}>{r.content?.map((c, j) => { const C = c.type === 'tableHeader' ? 'th' : 'td'; return <C key={j}>{kids(c.content)}</C>; })}</tr>
      ))}</tbody></table></div>
    );
    case 'columns': case 'columnList': return <div {...b} className="pv-cols">{kids(node.content)}</div>;
    case 'column': return <div {...b}>{kids(node.content)}</div>;
    case 'details': case 'toggle': return <div {...b} className="pv-toggle">{kids(node.content)}</div>;
    case 'databaseEmbed': case 'inlineDatabase': return <div {...b} className="pv-embed"><Table2 size={13} /> {String(node.attrs?.title ?? 'Database')}</div>;
    case 'file': return <div {...b} className="pv-embed">📎 {hl(String(node.attrs?.name ?? 'File'), needles)}</div>;
    default: return node.content ? <div {...b}>{node.content.some((c) => c.type === 'text') ? inline : kids(node.content)}</div> : null;
  }
});

function PvImage({ src, alt, ...rest }: { src: string; alt: string }) {
  const m = src.match(/^monolith:\/\/asset\/([^?#]+)/);
  const url = m ? bridge.assets.url(m[1]!) : src;
  return <div {...rest} className="pv-img">{url ? <img src={url} alt={alt} loading="lazy" draggable={false} /> : <span>Image</span>}</div>;
}

