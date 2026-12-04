// Client-side date helpers. Everything is in the BROWSER'S LOCAL TIME.
// Never use toISOString().split('T')[0] for local dates — use dateKey().
import dayjs, { type Dayjs } from 'dayjs';
import type { Shift } from '../../shared/types';

export { dayjs };
export type { Dayjs };

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** Monday-first order of day-of-week numbers (0=Sun). */
export const MON_FIRST = [1, 2, 3, 4, 5, 6, 0];

type DateLike = Date | string | number | Dayjs;
const d = (x: DateLike) => dayjs(x as Parameters<typeof dayjs>[0]);

/** 'YYYY-MM-DD' from LOCAL date parts. */
export function dateKey(x: DateLike): string {
  const v = d(x);
  const m = String(v.month() + 1).padStart(2, '0');
  const day = String(v.date()).padStart(2, '0');
  return `${v.year()}-${m}-${day}`;
}

/** Parse 'YYYY-MM-DD' as LOCAL midnight (never UTC). */
export function parseDateKey(key: string): Dayjs {
  const [y, m, day] = key.split('-').map(Number);
  return dayjs(new Date(y, (m || 1) - 1, day || 1));
}

/** Local date + 'HH:MM' -> Dayjs (local). */
export function atTime(dateKeyStr: string, hhmm: string): Dayjs {
  const [h, m] = hhmm.split(':').map(Number);
  const base = parseDateKey(dateKeyStr);
  return base.hour(h || 0).minute(m || 0).second(0).millisecond(0);
}

/** Monday 00:00 (local) of the week containing x. Weeks always start on Monday. */
export function weekStart(x: DateLike = new Date()): Dayjs {
  const v = d(x).startOf('day');
  const dow = v.day(); // 0=Sun
  const diff = dow === 0 ? -6 : 1 - dow;
  return v.add(diff, 'day');
}

/** The 7 local days of the week starting at monday. */
export function weekDays(monday: Dayjs): Dayjs[] {
  return Array.from({ length: 7 }, (_, i) => monday.add(i, 'day'));
}

/** 'Dec 1 - Dec 7, 2026' */
export function weekLabel(monday: Dayjs): string {
  const sun = monday.add(6, 'day');
  return `${monday.format('MMM D')} - ${sun.format('MMM D, YYYY')}`;
}

/** 'Dec 1 - Dec 7' */
export function weekLabelShort(monday: Dayjs): string {
  return `${monday.format('MMM D')} - ${monday.add(6, 'day').format('MMM D')}`;
}

export const shiftStart = (s: Pick<Shift, 'startTime'>) => dayjs(s.startTime);
export const shiftEnd = (s: Pick<Shift, 'startTime' | 'durationHours'>) =>
  dayjs(new Date(new Date(s.startTime).getTime() + Math.round(s.durationHours * 60) * 60_000));

// ---- Time formats (spec section 11) ----

/** '9:00 AM' — weekly & detail views */
export const fmtTime = (x: DateLike) => d(x).format('h:mm A');

/** '9 AM' / '9:30 AM' — daily view */
export const fmtTimeShort = (x: DateLike) => {
  const v = d(x);
  return v.minute() === 0 ? v.format('h A') : v.format('h:mm A');
};

/** '9 am' / '9:30 am' — grid view (used as `${a} to ${b}`) */
export const fmtTimeGrid = (x: DateLike) => {
  const v = d(x);
  return (v.minute() === 0 ? v.format('h a') : v.format('h:mm a'));
};

/** '9a' / '2:30p' — compact */
export const fmtTimeCompact = (x: DateLike) => {
  const v = d(x);
  const suffix = v.hour() < 12 ? 'a' : 'p';
  const h = v.hour() % 12 === 0 ? 12 : v.hour() % 12;
  return v.minute() === 0 ? `${h}${suffix}` : `${h}:${String(v.minute()).padStart(2, '0')}${suffix}`;
};

/** '09:00' 24h */
export const fmt24 = (x: DateLike) => d(x).format('HH:mm');

/** 'HH:MM' clock string -> '9:00 AM' */
export function clockLabel(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  const suffix = h < 12 ? 'AM' : 'PM';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m || 0).padStart(2, '0')} ${suffix}`;
}

/** 'Tuesday, March 4' */
export const fmtLongDate = (x: DateLike) => d(x).format('dddd, MMMM D');
/** 'Wed, Dec 3' */
export const fmtShortDate = (x: DateLike) => d(x).format('ddd, MMM D');
/** 'Tue, Mar 4, 2025 at 9:00 AM' */
export const fmtShiftWhen = (x: DateLike) => d(x).format('ddd, MMM D, YYYY [at] h:mm A');
/** 'Mar 3, 2025 9:00 AM' */
export const fmtDateTime = (x: DateLike) => d(x).format('MMM D, YYYY h:mm A');
/** 'Mar 3, 2025' */
export const fmtDate = (x: DateLike) => d(x).format('MMM D, YYYY');

/** Hours with one decimal: 8 -> '8.0' */
export const hours1 = (h: number) => (Math.round(h * 10) / 10).toFixed(1);
/** Compact hours: 8 -> '8', 7.5 -> '7.5' */
export const hoursCompact = (h: number) => String(Math.round(h * 100) / 100);

/** Chat-style relative time: 'Just now' (<1h), 'h:mm' (<24h), weekday (<7d), else 'Mon D'. */
export function relativeTime(x: DateLike): string {
  const v = d(x);
  const now = dayjs();
  const mins = now.diff(v, 'minute');
  if (mins < 60) return 'Just now';
  if (mins < 24 * 60) return v.format('h:mm');
  if (mins < 7 * 24 * 60) return v.format('dddd');
  return v.format('MMM D');
}

/** Duration of [start,end) in hours (end<=start means next day). Inputs are minutes since midnight. */
export function durationFromMinutes(startMin: number, endMin: number): { hours: number; overnight: boolean } {
  if (endMin <= startMin) return { hours: (endMin + 1440 - startMin) / 60, overnight: true };
  return { hours: (endMin - startMin) / 60, overnight: false };
}

/** 'Name' -> 'First L.' */
export function shortName(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2) return parts[0] ?? '';
  return `${parts[0]} ${parts[parts.length - 1][0]}.`;
}

export function initials(name: string | null | undefined): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** Hour (0-23) + minute -> 'HH:MM' */
export const toHHMM = (h: number, m: number) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
