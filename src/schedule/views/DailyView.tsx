import { useMemo } from 'react';
import type { Shift } from '../../../shared/types';
import { useSchedule } from '../ScheduleContext';
import { RoleTag } from '../../components/ui/bits';
import { dateKey, fmtLongDate, fmtShortDate, fmtTimeShort, shiftEnd, type Dayjs } from '../../lib/time';
import { ShiftBlock } from './ShiftBlock';
import { ShiftMenuHost } from './ShiftContextMenu';
import { ScheduleDnd, useDropTarget } from './ScheduleDnd';
import { groupByStartDay, nameOf, sortByPersonName, todayKey } from './layout';
import { clicksSuppressed } from './useLongPress';
import './views.css';

/** A. Daily view: a 4-week calendar of day cards starting at the selected Monday. */
export function DailyView() {
  return (
    <ShiftMenuHost>
      <ScheduleDnd>
        <DailyCalendar />
      </ScheduleDnd>
    </ShiftMenuHost>
  );
}

function DailyCalendar() {
  const ctx = useSchedule();
  const ws = ctx.weekStart.valueOf();
  const weeks = useMemo(
    () => Array.from({ length: 4 }, (_, w) => Array.from({ length: 7 }, (_, d) => ctx.weekStart.add(w * 7 + d, 'day'))),
    [ws],
  );
  const byDay = useMemo(() => {
    const grouped = groupByStartDay(ctx.shifts);
    const out = new Map<string, Shift[]>();
    for (const [k, list] of grouped) out.set(k, sortByPersonName(list, ctx.peopleById));
    return out;
  }, [ctx.shifts, ctx.peopleById]);
  const today = todayKey();

  return (
    <div className={`sv-daily ${ctx.isMobile ? 'mobile' : ''}`}>
      {weeks.map((days, wi) => (
        <section key={wi} className="sv-daily-week">
          {wi > 0 && (
            <div className="sv-daily-weekhead">
              {days[0].format('MM/DD')} - {days[6].format('MM/DD')}
            </div>
          )}
          <div className="sv-daily-row">
            {days.map((day) => {
              const k = dateKey(day);
              return <DayCard key={k} day={day} date={k} shifts={byDay.get(k) ?? []} isToday={k === today} />;
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

function DayCard({ day, date, shifts, isToday }: { day: Dayjs; date: string; shifts: Shift[]; isToday: boolean }) {
  const ctx = useSchedule();
  const target = { kind: 'day' as const, date };
  const { setNodeRef, isOver } = useDropTarget(`d:${date}`, target);
  const n = shifts.length;

  return (
    <div
      ref={setNodeRef}
      role="button"
      tabIndex={0}
      className={`sv-daycard ${isToday ? 'today' : ''} ${isOver ? 'over' : ''} ${ctx.clipboard ? 'pasteable' : ''}`}
      onMouseEnter={() => ctx.setHoverTarget(target)}
      onMouseLeave={() => ctx.setHoverTarget(null)}
      onClickCapture={(e) => {
        // With a shift on the clipboard, a click anywhere on the card (shift blocks included) pastes
        // onto this day. Capturing here keeps the block from opening Edit. The copy icon still copies.
        if (!ctx.clipboard || ctx.selectMode || (e.target as Element).closest('.sv-copy')) return;
        e.stopPropagation();
        if (!clicksSuppressed()) void ctx.pasteAt(target);
      }}
      onClick={() => {
        if (clicksSuppressed()) return;
        ctx.openDayDetail(date);
      }}
      onKeyDownCapture={(e) => {
        // Keyboard twin of onClickCapture: Enter/Space on a shift block (or Enter on the card) pastes too.
        if (!ctx.clipboard || ctx.selectMode || (e.target as Element).closest('.sv-copy')) return;
        const onCard = e.target === e.currentTarget;
        if (!(e.key === 'Enter' || (e.key === ' ' && !onCard))) return;
        e.preventDefault();
        e.stopPropagation();
        void ctx.pasteAt(target);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) ctx.openDayDetail(date);
      }}
    >
      <div className="sv-daycard-head">
        {ctx.isMobile ? `${fmtLongDate(day)} • ${n} ${n === 1 ? 'shift' : 'shifts'}` : fmtShortDate(day)}
      </div>
      {n === 0 ? (
        <div className="sv-empty-day">No shifts scheduled</div>
      ) : (
        <div className="sv-daycard-list">
          {shifts.map((s) => {
            const role = s.roleId != null ? ctx.rolesById.get(s.roleId) : undefined;
            const name = nameOf(ctx.peopleById, s.personId);
            const time = `${fmtTimeShort(s.startTime)} - ${fmtTimeShort(shiftEnd(s))}`;
            return (
              <ShiftBlock key={s.id} shifts={[s]} dragId={`d:${s.id}`} className="sv-dblock" title={`${name} • ${time}${s.description ? ` • ${s.description}` : ''}`}>
                <div className="sv-dblock-name">{name}</div>
                <div className="sv-dblock-meta">
                  <span className="sv-dblock-time">{time}</span>
                  {role && <RoleTag role={role} />}
                </div>
              </ShiftBlock>
            );
          })}
        </div>
      )}
    </div>
  );
}
