import { useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { rolesById, useRoles, useShiftsRange } from '../api/queries';
import { useMe } from '../lib/currentPerson';
import { dateKey, hours1, hoursCompact, parseDateKey, shiftEnd, shiftStart, weekStart, type Dayjs } from '../lib/time';
import { RoleTag, Segmented, Spinner } from '../components/ui/bits';
import type { Shift } from '../../shared/types';
import { TeamWeekGrid } from './components/TeamWeekGrid';
import { isDateKey, useDayRange, useTodayKey } from './components/hooks';
import './employee.css';

type Tab = 'mine' | 'all';

/** 24h without a leading zero, as in the spec's row format '9:00 - 17:00'. */
const fmtRowTime = (d: Dayjs) => d.format('H:mm');

export function MyShiftsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const dateParam = params.get('date');

  // Notification links use /shifts?date=YYYY-MM-DD: open that day's detail.
  useEffect(() => {
    if (isDateKey(dateParam)) navigate(`/shifts/day/${dateParam}`, { replace: true });
  }, [dateParam, navigate]);

  const tab: Tab = params.get('view') === 'all' ? 'all' : 'mine';
  const weekParam = params.get('week');
  const monday = useMemo(() => weekStart(isDateKey(weekParam) ? parseDateKey(weekParam) : new Date()), [weekParam]);

  const setTab = (t: Tab) => {
    const next = new URLSearchParams(params);
    next.delete('date');
    if (t === 'all') next.set('view', 'all');
    else {
      next.delete('view');
      next.delete('week');
    }
    setParams(next, { replace: true });
  };
  const setWeek = (m: Dayjs | null) => {
    const next = new URLSearchParams(params);
    if (m) next.set('week', dateKey(m));
    else next.delete('week');
    setParams(next, { replace: true });
  };

  if (isDateKey(dateParam)) return null; // redirecting to the day detail

  return (
    <div className="page emp-page">
      <div className="page-header">
        <h1 className="page-title">Shifts</h1>
        <div className="spacer" />
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          options={[
            { value: 'mine', label: 'My Shifts' },
            { value: 'all', label: 'All Shifts' },
          ]}
        />
      </div>
      {tab === 'mine' ? <MyShiftsList /> : <TeamWeekGrid monday={monday} onWeekChange={setWeek} />}
    </div>
  );
}

function MyShiftsList() {
  const me = useMe();
  const navigate = useNavigate();
  const todayKey = useTodayKey();
  const range = useDayRange(todayKey, 14);
  const shiftsQ = useShiftsRange(range.from, range.to);
  const rolesQ = useRoles();
  const roleMap = rolesById(rolesQ.data);

  const today = useMemo(() => parseDateKey(todayKey), [todayKey]);
  const days = useMemo(() => Array.from({ length: 14 }, (_, i) => today.add(i, 'day')), [today]);

  const byDay = useMemo(() => {
    const m = new Map<string, Shift[]>();
    for (const s of shiftsQ.data ?? []) {
      if (s.personId !== me.id) continue;
      const k = dateKey(shiftStart(s));
      const list = m.get(k);
      if (list) list.push(s);
      else m.set(k, [s]);
    }
    for (const list of m.values()) list.sort((a, b) => a.startTime.localeCompare(b.startTime));
    return m;
  }, [shiftsQ.data, me.id]);

  const summary = useMemo(() => {
    let count = 0;
    let hours = 0;
    for (const d of days.slice(0, 7)) {
      for (const s of byDay.get(dateKey(d)) ?? []) {
        count++;
        hours += s.durationHours;
      }
    }
    return { count, hours };
  }, [days, byDay]);

  if (shiftsQ.isLoading) return <Spinner />;
  if (shiftsQ.error) return <div className="error-text">Could not load your shifts. {shiftsQ.error.message}</div>;

  // Top divider: today through the coming Saturday (end of this Sun–Sat week).
  const firstSat = today.add((6 - today.day() + 7) % 7, 'day');

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="card card-lg">
        <div className="semibold" style={{ marginBottom: 12 }}>
          Next 7 Days Summary
        </div>
        <div className="emp-stats">
          <div className="emp-stat">
            <div className="emp-stat-value">{summary.count}</div>
            <div className="emp-stat-label">My Shifts</div>
          </div>
          <div className="emp-stat">
            <div className="emp-stat-value">{hoursCompact(summary.hours)}h</div>
            <div className="emp-stat-label">My Hours</div>
          </div>
        </div>
      </div>

      <div className="card card-lg emp-daylist">
        <div className="emp-divider">
          {today.format('MMM D')} - {firstSat.format('MMM D')}
        </div>
        {days.map((d, i) => {
          const k = dateKey(d);
          const list = byDay.get(k) ?? [];
          const showWeek = i > 0 && d.day() === 0;
          const single = list.length === 1 ? list[0] : undefined;
          const role = single?.roleId != null ? roleMap.get(single.roleId) : undefined;
          const total = list.reduce((sum, s) => sum + s.durationHours, 0);
          return (
            <div key={k}>
              {showWeek && (
                <div className="emp-divider">
                  Week of {d.format('MMM D')} - {d.add(6, 'day').format('MMM D')}
                </div>
              )}
              <button className={`emp-dayrow ${k === todayKey ? 'today' : ''}`} onClick={() => navigate(`/shifts/day/${k}`)}>
                <div className="emp-dayrow-left">
                  <div className="emp-dayrow-dow">{d.format('dddd')}</div>
                  <div className="emp-dayrow-date">{d.format('MMM D')}</div>
                </div>
                <div className="emp-dayrow-right">
                  {single ? (
                    <>
                      <div className="emp-dayrow-main">
                        {fmtRowTime(shiftStart(single))} - {fmtRowTime(shiftEnd(single))}
                      </div>
                      <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                        <span className="small muted">{hoursCompact(single.durationHours)}h</span>
                        {role && <RoleTag role={role} />}
                      </div>
                    </>
                  ) : list.length > 1 ? (
                    <>
                      <div className="emp-dayrow-main">{list.length} shifts</div>
                      <div className="small muted">{hours1(total)}h total</div>
                    </>
                  ) : null}
                </div>
                <ChevronRight size={18} color="#D1D5DB" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
