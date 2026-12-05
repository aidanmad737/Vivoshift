import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarX, ChevronLeft, Shuffle } from 'lucide-react';
import { api } from '../api/client';
import { peopleById, qk, rolesById, usePeople, useRoles, useShiftsRange } from '../api/queries';
import { useMe } from '../lib/currentPerson';
import { shiftColors } from '../lib/colors';
import { fmtLongDate, fmtTime, parseDateKey, shiftEnd, shiftStart } from '../lib/time';
import { EmptyState, RoleTag, Spinner } from '../components/ui/bits';
import { useToast } from '../components/ui/Toast';
import type { Person, Role, Shift, ToggleTaskInput } from '../../shared/types';
import { RequestSwapModal } from './components/SwapModals';
import { hoursLabel, isActiveSwap, isDateKey, isEnded, useDayRange, useMySwaps, useNow, useTodayKey } from './components/hooks';
import './employee.css';

export function EmployeeDayDetail() {
  const { date } = useParams<{ date: string }>();
  const navigate = useNavigate();
  const todayKey = useTodayKey();
  const validDate = isDateKey(date);
  const key = validDate ? date : todayKey;
  // A bad or impossible date (e.g. 2026-02-30) is replaced by today's URL rather than shown under the wrong address.
  useEffect(() => {
    if (!validDate) navigate(`/shifts/day/${todayKey}`, { replace: true });
  }, [validDate, todayKey, navigate]);
  const day = useMemo(() => parseDateKey(key), [key]);
  const range = useDayRange(key, 1);
  const shiftsQ = useShiftsRange(range.from, range.to);
  const peopleQ = usePeople();
  const rolesQ = useRoles();
  const roleMap = rolesById(rolesQ.data);
  const personMap = peopleById(peopleQ.data);
  const [swapShift, setSwapShift] = useState<Shift | null>(null);

  const shifts = useMemo(() => {
    const name = (s: Shift) => personMap.get(s.personId)?.name ?? '';
    return [...(shiftsQ.data ?? [])].sort((a, b) => a.startTime.localeCompare(b.startTime) || name(a).localeCompare(name(b)));
  }, [shiftsQ.data, personMap]);

  const goBack = () => {
    if (window.history.state && typeof window.history.state.idx === 'number' && window.history.state.idx > 0) navigate(-1);
    else navigate('/shifts');
  };

  return (
    <div className="page emp-page">
      <div className="emp-detail-header">
        <button className="icon-btn" onClick={goBack} aria-label="Back">
          <ChevronLeft size={24} />
        </button>
        <h1 className="page-title">{fmtLongDate(day)}</h1>
      </div>

      {shiftsQ.isLoading ? (
        <Spinner />
      ) : shiftsQ.error ? (
        <div className="error-text">Could not load shifts. {shiftsQ.error.message}</div>
      ) : shifts.length === 0 ? (
        <div className="card card-lg">
          <EmptyState icon={CalendarX} title="No shifts scheduled for this day" />
        </div>
      ) : (
        <div className="emp-detail-list">
          {shifts.map((s) => (
            <ShiftDetailCard
              key={s.id}
              shift={s}
              person={personMap.get(s.personId)}
              role={s.roleId != null ? roleMap.get(s.roleId) : undefined}
              queryKey={qk.shiftsRange(range.from, range.to)}
              onRequestSwap={() => setSwapShift(s)}
            />
          ))}
        </div>
      )}

      <RequestSwapModal shift={swapShift} onClose={() => setSwapShift(null)} />
    </div>
  );
}

function ShiftDetailCard({
  shift,
  person,
  role,
  queryKey,
  onRequestSwap,
}: {
  shift: Shift;
  person: Person | undefined;
  role: Role | undefined;
  queryKey: readonly unknown[];
  onRequestSwap: () => void;
}) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const now = useNow(30_000);
  const swapsQ = useMySwaps();
  const isMine = shift.personId === me.id;
  const ended = isEnded(shift, now);
  const swapRequested = swapsQ.mine.some((r) => r.shiftId === shift.id && r.fromPersonId === me.id && isActiveSwap(r));
  const colors = shiftColors(shift, role);

  const toggle = useMutation({
    mutationFn: (input: ToggleTaskInput) => api.patch<Shift>(`/shifts/${shift.id}/tasks`, input),
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey });
      const prev = qc.getQueryData<Shift[]>(queryKey);
      qc.setQueryData<Shift[]>(queryKey, (old) =>
        (old ?? []).map((s) => {
          if (s.id !== shift.id) return s;
          const done = [...s.tasksDone];
          while (done.length <= input.index) done.push(false);
          done[input.index] = input.done;
          return { ...s, tasksDone: done };
        }),
      );
      return { prev };
    },
    onError: (e, _input, ctx) => {
      if (ctx?.prev) qc.setQueryData(queryKey, ctx.prev);
      toast.error(e);
    },
    onSuccess: (updated) => {
      qc.setQueryData<Shift[]>(queryKey, (old) => (old ?? []).map((s) => (s.id === updated.id ? updated : s)));
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: qk.shifts });
    },
  });

  const tasks = role?.tasks ?? [];

  return (
    <div className={`card card-lg emp-detail-card ${isMine ? 'mine' : ''}`} style={{ borderLeft: `4px solid ${colors.border}` }}>
      <div className="row" style={{ alignItems: 'flex-start', gap: 12 }}>
        <div className="col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
          <div className="emp-detail-name">
            {person?.name ?? 'Unknown'}
            {isMine && <span className="emp-you-tag">You</span>}
          </div>
        </div>
        {isMine &&
          (ended ? (
            <button className="btn btn-grey" disabled>
              Past Shift
            </button>
          ) : swapRequested ? (
            <button className="btn btn-grey" disabled>
              Swap Requested
            </button>
          ) : (
            <button className="btn btn-secondary" onClick={onRequestSwap}>
              <Shuffle size={16} /> Request Swap
            </button>
          ))}
      </div>

      <div className="emp-kvs">
        <div className="kv">
          <span className="k">Start:</span>
          <span>{fmtTime(shiftStart(shift))}</span>
        </div>
        <div className="kv">
          <span className="k">End:</span>
          <span>
            {fmtTime(shiftEnd(shift))}
            {shiftEnd(shift).format('YYYY-MM-DD') !== shiftStart(shift).format('YYYY-MM-DD') && (
              <span className="muted"> (next day)</span>
            )}
          </span>
        </div>
        <div className="kv">
          <span className="k">Duration:</span>
          <span>{hoursLabel(shift.durationHours)}</span>
        </div>
        <div className="kv">
          <span className="k">Role:</span>
          <span>{role ? <RoleTag role={role} /> : <span className="muted">No role</span>}</span>
        </div>
        <div className="kv">
          <span className="k">Description:</span>
          <span className="emp-pre">{shift.description || <span className="muted">No description</span>}</span>
        </div>
      </div>

      {role && tasks.length > 0 && (
        <div className="emp-tasks">
          <div className="semibold small" style={{ marginBottom: 6 }}>
            Tasks for {role.name}:
          </div>
          {tasks.map((t, i) => {
            const done = !!shift.tasksDone[i];
            return (
              <label key={`${i}-${t}`} className={`check-row emp-task ${isMine ? '' : 'readonly'} ${done ? 'done' : ''}`}>
                <input
                  type="checkbox"
                  checked={done}
                  disabled={!isMine}
                  onChange={(e) => toggle.mutate({ index: i, done: e.target.checked })}
                />
                <span>{t}</span>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}
