import { useState } from 'react';
import { Circle, CircleCheck, Trash2 } from 'lucide-react';
import { api } from '../../api/client';
import { Modal } from '../../components/ui/Modal';
import { TimePicker } from '../../components/ui/TimePicker';
import { RoleTag } from '../../components/ui/bits';
import { useToast } from '../../components/ui/Toast';
import { useIsMobile } from '../../lib/useIsMobile';
import { atTime, dateKey, dayjs, fmt24, hours1, shiftEnd } from '../../lib/time';
import type { Person, Role, Shift, UpdateShiftInput } from '../../../shared/types';
import type { UndoFields } from '../undo';
import { withConflictOverride, type AskConflict } from './ConflictModal';
import { computeDuration, durationChanged } from './formUtils';
import { RoleSelect } from './RoleSelect';
import '../schedule-core.css';

interface Props {
  shift: Shift;
  people: Person[]; // A–Z
  roles: Role[];
  rolesById: Map<number, Role>;
  ask: AskConflict;
  onClose: () => void;
  /** After a successful update: prev holds the previous values of the changed fields (for Undo). */
  onUpdated: (updated: Shift, prev: UndoFields) => void;
  /** Confirm + delete. Resolves true when the shift was deleted. */
  onDelete: (shift: Shift) => Promise<boolean>;
}

export function EditShiftModal({ shift, people, roles, rolesById, ask, onClose, onUpdated, onDelete }: Props) {
  const toast = useToast();
  const isMobile = useIsMobile();
  const origStart = dayjs(shift.startTime);
  const [roleId, setRoleId] = useState<number | null>(shift.roleId);
  const [personId, setPersonId] = useState(shift.personId);
  const [date, setDate] = useState(dateKey(origStart));
  const [start, setStart] = useState(fmt24(origStart));
  const [end, setEnd] = useState(fmt24(shiftEnd(shift)));
  const [description, setDescription] = useState(shift.description ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const duration = computeDuration(start, end);
  const savedRole = shift.roleId != null ? rolesById.get(shift.roleId) ?? null : null;
  const person = people.find((p) => p.id === personId);
  const roleMismatch = roleId != null && person && !person.roleIds.includes(roleId);

  const update = async () => {
    if (!date) return setError('Please select a date.');
    if (duration.hours <= 0 || duration.hours > 24) return setError('Shift duration must be more than 0 and at most 24 hours.');
    setError(null);

    const body: UpdateShiftInput = {};
    const prev: UndoFields = {};
    const newStart = atTime(date, start);
    // Only send fields that actually changed (avoids drifting times from rounded durations).
    if (date !== dateKey(origStart) || start !== fmt24(origStart)) {
      body.startTime = newStart.toISOString();
      prev.startTime = shift.startTime;
    }
    if (durationChanged(duration.hours, shift.durationHours)) {
      body.durationHours = duration.hours;
      prev.durationHours = shift.durationHours;
    }
    if (personId !== shift.personId) {
      body.personId = personId;
      prev.personId = shift.personId;
    }
    if (roleId !== shift.roleId) {
      body.roleId = roleId;
      prev.roleId = shift.roleId;
    }
    const desc = description.trim() || null;
    if (desc !== (shift.description ?? null)) {
      body.description = desc;
      prev.description = shift.description;
    }
    if (!Object.keys(body).length) {
      onClose();
      return;
    }

    setBusy(true);
    try {
      const updated = await withConflictOverride(
        ask,
        [{ start: body.startTime ?? shift.startTime, durationHours: body.durationHours ?? shift.durationHours }],
        (override) => api.patch<Shift>(`/shifts/${shift.id}`, override ? { ...body, overrideConflicts: true } : body),
      );
      if (!updated) return; // cancelled in the conflict modal
      onUpdated(updated, prev);
      toast.success('Shift updated successfully');
      onClose();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      const deleted = await onDelete(shift);
      if (deleted) onClose();
    } finally {
      setBusy(false);
    }
  };

  const footer = (
    <>
      <button className="btn btn-danger" onClick={remove} disabled={busy}>
        <Trash2 size={16} /> Delete Shift
      </button>
      <span className="spacer" />
      <button className="btn btn-grey" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      <button className="btn btn-primary" onClick={update} disabled={busy}>
        {busy ? 'Saving...' : 'Update Shift'}
      </button>
    </>
  );

  return (
    <Modal open onClose={onClose} title="Edit Shift" width={560} footer={footer} closeOnBackdrop={!isMobile}>
      {savedRole && (
        <div className="field sc-tasks">
          <div className="label">Task Completion Status</div>
          {savedRole.tasks.length === 0 ? (
            <div className="muted small">No tasks defined for the "{savedRole.name}" role</div>
          ) : (
            <>
              <div className="row" style={{ marginBottom: 6 }}>
                <RoleTag role={savedRole} />
                <span className="muted small">
                  {savedRole.tasks.filter((_, i) => shift.tasksDone[i]).length} of {savedRole.tasks.length} done
                </span>
              </div>
              <ul className="sc-task-list">
                {savedRole.tasks.map((t, i) => {
                  const done = !!shift.tasksDone[i];
                  return (
                    <li key={`${t}-${i}`} className={done ? 'done' : ''}>
                      {done ? <CircleCheck size={16} color="#10B981" /> : <Circle size={16} color="#9CA3AF" />}
                      {t}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      )}

      <div className="field">
        <label className="label">Role</label>
        <RoleSelect roles={roles} value={roleId} onChange={setRoleId} noneLabel="No Role" />
        {roleId !== shift.roleId && <div className="help">Changing the role resets the task checklist.</div>}
      </div>

      <div className="field">
        <label className="label">Person</label>
        <select className="select" value={personId} onChange={(e) => setPersonId(e.target.value)}>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {roleMismatch && person && (
          <div className="help">
            {person.name} does not have the "{rolesById.get(roleId)?.name}" role.
          </div>
        )}
      </div>

      <div className="field">
        <label className="label">Start Date</label>
        <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>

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
      </div>

      <div className="field">
        <label className="label">Description (optional)</label>
        <textarea className="textarea" rows={3} placeholder="Enter shift description..." value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>

      {error && <div className="error-text">{error}</div>}
    </Modal>
  );
}
