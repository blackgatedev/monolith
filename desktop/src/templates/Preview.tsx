// Lightweight read-only renderers for template previews: a TipTap-JSON walker
// (no editor instance) and miniature database views. Plus <Thumb/>, the tiny
// abstract structure glyph on every gallery card, derived from the real build.
import { memo, useMemo, type ReactNode } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { Check, ChevronRight, Calendar as CalIcon, Table2, SquareKanban, List, LayoutGrid, ChartGantt, Link2 } from 'lucide-react';
import type { DatabaseSchema, PageRecord, PropertyDef, PropertyValue, ViewDef, ViewType } from '@monolith/shared';
import { applyView, formatNumber, getOption, isDateValue, type PMNode, type TemplateOutput } from '@monolith/shared';
import { IconView } from '@/ui/IconView';

const VIEW_ICON: Record<ViewType, typeof Table2> = { table: Table2, board: SquareKanban, calendar: CalIcon, list: List, gallery: LayoutGrid, timeline: ChartGantt };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = (t: number) => { const d = new Date(t); return `${MONTHS[d.getMonth()]} ${d.getDate()}`; };
const isoLabel = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return y && m && d ? shortDate(new Date(y, m - 1, d).getTime()) : iso; };

// ═════════════════════════════════════════════════════════════════════════════
// Full preview (right pane)
// ═════════════════════════════════════════════════════════════════════════════
export const TemplatePreview = memo(function TemplatePreview({ out }: { out: TemplateOutput }) {
  const byId = useMemo(() => new Map([out.root, ...out.children].map((p) => [p.id, p])), [out]);
  const rowsOf = (id: string) => out.children.filter((c) => c.parentId === id).sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));
  const subPages = out.root.kind === 'page' ? out.children.filter((c) => c.parentId === out.root.id && c.kind === 'page') : [];
  const headings = useMemo(() => ((out.root.content as PMNode | null)?.content ?? []).filter((n) => n.type === 'heading' && Number(n.attrs?.level ?? 1) <= 2).map((n) => (n.content ?? []).map((t) => t.text ?? '').join('')), [out]);
  const ctx: Ctx = { byId, rowsOf, headings };
  return (
    <div className="tp-page">
      <div className="tp-page-icon"><IconView icon={out.root.icon} size={26} strokeWidth={1.5} /></div>
      <h1 className="tp-page-title">{out.root.title || 'Untitled'}</h1>
      {out.root.kind === 'database' && out.root.database
        ? <><MiniDatabase db={out.root} rows={rowsOf(out.root.id)} big /><Schema db={out.root} /></>
        : <>
            {out.root.content ? <Blocks nodes={(out.root.content as PMNode).content ?? []} ctx={ctx} /> : <p className="tp-empty">Press Enter to start writing, or type / for blocks.</p>}
            {subPages.length > 0 && !hasMentions(out.root.content) && (
              <div className="tp-subpages">{subPages.map((p) => <div key={p.id} className="tp-subpage"><IconView icon={p.icon} size={13} />{p.title}</div>)}</div>
            )}
          </>}
    </div>
  );
});

/** Property list under a database preview: what you get, by name and type. */
function Schema({ db }: { db: PageRecord }) {
  const s = db.database!;
  const props = s.properties.filter((p) => p.type !== 'title' && !p.hidden);
  const tpls = s.rowTemplates ?? [];
  return (
    <div className="tp-schema">
      <div className="tp-schema-h">Properties <em>{props.length}</em></div>
      <div className="tp-schema-list">
        {props.map((p) => (
          <span key={p.id} className="tp-prop"><IconView icon={p.icon} size={11} fallback={null} />{p.name}{p.role && ROLE_LABEL[p.role] ? <i>{ROLE_LABEL[p.role]}</i> : null}</span>
        ))}
      </div>
      {tpls.length > 0 && <><div className="tp-schema-h">Row templates <em>{tpls.length}</em></div><div className="tp-schema-list">{tpls.map((t) => <span key={t.id} className="tp-prop"><IconView icon={t.icon} size={11} fallback={null} />{t.name}</span>)}</div></>}
    </div>
  );
}
const ROLE_LABEL: Record<string, string> = { due: 'due', status: 'status', assignee: 'owner', priority: 'priority' };

const hasMentions = (c: unknown) => JSON.stringify(c ?? '').includes('"pageMention"');

interface Ctx { byId: Map<string, PageRecord>; rowsOf: (id: string) => PageRecord[]; headings: string[] }

function Blocks({ nodes, ctx }: { nodes: PMNode[]; ctx: Ctx }) {
  return <>{nodes.map((n, i) => <Block key={i} n={n} ctx={ctx} prev={nodes[i - 1]} />)}</>;
}

function Block({ n, ctx, prev }: { n: PMNode; ctx: Ctx; prev?: PMNode }): ReactNode {
  const kids = n.content ?? [];
  switch (n.type) {
    case 'heading': { const l = Number(n.attrs?.level ?? 2); return <div className={`tp-h tp-h${Math.min(3, l)}`}><Inlines nodes={kids} ctx={ctx} /></div>; }
    case 'paragraph': return kids.length ? <p className="tp-p"><Inlines nodes={kids} ctx={ctx} /></p> : <p className="tp-p tp-p-empty" />;
    case 'bulletList': return <ul className="tp-ul">{kids.map((li, i) => <li key={i}><Blocks nodes={li.content ?? []} ctx={ctx} /></li>)}</ul>;
    case 'orderedList': return <ol className="tp-ol">{kids.map((li, i) => <li key={i}><Blocks nodes={li.content ?? []} ctx={ctx} /></li>)}</ol>;
    case 'taskList': return (
      <div className="tp-tasks">{kids.map((t, i) => (
        <div key={i} className={`tp-task ${t.attrs?.checked ? 'done' : ''}`}><span className="tp-check">{t.attrs?.checked ? <Check size={9} strokeWidth={3} /> : null}</span><div><Blocks nodes={t.content ?? []} ctx={ctx} /></div></div>
      ))}</div>
    );
    case 'callout': return <div className={`tp-callout v-${String(n.attrs?.variant ?? 'default')}`}><span className="tp-callout-ic">{String(n.attrs?.icon ?? '💡')}</span><div><Blocks nodes={kids} ctx={ctx} /></div></div>;
    case 'toggle': return <div className="tp-toggle"><ChevronRight size={12} strokeWidth={2} /><span><Inlines nodes={kids[0]?.content ?? []} ctx={ctx} /></span></div>;
    case 'columns': return <div className="tp-cols" style={{ gridTemplateColumns: `repeat(${kids.length}, minmax(0, 1fr))` }}>{kids.map((c, i) => <div key={i} className="tp-col"><Blocks nodes={c.content ?? []} ctx={ctx} /></div>)}</div>;
    case 'table': return (
      <div className="tp-table-wrap"><table className="tp-table"><tbody>{kids.map((r, i) => (
        <tr key={i}>{(r.content ?? []).map((c, j) => c.type === 'tableHeader'
          ? <th key={j}><Blocks nodes={c.content ?? []} ctx={ctx} /></th>
          : <td key={j}><Blocks nodes={c.content ?? []} ctx={ctx} /></td>)}</tr>
      ))}</tbody></table></div>
    );
    case 'codeBlock': return <pre className="tp-code"><span className="tp-code-lang">{String(n.attrs?.language ?? '')}</span>{kids.map((t) => t.text ?? '').join('')}</pre>;
    case 'blockMath': return <TeX latex={String(n.attrs?.latex ?? '')} block />;
    case 'horizontalRule': return <hr className="tp-hr" />;
    case 'blockquote': return <blockquote className="tp-quote"><Blocks nodes={kids} ctx={ctx} /></blockquote>;
    case 'tableOfContents': return <div className="tp-toc">{ctx.headings.slice(0, 6).map((h, i) => <span key={i}>{h}</span>)}</div>;
    case 'databaseEmbed': {
      const db = ctx.byId.get(String(n.attrs?.pageId));
      const prevText = prev?.type === 'heading' ? (prev.content ?? []).map((t) => t.text ?? '').join('') : '';
      return db?.database ? <div className="tp-embed">{prevText !== db.title && <div className="tp-embed-title"><IconView icon={db.icon} size={13} />{db.title}</div>}<MiniDatabase db={db} rows={ctx.rowsOf(db.id)} /></div> : null;
    }
    default: return null;
  }
}

function Inlines({ nodes, ctx }: { nodes: PMNode[]; ctx: Ctx }) {
  return <>{nodes.map((n, i) => {
    if (n.type === 'text') {
      let el: ReactNode = n.text;
      for (const m of n.marks ?? []) {
        if (m.type === 'bold') el = <strong>{el}</strong>;
        else if (m.type === 'italic') el = <em>{el}</em>;
        else if (m.type === 'code') el = <code className="tp-icode">{el}</code>;
        else if (m.type === 'strike') el = <s>{el}</s>;
      }
      return <span key={i}>{el}</span>;
    }
    if (n.type === 'dateMention') return <span key={i} className="tp-date">@{isoLabel(String(n.attrs?.date ?? ''))}</span>;
    if (n.type === 'inlineMath') return <TeX key={i} latex={String(n.attrs?.latex ?? '')} />;
    if (n.type === 'pageMention') { const p = ctx.byId.get(String(n.attrs?.id)); return <span key={i} className="tp-mention"><IconView icon={p?.icon ?? null} size={12} />{p?.title ?? String(n.attrs?.title ?? '')}</span>; }
    if (n.type === 'hardBreak') return <br key={i} />;
    return null;
  })}</>;
}

const TeX = memo(function TeX({ latex, block }: { latex: string; block?: boolean }) {
  const html = useMemo(() => { try { return katex.renderToString(latex || '\\;', { throwOnError: false, displayMode: !!block }); } catch { return latex; } }, [latex, block]);
  return block ? <div className="tp-math" dangerouslySetInnerHTML={{ __html: html }} /> : <span className="tp-imath" dangerouslySetInnerHTML={{ __html: html }} />;
});

// ═════════════════════════════════════════════════════════════════════════════
// Mini database views
// ═════════════════════════════════════════════════════════════════════════════
export function MiniDatabase({ db, rows, big }: { db: PageRecord; rows: PageRecord[]; big?: boolean }) {
  const schema = db.database!;
  const view = schema.views.find((v) => v.id === schema.activeViewId) ?? schema.views[0]!;
  const res = useMemo(() => applyView(rows, schema, view, { userId: rows[0]?.createdBy, userName: () => 'You' }), [rows, schema, view]);
  return (
    <div className={`tp-db ${big ? 'big' : ''}`}>
      <div className="tp-views">
        {schema.views.slice(0, big ? 5 : 3).map((v) => { const I = VIEW_ICON[v.type]; return <span key={v.id} className={`tp-view ${v.id === view.id ? 'on' : ''}`}><I size={11} strokeWidth={1.8} />{v.name}</span>; })}
        {big && <span className="tp-count">{rows.length ? `${rows.length} ${rows.length === 1 ? 'row' : 'rows'}` : 'Empty'}</span>}
      </div>
      {view.type === 'board' && res.groups ? <MiniBoard view={view} schema={schema} groups={boardGroups(res.groups)} />
        : view.type === 'calendar' ? <MiniCalendar view={view} rows={res.rows} />
        : view.type === 'timeline' ? <MiniTimeline view={view} rows={res.rows} />
        : view.type === 'gallery' ? <MiniGallery view={view} schema={schema} rows={res.rows} />
        : view.type === 'list' ? <MiniList view={view} schema={schema} rows={res.rows} />
        : <MiniTable view={view} schema={schema} rows={res.rows} />}
    </div>
  );
}

/** Preview boards lead with columns that have cards, then fill with empty ones (max 4). */
function boardGroups<G extends { key: string; rows: PageRecord[] }>(groups: G[]): G[] {
  const real = groups.filter((g) => g.key !== '__none' || g.rows.length);
  const full = real.filter((g) => g.rows.length);
  return (full.length >= 3 ? full : [...full, ...real.filter((g) => !g.rows.length)]).slice(0, 4);
}

function visibleColumns(view: ViewDef, schema: DatabaseSchema, max: number): PropertyDef[] {
  const byId = new Map(schema.properties.map((p) => [p.id, p]));
  const ids = view.columns?.length ? view.columns.filter((c) => !c.hidden).map((c) => c.propertyId) : schema.properties.map((p) => p.id);
  return ids.map((id) => byId.get(id)).filter((p): p is PropertyDef => !!p && !p.hidden).slice(0, max);
}

function MiniTable({ view, schema, rows }: { view: ViewDef; schema: DatabaseSchema; rows: PageRecord[] }) {
  const cols = visibleColumns(view, schema, 4);
  return (
    <div className="tp-mtable" style={{ gridTemplateColumns: `minmax(0, 1.6fr) repeat(${cols.length - 1}, minmax(0, 1fr))` }}>
      {cols.map((c) => <div key={c.id} className="tp-mth"><IconView icon={c.icon} size={10} fallback={null} />{c.name}</div>)}
      {(rows.length ? rows.slice(0, 7) : []).map((r) => cols.map((c) => <div key={r.id + c.id} className="tp-mtd">{c.type === 'title' ? <span className="tp-rowtitle">{r.title || 'Untitled'}</span> : <Value p={c} v={r.props[c.id]} row={r} />}</div>))}
      {!rows.length && cols.map((c, i) => <div key={`ghost-${c.id}`} className="tp-mtd ghost">{i === 0 ? <span className="tp-ghostbar" /> : null}</div>)}
    </div>
  );
}

function MiniList({ view, schema, rows }: { view: ViewDef; schema: DatabaseSchema; rows: PageRecord[] }) {
  const props = (view.cardProperties ?? []).map((id) => schema.properties.find((p) => p.id === id)).filter((p): p is PropertyDef => !!p).slice(0, 3);
  if (!rows.length) return <div className="tp-mempty">No rows yet</div>;
  return <div className="tp-mlist">{rows.slice(0, 7).map((r) => (
    <div key={r.id} className="tp-mli"><span className="tp-rowtitle">{r.title || 'Untitled'}</span><span className="tp-mli-props">{props.map((p) => <Value key={p.id} p={p} v={r.props[p.id]} row={r} />)}</span></div>
  ))}</div>;
}

function MiniBoard({ view, schema, groups }: { view: ViewDef; schema: DatabaseSchema; groups: { key: string; label: string; color: string; rows: PageRecord[] }[] }) {
  const props = (view.cardProperties ?? []).map((id) => schema.properties.find((p) => p.id === id)).filter((p): p is PropertyDef => !!p).slice(0, 2);
  return (
    <div className="tp-board">
      {groups.map((g) => (
        <div key={g.key} className="tp-bcol">
          <div className="tp-bhead"><span className={`tp-tag c-${g.color}`}>{g.label}</span><span className="tp-bcount">{g.rows.length}</span></div>
          {g.rows.slice(0, 3).map((r) => (
            <div key={r.id} className="tp-card"><div className="tp-card-title">{r.title || 'Untitled'}</div>{props.length > 0 && <div className="tp-card-props">{props.map((p) => <Value key={p.id} p={p} v={r.props[p.id]} row={r} />)}</div>}</div>
          ))}
          {!g.rows.length && <div className="tp-card ghost" />}
        </div>
      ))}
    </div>
  );
}

function MiniGallery({ view, schema, rows }: { view: ViewDef; schema: DatabaseSchema; rows: PageRecord[] }) {
  const props = (view.cardProperties ?? []).map((id) => schema.properties.find((p) => p.id === id)).filter((p): p is PropertyDef => !!p).slice(0, 2);
  if (!rows.length) return <div className="tp-mempty">No cards yet</div>;
  return <div className="tp-gallery">{rows.slice(0, 4).map((r) => (
    <div key={r.id} className="tp-gcard"><div className="tp-gcover">{view.cover === 'content' ? <ContentLines /> : null}</div><div className="tp-card-title">{r.title}</div><div className="tp-card-props">{props.map((p) => <Value key={p.id} p={p} v={r.props[p.id]} row={r} />)}</div></div>
  ))}</div>;
}
const ContentLines = () => <div className="tp-lines"><i style={{ width: '70%' }} /><i style={{ width: '90%' }} /><i style={{ width: '55%' }} /></div>;

function dateOf(row: PageRecord, view: ViewDef) {
  const v = view.dateProperty ? row.props[view.dateProperty] : undefined;
  return isDateValue(v) ? v : null;
}

function MiniCalendar({ view, rows }: { view: ViewDef; rows: PageRecord[] }) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const first = new Date(today.getFullYear(), today.getMonth(), 1);
  const start = new Date(first); start.setDate(1 - first.getDay());
  const days = Array.from({ length: 35 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
  const byDay = new Map<number, PageRecord[]>();
  for (const r of rows) { const d = dateOf(r, view); if (!d) continue; const k = new Date(d.start).setHours(0, 0, 0, 0); (byDay.get(k) ?? byDay.set(k, []).get(k)!).push(r); }
  return (
    <div className="tp-cal">
      <div className="tp-cal-month">{today.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</div>
      <div className="tp-cal-grid">
        {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <div key={i} className="tp-cal-dow">{d}</div>)}
        {days.map((d) => {
          const evs = byDay.get(d.getTime()) ?? [];
          return (
            <div key={d.getTime()} className={`tp-cal-day ${d.getMonth() !== today.getMonth() ? 'out' : ''} ${d.getTime() === today.getTime() ? 'today' : ''}`}>
              <span>{d.getDate()}</span>
              {evs.slice(0, 2).map((e) => <i key={e.id} className="tp-cal-ev">{e.title}</i>)}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function MiniTimeline({ view, rows }: { view: ViewDef; rows: PageRecord[] }) {
  const spans = rows.map((r) => ({ r, d: dateOf(r, view) })).filter((x): x is { r: PageRecord; d: NonNullable<ReturnType<typeof dateOf>> } => !!x.d).sort((x, y) => x.d.start - y.d.start);
  if (!spans.length) return <div className="tp-mempty">No dated items yet</div>;
  const DAY = 86_400_000;
  const min = spans[0]!.d.start - 2 * DAY, max = Math.max(...spans.map((x) => x.d.end ?? x.d.start + DAY)) + 2 * DAY;
  const w = Math.max(1, max - min);
  const now = Date.now();
  return (
    <div className="tp-timeline">
      {now > min && now < max && <div className="tp-tl-now" style={{ left: `${((now - min) / w) * 100}%` }} />}
      {spans.slice(0, 7).map(({ r, d }) => {
        const l = (d.start - min) / w, rr = ((d.end ?? d.start + DAY) - min) / w;
        const flip = l > 0.55;
        return (
          <div key={r.id} className={`tp-tl-row ${flip ? 'flip' : ''}`} style={flip ? { paddingRight: `${(1 - rr) * 100}%` } : { paddingLeft: `${l * 100}%` }}>
            <i className={`tp-tl-bar ${d.end ? '' : 'pt'}`} style={{ width: d.end ? `${(rr - l) * 100}%` : undefined }} />
            <span>{r.title}</span>
          </div>
        );
      })}
    </div>
  );
}

function Value({ p, v, row }: { p: PropertyDef; v: PropertyValue | undefined; row: PageRecord }) {
  if (p.type === 'createdTime') return <span className="tp-val dim">{shortDate(row.createdAt)}</span>;
  if (p.type === 'createdBy' || p.type === 'updatedBy') return <span className="tp-avatar">Y</span>;
  if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) return <span className="tp-val empty" />;
  switch (p.type) {
    case 'select': case 'status': { const o = getOption(p, v); return o ? <span className={`tp-tag c-${o.color} ${p.type === 'status' ? 'status' : ''}`}>{o.name}</span> : null; }
    case 'multiSelect': return <span className="tp-tags">{(v as string[]).slice(0, 2).map((id) => { const o = getOption(p, id); return o ? <span key={id} className={`tp-tag c-${o.color}`}>{o.name}</span> : null; })}</span>;
    case 'date': return isDateValue(v) ? <span className="tp-val dim">{shortDate(v.start)}{v.end ? ` → ${shortDate(v.end)}` : ''}</span> : null;
    case 'person': return <span className="tp-avatar">Y</span>;
    case 'checkbox': return <span className={`tp-check ${v ? 'on' : ''}`}>{v ? <Check size={9} strokeWidth={3} /> : null}</span>;
    case 'number': return <span className="tp-val num">{formatNumber(Number(v), p.numberFormat)}</span>;
    case 'url': { let host = String(v); try { host = new URL(String(v)).hostname.replace(/^www\./, ''); } catch { /* keep */ } return <span className="tp-val dim"><Link2 size={10} />{host}</span>; }
    case 'relation': return <span className="tp-val dim">{(v as string[]).length} linked</span>;
    default: return <span className="tp-val">{String(v)}</span>;
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// Card thumbnail: an abstract glyph of the template's real structure
// ═════════════════════════════════════════════════════════════════════════════
type Glyph = { k: 'h' | 'line' | 'todo' | 'callout' | 'cols' | 'table' | 'toggle' | 'code' | 'db'; n?: number; w?: number };

export function structureOf(out: TemplateOutput): { kind: 'page' | ViewType; glyphs: Glyph[]; groups?: number[]; cols?: string[] } {
  if (out.root.kind === 'database' && out.root.database) {
    const s = out.root.database;
    const v = s.views.find((x) => x.id === s.activeViewId) ?? s.views[0]!;
    const rows = out.children.filter((c) => c.parentId === out.root.id);
    let groups: number[] | undefined;
    if (v.type === 'board') groups = boardGroups(applyView(rows, s, v).groups ?? []).map((g) => Math.min(3, g.rows.length));
    return { kind: v.type, glyphs: [{ k: 'table', n: Math.min(4, visibleColumns(v, s, 4).length) }], groups, cols: visibleColumns(v, s, 4).map((p) => p.type) };
  }
  const glyphs: Glyph[] = [];
  const widths = [72, 88, 60, 80, 66, 92];
  let i = 0;
  for (const n of ((out.root.content as PMNode | null)?.content ?? [])) {
    if (glyphs.length >= 7) break;
    const w = widths[i++ % widths.length]!;
    if (n.type === 'heading') glyphs.push({ k: 'h', w: Math.min(60, w - 20) });
    else if (n.type === 'paragraph') { if (n.content?.length) glyphs.push({ k: 'line', w }); }
    else if (n.type === 'taskList') glyphs.push({ k: 'todo', n: Math.min(3, n.content?.length ?? 1) });
    else if (n.type === 'bulletList' || n.type === 'orderedList') glyphs.push({ k: 'line', w: w - 10 }, { k: 'line', w: w - 24 });
    else if (n.type === 'callout') glyphs.push({ k: 'callout' });
    else if (n.type === 'columns') glyphs.push({ k: 'cols', n: n.content?.length ?? 2 });
    else if (n.type === 'table') glyphs.push({ k: 'table', n: Math.min(4, n.content?.[0]?.content?.length ?? 3) });
    else if (n.type === 'toggle') glyphs.push({ k: 'toggle', w });
    else if (n.type === 'codeBlock' || n.type === 'blockMath') glyphs.push({ k: 'code' });
    else if (n.type === 'databaseEmbed') glyphs.push({ k: 'db' });
  }
  if (!glyphs.length) glyphs.push({ k: 'line', w: 40 });
  return { kind: 'page', glyphs: glyphs.slice(0, 6) };
}

/** One table-thumb cell, shaped by the column's property type. */
function Cell({ t, w }: { t: string; w: number }) {
  if (t === 'select' || t === 'status' || t === 'multiSelect') return <em className="pill" style={{ width: `${Math.max(36, w - 20)}%` }} />;
  if (t === 'person' || t === 'createdBy') return <em className="dot" />;
  if (t === 'checkbox') return <em className="box" />;
  if (t === 'date' || t === 'createdTime' || t === 'number') return <i style={{ width: `${Math.max(28, w - 40)}%` }} />;
  return <i style={{ width: `${w}%` }} className={t === 'title' ? 'tt' : ''} />;
}

export const Thumb = memo(function Thumb({ s }: { s: ReturnType<typeof structureOf> }) {
  if (s.kind === 'board') return <div className="th th-board">{(s.groups?.length ? s.groups : [2, 3, 1]).map((n, i) => <div key={i} className="th-bcol"><b />{Array.from({ length: n }, (_, j) => <i key={j} />)}</div>)}</div>;
  if (s.kind === 'calendar') return <div className="th th-cal">{Array.from({ length: 21 }, (_, i) => <i key={i} className={[3, 9, 10, 16].includes(i) ? 'ev' : ''} />)}</div>;
  if (s.kind === 'timeline') return <div className="th th-tl">{[[4, 40], [24, 52], [14, 30], [50, 40]].map(([l, w], i) => <i key={i} style={{ marginLeft: `${l}%`, width: `${w}%` }} />)}</div>;
  if (s.kind === 'gallery') return <div className="th th-gal">{Array.from({ length: 4 }, (_, i) => <i key={i} />)}</div>;
  if (s.kind === 'list') return <div className="th th-list">{Array.from({ length: 4 }, (_, i) => <div key={i}><i /><b /></div>)}</div>;
  if (s.kind === 'table') {
    const cols = s.cols?.length ? s.cols : ['title', 'text', 'text'];
    const W = [[78, 62, 88], [54, 80, 66], [70, 50, 84], [60, 74, 52]];
    return (
      <div className="th th-table" style={{ gridTemplateColumns: `1.7fr repeat(${Math.max(1, cols.length - 1)}, 1fr)` }}>
        {cols.map((_, c) => <b key={`h${c}`} style={{ width: `${c ? 55 : 40}%` }} />)}
        {[0, 1, 2].map((r) => cols.map((t, c) => <span key={`${r}-${c}`} className="th-cell"><Cell t={t} w={W[c % 4]![r]!} /></span>))}
      </div>
    );
  }
  return (
    <div className="th th-page">
      {s.glyphs.map((g, i) => {
        switch (g.k) {
          case 'h': return <b key={i} className="g-h" style={{ width: `${g.w}%` }} />;
          case 'line': return <i key={i} className="g-l" style={{ width: `${g.w}%` }} />;
          case 'todo': return <div key={i} className="g-todo">{Array.from({ length: g.n ?? 2 }, (_, j) => <span key={j}><em /><i /></span>)}</div>;
          case 'callout': return <div key={i} className="g-callout"><em /><i /></div>;
          case 'cols': return <div key={i} className="g-cols">{Array.from({ length: g.n ?? 2 }, (_, j) => <span key={j}><i /><i /></span>)}</div>;
          case 'table': return <div key={i} className="g-table" style={{ gridTemplateColumns: `repeat(${g.n ?? 3}, 1fr)` }}>{Array.from({ length: (g.n ?? 3) * 2 }, (_, j) => <i key={j} />)}</div>;
          case 'toggle': return <div key={i} className="g-toggle"><em /><i style={{ width: `${(g.w ?? 60) - 20}%` }} /></div>;
          case 'code': return <div key={i} className="g-code" />;
          case 'db': return <div key={i} className="g-db"><i /><i /><i /></div>;
          default: return null;
        }
      })}
    </div>
  );
});
