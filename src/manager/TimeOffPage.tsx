import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle, ChevronDown, ChevronRight, Clock, XCircle, type LucideIcon } from 'lucide-react';
import type { DecideInput, Shift, TimeOffRequest, TimeOffStatus } from '../../shared/types';
import { api } from '../api/client';
import { peopleById as toPeopleById, POLL, qk, rolesById as toRolesById, usePeople, useRoles, useShiftsRange } from '../api/queries';
import { fmtDateTime, fmtShortDate, fmtTime, shiftEnd } from '../lib/time';
import { EmptyState, RoleTag, Spinner, StatusPill } from '../components/ui/bits';
import { useConfirm } from '../components/ui/Confirm';
import { useToast } from '../components/ui/Toast';
import { InfoRow, useInvalidate } from './components/common';
import './manager.css';

const STATUS: Record<TimeOffStatus, { label: string; color: string; icon: LucideIcon }> = {
  pending: { label: 'Pending', color: '#F59E0B', icon: Clock },
  approved: { label: 'Approved', color: '#10B981', icon: CheckCircle },
  denied: { label: 'Denied', color: '#EF4444', icon: XCircle },
};

const MESSAGE_FIELD = { label: 'Message (optional):', placeholder: 'Enter a message for the employee...', maxLength: 500 };
const DAY_MS = 24 * 3600_000;

export function ManagerTimeOffPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const invalidate = useInvalidate();
  const peopleQ = usePeople();
  const rolesQ = useRoles();
  const people = useMemo(() => toPeopleById(peopleQ.data), [peopleQ.data]);
  const roles = useMemo(() => toRolesById(rolesQ.data), [rolesQ.data]);
  const timeOffQ = useQuery({
    queryKey: qk.timeOff,
    queryFn: () => api.get<TimeOffRequest[]>('/time-off'),
    refetchInterval: POLL.list,
  });
  const [showPast, setShowPast] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const all = timeOffQ.data ?? [];
  const now = Date.now();
  const pending = all.filter((r) => r.status === 'pending');
  const upcoming = all
    .filter((r) => r.status === 'approved' && new Date(r.endTime).getTime() > now)
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
  const past = all
    .filter((r) => r.status === 'approved' && new Date(r.endTime).getTime() <= now)
    .sort((a, b) => b.startTime.localeCompare(a.startTime));
  const denied = all.filter((r) => r.status === 'denied');

  // Shifts covering the span of every pending request (one day earlier to catch shifts that started before).
  const span = useMemo(() => {
    if (!pending.length) return null;
    const minStart = Math.min(...pending.map((r) => new Date(r.startTime).getTime()));
    const maxEnd = Math.max(...pending.map((r) => new Date(r.endTime).getTime()));
    return { from: new Date(minStart - DAY_MS).toISOString(), to: new Date(maxEnd).toISOString() };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending.map((r) => `${r.id}:${r.startTime}:${r.endTime}`).join('|')]);
  const shiftsQ = useShiftsRange(span?.from ?? '', span?.to ?? '', !!span);

  const conflictsFor = (r: TimeOffRequest): Shift[] => {
    const s = new Date(r.startTime).getTime();
    const e = new Date(r.endTime).getTime();
    return (shiftsQ.data ?? [])
      .filter((sh) => sh.personId === r.personId && new Date(sh.startTime).getTime() < e && shiftEnd(sh).valueOf() > s)
      .sort((a, b) => a.startTime.localeCompare(b.startTime));
  };

  const nameOf = (id: string) => people.get(id)?.name ?? 'Former member';

  const decide = async (r: TimeOffRequest, action: DecideInput['action']) => {
    const name = nameOf(r.personId);
    const range = `${fmtDateTime(r.startTime)} to ${fmtDateTime(r.endTime)}`;
    const { confirmed, message } = await confirm(
      action === 'approve'
        ? {
            title: 'Approve Time Off',
            message: `Approve ${name}'s time off from ${range}?`,
            confirmText: 'Approve',
            color: '#10B981',
            withMessage: MESSAGE_FIELD,
          }
        : {
            title: 'Deny Time Off',
            message: `Deny ${name}'s time off request from ${range}?`,
            confirmText: 'Deny',
            color: '#EF4444',
            withMessage: MESSAGE_FIELD,
          },
    );
    if (!confirmed) return;
    setBusyId(r.id);
    try {
      const body: DecideInput = { action, message: message || null };
      await api.post<TimeOffRequest>(`/time-off/${r.id}/decide`, body);
      toast.success(action === 'approve' ? 'Time off request approved' : 'Time off request denied');
    } catch (e) {
      toast.error(e);
    } finally {
      setBusyId(null);
      await invalidate(qk.timeOff, qk.badges, qk.notifications);
    }
  };

  const renderCard = (r: TimeOffRequest) => {
    const st = STATUS[r.status];
    const conflicts = r.status === 'pending' ? conflictsFor(r) : [];
    const busy = busyId === r.id;
    return (
      <div key={r.id} className="mg-request-card">
        <div className="mg-request-head">
          <div className="mg-request-title">{nameOf(r.personId)}</div>
          <StatusPill color={st.color} label={st.label} icon={st.icon} />
        </div>
        <InfoRow label="Start:">{fmtDateTime(r.startTime)}</InfoRow>
        <InfoRow label="End:">{fmtDateTime(r.endTime)}</InfoRow>
        <InfoRow label="Reason:">{r.reason}</InfoRow>
        <InfoRow label="Manager Note:">{r.managerMessage}</InfoRow>
        <div className="mg-requested">Requested: {fmtDateTime(r.createdAt)}</div>
        {conflicts.length > 0 && (
          <div className="mg-conflict-box">
            <div className="semibold">⚠ Conflicts with {conflicts.length} scheduled shift(s)</div>
            <ul>
              {conflicts.map((sh) => {
                const role = sh.roleId != null ? roles.get(sh.roleId) : undefined;
                return (
                  <li key={sh.id}>
                    {fmtShortDate(sh.startTime)} • {fmtTime(sh.startTime)} - {fmtTime(shiftEnd(sh))}
                    {role && (
                      <>
                        {' '}
                        <RoleTag role={role} />
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {r.status === 'pending' && (
          <div className="mg-actions">
            <button className="btn btn-danger" disabled={busy} onClick={() => decide(r, 'deny')}>
              Deny
            </button>
            <button className="btn btn-success" disabled={busy} onClick={() => decide(r, 'approve')}>
              Approve
            </button>
          </div>
        )}
      </div>
    );
  };

  if (timeOffQ.isLoading) return <Spinner />;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="page-title">Time Off</div>
          <div className="page-subtitle">Review and manage employee time off requests</div>
        </div>
      </div>
      {timeOffQ.error && <div className="error-text" style={{ marginBottom: 16 }}>Could not load time off requests: {(timeOffQ.error as Error).message}</div>}

      <div className="mg-section-title">Pending Requests ({pending.length})</div>
      {pending.length === 0 ? (
        <div className="card card-lg">
          <EmptyState icon={Clock} title="No pending requests" subtitle="Time off requests awaiting your approval will appear here" />
        </div>
      ) : (
        <div className="mg-swap-grid">{pending.map(renderCard)}</div>
      )}

      <div className="mg-section-title">Upcoming Approved Time Off ({upcoming.length})</div>
      {upcoming.length === 0 ? (
        <div className="muted small">No upcoming approved time off</div>
      ) : (
        <div className="mg-swap-grid">{upcoming.map(renderCard)}</div>
      )}

      <div className="mg-section-title">
        <button className="mg-section-toggle" onClick={() => setShowPast((v) => !v)} aria-expanded={showPast}>
          {showPast ? <ChevronDown size={20} /> : <ChevronRight size={20} />}
          Past Approved ({past.length})
        </button>
      </div>
      {showPast && (past.length === 0 ? <div className="muted small">No past approved time off</div> : <div className="mg-swap-grid">{past.map(renderCard)}</div>)}

      <div className="mg-section-title">Denied Requests ({denied.length})</div>
      {denied.length === 0 ? <div className="muted small">No denied requests</div> : <div className="mg-swap-grid">{denied.map(renderCard)}</div>}
    </div>
  );
}
