import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle, Clock, Hourglass, Shuffle, XCircle, type LucideIcon } from 'lucide-react';
import type { AcceptAndApproveInput, DecideInput, SwapRequest, SwapStatus } from '../../shared/types';
import { api } from '../api/client';
import { peopleById as toPeopleById, POLL, qk, usePeople } from '../api/queries';
import { useMe } from '../lib/currentPerson';
import { fmtDateTime, fmtShiftWhen, hoursCompact } from '../lib/time';
import { EmptyState, Spinner, StatusPill } from '../components/ui/bits';
import { useConfirm } from '../components/ui/Confirm';
import { useToast } from '../components/ui/Toast';
import { InfoRow, useInvalidate } from './components/common';
import './manager.css';

const STATUS: Record<SwapStatus, { label: string; color: string; icon: LucideIcon }> = {
  employee_pending: { label: 'Waiting on Employee', color: '#2563EB', icon: Hourglass },
  pending: { label: 'Waiting on Manager', color: '#F59E0B', icon: Clock },
  approved: { label: 'Approved', color: '#10B981', icon: CheckCircle },
  denied: { label: 'Denied by Manager', color: '#EF4444', icon: XCircle },
};

const MESSAGE_FIELD = { label: 'Message (optional):', placeholder: 'Enter a message for the employee...', maxLength: 500 };

export function ManagerSwapsPage() {
  const me = useMe();
  const toast = useToast();
  const confirm = useConfirm();
  const invalidate = useInvalidate();
  const peopleQ = usePeople();
  const people = useMemo(() => toPeopleById(peopleQ.data), [peopleQ.data]);
  const swapsQ = useQuery({
    queryKey: qk.swaps,
    queryFn: () => api.get<SwapRequest[]>('/swaps'),
    refetchInterval: POLL.list,
  });
  const [busyId, setBusyId] = useState<string | null>(null);

  const swaps = swapsQ.data ?? [];
  const pending = swaps.filter((s) => s.status === 'pending' || s.status === 'employee_pending');
  const approved = swaps.filter((s) => s.status === 'approved');
  const denied = swaps.filter((s) => s.status === 'denied');

  const nameOf = (id: string) => people.get(id)?.name ?? 'Former member';

  const run = async (swap: SwapRequest, fn: () => Promise<unknown>, success: string) => {
    setBusyId(swap.id);
    try {
      await fn();
      toast.success(success);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusyId(null);
      await invalidate(qk.swaps, qk.shifts, qk.badges, qk.notifications);
    }
  };

  const approve = async (s: SwapRequest) => {
    const from = nameOf(s.fromPersonId);
    const to = nameOf(s.toPersonId);
    const { confirmed, message } = await confirm({
      title: 'Approve Swap Request',
      message: `Approve ${from}'s request to give their shift on ${fmtShiftWhen(s.shift.startTime)} to ${to}? This will reassign the shift to the new employee.`,
      confirmText: 'Approve',
      color: '#10B981',
      withMessage: MESSAGE_FIELD,
    });
    if (!confirmed) return;
    const body: DecideInput = { action: 'approve', message: message || null };
    await run(s, () => api.post(`/swaps/${s.id}/decide`, body), 'Shift swap request approved - shift reassigned!');
  };

  const deny = async (s: SwapRequest) => {
    const from = nameOf(s.fromPersonId);
    const { confirmed, message } = await confirm({
      title: 'Deny Swap Request',
      message: `Deny ${from}'s swap request for the shift on ${fmtShiftWhen(s.shift.startTime)}? The shift will stay with ${from}.`,
      confirmText: 'Deny',
      color: '#EF4444',
      withMessage: MESSAGE_FIELD,
    });
    if (!confirmed) return;
    const body: DecideInput = { action: 'deny', message: message || null };
    await run(s, () => api.post(`/swaps/${s.id}/decide`, body), 'Shift swap request denied');
  };

  const decline = async (s: SwapRequest) => {
    const from = nameOf(s.fromPersonId);
    const { confirmed } = await confirm({
      title: 'Decline Swap Request',
      message: `Decline ${from}'s request to give you their shift on ${fmtShiftWhen(s.shift.startTime)}?`,
      confirmText: 'Decline',
      color: '#EF4444',
    });
    if (!confirmed) return;
    await run(s, () => api.post(`/swaps/${s.id}/decline`), 'Swap request declined');
  };

  const acceptAndApprove = async (s: SwapRequest) => {
    const from = nameOf(s.fromPersonId);
    const { confirmed, message } = await confirm({
      title: 'Accept & Approve',
      message: `Take ${from}'s shift on ${fmtShiftWhen(s.shift.startTime)}? This will reassign the shift to you.`,
      confirmText: 'Accept & Approve',
      color: '#10B981',
      withMessage: MESSAGE_FIELD,
    });
    if (!confirmed) return;
    const body: AcceptAndApproveInput = { message: message || null };
    await run(s, () => api.post(`/swaps/${s.id}/accept-and-approve`, body), 'Swap request accepted and approved successfully!');
  };

  const renderCard = (s: SwapRequest) => {
    const st = STATUS[s.status];
    const busy = busyId === s.id;
    const toLabel = s.toPersonId === me.id ? 'You' : nameOf(s.toPersonId);
    return (
      <div key={s.id} className="mg-request-card">
        <div className="mg-request-head">
          <div className="mg-request-title">
            {nameOf(s.fromPersonId)} → {toLabel}
          </div>
          <StatusPill color={st.color} label={st.label} icon={st.icon} />
        </div>
        <InfoRow label="Shift:">{fmtShiftWhen(s.shift.startTime)}</InfoRow>
        <InfoRow label="Duration:">{`${hoursCompact(s.shift.durationHours)} hours`}</InfoRow>
        <InfoRow label="Note:">{s.shift.description}</InfoRow>
        <InfoRow label="Manager Note:">{s.managerMessage}</InfoRow>
        <div className="mg-requested">Requested: {fmtDateTime(s.createdAt)}</div>
        {s.status === 'pending' && (
          <div className="mg-actions">
            <button className="btn btn-danger" disabled={busy} onClick={() => deny(s)}>
              Deny
            </button>
            <button className="btn btn-success" disabled={busy} onClick={() => approve(s)}>
              Approve
            </button>
          </div>
        )}
        {s.status === 'employee_pending' && s.toPersonId === me.id && (
          <div className="mg-actions">
            <button className="btn btn-danger" disabled={busy} onClick={() => decline(s)}>
              Decline
            </button>
            <button className="btn btn-success" disabled={busy} onClick={() => acceptAndApprove(s)}>
              Accept & Approve
            </button>
          </div>
        )}
      </div>
    );
  };

  if (swapsQ.isLoading) return <Spinner />;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="page-title">Shift Swaps</div>
          <div className="page-subtitle">Review shift swap requests between employees</div>
        </div>
      </div>
      {swapsQ.error && <div className="error-text" style={{ marginBottom: 16 }}>Could not load swap requests: {(swapsQ.error as Error).message}</div>}

      <div className="mg-section-title">Pending Requests ({pending.length})</div>
      {pending.length === 0 ? (
        <div className="card card-lg">
          <EmptyState icon={Shuffle} title="No Pending Shift Swap Requests" subtitle="Employee shift swap requests awaiting your approval will appear here" />
        </div>
      ) : (
        <div className="mg-swap-grid">{pending.map(renderCard)}</div>
      )}

      <div className="mg-section-title">Approved Requests ({approved.length})</div>
      {approved.length === 0 ? <div className="muted small">No approved requests</div> : <div className="mg-swap-grid">{approved.map(renderCard)}</div>}

      <div className="mg-section-title">Denied Requests ({denied.length})</div>
      {denied.length === 0 ? <div className="muted small">No denied requests</div> : <div className="mg-swap-grid">{denied.map(renderCard)}</div>}
    </div>
  );
}
