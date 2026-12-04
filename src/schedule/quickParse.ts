// Grid quick-entry parser (spec 6.3 B). Whole hours only: `H[a|am|p|pm]-H[a|am|p|pm]`.

export const QUICK_ENTRY_ERROR =
  'Please use format like "9-5", "9am-5pm", "6a-10p", or "10p-6a". Overnight shifts (e.g., "10p-6a") are automatically detected.';

export type QuickEntryResult = { startMinute: number; durationHours: number } | { error: string };

type Period = 'a' | 'p';

const RE = /^(\d{1,2})\s*(am|a|pm|p)?\s*-\s*(\d{1,2})\s*(am|a|pm|p)?$/i;

/** 12h hour (1–12) + period -> 24h hour (0–23). */
function to24(h: number, p: Period): number {
  if (p === 'a') return h === 12 ? 0 : h;
  return h === 12 ? 12 : h + 12;
}

const flip = (p: Period): Period => (p === 'a' ? 'p' : 'a');
const inRange = (n: number, lo: number, hi: number) => n >= lo && n <= hi;

/**
 * Parse a quick entry like '9-5', '6a-10p', '10p-6a', '9am-5pm'.
 * Returns the start as minutes after local midnight and the duration in hours,
 * or `{ error }` with the exact spec message.
 */
export function parseQuickEntry(input: string): QuickEntryResult {
  const m = RE.exec(input.trim());
  if (!m) return { error: QUICK_ENTRY_ERROR };
  const a = Number(m[1]);
  const b = Number(m[3]);
  const pa = m[2] ? (m[2][0].toLowerCase() as Period) : null;
  const pb = m[4] ? (m[4][0].toLowerCase() as Period) : null;

  let start: number;
  let end: number;

  if (pa && pb) {
    // Both sides have a period: convert to 24h.
    if (!inRange(a, 1, 12) || !inRange(b, 1, 12)) return { error: QUICK_ENTRY_ERROR };
    start = to24(a, pa);
    end = to24(b, pb);
  } else if (pa || pb) {
    // Only one side has a period: infer the other.
    if (!inRange(a, 1, 12) || !inRange(b, 1, 12)) return { error: QUICK_ENTRY_ERROR };
    if (pa) {
      // '6a-10' -> 6am–10am; '10p-2' -> 10pm–2am (flip when the end would be before the start).
      start = to24(a, pa);
      end = to24(b, pa);
      if (end <= start) end = to24(b, flip(pa));
    } else {
      // '10-6a' -> 10pm–6am; '9-5p' -> 9am–5pm.
      const p = pb as Period;
      end = to24(b, p);
      start = to24(a, p);
      if (start >= end) start = to24(a, flip(p));
    }
  } else {
    // No periods (table in spec 6.3 B).
    if (inRange(a, 1, 7) && inRange(b, 1, 7)) {
      start = a + 12;
      end = b + 12;
    } else if (inRange(a, 8, 12) && inRange(b, 8, 12)) {
      start = a;
      end = b;
    } else if (inRange(a, 1, 7) && inRange(b, 8, 12)) {
      start = a + 12;
      end = b + 12;
    } else if (inRange(a, 8, 12) && inRange(b, 1, 7)) {
      start = a;
      end = b + 12;
    } else if (inRange(a, 13, 23) && inRange(b, 0, 24)) {
      start = a;
      end = b;
    } else {
      return { error: QUICK_ENTRY_ERROR };
    }
  }

  // 24 means midnight at the end of the day.
  if (start >= 24) start -= 24;
  if (end <= start) end += 24; // overnight
  const durationHours = end - start;
  if (!(durationHours > 0 && durationHours <= 24)) return { error: QUICK_ENTRY_ERROR };
  return { startMinute: start * 60, durationHours };
}
