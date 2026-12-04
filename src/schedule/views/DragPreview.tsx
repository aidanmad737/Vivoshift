import type { Shift } from '../../../shared/types';
import { useSchedule } from '../ScheduleContext';
import { shiftBlockStyle } from '../../lib/colors';
import { atTime, dayjs, fmtShortDate, fmtTimeShort, parseDateKey, shiftEnd, shortName, toHHMM } from '../../lib/time';
import type { DropTarget } from './ScheduleDnd';
import { nameOf } from './layout';

export const MERGED_STYLE = { background: '#F3F4F6', border: '1px solid #6B7280', color: '#374151' } as const;

/** Badge text for the current drop target, e.g. 'Wed, Dec 3 9 AM'. */
export function dropLabel(shift: Shift, target: DropTarget, personName?: string): string {
  if (target.kind === 'hour') {
    return `${fmtShortDate(parseDateKey(target.date))} ${fmtTimeShort(atTime(target.date, toHHMM(target.hour, 0)))}`;
  }
  const s = dayjs(shift.startTime);
  const at = parseDateKey(target.date).hour(s.hour()).minute(s.minute());
  const base = `${fmtShortDate(at)} ${fmtTimeShort(at)}`;
  return target.kind === 'cell' && personName ? `${personName} • ${base}` : base;
}

/** The floating block that follows the pointer while dragging. */
export function DragPreview({ shifts, target }: { shifts: Shift[]; target: DropTarget | null }) {
  const ctx = useSchedule();
  const first = shifts[0];
  const merged = shifts.length > 1;
  const role = first.roleId != null ? ctx.rolesById.get(first.roleId) : undefined;
  const style = merged ? MERGED_STYLE : shiftBlockStyle(first, role);
  const targetPerson = target?.kind === 'cell' ? ctx.peopleById.get(target.personId) : undefined;
  return (
    <div className="sv-drag-preview" style={style}>
      <div className="sv-dp-name">{merged ? `${shifts.length} employees` : nameOf(ctx.peopleById, first.personId)}</div>
      <div className="sv-dp-time">
        {fmtTimeShort(first.startTime)} - {fmtTimeShort(shiftEnd(first))}
      </div>
      <div className={`sv-dp-badge ${target ? '' : 'invalid'}`}>
        {target ? dropLabel(first, target, targetPerson ? shortName(targetPerson.name) : undefined) : 'Invalid drop'}
      </div>
    </div>
  );
}
