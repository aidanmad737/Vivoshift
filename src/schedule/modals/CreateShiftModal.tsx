import { useEffect, useMemo, useState } from 'react';
import { CalendarOff, Clock, Search } from 'lucide-react';
import { api } from '../../api/client';
import { Modal } from '../../components/ui/Modal';
import { TimePicker } from '../../components/ui/TimePicker';
import { DayChips, RoleTags, Segmented } from '../../components/ui/bits';
import { RoleSelect } from './RoleSelect';
import { useToast } from '../../components/ui/Toast';
import { useIsMobile } from '../../lib/useIsMobile';
import { DAY_NAMES, atTime, clockLabel, dateKey, fmtDateTime, hours1, parseDateKey } from '../../lib/time';
import type {
  ConflictCheckInput,
  ConflictCheckResult,
  CreateShiftsInput,
  CreateShiftsItemError,
  CreateShiftsResult,
  Person,
  Role,
  Shift,
  ShiftInput,
  TimeOffConflict,
  UnavailabilityConflict,
} from '../../../shared/types';
import type { CreatePrefill } from '../ScheduleContext';
import { bulkErrorMessage, withConflictOverride, type AskConflict } from './ConflictModal';
import { computeDuration } from './formUtils';
import '../schedule-core.css';

type Tab = 'single' | 'recurring';

/** 'Name: reason', without repeating the name when the reason already has it (overlap messages do). */
const itemErrorLine = (e: CreateShiftsItemError) => (e.message.includes(e.personName) ? e.message : `${e.personName}: ${e.message}`);

/** Recurring creation is capped to keep one bulk request reasonable. */
const MAX_SHIFTS = 500;
/** How many recurring occurrences the live conflict panels check. */
const MAX_CONFLICT_CHECKS = 14;

interface Props {
  prefill: CreatePrefill;
  people: Person[]; // A–Z
  roles: Role[];
  rolesById: Map<number, Role>;
  ask: AskConflict;
  onClose: () => void;
  /** Called with the created shifts (for Undo + refresh). */
  onCreated: (created: Shift[]) => void;
}

interface Occurrence {
  date: string; // YYYY-MM-DD local
  startIso: string;
}

export function CreateShiftModal({ prefill, people, roles, rolesById, ask, onClose, onCreated }: Props) {
  const toast = useToast();
  const isMobile = useIsMobile();
  const [tab, setTab] = useState<Tab>(prefill.tab ?? 'single');
  const [roleId, setRoleId] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(prefill.personIds ?? []));
  const [search, setSearch] = useState('');
  const [date, setDate] = useState(prefill.date);
  const [rangeStart, setRangeStart] = useState(prefill.date);
  const [rangeEnd, setRangeEnd] = useState(() => dateKey(parseDateKey(prefill.date).add(6, 'day')));
  const [days, setDays] = useState<number[]>(() => [parseDateKey(prefill.date).day()]);
  const [start, setStart] = useState(prefill.start ?? '09:00');
  const [end, setEnd] = useState(prefill.end ?? '17:00');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const duration = computeDuration(start, end);
  const role = roleId != null ? rolesById.get(roleId) ?? null : null;

  const rolePeople = useMemo(() => (roleId == null ? people : people.filter((p) => p.roleIds.includes(roleId))), [people, roleId]);
  const visiblePeople = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rolePeople;
    return rolePeople.filter((p) => p.name.toLowerCase().includes(q) || (p.email ?? '').toLowerCase().includes(q));
  }, [rolePeople, search]);

  const changeRole = (id: number | null) => {
    setRoleId(id);
    if (id != null) {
      // Keep only selected people who have the role.
      setSelected((prev) => new Set([...prev].filter((pid) => people.find((p) => p.id === pid)?.roleIds.includes(id))));
    }
  };

  const togglePerson = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // Occurrence dates/starts for the current form (local time, dates parsed locally).
  const occurrences = useMemo<Occurrence[]>(() => {
    if (tab === 'single') {
      if (!date) return [];
      return [{ date, startIso: atTime(date, start).toISOString() }];
    }
    if (!rangeStart || !rangeEnd || !days.length) return [];
    const out: Occurrence[] = [];
    let d = parseDateKey(rangeStart);
    const last = parseDateKey(rangeEnd);
    let guard = 0;
    while (!d.isAfter(last, 'day') && guard < 1000) {
      if (days.includes(d.day())) {
        const k = dateKey(d);
        out.push({ date: k, startIso: atTime(k, start).toISOString() });
      }
      d = d.add(1, 'day');
      guard++;
    }
    return out;
  }, [tab, date, rangeStart, rangeEnd, days, start]);

  // ---- Live conflict panels (debounced /conflicts/check) ----
  const [timeOffHits, setTimeOffHits] = useState<TimeOffConflict[]>([]);
  const [unavailHits, setUnavailHits] = useState<UnavailabilityConflict[]>([]);
  const personKey = [...selected].sort().join(',');
  const occKey = occurrences
    .slice(0, MAX_CONFLICT_CHECKS)
    .map((o) => o.startIso)
    .join(',');
  const durKey = duration.hours;
  useEffect(() => {
    const personIds = personKey ? personKey.split(',') : [];
    const starts = occKey ? occKey.split(',') : [];
    if (!personIds.length || !starts.length || durKey <= 0 || durKey > 24) {
      setTimeOffHits([]);
      setUnavailHits([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const results = await Promise.all(
          starts.map((s) => {
            const body: ConflictCheckInput = { personIds, start: s, durationHours: durKey, includePending: true };
            return api.post<ConflictCheckResult>('/conflicts/check', body);
          }),
        );
        if (cancelled) return;
        const t = new Map<string, TimeOffConflict>();
        const u = new Map<string, UnavailabilityConflict>();
        for (const r of results) {
          for (const c of r.timeOff) t.set(`${c.timeOffId}:${c.personId}`, c);
          for (const c of r.unavailability) u.set(`${c.unavailabilityId}:${c.personId}`, c);
        }
        setTimeOffHits([...t.values()].sort((a, b) => a.personName.localeCompare(b.personName)));
        setUnavailHits([...u.values()].sort((a, b) => a.personName.localeCompare(b.personName) || a.dayOfWeek - b.dayOfWeek));
      } catch (e) {
        if (!cancelled) toast.error(e, 'Could not check conflicts');
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [personKey, occKey, durKey, toast]);

  // ---- Validation + submit ----
  const validate = (): string | null => {
    if (!selected.size) return 'Please select at least one employee.';
    if (tab === 'single') {
      if (!date) return 'Please select a date.';
    } else {
      if (!rangeStart || !rangeEnd) return 'Please select a start date and an end date.';
      if (parseDateKey(rangeEnd).isBefore(parseDateKey(rangeStart), 'day')) return 'End date must be on or after the start date.';
      if (!days.length) return 'Please select at least one day of the week for the shifts.';
    }
    if (!start || !end) return 'Please select a start time and an end time.';
    if (duration.hours <= 0 || duration.hours > 24) return 'Shift duration must be more than 0 and at most 24 hours.';
    if (!occurrences.length) return 'No dates in the selected range fall on the chosen days of the week.';
    if (occurrences.length * selected.size > MAX_SHIFTS)
      return `That would create more than ${MAX_SHIFTS} shifts. Please choose a shorter date range or fewer employees.`;
    return null;
  };

  const submit = async () => {
    const v = validate();
    setError(v);
    if (v) return;
    const personIds = people.filter((p) => selected.has(p.id)).map((p) => p.id);
    const desc = description.trim() || null;
    const inputs: ShiftInput[] = [];
    for (const o of occurrences) {
      for (const pid of personIds) {
        inputs.push({ personId: pid, startTime: o.startIso, durationHours: duration.hours, description: desc, roleId });
      }
    }
    setSubmitting(true);
    try {
      const res = await withConflictOverride(
        ask,
        occurrences.map((o) => ({ start: o.startIso, durationHours: duration.hours })),
        (override) => {
          const body: CreateShiftsInput = { shifts: inputs, ...(override ? { overrideConflicts: true } : {}) };
          return api.post<CreateShiftsResult>('/shifts', body);
        },
      );
      if (!res) return; // cancelled in the conflict modal: keep the form open
      if (res.created.length) onCreated(res.created);
      if (!res.errors.length) {
        toast.success(`Successfully created ${res.created.length} shift(s)!`);
        onClose();
      } else if (res.created.length) {
        const lines = Array.from(new Set(res.errors.map(itemErrorLine)));
        toast.info(
          `Created ${res.created.length} of ${inputs.length} shifts. Failed:\n${lines.slice(0, 6).join('\n')}${lines.length > 6 ? `\n+${lines.length - 6} more` : ''}`,
          'Partial Success',
        );
        onClose();
      } else {
        toast.error(res.errors.map(itemErrorLine).join('\n'), 'Error');
      }
    } catch (e) {
      toast.error(bulkErrorMessage(e), 'Error');
    } finally {
      setSubmitting(false);
    }
  };

  const footer = (
    <>
      <button className="btn btn-grey" onClick={onClose} disabled={submitting}>
        Cancel
      </button>
      <button className="btn btn-primary" onClick={submit} disabled={submitting}>
        {submitting ? 'Creating...' : tab === 'single' ? 'Create Shift' : 'Create Shifts'}
      </button>
    </>
  );

  return (
    <Modal open onClose={onClose} title="Create New Shift" width={600} footer={footer} closeOnBackdrop={!isMobile}>
      <div className="field">
        <Segmented<Tab>
          value={tab}
          onChange={(t) => {
            setTab(t);
            setError(null);
          }}
          options={[
            { value: 'single', label: 'Single' },
            { value: 'recurring', label: 'Recurring' },
          ]}
        />
      </div>

      {tab === 'recurring' && (
        <div className="info-box field">
          Example: schedule John on Mon, Wed, Fri from 5pm to 11pm across a date range and he'll be scheduled every Mon, Wed and Fri in that range.
        </div>
      )}

      <div className="field">
        <label className="label">Role (optional)</label>
        <RoleSelect roles={roles} value={roleId} onChange={changeRole} noneLabel="No Role" />
      </div>

      <div className="field">
        <div className="row" style={{ marginBottom: 6 }}>
          <label className="label" style={{ margin: 0 }}>
            People
          </label>
          <span className="sc-selected-badge">{selected.size} selected</span>
          <span className="spacer" />
          {visiblePeople.length > 0 && (
            <button
              type="button"
              className="sc-link"
              onClick={() =>
                setSelected((prev) => {
                  const next = new Set(prev);
                  const allOn = visiblePeople.every((p) => next.has(p.id));
                  visiblePeople.forEach((p) => (allOn ? next.delete(p.id) : next.add(p.id)));
                  return next;
                })
              }
            >
              {visiblePeople.every((p) => selected.has(p.id)) ? 'Clear all' : 'Select all'}
            </button>
          )}
        </div>
        <div className="sc-search">
          <Search size={16} />
          <input className="input" placeholder="Search by name or email..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="sc-people-list">
          {role && rolePeople.length === 0 ? (
            <div className="sc-people-empty">
              No employees found with the "{role.name}" role. Please select a different role or assign employees to this role first.
            </div>
          ) : visiblePeople.length === 0 ? (
            <div className="sc-people-empty">No employees match your search.</div>
          ) : (
            visiblePeople.map((p) => (
              <label key={p.id} className="check-row">
                <input type="checkbox" checked={selected.has(p.id)} onChange={() => togglePerson(p.id)} />
                <span className="col" style={{ gap: 2, minWidth: 0 }}>
                  <span className="semibold">{p.name}</span>
                  <RoleTags roleIds={p.roleIds} rolesById={rolesById} />
                </span>
              </label>
            ))
          )}
        </div>
      </div>

      {tab === 'single' ? (
        <div className="field">
          <label className="label">Start Date</label>
          <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      ) : (
        <div className="sc-two-col">
          <div className="field">
            <label className="label">Start Date</label>
            <input className="input" type="date" value={rangeStart} onChange={(e) => setRangeStart(e.target.value)} />
          </div>
          <div className="field">
            <label className="label">End Date</label>
            <input className="input" type="date" value={rangeEnd} onChange={(e) => setRangeEnd(e.target.value)} />
          </div>
        </div>
      )}

      <div className="sc-two-col">
        <div className="field">
          <label className="label">Start Time</label>
          <TimePicker value={start} onChange={setStart} ariaLabel="Start time" />
        </div>
        <div className="field">
          <label className="label">End Time</label>
          <TimePicker value={end} onChange={setEnd} ariaLabel="End time" />
        </div>
      </div>

      <div className="field sc-duration">
        Duration: {hours1(duration.hours)} hours{duration.overnight && <span className="sc-overnight"> (ends next day)</span>}
        {duration.hours > 24 && <div className="error-text" style={{ marginTop: 6 }}>Shift duration cannot exceed 24 hours.</div>}
      </div>

      {tab === 'recurring' && (
        <div className="field">
          <label className="label">Days of Week</label>
          <DayChips value={days} onChange={setDays} />
          {occurrences.length > 0 && selected.size > 0 && (
            <div className="help">
              {occurrences.length * selected.size} shift(s) will be created ({occurrences.length} date(s) × {selected.size} employee(s)).
            </div>
          )}
        </div>
      )}

      <div className="field">
        <label className="label">Description (optional)</label>
        <textarea className="textarea" rows={3} placeholder="Enter shift description..." value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>

      {(timeOffHits.length > 0 || unavailHits.length > 0) && (
        <div className="sc-conflict-panels">
          {timeOffHits.length > 0 && (
            <div className="sc-panel sc-panel-red">
              <div className="sc-panel-title">
                <CalendarOff size={16} /> Time Off Conflicts Detected
              </div>
              <ul className="sc-panel-list">
                {timeOffHits.map((c) => (
                  <li key={`${c.timeOffId}:${c.personId}`}>
                    <span className="semibold">{c.personName}</span>: {fmtDateTime(c.startTime)} - {fmtDateTime(c.endTime)}{' '}
                    <span className={`sc-mini-pill ${c.status === 'approved' ? 'approved' : 'pending'}`}>
                      {c.status === 'approved' ? 'Approved' : 'Pending'}
                    </span>
                    {c.reason && <span className="muted"> ({c.reason})</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {unavailHits.length > 0 && (
            <div className="sc-panel sc-panel-amber">
              <div className="sc-panel-title">
                <Clock size={16} /> Unavailability Conflicts Detected
              </div>
              <table className="sc-panel-table">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Day</th>
                    <th>Time</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {unavailHits.map((c) => (
                    <tr key={`${c.unavailabilityId}:${c.personId}`}>
                      <td>{c.personName}</td>
                      <td>{DAY_NAMES[c.dayOfWeek]}</td>
                      <td>
                        {clockLabel(c.startTime)} - {clockLabel(c.endTime)}
                      </td>
                      <td>{c.reason || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="sc-panel-footer">You can still create the shifts, but consider the conflicts when scheduling.</div>
        </div>
      )}

      {error && <div className="error-text">{error}</div>}
    </Modal>
  );
}
