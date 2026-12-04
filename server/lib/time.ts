import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';

dayjs.extend(utc);
dayjs.extend(timezone);

export { dayjs };

/** Strict overlap used by rules 1-3: back-to-back is NOT an overlap. */
export function overlaps(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return !(aEnd.getTime() <= bStart.getTime() || aStart.getTime() >= bEnd.getTime());
}

/** Inclusive overlap used by rule 8 (time-off vs time-off): touching ranges count. */
export function overlapsInclusive(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return !(aEnd.getTime() < bStart.getTime() || aStart.getTime() > bEnd.getTime());
}

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** 'HH:MM' or 'HH:MM:SS' -> minutes since midnight */
export function clockToMinutes(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + (m || 0);
}

export function isValidTz(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Splits [start, end) into per-local-day segments in `zone`.
 * Each segment: { dayOfWeek (0=Sun), startMin, endMin } with endMin up to 1440. Zero-length segments are dropped.
 */
export function localDaySegments(start: Date, end: Date, zone: string) {
  const segs: { dayOfWeek: number; startMin: number; endMin: number }[] = [];
  let cur = dayjs(start).tz(zone);
  const stop = dayjs(end).tz(zone);
  let guard = 0;
  while (cur.isBefore(stop) && guard++ < 4) {
    const dayStart = cur.startOf('day');
    const nextDay = dayStart.add(1, 'day');
    const segEnd = stop.isBefore(nextDay) ? stop : nextDay;
    const startMin = cur.diff(dayStart, 'minute');
    const endMin = segEnd.isSame(nextDay) ? 1440 : segEnd.diff(dayStart, 'minute');
    if (endMin > startMin) segs.push({ dayOfWeek: cur.day(), startMin, endMin });
    cur = nextDay;
  }
  return segs;
}

/** Server-side display formats (rendered in the actor's timezone). */
export const fmt = {
  /** Mar 3, 9:00 AM */
  dateTime: (d: Date, zone: string) => dayjs(d).tz(zone).format('MMM D, h:mm A'),
  /** Mar 3 */
  date: (d: Date, zone: string) => dayjs(d).tz(zone).format('MMM D'),
  /** Tue, Mar 4, 9:00 AM */
  weekdayDateTime: (d: Date, zone: string) => dayjs(d).tz(zone).format('ddd, MMM D, h:mm A'),
  /** 5:00 PM */
  time: (d: Date, zone: string) => dayjs(d).tz(zone).format('h:mm A'),
};

/**
 * duration_hours is numeric(5,2), so 5-minute steps are stored approximately (8h05m -> 8.08).
 * Every end-time computation rounds to the whole minute, which recovers the exact intended end.
 */
export const durationMs = (hours: number | string) => Math.round(Number(hours) * 60) * 60_000;
export const endFrom = (start: Date, hours: number | string) => new Date(start.getTime() + durationMs(hours));
