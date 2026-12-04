import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Calendar,
  CalendarDays,
  ChevronRight,
  Clipboard,
  Clock,
  MessageCircle,
  Settings,
  Shuffle,
  Tag,
  Timer,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useBadges, useShiftsRange } from '../api/queries';
import { useMe } from '../lib/currentPerson';
import { dateKey, parseDateKey, fmtLongDate, fmtTime, hours1, hoursCompact, shiftEnd, weekStart } from '../lib/time';
import { EmptyState } from '../components/ui/bits';
import { ShiftReminderBanner } from '../components/shell/ShiftReminderBanner';
import './manager.css';

const TILES: { label: string; icon: LucideIcon; to: string }[] = [
  { label: 'Schedule', icon: Calendar, to: '/schedule' },
  { label: 'Preset Schedule', icon: Clipboard, to: '/preset' },
  { label: 'Chat', icon: MessageCircle, to: '/chat' },
  { label: 'Swap', icon: Shuffle, to: '/swaps' },
  { label: 'Time Off', icon: Clock, to: '/timeoff' },
  { label: 'People', icon: Users, to: '/people' },
  { label: 'Roles', icon: Tag, to: '/roles' },
  { label: 'Settings', icon: Settings, to: '/settings' },
];

export function ManagerHome() {
  const me = useMe();
  const navigate = useNavigate();
  const todayKey = dateKey(new Date());

  // Next shift: look from yesterday (an in-progress overnight shift) up to 60 days ahead.
  const range = useMemo(() => {
    const today = parseDateKey(todayKey);
    return { from: today.subtract(1, 'day').toISOString(), to: today.add(60, 'day').toISOString() };
  }, [todayKey]);
  const week = useMemo(() => {
    const mon = weekStart(new Date());
    return { from: mon.toISOString(), to: mon.add(7, 'day').toISOString(), monday: mon };
  }, [todayKey]);

  const upcomingQ = useShiftsRange(range.from, range.to);
  const weekQ = useShiftsRange(week.from, week.to);
  const badges = useBadges();

  const nextShift = useMemo(() => {
    const now = Date.now();
    return (upcomingQ.data ?? [])
      .filter((s) => s.personId === me.id && shiftEnd(s).valueOf() > now)
      .sort((a, b) => a.startTime.localeCompare(b.startTime))[0];
  }, [upcomingQ.data, me.id]);

  const weekShifts = weekQ.data ?? [];
  const weekHours = weekShifts.reduce((sum, s) => sum + s.durationHours, 0);

  const stats: { label: string; value: string; icon: LucideIcon; to: string }[] = [
    { label: 'Shifts this week', value: weekQ.isLoading ? '–' : String(weekShifts.length), icon: CalendarDays, to: '/schedule' },
    { label: 'Scheduled hours', value: weekQ.isLoading ? '–' : `${hoursCompact(weekHours)}h`, icon: Timer, to: '/schedule' },
    { label: 'Pending time off', value: badges.data ? String(badges.data.pendingTimeOff) : '–', icon: Clock, to: '/timeoff' },
    { label: 'Pending swaps', value: badges.data ? String(badges.data.pendingSwaps) : '–', icon: Shuffle, to: '/swaps' },
  ];

  return (
    <div className="page">
      <ShiftReminderBanner />
      <div className="page-header">
        <div>
          <div className="page-title">Welcome, {me.name.split(' ')[0]}</div>
          <div className="page-subtitle">{fmtLongDate(new Date())}</div>
        </div>
      </div>

      <div className="mg-home-label" style={{ marginTop: 0 }}>Next Shift</div>
      {nextShift ? (
        <button
          type="button"
          className="card card-clickable mg-next-shift"
          onClick={() => navigate(`/schedule?week=${dateKey(weekStart(nextShift.startTime))}`)}
        >
          <span className="mg-next-icon">
            <Calendar size={24} />
          </span>
          <span style={{ flex: 1, minWidth: 0 }}>
            <div className="mg-next-date">{fmtLongDate(nextShift.startTime)}</div>
            <div className="mg-next-time">
              {fmtTime(nextShift.startTime)} • {hoursCompact(nextShift.durationHours)}h
            </div>
            {nextShift.description && <div className="mg-next-desc">{nextShift.description}</div>}
          </span>
          <ChevronRight size={22} color="#9CA3AF" />
        </button>
      ) : (
        <div className="card card-lg">
          <EmptyState icon={Calendar} title="No upcoming shifts" subtitle="Check back later for new schedules" />
        </div>
      )}

      <div className="mg-home-label">This Week</div>
      <div className="mg-stats">
        {stats.map((s) => (
          <Link key={s.label} to={s.to} className="card card-clickable mg-stat" title={s.label === 'Scheduled hours' ? `${hours1(weekHours)} hours` : undefined}>
            <span className="mg-stat-top">
              {s.label}
              <s.icon size={18} />
            </span>
            <span className="mg-stat-value">{s.value}</span>
          </Link>
        ))}
      </div>

      <div className="mg-home-label">Quick Actions</div>
      <div className="mg-tiles">
        {TILES.map((t) => (
          <Link key={t.label} to={t.to} className="card card-clickable mg-tile">
            <t.icon size={32} />
            <span>{t.label}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}
