import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { POLL, qk } from '../../api/queries';
import { useMe } from '../../lib/currentPerson';
import { dateKey, dayjs, parseDateKey, shiftEnd } from '../../lib/time';
import { ACTIVE_SWAP_STATUSES } from '../../../shared/types';
import type { Shift, SwapRequest, TimeOffRequest, Unavailability } from '../../../shared/types';

/** Today's local 'YYYY-MM-DD'; re-renders when the date rolls over (checked every minute). */
export function useTodayKey(): string {
  const [key, setKey] = useState(() => dateKey(new Date()));
  useEffect(() => {
    const t = setInterval(() => {
      const k = dateKey(new Date());
      setKey((prev) => (prev === k ? prev : k));
    }, 60_000);
    return () => clearInterval(t);
  }, []);
  return key;
}

/** Re-render every `ms` so "now"-based UI (past shift, next shift) stays current. */
export function useNow(ms = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Stable ISO [from, to) for local days: start of `fromKey` (minus `padBeforeDays`) to start of fromKey + days. */
export function useDayRange(fromKey: string, days: number, padBeforeDays = 0): { from: string; to: string } {
  return useMemo(() => {
    const start = parseDateKey(fromKey);
    return {
      from: start.subtract(padBeforeDays, 'day').toISOString(),
      to: start.add(days, 'day').toISOString(),
    };
  }, [fromKey, days, padBeforeDays]);
}

export const isEnded = (s: Pick<Shift, 'startTime' | 'durationHours'>, now = Date.now()) => shiftEnd(s).valueOf() <= now;

export const isActiveSwap = (s: Pick<SwapRequest, 'status'>) => ACTIVE_SWAP_STATUSES.includes(s.status);

/**
 * All swaps visible to the current identity, plus the ones that involve "me".
 * (A manager in Employee View gets everyone's swaps from the API, so always filter client-side.)
 */
export function useMySwaps() {
  const me = useMe();
  const q = useQuery({
    queryKey: [...qk.swaps, me.id],
    queryFn: () => api.get<SwapRequest[]>('/swaps'),
    refetchInterval: POLL.list,
  });
  const mine = useMemo(
    () => (q.data ?? []).filter((s) => s.fromPersonId === me.id || s.toPersonId === me.id),
    [q.data, me.id],
  );
  return { ...q, mine };
}

/** My time-off requests (filtered by person id; managers in Employee View get everyone's from the API). */
export function useMyTimeOff() {
  const me = useMe();
  const q = useQuery({
    queryKey: [...qk.timeOff, me.id],
    queryFn: () => api.get<TimeOffRequest[]>('/time-off'),
    // Poll like swaps, so a manager's decision shows up without a reload.
    refetchInterval: POLL.list,
  });
  const mine = useMemo(() => (q.data ?? []).filter((t) => t.personId === me.id), [q.data, me.id]);
  return { ...q, mine };
}

export function useMyUnavailability() {
  const me = useMe();
  return useQuery({
    queryKey: qk.unavailabilityFor(me.id),
    queryFn: () => api.get<Unavailability[]>(`/unavailability?personId=${encodeURIComponent(me.id)}`),
  });
}

/** Invalidate everything a swap action can change. */
export function useInvalidateSwaps() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: qk.swaps });
    qc.invalidateQueries({ queryKey: qk.badges });
    qc.invalidateQueries({ queryKey: qk.shifts });
    qc.invalidateQueries({ queryKey: qk.notifications });
  };
}

/** 'N hours' / '1 hour' / '7.5 hours' */
export function hoursLabel(h: number): string {
  const v = Math.round(h * 100) / 100;
  return `${v} ${v === 1 ? 'hour' : 'hours'}`;
}

/** Local 'YYYY-MM-DD' of a shift's start. */
export const shiftDateKey = (s: Pick<Shift, 'startTime'>) => dateKey(dayjs(s.startTime));

/** Valid 'YYYY-MM-DD'? */
export function isDateKey(v: string | null | undefined): v is string {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  return dateKey(parseDateKey(v)) === v;
}
