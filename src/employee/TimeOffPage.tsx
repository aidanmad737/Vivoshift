import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarOff, CheckCircle, Clock, Pencil, Plus, Trash2, XCircle, type LucideIcon } from 'lucide-react';
import { api } from '../api/client';
import { qk } from '../api/queries';
import { clockLabel, DAY_NAMES, fmtDate, fmtDateTime, MON_FIRST } from '../lib/time';
import { EmptyState, Segmented, Spinner, StatusPill } from '../components/ui/bits';
import { useConfirm } from '../components/ui/Confirm';
import { useToast } from '../components/ui/Toast';
import type { OkResult, TimeOffRequest, TimeOffStatus, Unavailability } from '../../shared/types';
import { TimeOffRequestModal } from './components/TimeOffRequestModal';
import { AddUnavailabilityModal, EditUnavailabilityModal } from './components/UnavailabilityModals';
import { useMyTimeOff, useMyUnavailability } from './components/hooks';
import './employee.css';

type Tab = 'timeoff' | 'unavailability';

const STATUS_META: Record<TimeOffStatus, { label: string; color: string; icon: LucideIcon }> = {
  pending: { label: 'Pending', color: '#F59E0B', icon: Clock },
  approved: { label: 'Approved', color: '#10B981', icon: CheckCircle },
  denied: { label: 'Denied', color: '#EF4444', icon: XCircle },
};

export function EmployeeTimeOffPage() {
  const [tab, setTab] = useState<Tab>('timeoff');
  return (
    <div className="page emp-page">
      <div className="page-header">
        <h1 className="page-title">Time Off</h1>
        <div className="spacer" />
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          options={[
            { value: 'timeoff', label: 'Time Off' },
            { value: 'unavailability', label: 'My Unavailability' },
          ]}
        />
      </div>
      {tab === 'timeoff' ? <TimeOffTab /> : <UnavailabilityTab />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Time Off
// ---------------------------------------------------------------------------

const SECTIONS: { status: TimeOffStatus; title: string; emptyTitle: string; emptySub: string }[] = [
  { status: 'pending', title: 'Pending', emptyTitle: 'No pending requests', emptySub: 'Your pending requests will appear here' },
  { status: 'denied', title: 'Denied', emptyTitle: 'No denied requests', emptySub: 'Denied requests will appear here' },
  { status: 'approved', title: 'Approved', emptyTitle: 'No approved time off', emptySub: "Once your requests are approved, they'll appear here" },
];

function TimeOffTab() {
  const q = useMyTimeOff();
  const [open, setOpen] = useState(false);

  const byStatus = useMemo(() => {
    const m: Record<TimeOffStatus, TimeOffRequest[]> = { pending: [], approved: [], denied: [] };
    for (const t of q.mine) m[t.status].push(t);
    // Pending/approved read best in date order; denied newest first (server order).
    m.pending.sort((a, b) => a.startTime.localeCompare(b.startTime));
    m.approved.sort((a, b) => b.startTime.localeCompare(a.startTime));
    return m;
  }, [q.mine]);

  return (
    <div className="col" style={{ gap: 12 }}>
      <div>
        <button className="btn btn-primary btn-lg" onClick={() => setOpen(true)}>
          <Plus size={18} /> Request New Time Off
        </button>
      </div>
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <div className="error-text">Could not load time off requests. {q.error.message}</div>
      ) : (
        SECTIONS.map((sec) => {
          const list = byStatus[sec.status];
          return (
            <section key={sec.status} className="col" style={{ gap: 12 }}>
              <div className="emp-divider emp-divider-plain">
                {sec.title} ({list.length})
              </div>
              {list.length === 0 ? (
                <div className="card card-lg">
                  <EmptyState title={sec.emptyTitle} subtitle={sec.emptySub} />
                </div>
              ) : (
                <div className="card-grid">
                  {list.map((t) => (
                    <TimeOffCard key={t.id} item={t} />
                  ))}
                </div>
              )}
            </section>
          );
        })
      )}
      <TimeOffRequestModal open={open} onClose={() => setOpen(false)} />
    </div>
  );
}

function TimeOffCard({ item }: { item: TimeOffRequest }) {
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const meta = STATUS_META[item.status];
  const del = useMutation({
    mutationFn: () => api.del<OkResult>(`/time-off/${item.id}`),
    onSuccess: () => {
      toast.success('Request deleted successfully');
      qc.invalidateQueries({ queryKey: qk.timeOff });
      qc.invalidateQueries({ queryKey: qk.badges });
    },
    onError: (e) => toast.error(e),
  });
  const onDelete = async () => {
    const { confirmed } = await confirm({
      title: 'Delete Request',
      message: 'Are you sure you want to delete this time off request?',
      confirmText: 'Delete',
    });
    if (confirmed) del.mutate();
  };
  return (
    <div className="card card-lg emp-to-card" style={{ borderLeft: `4px solid ${meta.color}` }}>
      <div className="row" style={{ alignItems: 'flex-start', gap: 8 }}>
        <div className="emp-swap-title emp-pre">{item.reason?.trim() || 'Time Off Request'}</div>
        <StatusPill color={meta.color} label={meta.label} icon={meta.icon} />
        <button className="icon-btn danger" onClick={onDelete} disabled={del.isPending} aria-label="Delete request">
          <Trash2 size={18} />
        </button>
      </div>
      <div className="emp-kvs">
        <div className="small">
          <span className="muted">Start:</span> {fmtDateTime(item.startTime)}
        </div>
        <div className="small">
          <span className="muted">End:</span> {fmtDateTime(item.endTime)}
        </div>
        {item.managerMessage && (
          <div className="small emp-pre">
            <span className="muted">Manager Note:</span> {item.managerMessage}
          </div>
        )}
        <div className="xsmall tertiary">Requested: {fmtDate(item.createdAt)}</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// My Unavailability
// ---------------------------------------------------------------------------

function UnavailabilityTab() {
  const q = useMyUnavailability();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Unavailability | null>(null);

  const rows = useMemo(
    () =>
      [...(q.data ?? [])].sort(
        (a, b) => MON_FIRST.indexOf(a.dayOfWeek) - MON_FIRST.indexOf(b.dayOfWeek) || a.startTime.localeCompare(b.startTime),
      ),
    [q.data],
  );

  const del = useMutation({
    mutationFn: (id: string) => api.del<OkResult>(`/unavailability/${id}`),
    onSuccess: () => {
      toast.success('Unavailability removed');
      qc.invalidateQueries({ queryKey: qk.unavailability });
    },
    onError: (e) => toast.error(e),
  });

  const onDelete = async (u: Unavailability) => {
    const { confirmed } = await confirm({
      title: 'Remove Unavailability',
      message: `Are you sure you want to remove your unavailability on ${DAY_NAMES[u.dayOfWeek]}s, ${clockLabel(u.startTime)} - ${clockLabel(u.endTime)}?`,
      confirmText: 'Remove',
    });
    if (confirmed) del.mutate(u.id);
  };

  return (
    <div className="col" style={{ gap: 12 }}>
      <div>
        <button className="btn btn-primary btn-lg" onClick={() => setAdding(true)}>
          <Plus size={18} /> Add Unavailability
        </button>
      </div>
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <div className="error-text">Could not load unavailability. {q.error.message}</div>
      ) : rows.length === 0 ? (
        <div className="card card-lg">
          <EmptyState icon={CalendarOff} title="No unavailability periods set" subtitle="Add times when you're not available to work" />
        </div>
      ) : (
        <div className="card card-lg emp-unav-list">
          {rows.map((u) => (
            <div key={u.id} className="emp-unav-row">
              <div className="col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                <div className="semibold">{DAY_NAMES[u.dayOfWeek]}s</div>
                <div className="small">
                  {clockLabel(u.startTime)} - {clockLabel(u.endTime)}
                </div>
                {u.reason && <div className="small muted emp-pre">{u.reason}</div>}
                <div className="xsmall tertiary">{u.createdByManager ? 'Added by manager' : 'Added by you'}</div>
              </div>
              <button className="icon-btn" onClick={() => setEditing(u)} aria-label="Edit unavailability">
                <Pencil size={18} />
              </button>
              <button className="icon-btn danger" onClick={() => onDelete(u)} disabled={del.isPending} aria-label="Delete unavailability">
                <Trash2 size={18} />
              </button>
            </div>
          ))}
        </div>
      )}
      <AddUnavailabilityModal open={adding} onClose={() => setAdding(false)} />
      <EditUnavailabilityModal item={editing} onClose={() => setEditing(null)} />
    </div>
  );
}
