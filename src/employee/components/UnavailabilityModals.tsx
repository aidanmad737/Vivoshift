import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { api } from '../../api/client';
import { qk } from '../../api/queries';
import { useMe } from '../../lib/currentPerson';
import { DAY_NAMES, MON_FIRST } from '../../lib/time';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import type { CreateUnavailabilityInput, Unavailability, UpdateUnavailabilityInput } from '../../../shared/types';

const PRESETS: { label: string; start: string; end: string }[] = [
  { label: 'All Day', start: '00:00', end: '23:59' },
  { label: 'Morning', start: '00:00', end: '12:00' },
  { label: 'Night', start: '17:00', end: '23:59' },
];

function TimeRangeFields({ start, end, onChange }: { start: string; end: string; onChange: (start: string, end: string) => void }) {
  return (
    <>
      <div className="field">
        <label className="label">Presets</label>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          {PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              className={`chip ${start === p.start && end === p.end ? 'active' : ''}`}
              onClick={() => onChange(p.start, p.end)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <div className="emp-dt-row field">
        <div style={{ flex: 1 }}>
          <label className="label">Start</label>
          <input type="time" className="input" value={start} onChange={(e) => onChange(e.target.value, end)} aria-label="Start time" />
        </div>
        <div style={{ flex: 1 }}>
          <label className="label">End</label>
          <input type="time" className="input" value={end} onChange={(e) => onChange(start, e.target.value)} aria-label="End time" />
        </div>
      </div>
    </>
  );
}

const rangeOk = (start: string, end: string) => !!start && !!end && start < end;

export function AddUnavailabilityModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const me = useMe();
  const toast = useToast();
  const qc = useQueryClient();
  const [days, setDays] = useState<number[]>([1]);
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('17:00');
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (open) {
      setDays([1]);
      setStart('09:00');
      setEnd('17:00');
      setReason('');
    }
  }, [open]);

  const save = useMutation({
    mutationFn: (input: CreateUnavailabilityInput) => api.post<Unavailability[]>('/unavailability', input),
    onSuccess: (rows) => {
      if (rows.length === 0) toast.info('That unavailability is already set for the selected day(s).');
      else toast.success(`Unavailability added for ${rows.length} day(s)`);
      qc.invalidateQueries({ queryKey: qk.unavailability });
      onClose();
    },
    onError: (e) => toast.error(e),
  });

  const toggleDay = (d: number) => setDays((xs) => (xs.includes(d) ? xs.filter((x) => x !== d) : [...xs, d]));
  const timeOk = rangeOk(start, end);
  const canSave = days.length > 0 && timeOk && !save.isPending;

  const onSave = () => {
    if (!canSave) return;
    save.mutate({
      personId: me.id,
      daysOfWeek: [...days].sort((a, b) => a - b),
      startTime: start,
      endTime: end,
      reason: reason.trim() || null,
    });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add Unavailability"
      width={520}
      footer={
        <>
          <button className="btn btn-grey" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={onSave} disabled={!canSave}>
            {save.isPending ? 'Saving...' : 'Add Unavailability'}
          </button>
        </>
      }
    >
      <div className="field">
        <label className="label">Days of Week</label>
        <div className="row" style={{ flexWrap: 'wrap', marginBottom: 8 }}>
          <button type="button" className="chip" onClick={() => setDays([0, 1, 2, 3, 4, 5, 6])}>
            All Days
          </button>
          <button type="button" className="chip" onClick={() => setDays([1, 2, 3, 4, 5])}>
            Weekdays
          </button>
          <button type="button" className="chip" onClick={() => setDays([0, 6])}>
            Weekends
          </button>
        </div>
        <div className="emp-day-checks">
          {MON_FIRST.map((d) => (
            <label key={d} className="check-row">
              <input type="checkbox" checked={days.includes(d)} onChange={() => toggleDay(d)} />
              <span>{DAY_NAMES[d]}</span>
            </label>
          ))}
        </div>
        {days.length === 0 && <div className="help" style={{ color: '#991B1B' }}>Select at least one day.</div>}
      </div>
      <TimeRangeFields
        start={start}
        end={end}
        onChange={(s, e) => {
          setStart(s);
          setEnd(e);
        }}
      />
      {!timeOk && (
        <div className="error-text" style={{ marginBottom: 16 }}>
          End time must be after start time
        </div>
      )}
      <div className="field">
        <label className="label">Reason (Optional)</label>
        <input className="input" maxLength={200} placeholder="e.g. Class, Second job" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <div className="info-box row" style={{ alignItems: 'flex-start' }}>
        <Info size={16} style={{ flexShrink: 0, marginTop: 2 }} />
        <span>You will be marked as unavailable during this weekly recurring time period.</span>
      </div>
    </Modal>
  );
}

export function EditUnavailabilityModal({ item, onClose }: { item: Unavailability | null; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('17:00');
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (item) {
      setStart(item.startTime);
      setEnd(item.endTime);
      setReason(item.reason ?? '');
    }
  }, [item]);

  const save = useMutation({
    mutationFn: (input: UpdateUnavailabilityInput) => api.patch<Unavailability>(`/unavailability/${item?.id}`, input),
    onSuccess: () => {
      toast.success('Unavailability updated');
      qc.invalidateQueries({ queryKey: qk.unavailability });
      onClose();
    },
    onError: (e) => toast.error(e),
  });

  const timeOk = rangeOk(start, end);
  const canSave = !!item && timeOk && !save.isPending;

  return (
    <Modal
      open={!!item}
      onClose={onClose}
      title={item ? `Edit Unavailability - ${DAY_NAMES[item.dayOfWeek]}s` : 'Edit Unavailability'}
      width={480}
      footer={
        <>
          <button className="btn btn-grey" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={!canSave}
            onClick={() => canSave && save.mutate({ startTime: start, endTime: end, reason: reason.trim() || null })}
          >
            {save.isPending ? 'Saving...' : 'Save Changes'}
          </button>
        </>
      }
    >
      <TimeRangeFields
        start={start}
        end={end}
        onChange={(s, e) => {
          setStart(s);
          setEnd(e);
        }}
      />
      {!timeOk && (
        <div className="error-text" style={{ marginBottom: 16 }}>
          End time must be after start time
        </div>
      )}
      <div className="field">
        <label className="label">Reason (Optional)</label>
        <input className="input" maxLength={200} placeholder="e.g. Class, Second job" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
    </Modal>
  );
}
