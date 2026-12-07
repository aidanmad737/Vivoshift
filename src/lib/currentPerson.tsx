import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, PERSON_STORAGE_KEY, setApiPersonId } from '../api/client';
import type { Person } from '../../shared/types';

interface CurrentPersonCtx {
  /** Everyone, managers first then A–Z (the "View as" order). */
  people: Person[];
  /** The current user (selected in "View as"). Null only while loading or if the DB is empty. */
  me: Person | null;
  /** Same as me?.id; included in query keys that are person-specific. */
  effectivePersonId: string | null;
  setPersonId: (id: string) => void;
  /** Manager previewing the Employee app as themselves. */
  employeeView: boolean;
  setEmployeeView: (v: boolean) => void;
  /** True when the Manager app should render. */
  isManagerApp: boolean;
  loading: boolean;
  error: unknown;
}

const Ctx = createContext<CurrentPersonCtx | null>(null);

const EMPLOYEE_VIEW_KEY = 'vivoshift_employee_view';

export function sortForViewAs(people: Person[]): Person[] {
  return [...people].sort((a, b) =>
    a.isManager !== b.isManager ? (a.isManager ? -1 : 1) : a.name.localeCompare(b.name),
  );
}

export function CurrentPersonProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const peopleQ = useQuery({ queryKey: ['people'], queryFn: () => api.get<Person[]>('/people') });
  const [selectedId, setSelectedId] = useState<string | null>(() => localStorage.getItem(PERSON_STORAGE_KEY));
  // Id of the manager previewing the Employee app; kept in sessionStorage so a reload stays in Employee View.
  const [employeeViewFor, setEmployeeViewFor] = useState<string | null>(() => sessionStorage.getItem(EMPLOYEE_VIEW_KEY));

  const people = useMemo(() => sortForViewAs(peopleQ.data ?? []), [peopleQ.data]);
  const me = useMemo(() => {
    if (!people.length) return null;
    return people.find((p) => p.id === selectedId) ?? people.find((p) => p.isManager) ?? people[0];
  }, [people, selectedId]);
  const employeeView = !!me?.isManager && employeeViewFor === me.id;

  const writeEmployeeView = useCallback((id: string | null) => {
    if (id) sessionStorage.setItem(EMPLOYEE_VIEW_KEY, id);
    else sessionStorage.removeItem(EMPLOYEE_VIEW_KEY);
    setEmployeeViewFor(id);
  }, []);

  // Keep the API header + localStorage in step with the resolved current person.
  useEffect(() => {
    if (!me) return;
    setApiPersonId(me.id);
    // Only persist the fallback once the list is fresh: a just-created/reset person may not be cached yet.
    if (selectedId !== me.id && !peopleQ.isFetching) {
      localStorage.setItem(PERSON_STORAGE_KEY, me.id);
      setSelectedId(me.id);
    }
  }, [me, selectedId, peopleQ.isFetching]);

  // Drop a stored Employee View that no longer applies (another person is selected, or they are not a manager).
  useEffect(() => {
    if (!me || peopleQ.isFetching || employeeViewFor === null) return;
    if (employeeViewFor !== me.id || !me.isManager) writeEmployeeView(null);
  }, [me, peopleQ.isFetching, employeeViewFor, writeEmployeeView]);

  const setPersonId = useCallback(
    (id: string) => {
      localStorage.setItem(PERSON_STORAGE_KEY, id);
      setApiPersonId(id);
      setSelectedId(id);
      writeEmployeeView(null);
      // Person-specific data (time off, swaps, badges, chat...) must refetch under the new identity.
      qc.invalidateQueries();
    },
    [qc, writeEmployeeView],
  );

  const setEmployeeView = useCallback(
    (v: boolean) => writeEmployeeView(v && me?.isManager ? me.id : null),
    [me, writeEmployeeView],
  );

  const value: CurrentPersonCtx = {
    people,
    me,
    effectivePersonId: me?.id ?? null,
    setPersonId,
    employeeView,
    setEmployeeView,
    isManagerApp: !!me?.isManager && !employeeView,
    loading: peopleQ.isLoading,
    error: peopleQ.error,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCurrentPerson(): CurrentPersonCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useCurrentPerson must be used inside CurrentPersonProvider');
  return v;
}

/** The current person; only call inside the app shell (after loading). */
export function useMe(): Person {
  const { me } = useCurrentPerson();
  if (!me) throw new Error('No current person');
  return me;
}
