import { ChevronRight } from 'lucide-react';
import { Modal } from '../../components/ui/Modal';
import { RoleTag } from '../../components/ui/bits';
import { shiftColors } from '../../lib/colors';
import { fmtShortDate, fmtTime, shiftEnd, shiftStart } from '../../lib/time';
import type { Person, Role, Shift } from '../../../shared/types';
import '../schedule-core.css';

/** For merged blocks / "+N more": a list of shifts; clicking one opens Edit. */
export function SelectShiftModal({
  shifts,
  peopleById,
  rolesById,
  onPick,
  onClose,
}: {
  shifts: Shift[];
  peopleById: Map<string, Person>;
  rolesById: Map<number, Role>;
  onPick: (shift: Shift) => void;
  onClose: () => void;
}) {
  const sorted = [...shifts].sort(
    (a, b) =>
      new Date(a.startTime).getTime() - new Date(b.startTime).getTime() ||
      (peopleById.get(a.personId)?.name ?? '').localeCompare(peopleById.get(b.personId)?.name ?? ''),
  );
  const sameDay = new Set(sorted.map((s) => fmtShortDate(s.startTime))).size <= 1;
  return (
    <Modal open onClose={onClose} title="Select Shift" width={500}>
      {sameDay && sorted[0] && <div className="muted small" style={{ marginBottom: 10 }}>{fmtShortDate(sorted[0].startTime)}</div>}
      <div className="col" style={{ gap: 8 }}>
        {sorted.map((s) => {
          const role = s.roleId != null ? rolesById.get(s.roleId) : undefined;
          const colors = shiftColors(s, role);
          return (
            <button key={s.id} type="button" className="sc-select-row" style={{ borderLeftColor: colors.border, background: colors.background }} onClick={() => onPick(s)}>
              <span className="col" style={{ gap: 2, flex: 1, minWidth: 0, alignItems: 'flex-start' }}>
                <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <span className="semibold">{peopleById.get(s.personId)?.name ?? 'Unknown'}</span>
                  {role && <RoleTag role={role} />}
                </span>
                <span className="small muted">
                  {!sameDay && `${fmtShortDate(shiftStart(s))} · `}
                  {fmtTime(shiftStart(s))} - {fmtTime(shiftEnd(s))}
                </span>
                {s.description && <span className="small sc-select-desc">{s.description}</span>}
              </span>
              <ChevronRight size={18} color="#9CA3AF" />
            </button>
          );
        })}
      </div>
    </Modal>
  );
}
