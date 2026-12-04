import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { api } from '../../api/client';
import { qk } from '../../api/queries';
import { atTime, dateKey, hoursCompact } from '../../lib/time';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import type { CreateTimeOffInput, TimeOffRequest } from '../../../shared/types';

interface Form {
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
}

const toMs = (date: string, time: string) => atTime(date, time).valueOf();
const split = (ms: number): { date: string; time: string } => {
  const d = new Date(ms);
  return { date: dateKey(d), time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` };
};
const valid = (f: Form) => !!(f.startDate && f.startTime && f.endDate && f.endTime);

/**
 * Applies the auto-adjust rules after the START changed (prev = form before the change):
 * - same day and end <= start -> end = start + 1h;
 * - otherwise, moving the start past the end moves the end with it (same duration).
 */
function adjustAfterStart(prev: Form, next: Form): Form {
  if (!valid(next)) return next;
  let out = next;
  const s = toMs(next.startDate, next.startTime);
  const e = toMs(next.endDate, next.endTime);
  if (s >= e && next.startDate !== next.endDate && valid(prev)) {
    const prevDur = toMs(prev.endDate, prev.endTime) - toMs(prev.startDate, prev.startTime);
    if (prevDur > 0) {
      const n = split(s + prevDur);
      out = { ...out, endDate: n.date, endTime: n.time };
    }
  }
  return sameDayFix(out);
}

function sameDayFix(f: Form): Form {
  if (!valid(f) || f.startDate !== f.endDate) return f;
  const s = toMs(f.startDate, f.startTime);
  const e = toMs(f.endDate, f.endTime);
  if (e > s) return f;
  const n = split(s + 3600_000);
  return { ...f, endDate: n.date, endTime: n.time };
}

function durationText(ms: number): string {
  const totalMin = Math.round(ms / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = (totalMin - days * 1440) / 60;
  const h = hoursCompact(hours);
  return `${days} ${days === 1 ? 'day' : 'days'} ${h} ${hours === 1 ? 'hour' : 'hours'}`;
}

const defaults = (): Form => {
  const today = dateKey(new Date());
  return { startDate: today, startTime: '09:00', endDate: today, endTime: '17:00' };
};

export function TimeOffRequestModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [form, setForm] = useState<Form>(defaults);
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (open) {
      setForm(defaults());
      setReason('');
    }
  }, [open]);

  const startMs = valid(form) ? toMs(form.startDate, form.startTime) : NaN;
  const endMs = valid(form) ? toMs(form.endDate, form.endTime) : NaN;
  const ok = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs;
  const showRangeError = valid(form) && !ok;
  const duration = useMemo(() => (ok ? durationText(endMs - startMs) : null), [ok, startMs, endMs]);

  const setStart = (patch: Partial<Pick<Form, 'startDate' | 'startTime'>>) => setForm((prev) => adjustAfterStart(prev, { ...prev, ...patch }));
  const setEndDate = (endDate: string) => setForm((prev) => sameDayFix({ ...prev, endDate }));
  const setEndTime = (endTime: string) => setForm((prev) => ({ ...prev, endTime }));

  const submit = useMutation({
    mutationFn: (input: CreateTimeOffInput) => api.post<TimeOffRequest>('/time-off', input),
    onSuccess: () => {
      toast.success('Time off request submitted successfully!');
      qc.invalidateQueries({ queryKey: qk.timeOff });
      qc.invalidateQueries({ queryKey: qk.badges });
      onClose();
    },
    onError: (e) => toast.error(e),
  });

  const onSubmit = () => {
    if (!ok || submit.isPending) return;
    submit.mutate({
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString(),
      reason: reason.trim() || null,
    });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Request New Time Off"
      width={520}
      footer={
        <>
          <button className="btn btn-grey" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={onSubmit} disabled={!ok || submit.isPending}>
            {submit.isPending ? 'Submitting...' : 'Submit Request'}
          </button>
        </>
      }
    >
      <div className="field">
        <label className="label">Start</label>
        <div className="emp-dt-row">
          <input
            type="date"
            className="input"
            value={form.startDate}
            onChange={(e) => setStart({ startDate: e.target.value })}
            aria-label="Start date"
          />
          <input
            type="time"
            className="input"
            value={form.startTime}
            onChange={(e) => setStart({ startTime: e.target.value })}
            aria-label="Start time"
          />
        </div>
      </div>
      <div className="field">
        <label className="label">End</label>
        <div className="emp-dt-row">
          <input type="date" className="input" value={form.endDate} onChange={(e) => setEndDate(e.target.value)} aria-label="End date" />
          <input type="time" className="input" value={form.endTime} onChange={(e) => setEndTime(e.target.value)} aria-label="End time" />
        </div>
      </div>
      {duration && (
        <div className="emp-duration">
          Duration: {duration}
        </div>
      )}
      {showRangeError && (
        <div className="error-text" style={{ marginBottom: 16 }}>
          End date/time must be after start date/time
        </div>
      )}
      <div className="field">
        <label className="label">Reason (Optional)</label>
        <textarea
          className="textarea"
          rows={3}
          maxLength={500}
          placeholder="Enter reason for time off request..."
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      <div className="info-box row" style={{ alignItems: 'flex-start' }}>
        <Info size={16} style={{ flexShrink: 0, marginTop: 2 }} />
        <span>
          Submit a request for time off. Your manager will review and approve or deny your request. You'll be notified of the decision.
        </span>
      </div>
    </Modal>
  );
}
