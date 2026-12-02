// Natural-language date parsing for @-mentions. Returns local dates as YYYY-MM-DD.
import { addDays, addMonths, addWeeks, differenceInCalendarDays, format, isValid, nextDay, parse, startOfDay } from 'date-fns';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export function toIsoDate(d: Date): string { return format(d, 'yyyy-MM-dd'); }
export function fromIsoDate(s: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(NaN);
}

/** Parses "today", "tmrw", "next friday", "in 3 days", "dec 25", "2026-01-04", "1/4"… */
export function parseNaturalDate(input: string, now = new Date()): Date | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return null;
  const today = startOfDay(now);
  if (['today', 'now', 'tod'].includes(s)) return today;
  if (['tomorrow', 'tmrw', 'tmr', 'tom'].includes(s)) return addDays(today, 1);
  if (s === 'yesterday') return addDays(today, -1);
  if (s.length >= 3 && 'tomorrow'.startsWith(s)) return addDays(today, 1);
  if (s.length >= 3 && 'today'.startsWith(s)) return today;
  if (s.length >= 3 && 'yesterday'.startsWith(s)) return addDays(today, -1);
  if (s === 'next week') return addWeeks(today, 1);
  if (s === 'next month') return addMonths(today, 1);
  let m = /^in (\d+) (day|week|month)s?$/.exec(s);
  if (m) {
    const n = Number(m[1]);
    return m[2] === 'day' ? addDays(today, n) : m[2] === 'week' ? addWeeks(today, n) : addMonths(today, n);
  }
  m = /^(\d+) (day|week)s? ago$/.exec(s);
  if (m) return m[2] === 'day' ? addDays(today, -Number(m[1])) : addWeeks(today, -Number(m[1]));
  m = /^(next |this )?([a-z]+)$/.exec(s);
  if (m) {
    const idx = WEEKDAYS.findIndex((w) => w.startsWith(m![2]!) && m![2]!.length >= 2);
    if (idx >= 0) {
      return nextDay(today, idx as 0 | 1 | 2 | 3 | 4 | 5 | 6);
    }
  }
  const formats = ['yyyy-MM-dd', 'MMM d', 'MMMM d', 'MMM d yyyy', 'MMM d, yyyy', 'MMMM d yyyy', 'MMMM d, yyyy', 'd MMM', 'd MMMM', 'd MMM yyyy', 'M/d', 'M/d/yyyy', 'M/d/yy'];
  for (const f of formats) {
    const d = parse(s, f, today);
    if (isValid(d)) return startOfDay(d);
  }
  return null;
}

/** Human label relative to today. */
export function dateLabel(iso: string, now = new Date()): string {
  const d = fromIsoDate(iso);
  if (!isValid(d)) return iso;
  const diff = differenceInCalendarDays(d, startOfDay(now));
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  if (diff > 1 && diff < 7) return format(d, 'EEEE');
  return d.getFullYear() === now.getFullYear() ? format(d, 'MMM d') : format(d, 'MMM d, yyyy');
}
