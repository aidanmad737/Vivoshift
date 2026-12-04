import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { peopleById, qk, rolesById, usePeople, useRoles, useShiftsRange } from '../api/queries';
import type { Person, Shift, TimeOffRequest, Unavailability } from '../../shared/types';
import type { Dayjs } from '../lib/time';

/** Days loaded after the selected Monday (Daily shows 4 weeks). */
export const LOADED_DAYS = 28;
const EMPTY_UNAVAILABILITY: Unavailability[] = [];

export function scheduleRange(monday: Dayjs): { from: Dayjs; to: Dayjs } {
  // One day before for overnight continuations into Monday.
  return { from: monday.subtract(1, 'day'), to: monday.add(LOADED_DAYS, 'day') };
}

/** Everything the Schedule screen needs for the selected week. */
export function useScheduleData(monday: Dayjs) {
  const mondayMs = monday.valueOf();
  const { fromIso, toIso, rangeStart, rangeEnd } = useMemo(() => {
    const r = scheduleRange(monday);
    return { fromIso: r.from.toISOString(), toIso: r.to.toISOString(), rangeStart: r.from.valueOf(), rangeEnd: r.to.valueOf() };
  }, [mondayMs]);

  const shiftsQ = useShiftsRange(fromIso, toIso);
  const peopleQ = usePeople();
  const rolesQ = useRoles();
  const timeOffQ = useQuery({
    queryKey: [...qk.timeOff, 'all'],
    queryFn: () => api.get<TimeOffRequest[]>('/time-off'),
  });
  const unavailabilityQ = useQuery({
    queryKey: qk.unavailabilityFor('all'),
    queryFn: () => api.get<Unavailability[]>('/unavailability'),
  });

  const people = useMemo<Person[]>(
    () => [...(peopleQ.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
    [peopleQ.data],
  );
  const roles = useMemo(() => [...(rolesQ.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [rolesQ.data]);
  const shifts = useMemo<Shift[]>(
    () => [...(shiftsQ.data ?? [])].sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime()),
    [shiftsQ.data],
  );
  const approvedTimeOff = useMemo(
    () =>
      (timeOffQ.data ?? []).filter(
        (t) =>
          t.status === 'approved' &&
          new Date(t.endTime).getTime() > rangeStart &&
          new Date(t.startTime).getTime() < rangeEnd,
      ),
    [timeOffQ.data, rangeStart, rangeEnd],
  );

  return {
    shifts,
    people,
    roles,
    rolesById: useMemo(() => rolesById(roles), [roles]),
    peopleById: useMemo(() => peopleById(people), [people]),
    approvedTimeOff,
    unavailability: unavailabilityQ.data ?? EMPTY_UNAVAILABILITY,
    loading: shiftsQ.isLoading || peopleQ.isLoading || rolesQ.isLoading,
    error: shiftsQ.error ?? peopleQ.error ?? rolesQ.error ?? null,
  };
}
