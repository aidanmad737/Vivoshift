import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle } from 'lucide-react';
import { ApiError } from '../../api/client';
import type { SoftConflict } from '../../../shared/types';
import { DAY_NAMES, dayjs, fmtDateTime, type Dayjs } from '../../lib/time';

export interface ConflictShiftRef {
  start: Dayjs | string;
  durationHours: number;
}
export interface ConflictRequest {
  conflicts: SoftConflict[];
  shifts: ConflictShiftRef[];
}
/** Resolves true for "Schedule Anyway", false for Cancel. */
export type AskConflict = (req: ConflictRequest) => Promise<boolean>;

/** 'Monday 09:00-17:00' (local). */
export function shiftLine(s: ConflictShiftRef): string {
  const start = dayjs(s.start);
  const end = start.add(Math.round(s.durationHours * 60), 'minute');
  return `${DAY_NAMES[start.day()]} ${start.format('HH:mm')}-${end.format('HH:mm')}`;
}

export function conflictLine(c: SoftConflict): string {
  if (c.kind === 'unavailability') {
    return `• ${c.personName}: ${DAY_NAMES[c.dayOfWeek]} ${c.startTime}-${c.endTime}${c.reason ? ` (${c.reason})` : ''}`;
  }
  const label = c.status === 'approved' ? 'Has approved time off' : 'Has pending time off';
  return `• ${c.personName}: ${label}: ${fmtDateTime(c.startTime)} - ${fmtDateTime(c.endTime)}${c.reason ? ` (${c.reason})` : ''}`;
}

function uniqueConflicts(list: SoftConflict[]): SoftConflict[] {
  const seen = new Set<string>();
  return list.filter((c) => {
    const k = c.kind === 'time_off' ? `t:${c.timeOffId}:${c.personId}` : `u:${c.unavailabilityId}:${c.personId}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const MAX_SHIFT_LINES = 5;

/** Reusable "Schedule Conflict Detected" prompt. Render `element` once; call `ask(...)` from any action. */
export function useConflictModal(): { ask: AskConflict; element: ReactNode } {
  type Pending = ConflictRequest & { resolve: (ok: boolean) => void };
  const [state, setState] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const ask = useCallback<AskConflict>(
    (req) =>
      new Promise<boolean>((resolve) => {
        pendingRef.current?.resolve(false);
        const next = { ...req, resolve };
        pendingRef.current = next;
        setState(next);
      }),
    [],
  );
  const close = useCallback((ok: boolean) => {
    const p = pendingRef.current;
    pendingRef.current = null;
    setState(null);
    p?.resolve(ok);
  }, []);
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!state) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        closeRef.current(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [state]);

  let element: ReactNode = null;
  if (state) {
    const conflicts = uniqueConflicts(state.conflicts);
    const lines = Array.from(new Set(state.shifts.map(shiftLine)));
    const shown = lines.slice(0, MAX_SHIFT_LINES);
    element = createPortal(
      // The `confirm` class keeps an underlying Modal from also closing on Escape.
      <div className="modal-backdrop confirm" onMouseDown={(e) => e.target === e.currentTarget && close(false)}>
        <div className="modal sc-conflict-modal" role="alertdialog" aria-modal="true">
          <div className="sc-conflict-head">
            <AlertTriangle size={28} color="#F59E0B" />
            <div className="sc-conflict-title">Schedule Conflict Detected</div>
          </div>
          <div className="sc-conflict-body">
            <pre className="sc-conflict-list">{conflicts.map(conflictLine).join('\n')}</pre>
            <pre className="sc-conflict-list sc-conflict-shift">
              {shown.map((l) => `Shift: ${l}`).join('\n')}
              {lines.length > shown.length ? `\n+${lines.length - shown.length} more` : ''}
            </pre>
            <div className="sc-conflict-question">Do you want to schedule anyway and override these conflicts?</div>
          </div>
          <div className="confirm-buttons sc-conflict-buttons">
            <button className="btn btn-grey" onClick={() => close(false)}>
              Cancel
            </button>
            <button className="btn btn-danger" onClick={() => close(true)} autoFocus>
              Schedule Anyway
            </button>
          </div>
        </div>
      </div>,
      document.body,
    );
  }
  return { ask, element };
}

/**
 * Runs `run(false)`; on a soft-conflict 409 shows the conflict modal and, on "Schedule Anyway",
 * retries with `run(true)`. Returns null when the user cancels. Other errors (overlap etc.) are rethrown.
 */
export async function withConflictOverride<T>(
  ask: AskConflict,
  shifts: ConflictShiftRef[],
  run: (override: boolean) => Promise<T>,
): Promise<T | null> {
  try {
    return await run(false);
  } catch (e) {
    if (e instanceof ApiError && e.isSoftConflict) {
      const ok = await ask({ conflicts: e.conflicts, shifts });
      if (!ok) return null;
      return await run(true);
    }
    throw e;
  }
}

/** Readable message for a failed bulk create (lists per-item errors when present). */
export function bulkErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    const errs = e.body.errors;
    if (Array.isArray(errs) && errs.length) {
      const lines = errs
        .map((x) => {
          const it = x as { personName?: unknown; message?: unknown };
          if (typeof it.message !== 'string') return null;
          const name = typeof it.personName === 'string' ? it.personName : '';
          return name && !it.message.includes(name) ? `${name}: ${it.message}` : it.message;
        })
        .filter((s): s is string => !!s);
      const unique = Array.from(new Set(lines));
      if (unique.length) return unique.slice(0, 6).join('\n') + (unique.length > 6 ? `\n+${unique.length - 6} more` : '');
    }
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}
