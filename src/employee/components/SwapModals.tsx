import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertTriangle, Calendar, Check, ChevronRight, Search } from 'lucide-react';
import { api } from '../../api/client';
import { peopleById, rolesById, usePeople, useRoles, useShiftsRange } from '../../api/queries';
import { useMe } from '../../lib/currentPerson';
import { clockLabel, DAY_NAMES, dayjs, fmtLongDate, fmtTime, shiftEnd, shiftStart } from '../../lib/time';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { EmptyState, RoleTag, RoleTags, Spinner } from '../../components/ui/bits';
import type { ConflictCheckInput, ConflictCheckResult, CreateSwapInput, Role, Shift, SwapRequest } from '../../../shared/types';
import { hoursLabel, isActiveSwap, useDayRange, useInvalidateSwaps, useMySwaps, useNow, useTodayKey, isEnded } from './hooks';

/** Date/time, duration, role tag and description of one shift. */
export function ShiftSummaryCard({ shift, role }: { shift: Shift; role: Role | undefined }) {
  return (
    <div className="emp-shift-summary">
      <div className="emp-shift-summary-date">
        <Calendar size={16} />
        {fmtLongDate(shiftStart(shift))}
      </div>
      <div className="emp-shift-summary-time">
        {fmtTime(shiftStart(shift))} - {fmtTime(shiftEnd(shift))}
      </div>
      <div className="row small muted" style={{ flexWrap: 'wrap' }}>
        <span>Duration: {hoursLabel(shift.durationHours)}</span>
        {role && <RoleTag role={role} />}
      </div>
      {shift.description && <div className="small emp-pre">{shift.description}</div>}
    </div>
  );
}

/** Picker of the current person's OWN upcoming (not ended) shifts. */
export function PickShiftModal({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (s: Shift) => void }) {
  const me = useMe();
  const todayKey = useTodayKey();
  const now = useNow();
  // Include the previous day so a shift that is still in progress (started yesterday) can be offered.
  const range = useDayRange(todayKey, 90, 1);
  const shiftsQ = useShiftsRange(range.from, range.to, open);
  const rolesQ = useRoles();
  const swapsQ = useMySwaps();
  const roleMap = rolesById(rolesQ.data);

  const mine = useMemo(
    () =>
      (shiftsQ.data ?? [])
        .filter((s) => s.personId === me.id && !isEnded(s, now))
        .sort((a, b) => a.startTime.localeCompare(b.startTime)),
    [shiftsQ.data, me.id, now],
  );
  const activeCount = (shiftId: string) =>
    swapsQ.mine.filter((s) => s.shiftId === shiftId && s.fromPersonId === me.id && isActiveSwap(s)).length;

  return (
    <Modal open={open} onClose={onClose} title="Choose a Shift to Swap" width={520}>
      {shiftsQ.isLoading ? (
        <Spinner />
      ) : shiftsQ.error ? (
        <div className="error-text">Could not load your shifts. {shiftsQ.error.message}</div>
      ) : mine.length === 0 ? (
        <EmptyState icon={Calendar} title="No upcoming shifts" subtitle="You have no upcoming shifts to swap." />
      ) : (
        <div className="col" style={{ gap: 8 }}>
          {mine.map((s) => {
            const role = s.roleId != null ? roleMap.get(s.roleId) : undefined;
            const n = activeCount(s.id);
            return (
              <button key={s.id} className="emp-pick-row" onClick={() => onPick(s)}>
                <div className="col" style={{ gap: 4, flex: 1, minWidth: 0, alignItems: 'flex-start' }}>
                  <div className="semibold">{fmtLongDate(shiftStart(s))}</div>
                  <div className="small muted">
                    {fmtTime(shiftStart(s))} - {fmtTime(shiftEnd(s))} • {hoursLabel(s.durationHours)}
                  </div>
                  <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                    {role && <RoleTag role={role} />}
                    {n > 0 && (
                      <span className="grey-tag">
                        {n} request{n === 1 ? '' : 's'} pending
                      </span>
                    )}
                  </div>
                  {s.description && <div className="xsmall muted emp-ellipsis">{s.description}</div>}
                </div>
                <ChevronRight size={18} color="#9CA3AF" />
              </button>
            );
          })}
        </div>
      )}
    </Modal>
  );
}

interface CandidateFlags {
  busy: boolean;
  timeOff: boolean;
  unavailable: string[]; // human descriptions of matching weekly periods
  requested: boolean;
}

/** "Request Shift Swap" modal for one of my shifts. */
export function RequestSwapModal({ shift, onClose, onSent }: { shift: Shift | null; onClose: () => void; onSent?: (s: SwapRequest) => void }) {
  const me = useMe();
  const toast = useToast();
  const invalidate = useInvalidateSwaps();
  const peopleQ = usePeople();
  const rolesQ = useRoles();
  const swapsQ = useMySwaps();
  const roleMap = rolesById(rolesQ.data);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    setSearch('');
    setSelected(null);
  }, [shift?.id]);

  const open = !!shift;
  const startIso = shift?.startTime ?? '';
  const endMs = shift ? shiftEnd(shift).valueOf() : 0;
  const startMs = shift ? shiftStart(shift).valueOf() : 0;

  // Shifts around this time (from 24h before start, max shift length) to detect "Busy" coworkers.
  const busyRange = useMemo(() => {
    if (!shift) return { from: '', to: '' };
    return { from: dayjs(startMs).subtract(24, 'hour').toISOString(), to: dayjs(endMs).toISOString() };
  }, [shift, startMs, endMs]);
  const aroundQ = useShiftsRange(busyRange.from, busyRange.to, open);

  const candidates = useMemo(() => (peopleQ.data ?? []).filter((p) => p.id !== me.id), [peopleQ.data, me.id]);
  const candidateIds = useMemo(() => candidates.map((p) => p.id), [candidates]);

  const conflictsQ = useQuery({
    queryKey: ['swap-candidate-conflicts', shift?.id, startIso, shift?.durationHours, candidateIds.join(',')],
    queryFn: () =>
      api.post<ConflictCheckResult>('/conflicts/check', {
        personIds: candidateIds,
        start: startIso,
        durationHours: shift?.durationHours ?? 0,
        includePending: false,
      } satisfies ConflictCheckInput),
    enabled: open && candidateIds.length > 0,
  });

  const flags = useMemo(() => {
    const m = new Map<string, CandidateFlags>();
    for (const p of candidates) m.set(p.id, { busy: false, timeOff: false, unavailable: [], requested: false });
    if (!shift) return m;
    for (const s of aroundQ.data ?? []) {
      if (s.id === shift.id) continue;
      const f = m.get(s.personId);
      if (!f) continue;
      const a = shiftStart(s).valueOf();
      const b = shiftEnd(s).valueOf();
      if (a < endMs && b > startMs) f.busy = true;
    }
    for (const t of conflictsQ.data?.timeOff ?? []) {
      const f = m.get(t.personId);
      if (f && t.status === 'approved') f.timeOff = true;
    }
    for (const u of conflictsQ.data?.unavailability ?? []) {
      const f = m.get(u.personId);
      if (f) f.unavailable.push(`${DAY_NAMES[u.dayOfWeek]}s ${clockLabel(u.startTime)} - ${clockLabel(u.endTime)}${u.reason ? ` (${u.reason})` : ''}`);
    }
    for (const s of swapsQ.mine) {
      if (s.shiftId === shift.id && s.fromPersonId === me.id && isActiveSwap(s)) {
        const f = m.get(s.toPersonId);
        if (f) f.requested = true;
      }
    }
    return m;
  }, [candidates, shift, aroundQ.data, conflictsQ.data, swapsQ.mine, me.id, startMs, endMs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter((p) => p.name.toLowerCase().includes(q) || (p.email ?? '').toLowerCase().includes(q));
  }, [candidates, search]);

  const send = useMutation({
    mutationFn: (input: CreateSwapInput) => api.post<SwapRequest>('/swaps', input),
    onSuccess: (s) => {
      toast.success('Swap request sent!');
      invalidate();
      onSent?.(s);
      onClose();
    },
    onError: (e) => toast.error(e),
  });

  const selectedPerson = selected ? candidates.find((p) => p.id === selected) : undefined;
  const selFlags = selected ? flags.get(selected) : undefined;
  const role = shift?.roleId != null ? roleMap.get(shift.roleId) : undefined;
  const ended = shift ? isEnded(shift) : false;

  const submit = () => {
    if (!shift || !selected || send.isPending) return;
    send.mutate({ shiftId: shift.id, toPersonId: selected });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Request Shift Swap"
      width={560}
      headerLeft={
        <button className="btn btn-ghost" onClick={onClose}>
          Cancel
        </button>
      }
      headerRight={
        <button className="btn btn-primary" disabled={!selected || send.isPending || ended} onClick={submit}>
          {send.isPending ? 'Sending...' : 'Submit'}
        </button>
      }
      bodyClassName="emp-swap-modal-body"
    >
      {shift && (
        <div className="col" style={{ gap: 16 }}>
          <ShiftSummaryCard shift={shift} role={role} />
          {ended && <div className="error-text">This shift has already ended and can't be swapped.</div>}

          <div>
            <label className="label">Select employee to swap to</label>
            <div className="emp-search">
              <Search size={16} color="#9CA3AF" />
              <input
                className="input"
                placeholder="Search by name or email..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search employees"
              />
            </div>
            <div className="emp-person-list">
              {peopleQ.isLoading ? (
                <Spinner />
              ) : filtered.length === 0 ? (
                <div className="small muted" style={{ padding: 12, textAlign: 'center' }}>
                  No employees found
                </div>
              ) : (
                filtered.map((p) => {
                  const f = flags.get(p.id);
                  const isSel = selected === p.id;
                  return (
                    <button
                      key={p.id}
                      className={`emp-person-row ${isSel ? 'selected' : ''}`}
                      disabled={f?.requested}
                      onClick={() => setSelected(isSel ? null : p.id)}
                      aria-pressed={isSel}
                    >
                      <div className="col" style={{ gap: 4, flex: 1, minWidth: 0, alignItems: 'flex-start' }}>
                        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                          <span className="semibold">{p.name}</span>
                          {f?.requested && <span className="grey-tag">Already requested</span>}
                          {f?.busy && <span className="grey-tag">Busy</span>}
                          {(f?.timeOff || (f?.unavailable.length ?? 0) > 0) && <span className="grey-tag">Unavailable</span>}
                        </div>
                        {p.email && <span className="xsmall muted">{p.email}</span>}
                        <RoleTags roleIds={p.roleIds} rolesById={roleMap} />
                      </div>
                      {isSel && <Check size={20} color="#2563EB" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {selectedPerson && selFlags && (selFlags.busy || selFlags.timeOff || selFlags.unavailable.length > 0) && (
            <div className="warn-box row" style={{ alignItems: 'flex-start' }}>
              <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
              <div className="col" style={{ gap: 4 }}>
                {selFlags.busy && <div>{selectedPerson.name} already has a shift during this time.</div>}
                {selFlags.timeOff && <div>{selectedPerson.name} has approved time off during this shift.</div>}
                {selFlags.unavailable.map((u) => (
                  <div key={u}>
                    {selectedPerson.name} is unavailable {u}.
                  </div>
                ))}
                <div>You can still send the request, but they may not be able to take this shift.</div>
              </div>
            </div>
          )}

          <div className="emp-how">
            <div className="semibold" style={{ marginBottom: 8 }}>
              How Shift Swaps Work
            </div>
            <ol className="emp-how-list">
              <li>Your swap request will be sent to the employee you are swapping with</li>
              <li>If they accept, the swap will be sent to the manager for approval</li>
              <li>If the manager approves, the swap will be completed</li>
            </ol>
          </div>
        </div>
      )}
    </Modal>
  );
}
