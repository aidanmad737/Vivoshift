import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { rolesById, usePeople, useRoles, useShiftsRange } from '../../api/queries';
import { useMe } from '../../lib/currentPerson';
import { shiftBlockStyle } from '../../lib/colors';
import { dateKey, fmtTimeCompact, shiftEnd, shiftStart, shortName, weekDays, weekLabel, type Dayjs } from '../../lib/time';
import { RoleTag, Spinner } from '../../components/ui/bits';
import type { Shift } from '../../../shared/types';
import { useTodayKey } from './hooks';

/** Read-only team schedule for one week: rows = people ('First L.'), columns = Mon–Sun. */
export function TeamWeekGrid({ monday, onWeekChange }: { monday: Dayjs; onWeekChange: (monday: Dayjs | null) => void }) {
  const me = useMe();
  const navigate = useNavigate();
  const todayKey = useTodayKey();
  const peopleQ = usePeople();
  const rolesQ = useRoles();
  const roleMap = rolesById(rolesQ.data);
  const range = useMemo(() => ({ from: monday.toISOString(), to: monday.add(7, 'day').toISOString() }), [monday]);
  const shiftsQ = useShiftsRange(range.from, range.to);
  const days = useMemo(() => weekDays(monday), [monday]);
  const dayKeys = useMemo(() => days.map((d) => dateKey(d)), [days]);

  const byCell = useMemo(() => {
    const m = new Map<string, Shift[]>();
    for (const s of shiftsQ.data ?? []) {
      const k = `${s.personId}|${dateKey(shiftStart(s))}`;
      const list = m.get(k);
      if (list) list.push(s);
      else m.set(k, [s]);
    }
    for (const list of m.values()) list.sort((a, b) => a.startTime.localeCompare(b.startTime));
    return m;
  }, [shiftsQ.data]);

  const people = useMemo(() => [...(peopleQ.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [peopleQ.data]);

  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="emp-weeknav">
        <button className="icon-btn" onClick={() => onWeekChange(monday.subtract(7, 'day'))} aria-label="Previous week">
          <ChevronLeft size={20} />
        </button>
        <div className="emp-weeknav-label">{weekLabel(monday)}</div>
        <button className="icon-btn" onClick={() => onWeekChange(monday.add(7, 'day'))} aria-label="Next week">
          <ChevronRight size={20} />
        </button>
        <button className="btn btn-outline" onClick={() => onWeekChange(null)}>
          Today
        </button>
      </div>

      {shiftsQ.isLoading || peopleQ.isLoading ? (
        <Spinner />
      ) : shiftsQ.error ? (
        <div className="error-text">Could not load the schedule. {shiftsQ.error.message}</div>
      ) : (
        <div className="emp-grid-scroll">
          <table className="emp-grid">
            <thead>
              <tr>
                <th className="emp-grid-name-h">Employee</th>
                {days.map((d, i) => (
                  <th key={dayKeys[i]} className={dayKeys[i] === todayKey ? 'today' : ''}>
                    <div className="emp-grid-dow">{d.format('ddd')}</div>
                    <div className="emp-grid-date">{d.format('MMM D')}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.id} className={p.id === me.id ? 'me' : ''}>
                  <td className="emp-grid-name" title={p.name}>
                    {shortName(p.name)}
                  </td>
                  {dayKeys.map((k) => {
                    const list = byCell.get(`${p.id}|${k}`) ?? [];
                    return (
                      <td key={k} className={k === todayKey ? 'today' : ''}>
                        <div className="col" style={{ gap: 4 }}>
                          {list.map((s) => {
                            const role = s.roleId != null ? roleMap.get(s.roleId) : undefined;
                            return (
                              <button
                                key={s.id}
                                className="emp-grid-shift"
                                style={shiftBlockStyle(s, role)}
                                onClick={() => navigate(`/shifts/day/${k}`)}
                                title={s.description ?? undefined}
                              >
                                <span className="emp-grid-time">
                                  {fmtTimeCompact(shiftStart(s))}–{fmtTimeCompact(shiftEnd(s))}
                                </span>
                                {role && <RoleTag role={role} />}
                              </button>
                            );
                          })}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
