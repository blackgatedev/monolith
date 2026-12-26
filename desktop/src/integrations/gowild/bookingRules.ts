import { addDays, format, parseISO } from 'date-fns';
import { isInternational } from './airports';
import { localDate, type FlightQuery } from './fares';

// Published peak-day calendar for the 2027 GoWild Annual Pass. Review against
// Frontier's pass page when adding later seasons.
const peakDays: Record<string, string> = {
  '2026-11': '24-25,28-30',
  '2026-12': '19-24,26-31',
  '2027-01': '1-3,14-15,18', '2027-02': '11-12,15', '2027-03': '12-14,19-21,26-29',
  '2027-04': '2-4', '2027-05': '27-28,31', '2027-07': '1-5', '2027-09': '2-3,6',
  '2027-10': '7-8,11', '2027-11': '23-24,27-29', '2027-12': '18-24,26-31',
  '2028-01': '1-3,13-14,17', '2028-02': '17-18,21', '2028-03': '10-12,17-19,24-26,31',
  '2028-04': '1-2,14-17', '2028-05': '25-26,29', '2028-06': '29-30', '2028-07': '1-5,8-9',
  '2028-08': '31', '2028-09': '1,4', '2028-10': '5-6,9', '2028-11': '21-22,25-27',
  '2028-12': '20-24,26-31',
};

export function isPeakDay(date: string) {
  const day = Number(date.slice(8));
  return (peakDays[date.slice(0, 7)] ?? '').split(',').some((period) => {
    const [start, end] = period.split('-').map(Number);
    return start !== undefined && day >= start && day <= (end ?? start);
  });
}

export function bookingRules(query: FlightQuery) {
  const international = isInternational(query.origin, query.destination);
  const days = international === undefined ? undefined : international ? 10 : 1;
  const date = parseISO(query.date);
  const opens = days === undefined || !Number.isFinite(+date) ? undefined : format(addDays(date, -days), 'yyyy-MM-dd');
  const peak = isPeakDay(query.date);
  return { international, days, opens, early: opens !== undefined && localDate() < opens, peak };
}
