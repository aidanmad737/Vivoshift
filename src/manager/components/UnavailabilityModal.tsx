import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarX, Plus, Trash2 } from 'lucide-react';
import type { CreateUnavailabilityInput, Person, Unavailability } from '../../../shared/types';
import { api } from '../../api/client';
import { qk } from '../../api/queries';
import { clockLabel, DAY_NAMES, MON_FIRST } from '../../lib/time';
import { Modal } from '../../components/ui/Modal';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';
import { DayChips, EmptyState, Spinner } from '../../components/ui/bits';
import { toMinutes } from './common';

export function sortUnavailability(list: Unavailability[]): Unavailability[] {
  return [...list].sort(
    (a, b) => MON_FIRST.indexOf(a.dayOfWeek) - MON_FIRST.indexOf(b.dayOfWeek) || a.startTime.localeCompare(b.startTime),
  );
}

/** "Unavailability - {name}": list, add (one row per day) and delete weekly unavailability. */
export function UnavailabilityModal({ person, onClose }: { person: Person; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const listQ = useQuery({
    queryKey: qk.unavailabilityFor(person.id),
    queryFn: () => api.get<Unavailability[]>(`/unavailability?personId=${encodeURIComponent(person.id)}`),
  });
  const [adding, setAdding] = useState(false);
  const [days, setDays] = useState<number[]>([1]);
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('17:00');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const refresh = () => qc.invalidateQueries({ queryKey: qk.unavailability });

  const resetForm = () => {
    setDays([1]);
    setStart('09:00');
    setEnd('17:00');
    setReason('');
    setError(null);
  };

  const add = async () => {
    if (!days.length) return setError('Please select at least one day.');
    if (!start || !end) return setError('Please enter a start and end time.');
    if (toMinutes(end) <= toMinutes(start)) return setError('End time must be after start time.');
    setError(null);
    setSaving(true);
    try {
      const body: CreateUnavailabilityInput = { personId: person.id, daysOfWeek: days, startTime: start, endTime: end, reason: reason.trim() || null };
      await api.post<Unavailability[]>('/unavailability', body);
      toast.success(`Unavailability added for ${days.length} day(s)`);
      resetForm();
      setAdding(false);
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
      await refresh();
    }
  };

  const remove = async (u: Unavailability) => {
    const { confirmed } = await confirm({
      title: 'Delete Unavailability',
      message: `Remove ${person.name}'s unavailability on ${DAY_NAMES[u.dayOfWeek]}s, ${clockLabel(u.startTime)} - ${clockLabel(u.endTime)}?`,
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    try {
      await api.del(`/unavailability/${u.id}`);
      toast.success('Unavailability removed');
    } catch (e) {
      toast.error(e);
    } finally {
      await refresh();
    }
  };

  const list = sortUnavailability(listQ.data ?? []);

  return (
    <Modal
      open
      onClose={onClose}
      title={`Unavailability - ${person.name}`}
      width={560}
      footer={
        <button className="btn btn-primary" onClick={onClose}>
          Done
        </button>
      }
    >
      {!adding ? (
        <div style={{ marginBottom: 16 }}>
          <button className="btn btn-secondary" onClick={() => setAdding(true)}>
            <Plus size={16} /> Add Period
          </button>
        </div>
      ) : (
        <div className="mg-add-form">
          <div className="field">
            <label className="label">Days of Week</label>
            <DayChips value={days} onChange={setDays} shortcuts />
          </div>
          <div className="mg-two field">
            <div>
              <label className="label" htmlFor="mg-unav-start">
                Start
              </label>
              <input id="mg-unav-start" type="time" className="input" value={start} onChange={(e) => setStart(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="mg-unav-end">
                End
              </label>
              <input id="mg-unav-end" type="time" className="input" value={end} onChange={(e) => setEnd(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label className="label" htmlFor="mg-unav-reason">
              Reason (optional)
            </label>
            <input id="mg-unav-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g., Class" />
          </div>
          {error && (
            <div className="error-text" style={{ marginBottom: 12 }}>
              {error}
            </div>
          )}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              className="btn btn-grey"
              onClick={() => {
                resetForm();
                setAdding(false);
              }}
            >
              Cancel
            </button>
            <button className="btn btn-primary" onClick={add} disabled={saving}>
              {saving ? 'Saving...' : 'Add'}
            </button>
          </div>
        </div>
      )}

      {listQ.isLoading ? (
        <Spinner />
      ) : list.length === 0 ? (
        <EmptyState icon={CalendarX} title="No unavailability periods set" subtitle={`${person.name} is available any time.`} />
      ) : (
        list.map((u) => (
          <div key={u.id} className="mg-unav-item">
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="mg-unav-day">{DAY_NAMES[u.dayOfWeek]}s</div>
              <div className="mg-unav-time">
                {clockLabel(u.startTime)} - {clockLabel(u.endTime)}
              </div>
              {u.reason && <div className="mg-unav-time muted">{u.reason}</div>}
              <div className="mg-unav-meta">Added by {u.createdByManager ? 'manager' : 'employee'}</div>
            </div>
            <button className="icon-btn danger" aria-label="Delete unavailability" onClick={() => remove(u)}>
              <Trash2 size={16} />
            </button>
          </div>
        ))
      )}
    </Modal>
  );
}
