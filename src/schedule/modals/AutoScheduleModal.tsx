import { useMemo, useState } from 'react';
import { AlertTriangle, ChevronLeft, ChevronRight, Cpu } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { qk } from '../../api/queries';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { useIsMobile } from '../../lib/useIsMobile';
import { DAY_NAMES, dayjs, weekLabel, type Dayjs } from '../../lib/time';
import type {
  SchedulerAssignment,
  SchedulerCommitInput,
  SchedulerCommitResult,
  SchedulerPreviewInput,
  SchedulerPreviewResult,
} from '../../../shared/types';
import '../schedule-core.css';

interface Group {
  key: string;
  label: string; // 'Monday 09:00 - 17:00'
  sortAt: number;
  items: SchedulerAssignment[];
}

function groupAssignments(list: SchedulerAssignment[]): Group[] {
  const map = new Map<string, Group>();
  for (const a of list) {
    const s = dayjs(a.startTime);
    const e = s.add(Math.round(a.durationHours * 60), 'minute');
    const label = `${DAY_NAMES[s.day()]} ${s.format('HH:mm')} - ${e.format('HH:mm')}`;
    const key = `${s.valueOf()}|${e.valueOf()}`;
    const g = map.get(key) ?? { key, label, sortAt: s.valueOf(), items: [] };
    g.items.push(a);
    map.set(key, g);
  }
  const groups = [...map.values()].sort((a, b) => a.sortAt - b.sortAt);
  groups.forEach((g) => g.items.sort((a, b) => a.roleName.localeCompare(b.roleName) || a.personName.localeCompare(b.personName)));
  return groups;
}

export function AutoScheduleModal({
  initialWeek,
  onClose,
  onCommitted,
}: {
  initialWeek: Dayjs;
  onClose: () => void;
  /** Called after a successful commit with the scheduler's conflict messages. */
  onCommitted: (conflicts: string[], week: Dayjs) => void;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const isMobile = useIsMobile();
  const [week, setWeek] = useState<Dayjs>(initialWeek);
  const [clearFirst, setClearFirst] = useState(false);
  const [preview, setPreview] = useState<SchedulerPreviewResult | null>(null);
  const [busy, setBusy] = useState(false);

  const groups = useMemo(() => groupAssignments(preview?.assignments ?? []), [preview]);

  const changeWeek = (delta: number) => {
    setWeek((w) => w.add(delta * 7, 'day'));
    setPreview(null);
  };

  const generate = async () => {
    setBusy(true);
    try {
      const body: SchedulerPreviewInput = { weekStart: week.toISOString(), clearFirst };
      setPreview(await api.post<SchedulerPreviewResult>('/scheduler/preview', body));
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const body: SchedulerCommitInput = { weekStart: week.toISOString(), clearFirst, assignments: preview.assignments };
      const res = await api.post<SchedulerCommitResult>('/scheduler/commit', body);
      qc.invalidateQueries({ queryKey: qk.shifts });
      qc.invalidateQueries({ queryKey: qk.badges });
      qc.invalidateQueries({ queryKey: qk.notifications });
      toast.success(
        `Successfully created ${res.created.length} shift(s)${res.cleared ? ` (cleared ${res.cleared} existing)` : ''}`,
        'Auto Schedule',
      );
      onCommitted(res.conflicts, week);
      onClose();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  const footer = preview ? (
    <>
      <button className="btn btn-grey" onClick={() => setPreview(null)} disabled={busy}>
        Back
      </button>
      <button className="btn btn-primary" onClick={commit} disabled={busy || (!preview.assignments.length && !clearFirst)}>
        {busy ? 'Creating...' : 'Confirm & Create Shifts'}
      </button>
    </>
  ) : (
    <>
      <button className="btn btn-grey" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      <button className="btn btn-primary" onClick={generate} disabled={busy}>
        <Cpu size={16} /> {busy ? 'Generating...' : 'Generate Preview'}
      </button>
    </>
  );

  return (
    <Modal open onClose={onClose} title="Auto Schedule" width={620} footer={footer} closeOnBackdrop={!isMobile}>
      <div className="field">
        <label className="label">Week</label>
        <div className="sc-auto-week">
          <button className="icon-btn" onClick={() => changeWeek(-1)} aria-label="Previous week" disabled={busy}>
            <ChevronLeft size={20} />
          </button>
          <span className="semibold">{weekLabel(week)}</span>
          <button className="icon-btn" onClick={() => changeWeek(1)} aria-label="Next week" disabled={busy}>
            <ChevronRight size={20} />
          </button>
        </div>
      </div>

      <div className="field">
        <label className="check-row" style={{ padding: '4px 0' }}>
          <input
            type="checkbox"
            checked={clearFirst}
            onChange={(e) => {
              setClearFirst(e.target.checked);
              setPreview(null);
            }}
            disabled={busy}
          />
          <span className="col" style={{ gap: 2 }}>
            <span className="semibold">Clear existing shifts first</span>
            <span className="help" style={{ margin: 0 }}>
              Deletes all shifts for this week before scheduling
            </span>
          </span>
        </label>
      </div>

      {!preview && (
        <div className="info-box">Builds the week from your preset template, assigning people based on their roles, unavailability, time off and hours.</div>
      )}

      {preview && (
        <div className="col" style={{ gap: 12 }}>
          <div className="row">
            <span className="semibold">Preview</span>
            <span className="sc-auto-badge">
              {preview.assignments.length} shifts | {preview.conflicts.length} conflicts
            </span>
          </div>
          {groups.length === 0 && (
            <div className="muted small">No shifts could be generated. Check your preset template and people's roles.</div>
          )}
          {groups.map((g) => (
            <div key={g.key} className="sc-auto-card">
              <div className="sc-auto-card-title">{g.label}</div>
              <ul className="sc-auto-list">
                {g.items.map((a, i) => (
                  <li key={`${a.personId}-${a.roleId}-${i}`}>
                    • {a.personName} ({a.roleName})
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {preview.conflicts.length > 0 && (
            <div className="sc-auto-card sc-auto-conflicts">
              <div className="sc-auto-card-title">
                <AlertTriangle size={16} color="#F59E0B" /> Conflicts
              </div>
              <ul className="sc-auto-list">
                {preview.conflicts.map((c, i) => (
                  <li key={i}>• {c}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
