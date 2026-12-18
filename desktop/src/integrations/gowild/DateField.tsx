import { useEffect, useId, useRef, useState } from 'react';
import { addDays, addMonths, endOfMonth, format, getDay, isSameMonth, parseISO, startOfMonth } from 'date-fns';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { isPeakDay } from './bookingRules';
import { localDate } from './fares';

const iso = (date: Date) => format(date, 'yyyy-MM-dd');

/** Departure date as a flap board, with a Monolith calendar instead of the native picker. */
export function DateField({ value, onChange, international, anyTime }: { value: string; onChange: (date: string) => void; international?: boolean; anyTime?: boolean }) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => startOfMonth(parseISO(value)));
  const [cursor, setCursor] = useState(value);
  const today = localDate();
  const date = parseISO(value);
  const valid = Number.isFinite(+date);
  const openDays = international ? 10 : 1;
  const opensBy = localDate(openDays);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  useEffect(() => {
    if (open) grid.current?.querySelector<HTMLButtonElement>(`[data-date="${cursor}"]`)?.focus();
  }, [open, cursor, month]);

  function show() {
    setMonth(startOfMonth(valid ? date : new Date()));
    setCursor(valid ? value : today);
    setOpen(true);
  }
  function pick(day: string) {
    onChange(day);
    setOpen(false);
    root.current?.querySelector<HTMLButtonElement>('.gw-date-trigger')?.focus();
  }
  function move(days: number) {
    const next = iso(addDays(parseISO(cursor), days));
    if (next < today) return;
    setCursor(next);
    if (!isSameMonth(parseISO(next), month)) setMonth(startOfMonth(parseISO(next)));
  }

  const first = startOfMonth(month);
  const days = Array.from({ length: getDay(first) + endOfMonth(month).getDate() }, (_, i) => i < getDay(first) ? null : addDays(first, i - getDay(first)));

  return <div className="gw-date" ref={root} data-open={open || undefined}>
    <label htmlFor={id}><span>Departure</span><small>{anyTime ? 'Today → ' + (international ? '+3 days' : 'tomorrow') : valid && value <= opensBy ? 'GoWild window open' : valid ? 'Opens ' + format(addDays(date, -openDays), 'MMM d') : ''}</small></label>
    <button id={id} type="button" className="gw-date-trigger gw-board" aria-haspopup="dialog" aria-expanded={open}
      aria-label={'Departure date, ' + (valid ? format(date, 'EEEE, MMMM d') : 'not set')} onClick={() => open ? setOpen(false) : show()}>
      <CalendarDays size={16} />
      <span className="gw-date-text">
        <strong>{anyTime ? 'Any time' : valid ? format(date, 'EEE, MMM d') : 'Pick a date'}</strong>
        <small>{anyTime ? 'Every date in the pass window' : !valid ? '' : value === today ? 'Today' : value === localDate(1) ? 'Tomorrow' : format(date, 'yyyy')}</small>
      </span>
    </button>
    {open && <div className="gw-calendar" role="dialog" aria-label="Choose departure date"
      onKeyDown={(e) => {
        const keys: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
        if (e.key in keys) { e.preventDefault(); move(keys[e.key]!); }
        else if (e.key === 'PageDown' || e.key === 'PageUp') { e.preventDefault(); move(e.key === 'PageDown' ? 28 : -28); }
        else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); root.current?.querySelector<HTMLButtonElement>('.gw-date-trigger')?.focus(); }
      }}>
      <header>
        <button type="button" aria-label="Previous month" disabled={month <= startOfMonth(new Date())} onClick={() => setMonth(addMonths(month, -1))}><ChevronLeft size={16} /></button>
        <strong>{format(month, 'MMMM yyyy')}</strong>
        <button type="button" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))}><ChevronRight size={16} /></button>
      </header>
      <div className="gw-cal-week" aria-hidden="true">{['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <span key={i}>{d}</span>)}</div>
      <div className="gw-cal-grid" ref={grid} role="grid">
        {days.map((day, i) => {
          if (!day) return <span key={'x' + i} />;
          const key = iso(day);
          const past = key < today;
          const peak = isPeakDay(key);
          const inWindow = !past && key <= opensBy;
          return <button key={key} type="button" data-date={key} disabled={past} tabIndex={key === cursor ? 0 : -1}
            aria-pressed={!anyTime && key === value} data-today={key === today || undefined} data-window={inWindow || undefined} data-peak={peak || undefined}
            aria-label={format(day, 'EEEE, MMMM d') + (peak ? ', peak day' : '') + (inWindow ? ', GoWild window open' : '')}
            onClick={() => pick(key)}>{day.getDate()}</button>;
        })}
      </div>
      <footer>
        <span><i data-kind="window" /> Pass window open</span>
        <span><i data-kind="peak" /> Peak day</span>
        <div>
          <button type="button" onClick={() => pick(today)}>Today</button>
          <button type="button" onClick={() => pick(localDate(1))}>Tomorrow</button>
        </div>
      </footer>
    </div>}
  </div>;
}
