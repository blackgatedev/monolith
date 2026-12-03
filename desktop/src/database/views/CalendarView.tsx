// Calendar view: month grid with multi-day spans + week hour grid. Drag to reschedule,
// click an empty day/slot to create, smooth month transitions.
import { memo, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  addDays, addMonths, addWeeks, differenceInCalendarDays, eachDayOfInterval, endOfMonth, endOfWeek, format, isSameMonth,
  isToday, startOfDay, startOfMonth, startOfWeek,
} from 'date-fns';
import type { Color, DateValue, ID, PageRecord, PropertyDef } from '@monolith/shared';
import { getOption, getValue, isDateValue } from '@monolith/shared';
import { createRow, setCell } from '../model';
import { useFreeDrag } from '../dnd';
import { EASE, Empty, Lucide, RowIcon, useDb } from '../primitives';
import { useHasAiOnPage } from '@/store/ai';
import { Spark } from '@/ui/Spark';
import { useSettings } from '@/store';

function EvSpark({ id }: { id: string }) { return useHasAiOnPage(id) ? <Spark size={9} spin className="db-ev-spark" /> : null; }

const WEEK_OPTS = { weekStartsOn: 1 as const };
const LANE_H = 22;
const MAX_LANES = 3;
const HOUR_H = 44;

interface Ev { row: PageRecord; date: DateValue; start: Date; end: Date; color: Color; feed?: string; removed?: boolean }

/** Calendar-subscription rows (integrations/ics) carry hidden `sys.ics.*` props. */
const ICS_FEED = 'sys.ics.feed', ICS_REMOVED = 'sys.ics.removed';
const evClass = (e: Ev) => (e.feed !== undefined ? ` ics${e.removed ? ' ics-removed' : ''}` : '');
function FeedIcon({ ev }: { ev: Ev }) { return ev.feed !== undefined ? <span className="db-ev-feed" title={ev.feed ? `From ${ev.feed}` : 'From a calendar subscription'}><Lucide name="Link" size={10} strokeWidth={2} /></span> : null; }

export function CalendarView({ rows }: { rows: PageRecord[] }) {
  const { db, schema, view, readOnly, openRow } = useDb();
  const dateProp = schema.properties.find((p) => p.id === view.dateProperty && (p.type === 'date' || p.type === 'createdTime' || p.type === 'updatedTime'));
  const modeKey = `db.cal.mode.${view.id}`;
  const [mode, setModeState] = useState<'month' | 'week'>(() => { try { return (localStorage.getItem(modeKey) as 'month' | 'week') || 'month'; } catch { return 'month'; } });
  const setMode = (m: 'month' | 'week') => { setModeState(m); try { localStorage.setItem(modeKey, m); } catch { /* */ } };
  const [cursor, setCursor] = useState(() => new Date());
  const [dir, setDir] = useState(0);
  const feeds = useSettings()?.calendarFeeds;
  const feedById = useMemo(() => new Map((feeds ?? []).map((f) => [f.id, f])), [feeds]);
  const colorProp = useMemo(() => (view.cardProperties ?? []).map((id) => schema.properties.find((p) => p.id === id)).find((p): p is PropertyDef => !!p && (p.type === 'select' || p.type === 'status')), [view.cardProperties, schema.properties]);

  const events: Ev[] = useMemo(() => {
    if (!dateProp) return [];
    const out: Ev[] = [];
    for (const row of rows) {
      const v = getValue(row, dateProp);
      if (!isDateValue(v)) continue;
      const start = new Date(v.start);
      const end = new Date(v.end && v.end > v.start ? v.end : v.start);
      const feedId = row.props[ICS_FEED];
      const feed = typeof feedId === 'string' ? feedById.get(feedId) : undefined;
      const color: Color = feed?.color ?? (colorProp ? getOption(colorProp, getValue(row, colorProp))?.color ?? 'default' : 'default');
      out.push({ row, date: v, start, end, color, ...(typeof feedId === 'string' ? { feed: feed?.name ?? '', removed: !!row.props[ICS_REMOVED] } : {}) });
    }
    return out.sort((a, b) => a.start.getTime() - b.start.getTime() || (b.end.getTime() - b.start.getTime()) - (a.end.getTime() - a.start.getTime()));
  }, [rows, dateProp, colorProp, feedById]);

  if (!dateProp) return <Empty icon="CalendarDays" title="This calendar needs a date property" hint="Add a date property, then choose it in the view's layout settings." />;

  const nav = (n: number) => { setDir(n); setCursor((c) => (mode === 'month' ? addMonths(c, n) : addWeeks(c, n))); };
  const create = (day: Date, timed?: boolean) => {
    if (readOnly) return;
    const r = createRow(db.id, { props: { [dateProp.id]: { start: day.getTime(), end: timed ? day.getTime() + 3_600_000 : null, allDay: !timed } } });
    if (r) openRow(r.id, 'peek');
  };
  const reschedule = (ev: Ev, deltaDays: number, deltaMin = 0) => {
    if (readOnly || dateProp.type !== 'date' || (!deltaDays && !deltaMin)) return;
    const shift = (t: number) => addDays(new Date(t), deltaDays).getTime() + deltaMin * 60_000;
    setCell(ev.row.id, dateProp.id, { ...ev.date, start: shift(ev.date.start), end: ev.date.end ? shift(ev.date.end) : ev.date.end ?? null });
  };
  const title = mode === 'month' ? format(cursor, 'MMMM yyyy') : (() => { const s = startOfWeek(cursor, WEEK_OPTS), e = endOfWeek(cursor, WEEK_OPTS); return isSameMonth(s, e) ? `${format(s, 'MMM d')} – ${format(e, 'd, yyyy')}` : `${format(s, 'MMM d')} – ${format(e, 'MMM d, yyyy')}`; })();

  return (
    <div className="db-cal">
      <div className="db-cal-head">
        <div className="db-cal-title">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span key={title} initial={{ opacity: 0, transform: `translateY(${dir >= 0 ? 6 : -6}px)` }} animate={{ opacity: 1, transform: 'translateY(0px)' }} exit={{ opacity: 0, transform: `translateY(${dir >= 0 ? -6 : 6}px)` }} transition={{ duration: 0.2, ease: EASE }}>{title}</motion.span>
          </AnimatePresence>
        </div>
        <div className="db-seg db-cal-mode">
          <button className={mode === 'month' ? 'on' : ''} onClick={() => setMode('month')}>Month</button>
          <button className={mode === 'week' ? 'on' : ''} onClick={() => setMode('week')}>Week</button>
        </div>
        <button className="db-toolbtn" onClick={() => { setDir(0); setCursor(new Date()); }}>Today</button>
        <button className="db-iconbtn" onClick={() => nav(-1)} aria-label="Previous"><Lucide name="ChevronLeft" size={16} /></button>
        <button className="db-iconbtn" onClick={() => nav(1)} aria-label="Next"><Lucide name="ChevronRight" size={16} /></button>
      </div>
      <div className={`db-cal-dow ${mode === 'week' ? 'wk' : ''}`}>{mode === 'week' && <span />}{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d, i) => <span key={d}>{mode === 'week' ? <WeekDayLabel day={addDays(startOfWeek(cursor, WEEK_OPTS), i)} /> : d}</span>)}</div>
      <div className="db-cal-clip">
        <AnimatePresence mode="popLayout" initial={false} custom={dir}>
          <motion.div key={`${mode}-${mode === 'month' ? format(cursor, 'yyyy-MM') : format(startOfWeek(cursor, WEEK_OPTS), 'yyyy-MM-dd')}`}
            initial={{ opacity: 0, transform: `translateX(${dir * 28}px)` }} animate={{ opacity: 1, transform: 'translateX(0px)' }} exit={{ opacity: 0, transform: `translateX(${dir * -28}px)` }}
            transition={{ duration: 0.26, ease: EASE }} className="db-cal-pane">
            {mode === 'month'
              ? <MonthGrid month={cursor} events={events} onCreate={create} onMove={reschedule} onOpen={(id) => openRow(id, 'peek')} readOnly={readOnly || dateProp.type !== 'date'} />
              : <WeekGrid week={cursor} events={events} onCreate={create} onMove={reschedule} onOpen={(id) => openRow(id, 'peek')} readOnly={readOnly || dateProp.type !== 'date'} />}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}

function WeekDayLabel({ day }: { day: Date }) {
  return <><span>{format(day, 'EEE')}</span><b className={isToday(day) ? 'today' : ''}>{format(day, 'd')}</b></>;
}

interface GridProps { events: Ev[]; onCreate: (day: Date, timed?: boolean) => void; onMove: (ev: Ev, days: number, min?: number) => void; onOpen: (id: ID) => void; readOnly: boolean }

/** Lay out multi-day segments for one week into lanes. */
function layoutWeek(weekStart: Date, events: Ev[], filter: (e: Ev) => boolean = () => true) {
  const ws = weekStart.getTime(), we = addDays(weekStart, 7).getTime();
  const segs: { ev: Ev; s: number; e: number; lane: number; cl: boolean; cr: boolean }[] = [];
  const lanes: number[][] = [];
  for (const ev of events) {
    if (!filter(ev)) continue;
    const es = startOfDay(ev.start).getTime(), ee = startOfDay(ev.end).getTime();
    if (ee < ws || es >= we) continue;
    const s = Math.max(0, differenceInCalendarDays(ev.start, weekStart)), e = Math.min(6, differenceInCalendarDays(ev.end, weekStart));
    let lane = 0;
    while ((lanes[lane] ?? []).some((d) => d >= s && d <= e)) lane++;
    (lanes[lane] ??= []).push(...Array.from({ length: e - s + 1 }, (_, i) => s + i));
    segs.push({ ev, s, e, lane, cl: es < ws, cr: ee >= we });
  }
  return segs;
}

function dayAt(x: number, y: number): Date | null {
  const el = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>('[data-day]');
  return el ? new Date(Number(el.dataset.day)) : null;
}

const MonthGrid = memo(function MonthGrid({ month, events, onCreate, onMove, onOpen, readOnly }: GridProps & { month: Date }) {
  const days = useMemo(() => eachDayOfInterval({ start: startOfWeek(startOfMonth(month), WEEK_OPTS), end: endOfWeek(endOfMonth(month), WEEK_OPTS) }), [month]);
  const weeks = useMemo(() => Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7)), [days]);
  const [hover, setHover] = useState<{ from: Date; to: Date; span: number } | null>(null);
  const drag = useFreeDrag<{ ev: Ev; grab: Date }>({
    onMove: (s) => { const d = dayAt(s.x, s.y); if (!d) return; const delta = differenceInCalendarDays(d, s.payload.grab); const from = addDays(startOfDay(s.payload.ev.start), delta); const span = differenceInCalendarDays(s.payload.ev.end, s.payload.ev.start); setHover((h) => (h && h.from.getTime() === from.getTime() ? h : { from, to: addDays(from, span), span })); },
    onDrop: (s) => { setHover(null); const d = dayAt(s.x, s.y); if (d) onMove(s.payload.ev, differenceInCalendarDays(d, s.payload.grab)); },
    onCancel: () => setHover(null),
  });
  const dragged = drag.session?.payload.ev.row.id;
  return (
    <div className="db-month" style={{ gridTemplateRows: `repeat(${weeks.length}, minmax(112px, 1fr))` }}>
      {weeks.map((week) => {
        const segs = layoutWeek(week[0]!, events);
        return (
          <div key={week[0]!.getTime()} className="db-week">
            {week.map((d, i) => {
              const more = segs.filter((sg) => sg.lane >= MAX_LANES && sg.s <= i && sg.e >= i).length;
              const inHover = hover && d >= startOfDay(hover.from) && d <= startOfDay(hover.to);
              return (
                <div key={d.getTime()} data-day={d.getTime()} className={`db-day ${isSameMonth(d, month) ? '' : 'out'} ${isToday(d) ? 'today' : ''} ${inHover ? 'hover' : ''}`}
                  onClick={(e) => { if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('db-day-num')) onCreate(startOfDay(d)); }}>
                  <span className="db-day-num">{d.getDate() === 1 ? format(d, 'MMM d') : d.getDate()}</span>
                  {!readOnly && <button className="db-day-add" title="New event" onClick={(e) => { e.stopPropagation(); onCreate(startOfDay(d)); }}><Lucide name="Plus" size={12} /></button>}
                  {more > 0 && <span className="db-day-more">+{more} more</span>}
                </div>
              );
            })}
            <div className="db-week-events">
              {segs.filter((sg) => sg.lane < MAX_LANES).map((sg) => (
                <button key={sg.ev.row.id} className={`db-ev ${sg.cl ? 'cl' : ''} ${sg.cr ? 'cr' : ''} ${dragged === sg.ev.row.id ? 'dragging' : ''} ${sg.ev.date.allDay || sg.e > sg.s ? 'span' : 'timed'}${evClass(sg.ev)}`}
                  style={{ left: `calc(${(sg.s / 7) * 100}% + 4px)`, width: `calc(${((sg.e - sg.s + 1) / 7) * 100}% - 8px)`, top: 30 + sg.lane * LANE_H, ['--ev-bg' as string]: `var(--tag-${sg.ev.color}-bg)`, ['--ev-fg' as string]: `var(--tag-${sg.ev.color}-fg)` }}
                  onPointerDown={readOnly ? undefined : (e) => { const g = dayAt(e.clientX, e.clientY); if (g) drag.start(e, { ev: sg.ev, grab: g }, e.currentTarget); }}
                  onClick={() => onOpen(sg.ev.row.id)}>
                  {!sg.ev.date.allDay && sg.e === sg.s && <span className="db-ev-dot" />}
                  {!sg.ev.date.allDay && <span className="db-ev-time">{format(sg.ev.start, 'HH:mm')}</span>}
                  {sg.ev.row.icon && <RowIcon row={sg.ev.row} size={12} />}
                  <EvSpark id={sg.ev.row.id} /><span className="db-ev-title">{sg.ev.row.title || 'Untitled'}</span><FeedIcon ev={sg.ev} />
                </button>
              ))}
            </div>
          </div>
        );
      })}
      {drag.session && createPortal(
        <div className="db-ev db-ev-ghost" style={{ width: Math.min(drag.session.width, 220), transform: `translate(${drag.session.x - 12}px, ${drag.session.y - 10}px)` }}>
          <span className="db-ev-title">{drag.session.payload.ev.row.title || 'Untitled'}</span>
        </div>, document.body)}
    </div>
  );
});

/**
 * The week's 24 hours scroll with the page (one vertical scroll surface, no nested scroller). On first show,
 * bring 07:30 to the top of the page's viewport, like the old inner scroller did.
 */
function scrollToMorning(grid: HTMLElement) {
  if (grid.closest('.db-root.inline')) return; // never move the host page for an inline database
  let sc: HTMLElement | null = grid.parentElement;
  while (sc && !/(auto|scroll|overlay)/.test(getComputedStyle(sc).overflowY)) sc = sc.parentElement;
  if (!sc) return;
  const target = grid.getBoundingClientRect().top - sc.getBoundingClientRect().top + HOUR_H * 7.5 - 96;
  if (target > 0) requestAnimationFrame(() => sc!.scrollBy({ top: target }));
}

const WeekGrid = memo(function WeekGrid({ week, events, onCreate, onMove, onOpen, readOnly }: GridProps & { week: Date }) {
  const ws = startOfWeek(week, WEEK_OPTS);
  const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
  const allDay = (e: Ev) => e.date.allDay || differenceInCalendarDays(e.end, e.start) > 0;
  const top = layoutWeek(ws, events, allDay);
  const lanes = Math.max(1, ...top.map((t) => t.lane + 1));
  const scrollRef = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<{ id: ID; day: number; min: number } | null>(null);
  const timed = useMemo(() => days.map((d) => {
    const list = events.filter((e) => !allDay(e) && startOfDay(e.start).getTime() === d.getTime());
    // overlap columns
    const cols: Ev[][] = [];
    const place = list.map((e) => {
      let c = 0; while ((cols[c] ?? []).some((o) => o.start < evEnd(e) && e.start < evEnd(o))) c++;
      (cols[c] ??= []).push(e); return { e, c };
    });
    return place.map((p) => ({ ...p, n: cols.length }));
  }), [events, ws.getTime()]); // eslint-disable-line react-hooks/exhaustive-deps

  const pointToSlot = (x: number, y: number) => {
    const col = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>('[data-wday]');
    if (!col) return null;
    const r = col.getBoundingClientRect();
    const min = Math.max(0, Math.min(24 * 60 - 15, Math.round(((y - r.top) / HOUR_H) * 60 / 15) * 15));
    return { day: Number(col.dataset.wday), min };
  };
  const drag = useFreeDrag<{ ev: Ev; grabMin: number; grabDay: number }>({
    onMove: (s) => { const p = pointToSlot(s.x, s.y); if (p) setPreview({ id: s.payload.ev.row.id, day: p.day, min: p.min - s.payload.grabMin }); },
    onDrop: (s) => {
      setPreview(null);
      const p = pointToSlot(s.x, s.y); if (!p) return;
      const startMin = s.payload.ev.start.getHours() * 60 + s.payload.ev.start.getMinutes();
      const newStart = Math.max(0, p.min - s.payload.grabMin);
      onMove(s.payload.ev, differenceInCalendarDays(new Date(p.day), new Date(s.payload.grabDay)), newStart - startMin);
    },
    onCancel: () => setPreview(null),
  });
  const now = new Date();

  return (
    <div className="db-weekview">
      <div className="db-wk-allday" style={{ height: 8 + lanes * LANE_H }}>
        <span className="db-wk-gutter">all-day</span>
        <div className="db-wk-allday-lanes">
          {top.map((sg) => (
            <button key={sg.ev.row.id} className={`db-ev span ${sg.cl ? 'cl' : ''} ${sg.cr ? 'cr' : ''}${evClass(sg.ev)}`} onClick={() => onOpen(sg.ev.row.id)}
              style={{ left: `calc(${(sg.s / 7) * 100}% + 3px)`, width: `calc(${((sg.e - sg.s + 1) / 7) * 100}% - 6px)`, top: 4 + sg.lane * LANE_H, ['--ev-bg' as string]: `var(--tag-${sg.ev.color}-bg)`, ['--ev-fg' as string]: `var(--tag-${sg.ev.color}-fg)` }}>
              <EvSpark id={sg.ev.row.id} /><span className="db-ev-title">{sg.ev.row.title || 'Untitled'}</span><FeedIcon ev={sg.ev} />
            </button>
          ))}
        </div>
      </div>
      <div className="db-wk-scroll" ref={(el) => { if (el && !scrollRef.current) { scrollRef.current = el; scrollToMorning(el); } }}>
        <div className="db-wk-grid" style={{ height: HOUR_H * 24 }}>
          <div className="db-wk-hours">{Array.from({ length: 24 }, (_, h) => <span key={h} style={{ top: h * HOUR_H }}>{h === 0 ? '' : `${String(h).padStart(2, '0')}:00`}</span>)}</div>
          {days.map((d, i) => (
            <div key={d.getTime()} className={`db-wk-col ${isToday(d) ? 'today' : ''}`} data-wday={d.getTime()}
              onClick={(e) => { if (readOnly || e.target !== e.currentTarget) return; const p = pointToSlot(e.clientX, e.clientY); if (p) { const t = new Date(d); t.setHours(0, Math.floor(p.min / 30) * 30, 0, 0); onCreate(t, true); } }}>
              {timed[i]!.map(({ e, c, n }) => {
                const pv = preview?.id === e.row.id ? preview : null;
                const sMin = pv ? pv.min : e.start.getHours() * 60 + e.start.getMinutes();
                const dur = Math.max(20, (evEnd(e).getTime() - e.start.getTime()) / 60_000);
                return (
                  <button key={e.row.id} className={`db-wk-ev ${pv ? 'dragging' : ''}${evClass(e)}`} onClick={() => onOpen(e.row.id)}
                    onPointerDown={readOnly ? undefined : (ev) => { const p = pointToSlot(ev.clientX, ev.clientY); if (p) drag.start(ev, { ev: e, grabMin: p.min - (e.start.getHours() * 60 + e.start.getMinutes()), grabDay: d.getTime() }, ev.currentTarget); }}
                    style={{ top: (sMin / 60) * HOUR_H, height: (dur / 60) * HOUR_H - 2, left: `calc(${(c / n) * 100}% + 2px)`, width: `calc(${100 / n}% - 4px)`, ['--ev-bg' as string]: `var(--tag-${e.color}-bg)`, ['--ev-fg' as string]: `var(--tag-${e.color}-fg)`, transform: pv ? `translateX(${differenceInCalendarDays(new Date(pv.day), d) * 100}%)` : undefined }}>
                    <EvSpark id={e.row.id} /><span className="db-ev-title">{e.row.title || 'Untitled'}</span><FeedIcon ev={e} />
                    <span className="db-ev-time">{format(new Date(d.getTime() + sMin * 60_000), 'HH:mm')}</span>
                  </button>
                );
              })}
              {isToday(d) && <div className="db-wk-now" style={{ top: ((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR_H }} />}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
});

function evEnd(e: Ev): Date { return e.end.getTime() > e.start.getTime() ? e.end : new Date(e.start.getTime() + 3_600_000); }
