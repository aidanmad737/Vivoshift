import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Shuffle, Trash2 } from 'lucide-react';
import { api } from '../api/client';
import { peopleById, usePeople } from '../api/queries';
import { useMe } from '../lib/currentPerson';
import { fmtDate, fmtShiftWhen, shiftStart } from '../lib/time';
import { EmptyState, Spinner, StatusPill } from '../components/ui/bits';
import { useConfirm } from '../components/ui/Confirm';
import { useToast } from '../components/ui/Toast';
import type { OkResult, Shift, SwapRequest } from '../../shared/types';
import { PickShiftModal, RequestSwapModal } from './components/SwapModals';
import { SWAP_STATUS_META } from './components/swapMeta';
import { hoursLabel, isActiveSwap, useInvalidateSwaps, useMySwaps } from './components/hooks';
import './employee.css';

export function EmployeeSwapPage() {
  const swapsQ = useMySwaps();
  const [picking, setPicking] = useState(false);
  const [swapShift, setSwapShift] = useState<Shift | null>(null);

  const groups = useMemo(() => {
    const pending = swapsQ.mine.filter(isActiveSwap);
    const denied = swapsQ.mine.filter((s) => s.status === 'denied');
    const approved = swapsQ.mine.filter((s) => s.status === 'approved');
    return { pending, denied, approved };
  }, [swapsQ.mine]);

  return (
    <div className="page emp-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Shift Swaps</h1>
          <div className="page-subtitle">Hand one of your shifts to a coworker</div>
        </div>
      </div>

      <button className="btn btn-primary btn-lg emp-choose-btn" onClick={() => setPicking(true)}>
        <Shuffle size={18} /> Choose a Shift to Swap
      </button>

      {swapsQ.isLoading ? (
        <Spinner />
      ) : swapsQ.error ? (
        <div className="error-text">Could not load swap requests. {swapsQ.error.message}</div>
      ) : (
        <div className="col" style={{ gap: 12 }}>
          <div className="emp-divider emp-divider-plain">Pending ({groups.pending.length})</div>
          {groups.pending.length === 0 ? (
            <div className="card card-lg">
              <EmptyState icon={Shuffle} title="No pending requests" subtitle="Choose a shift above to request a swap" />
            </div>
          ) : (
            <div className="card-grid">
              {groups.pending.map((s) => (
                <SwapCard key={s.id} swap={s} />
              ))}
            </div>
          )}
          {groups.denied.length > 0 && (
            <>
              <div className="emp-divider emp-divider-plain">Denied ({groups.denied.length})</div>
              <div className="card-grid">
                {groups.denied.map((s) => (
                  <SwapCard key={s.id} swap={s} />
                ))}
              </div>
            </>
          )}
          {groups.approved.length > 0 && (
            <>
              <div className="emp-divider emp-divider-plain">Approved ({groups.approved.length})</div>
              <div className="card-grid">
                {groups.approved.map((s) => (
                  <SwapCard key={s.id} swap={s} />
                ))}
              </div>
            </>
          )}
        </div>
      )}

      <PickShiftModal
        open={picking}
        onClose={() => setPicking(false)}
        onPick={(s) => {
          setPicking(false);
          setSwapShift(s);
        }}
      />
      <RequestSwapModal shift={swapShift} onClose={() => setSwapShift(null)} />
    </div>
  );
}

function SwapCard({ swap }: { swap: SwapRequest }) {
  const me = useMe();
  const toast = useToast();
  const confirm = useConfirm();
  const invalidate = useInvalidateSwaps();
  const peopleQ = usePeople();
  const personMap = peopleById(peopleQ.data);
  const meta = SWAP_STATUS_META[swap.status];
  const incoming = swap.toPersonId === me.id;
  const fromName = personMap.get(swap.fromPersonId)?.name ?? 'Former member';
  const toName = personMap.get(swap.toPersonId)?.name ?? 'Former member';
  const title = incoming ? `${fromName} → You` : `You → ${toName}`;
  const decided = swap.status === 'approved' || swap.status === 'denied';

  const accept = useMutation({
    mutationFn: () => api.post<SwapRequest>(`/swaps/${swap.id}/accept`),
    onSuccess: () => {
      toast.success('Swap accepted! Waiting for manager approval.');
      invalidate();
    },
    onError: (e) => toast.error(e),
  });
  const decline = useMutation({
    mutationFn: () => api.post<OkResult>(`/swaps/${swap.id}/decline`),
    onSuccess: () => {
      toast.success('Swap request declined');
      invalidate();
    },
    onError: (e) => toast.error(e),
  });
  const cancel = useMutation({
    mutationFn: () => api.post<OkResult>(`/swaps/${swap.id}/cancel`),
    onSuccess: () => {
      toast.success('Swap request cancelled');
      invalidate();
    },
    onError: (e) => toast.error(e),
  });
  const busy = accept.isPending || decline.isPending || cancel.isPending;

  const onDecline = async () => {
    const { confirmed } = await confirm({
      title: 'Decline Swap Request?',
      message: `Are you sure you want to decline ${fromName}'s shift swap request?`,
      confirmText: 'Decline',
      cancelText: 'Cancel',
    });
    if (confirmed) decline.mutate();
  };
  const onCancel = async () => {
    const { confirmed } = await confirm({
      title: 'Cancel Swap Request?',
      message: 'Are you sure you want to cancel this shift swap request? This action cannot be undone.',
      confirmText: 'Yes, Cancel',
      cancelText: 'No, Keep It',
    });
    if (confirmed) cancel.mutate();
  };

  return (
    <div className="card card-lg emp-swap-card" style={{ borderLeft: `4px solid ${meta.color}` }}>
      <div className="row" style={{ alignItems: 'flex-start', gap: 8 }}>
        <div className="emp-swap-title">{title}</div>
        <StatusPill color={meta.color} label={meta.label} />
        {!incoming && isActiveSwap(swap) && (
          <button className="icon-btn danger" onClick={onCancel} disabled={busy} aria-label="Cancel swap request">
            <Trash2 size={18} />
          </button>
        )}
      </div>
      <div className="emp-kvs">
        <div className="small">
          <span className="muted">Shift:</span> {fmtShiftWhen(shiftStart(swap.shift))}
        </div>
        <div className="small">
          <span className="muted">Duration:</span> {hoursLabel(swap.shift.durationHours)}
        </div>
        {swap.shift.description && (
          <div className="small emp-pre">
            <span className="muted">Note:</span> {swap.shift.description}
          </div>
        )}
        {decided && swap.managerMessage && (
          <div className="small emp-pre">
            <span className="muted">Manager Note:</span> {swap.managerMessage}
          </div>
        )}
        <div className="xsmall tertiary">Requested: {fmtDate(swap.createdAt)}</div>
      </div>
      {incoming && swap.status === 'employee_pending' && (
        <div className="emp-swap-actions">
          <button className="btn btn-grey" onClick={onDecline} disabled={busy}>
            Decline
          </button>
          <button className="btn btn-primary" onClick={() => accept.mutate()} disabled={busy}>
            {accept.isPending ? 'Accepting...' : 'Accept'}
          </button>
        </div>
      )}
    </div>
  );
}
