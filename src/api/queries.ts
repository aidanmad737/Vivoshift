import { useQuery } from '@tanstack/react-query';
import { api } from './client';
import type { Badges, Organization, Person, Role, Shift } from '../../shared/types';
import { useCurrentPerson } from '../lib/currentPerson';

/** Central query keys. Invalidate by prefix, e.g. qc.invalidateQueries({ queryKey: qk.shifts }). */
export const qk = {
  org: ['org'] as const,
  people: ['people'] as const,
  roles: ['roles'] as const,
  shifts: ['shifts'] as const,
  shiftsRange: (from: string, to: string) => ['shifts', from, to] as const,
  timeOff: ['time-off'] as const,
  unavailability: ['unavailability'] as const,
  unavailabilityFor: (personId: string | 'all') => ['unavailability', personId] as const,
  swaps: ['swaps'] as const,
  preset: ['preset'] as const,
  conversations: ['conversations'] as const,
  messages: (conversationId: string) => ['messages', conversationId] as const,
  notifications: ['notifications'] as const,
  badges: ['badges'] as const,
};

/** Polling intervals from the spec. */
export const POLL = { thread: 4000, list: 15000 } as const;

export function useOrg() {
  return useQuery({ queryKey: qk.org, queryFn: () => api.get<Organization>('/org') });
}

/** All people (sorted by name by the server). */
export function usePeople() {
  return useQuery({ queryKey: qk.people, queryFn: () => api.get<Person[]>('/people') });
}

export function useRoles() {
  return useQuery({ queryKey: qk.roles, queryFn: () => api.get<Role[]>('/roles') });
}

/** Shifts whose start_time is in [from, to). from/to are ISO strings. */
export function useShiftsRange(from: string, to: string, enabled = true) {
  return useQuery({
    queryKey: qk.shiftsRange(from, to),
    queryFn: () => api.get<Shift[]>(`/shifts?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    enabled,
  });
}

export function useBadges() {
  const { effectivePersonId } = useCurrentPerson();
  return useQuery({
    queryKey: [...qk.badges, effectivePersonId],
    queryFn: () => api.get<Badges>('/badges'),
    refetchInterval: POLL.list,
    enabled: !!effectivePersonId,
  });
}

export function rolesById(roles: Role[] | undefined): Map<number, Role> {
  return new Map((roles ?? []).map((r) => [r.id, r]));
}
export function peopleById(people: Person[] | undefined): Map<string, Person> {
  return new Map((people ?? []).map((p) => [p.id, p]));
}
