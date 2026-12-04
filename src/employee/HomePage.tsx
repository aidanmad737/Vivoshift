import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Calendar, CalendarX, ChevronRight, Clock, MessageCircle, Shuffle, User, type LucideIcon } from 'lucide-react';
import { rolesById, useBadges, useRoles, useShiftsRange } from '../api/queries';
import { useMe } from '../lib/currentPerson';
import { fmtLongDate, fmtTime, hoursCompact, shiftStart } from '../lib/time';
import { CountBadge, RoleTag, Spinner } from '../components/ui/bits';
import { ShiftReminderBanner } from '../components/shell/ShiftReminderBanner';
import { isEnded, shiftDateKey, useDayRange, useNow, useTodayKey } from './components/hooks';
import './employee.css';

interface Tile {
  label: string;
  icon: LucideIcon;
  to: string;
  badge?: number;
}

export function EmployeeHome() {
  const me = useMe();
  const navigate = useNavigate();
  const todayKey = useTodayKey();
  const now = useNow();
  // Yesterday (for a shift still in progress) through the next 60 days.
  const range = useDayRange(todayKey, 61, 1);
  const shiftsQ = useShiftsRange(range.from, range.to);
  const rolesQ = useRoles();
  const badgesQ = useBadges();
  const roleMap = rolesById(rolesQ.data);

  const next = useMemo(
    () =>
      (shiftsQ.data ?? [])
        .filter((s) => s.personId === me.id && !isEnded(s, now))
        .sort((a, b) => a.startTime.localeCompare(b.startTime))[0],
    [shiftsQ.data, me.id, now],
  );
  const nextRole = next?.roleId != null ? roleMap.get(next.roleId) : undefined;

  const tiles: Tile[] = [
    { label: 'My Shifts', icon: Calendar, to: '/shifts' },
    { label: 'Swap', icon: Shuffle, to: '/swaps', badge: badgesQ.data?.incomingSwaps },
    { label: 'Time Off', icon: Clock, to: '/timeoff' },
    { label: 'Chat', icon: MessageCircle, to: '/chat', badge: badgesQ.data?.unreadMessages },
    { label: 'Profile', icon: User, to: '/profile' },
  ];

  return (
    <div className="page emp-page">
      <ShiftReminderBanner />
      <div className="page-header">
        <div>
          <h1 className="page-title">Hi, {me.name.split(/\s+/)[0]}</h1>
          <div className="page-subtitle">Here's what's coming up</div>
        </div>
      </div>

      <h2 className="emp-section-label">Next Shift</h2>
      {shiftsQ.isLoading ? (
        <div className="card card-lg">
          <Spinner />
        </div>
      ) : shiftsQ.error ? (
        <div className="error-text">Could not load your shifts. {shiftsQ.error.message}</div>
      ) : next ? (
        <button className="card card-lg card-clickable emp-next-card" onClick={() => navigate(`/shifts/day/${shiftDateKey(next)}`)}>
          <div className="emp-next-icon">
            <Calendar size={24} />
          </div>
          <div className="col" style={{ gap: 4, flex: 1, minWidth: 0, alignItems: 'flex-start' }}>
            <div className="emp-next-date">{fmtLongDate(shiftStart(next))}</div>
            <div className="emp-next-time">
              {fmtTime(shiftStart(next))} • {hoursCompact(next.durationHours)}h
            </div>
            {nextRole && <RoleTag role={nextRole} />}
            {next.description && <div className="small muted emp-pre">{next.description}</div>}
          </div>
          <ChevronRight size={20} color="#9CA3AF" />
        </button>
      ) : (
        <div className="card card-lg emp-next-empty">
          <CalendarX size={32} color="#9CA3AF" />
          <div className="semibold">No upcoming shifts</div>
          <div className="small muted">Check back later for new schedules</div>
        </div>
      )}

      <h2 className="emp-section-label">Quick Actions</h2>
      <div className="emp-tiles">
        {tiles.map((t) => (
          <button key={t.label} className="emp-tile" onClick={() => navigate(t.to)}>
            {t.badge ? (
              <span className="emp-tile-badge">
                <CountBadge count={t.badge} />
              </span>
            ) : null}
            <t.icon size={32} color="#2563EB" />
            <span className="emp-tile-label">{t.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
