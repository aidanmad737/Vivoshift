import { useMemo, useRef, useState } from 'react';
import type { Person, Shift } from '../../../shared/types';
import { useSchedule } from '../ScheduleContext';
import { RoleTag } from '../../components/ui/bits';
import { useToast } from '../../components/ui/Toast';
import { dateKey, fmtTimeGrid, hoursCompact, shiftEnd, shortName, weekDays, type Dayjs } from '../../lib/time';
import { parseQuickEntry } from '../quickParse';
import { ShiftBlock } from './ShiftBlock';
import { ShiftMenuHost } from './ShiftContextMenu';
import { ScheduleDnd, useDropTarget } from './ScheduleDnd';
import { shiftsStartingIn, todayKey, totalHours } from './layout';
import { clicksSuppressed } from './useLongPress';
import './views.css';

/** B. Grid view: people x days, with per-person and per-day hour totals. */
export function GridView() {
  return (
    <ShiftMenuHost>
      <ScheduleDnd>
        <Grid />
      </ScheduleDnd>
    </ShiftMenuHost>
  );
}

const hoursLabel = (h: number) => `${hoursCompact(h)}h`;

function Grid() {
  const ctx = useSchedule();
  const ws = ctx.weekStart.valueOf();
  const days = useMemo(() => weekDays(ctx.weekStart), [ws]);
  const dayKeys = useMemo(() => days.map((d) => dateKey(d)), [days]);
  const today = todayKey();
  const [editing, setEditing] = useState<{ personId: string; date: string } | null>(null);

  // cells: personId -> dateKey -> shifts (starting that day), sorted by start
  const { cells, personTotals, dayTotals, grand } = useMemo(() => {
    const weekShifts = shiftsStartingIn(ctx.shifts, ctx.weekStart, ctx.weekStart.add(7, 'day')).sort(
      (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime(),
    );
    const cellMap = new Map<string, Shift[]>();
    const pt = new Map<string, number>();
    const dt = new Map<string, number>();
    for (const s of weekShifts) {
      const dk = dateKey(s.startTime);
      const key = `${s.personId}|${dk}`;
      const list = cellMap.get(key);
      if (list) list.push(s);
      else cellMap.set(key, [s]);
      pt.set(s.personId, (pt.get(s.personId) ?? 0) + s.durationHours);
      dt.set(dk, (dt.get(dk) ?? 0) + s.durationHours);
    }
    return { cells: cellMap, personTotals: pt, dayTotals: dt, grand: totalHours(weekShifts) };
  }, [ctx.shifts, ws]);

  const columns = ctx.isMobile ? `92px repeat(7, minmax(104px, 1fr)) 60px` : `150px repeat(7, minmax(110px, 1fr)) 76px`;

  return (
    <div className="sv-grid-wrap card">
      <div className="sv-grid" style={{ gridTemplateColumns: columns }}>
        {/* Header */}
        <div className="sv-grid-h sv-grid-corner">Employee</div>
        {days.map((d, i) => (
          <div key={dayKeys[i]} className={`sv-grid-h ${dayKeys[i] === today ? 'today' : ''}`}>
            <div className="sv-grid-wd">{d.format('ddd')}</div>
            <div className="sv-grid-date">{d.format('MMM D')}</div>
          </div>
        ))}
        <div className="sv-grid-h sv-grid-total-h">Total</div>

        {/* Rows */}
        {ctx.people.length === 0 && <div className="sv-grid-empty">No people yet</div>}
        {ctx.people.map((p) => (
          <GridRow
            key={p.id}
            person={p}
            days={days}
            dayKeys={dayKeys}
            today={today}
            cells={cells}
            total={personTotals.get(p.id) ?? 0}
            editing={editing}
            setEditing={setEditing}
          />
        ))}

        {/* Totals row */}
        <div className="sv-grid-name sv-grid-foot">Total</div>
        {dayKeys.map((k) => (
          <div key={k} className={`sv-grid-foot sv-grid-num ${k === today ? 'today' : ''}`}>
            {hoursLabel(dayTotals.get(k) ?? 0)}
          </div>
        ))}
        <div className="sv-grid-foot sv-grid-num sv-grid-grand">{hoursLabel(grand)}</div>
      </div>
    </div>
  );
}

function GridRow({
  person,
  days,
  dayKeys,
  today,
  cells,
  total,
  editing,
  setEditing,
}: {
  person: Person;
  days: Dayjs[];
  dayKeys: string[];
  today: string;
  cells: Map<string, Shift[]>;
  total: number;
  editing: { personId: string; date: string } | null;
  setEditing: (e: { personId: string; date: string } | null) => void;
}) {
  return (
    <>
      <div className="sv-grid-name" title={person.name}>
        {shortName(person.name)}
      </div>
      {days.map((d, i) => {
        const k = dayKeys[i];
        return (
          <GridCell
            key={k}
            personId={person.id}
            date={k}
            isToday={k === today}
            shifts={cells.get(`${person.id}|${k}`) ?? []}
            editing={editing?.personId === person.id && editing.date === k}
            onEdit={(on) => setEditing(on ? { personId: person.id, date: k } : null)}
          />
        );
      })}
      <div className="sv-grid-num sv-grid-total">{hoursLabel(total)}</div>
    </>
  );
}

function GridCell({
  personId,
  date,
  isToday,
  shifts,
  editing,
  onEdit,
}: {
  personId: string;
  date: string;
  isToday: boolean;
  shifts: Shift[];
  editing: boolean;
  onEdit: (on: boolean) => void;
}) {
  const ctx = useSchedule();
  const target = { kind: 'cell' as const, date, personId };
  const { setNodeRef, isOver } = useDropTarget(`c:${personId}:${date}`, target);

  return (
    <div
      ref={setNodeRef}
      className={`sv-grid-cell ${isToday ? 'today' : ''} ${isOver ? 'over' : ''} ${ctx.clipboard ? 'pasteable' : ''}`}
      onMouseEnter={() => ctx.setHoverTarget(target)}
      onMouseLeave={() => ctx.setHoverTarget(null)}
      onClick={() => {
        if (clicksSuppressed() || ctx.selectMode || editing) return;
        if (ctx.clipboard) {
          void ctx.pasteAt(target);
          return;
        }
        onEdit(true);
      }}
    >
      {shifts.map((s) => {
        const role = s.roleId != null ? ctx.rolesById.get(s.roleId) : undefined;
        return (
          <ShiftBlock key={s.id} shifts={[s]} dragId={`g:${s.id}`} className="sv-gblock" title={s.description ?? undefined}>
            <div className="sv-gblock-time">
              {fmtTimeGrid(s.startTime)} to {fmtTimeGrid(shiftEnd(s))}
            </div>
            <div className="sv-gblock-role">
              {role ? (
                <RoleTag role={role} />
              ) : (
                <button
                  type="button"
                  className="sv-add-role"
                  onClick={(e) => {
                    if (ctx.selectMode) return; // let the block toggle selection
                    e.stopPropagation();
                    if (clicksSuppressed()) return;
                    ctx.setFocusedShiftId(s.id);
                    ctx.openEdit(s);
                  }}
                >
                  + add role
                </button>
              )}
            </div>
          </ShiftBlock>
        );
      })}
      {editing && <QuickInput personId={personId} date={date} onClose={() => onEdit(false)} />}
    </div>
  );
}

/** Inline quick-entry input: Enter or blur creates the shift, Escape cancels. */
function QuickInput({ personId, date, onClose }: { personId: string; date: string; onClose: () => void }) {
  const ctx = useSchedule();
  const toast = useToast();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const done = useRef(false);

  const finish = (via: 'enter' | 'blur') => {
    if (done.current) return;
    const v = value.trim();
    if (!v) {
      done.current = true;
      onClose();
      return;
    }
    const r = parseQuickEntry(v);
    if ('error' in r) {
      if (via === 'enter') {
        setError(r.error);
        return;
      }
      done.current = true;
      toast.error(r.error);
      onClose();
      return;
    }
    done.current = true;
    onClose();
    void ctx.createQuick(personId, date, r.startMinute, r.durationHours);
  };

  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

  return (
    <div className="sv-quick" onClick={stop} onMouseDown={stop} onTouchStart={stop}>
      <input
        className="input sv-quick-input"
        autoFocus
        value={value}
        placeholder="9-5, 6a-10p, or 10p-6a"
        aria-label="Quick add shift"
        onChange={(e) => {
          setValue(e.target.value);
          if (error) setError(null);
        }}
        onKeyDown={(e) => {
          // Keep page shortcuts (Esc clears clipboard, Ctrl+V/Z) from firing while typing.
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            finish('enter');
          } else if (e.key === 'Escape') {
            e.preventDefault();
            done.current = true;
            onClose();
          }
        }}
        onBlur={() => finish('blur')}
      />
      {error && (
        <div className="sv-quick-err" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
