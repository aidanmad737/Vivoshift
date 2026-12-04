import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { useShiftsRange } from '../../api/queries';
import { useCurrentPerson } from '../../lib/currentPerson';
import { fmtTime } from '../../lib/time';
import './shell.css';

const WINDOW_MS = 2 * 3600_000;
const BUCKET_MS = 5 * 60_000;
const DISMISS_KEY = 'vivoshift_dismissed_shift_reminders';

function readDismissed(): string[] {
  try {
    const raw = sessionStorage.getItem(DISMISS_KEY);
    const v: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** '1h 20m', '45m', '2h' (rounded up to the minute). */
function countdown(ms: number): string {
  const totalMin = Math.max(1, Math.ceil(ms / 60_000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

/**
 * Self-contained, dismissible reminder shown when the current user has a shift starting
 * within the next 2 hours: "⏰ Your shift starts in 1h 20m (9:00 AM)". Computed client-side.
 */
export function ShiftReminderBanner() {
  const { me } = useCurrentPerson();
  const [now, setNow] = useState(() => Date.now());
  const [dismissed, setDismissed] = useState<string[]>(readDismissed);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  // Query window anchored to a 5-minute bucket so the query key stays stable between ticks.
  const bucket = Math.floor(now / BUCKET_MS) * BUCKET_MS;
  const from = new Date(bucket).toISOString();
  const to = new Date(bucket + WINDOW_MS + BUCKET_MS).toISOString();
  const shiftsQ = useShiftsRange(from, to, !!me);

  const next = useMemo(() => {
    if (!me) return null;
    return (shiftsQ.data ?? [])
      .filter((s) => s.personId === me.id)
      .map((s) => ({ shift: s, start: new Date(s.startTime).getTime() }))
      .filter(({ start }) => start > now && start - now <= WINDOW_MS)
      .sort((a, b) => a.start - b.start)[0] ?? null;
  }, [shiftsQ.data, me, now]);

  if (!next || dismissed.includes(next.shift.id)) return null;

  const dismiss = () => {
    const v = [...dismissed, next.shift.id];
    setDismissed(v);
    try {
      sessionStorage.setItem(DISMISS_KEY, JSON.stringify(v.slice(-50)));
    } catch {
      /* storage unavailable: dismissal lasts for this render tree only */
    }
  };

  return (
    <div className="sh-reminder" role="status">
      <span className="sh-reminder-text">
        ⏰ Your shift starts in {countdown(next.start - now)} ({fmtTime(next.shift.startTime)})
      </span>
      <button type="button" className="icon-btn" onClick={dismiss} aria-label="Dismiss reminder">
        <X size={16} />
      </button>
    </div>
  );
}
