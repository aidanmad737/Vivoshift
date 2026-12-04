import { durationFromMinutes } from '../../lib/time';

/** 'HH:MM' -> minutes since midnight. */
export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

/**
 * Duration between two 'HH:MM' clock times. An end of 12:00 AM means midnight at the END of the
 * start day (not overnight). Any other end at or before the start means the shift ends next day.
 */
export function computeDuration(start: string, end: string): { hours: number; overnight: boolean } {
  const s = toMinutes(start);
  const e = toMinutes(end);
  if (e === 0 && s > 0) return { hours: (1440 - s) / 60, overnight: false };
  return durationFromMinutes(s, e);
}

/** True when two durations (hours) differ by more than ~1 minute (durations are stored with 2 decimals). */
export function durationChanged(a: number, b: number): boolean {
  return Math.abs(a - b) > 1 / 60 + 1e-9;
}
