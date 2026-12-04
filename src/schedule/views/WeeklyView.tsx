import { useLayoutEffect, useMemo, useRef } from 'react';
import { Plus } from 'lucide-react';
import { useSchedule, WEEKLY_HOUR_PX } from '../ScheduleContext';
import { RoleTag } from '../../components/ui/bits';
import { dateKey, fmtShortDate, fmtTime, shortName, toHHMM, weekDays, type Dayjs } from '../../lib/time';
import { ShiftBlock } from './ShiftBlock';
import { ShiftMenuHost } from './ShiftContextMenu';
import { ScheduleDnd, useDragState, useDropTarget } from './ScheduleDnd';
import { clusterLayout, dayPieces, hasTimeOff, nameOf, todayKey, type DayPiece, type Placed } from './layout';
import { clicksSuppressed } from './useLongPress';
import './views.css';

const HOUR = WEEKLY_HOUR_PX;
const MAX_COLS = 3;
const MIN_BLOCK_PX = 32;
const HOURS = Array.from({ length: 24 }, (_, h) => h);

const hourLabel = (h: number) => (h === 0 ? '' : `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'}`);

/** C. Weekly view: 7 day columns x 24 hour rows (desktop); a list of day cards on mobile. */
export function WeeklyView() {
  const ctx = useSchedule();
  return (
    <ShiftMenuHost>
      <ScheduleDnd>{ctx.isMobile ? <WeeklyMobile /> : <WeeklyGrid />}</ScheduleDnd>
    </ShiftMenuHost>
  );
}

interface DayLayout {
  date: string;
  day: Dayjs;
  visible: Placed<DayPiece>[];
  more: { top: number; shifts: DayPiece['shifts'] }[];
}

function useWeekDays() {
  const ctx = useSchedule();
  const ws = ctx.weekStart.valueOf();
  return useMemo(() => weekDays(ctx.weekStart), [ws]);
}

function WeeklyGrid() {
  const ctx = useSchedule();
  const { active } = useDragState();
  const days = useWeekDays();
  const today = todayKey();
  const scrollRef = useRef<HTMLDivElement>(null);

  // Auto-scroll to 6 AM on load.
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 6 * HOUR - 12; // keep the "6 AM" label visible under the sticky header
  }, []);

  const layouts: DayLayout[] = useMemo(
    () =>
      days.map((day) => {
        const pieces = dayPieces(ctx.shifts, day, ctx.peopleById, true);
        const placed = clusterLayout(pieces, (MIN_BLOCK_PX / HOUR) * 60);
        const visible: Placed<DayPiece>[] = [];
        const hiddenByCluster = new Map<number, Placed<DayPiece>[]>();
        for (const p of placed) {
          if (p.col < MAX_COLS) visible.push({ ...p, cols: Math.min(p.cols, MAX_COLS) });
          else {
            const list = hiddenByCluster.get(p.cluster) ?? [];
            list.push(p);
            hiddenByCluster.set(p.cluster, list);
          }
        }
        const more = [...hiddenByCluster.values()].map((list) => ({
          top: (Math.min(...list.map((p) => p.item.startMin)) / 60) * HOUR,
          shifts: list.flatMap((p) => p.item.shifts),
        }));
        return { date: dateKey(day), day, visible, more };
      }),
    [days, ctx.shifts, ctx.peopleById],
  );

  // Red tint: cells where a dragged person has approved time off.
  const timeOffCells = useMemo(() => {
    const set = new Set<string>();
    if (!active) return set;
    const ids = new Set(active.map((s) => s.personId));
    for (const day of days) {
      const k = dateKey(day);
      for (const h of HOURS) {
        const from = day.hour(h).valueOf();
        const to = day.hour(h).add(1, 'hour').valueOf();
        if (hasTimeOff(ctx.approvedTimeOff, ids, from, to)) set.add(`${k}|${h}`);
      }
    }
    return set;
  }, [active, days, ctx.approvedTimeOff]);

  return (
    <div className="sv-week card" ref={scrollRef}>
      <div className="sv-week-head">
        <div className="sv-week-gutter-head" />
        {layouts.map(({ date, day }) => (
          <div key={date} className={`sv-week-dayhead ${date === today ? 'today' : ''}`}>
            <span>{fmtShortDate(day)}</span>
            <button
              type="button"
              className="sv-plus"
              title="Create shift"
              aria-label={`Create shift on ${fmtShortDate(day)}`}
              onClick={() => ctx.openCreate({ date, start: '09:00', end: '17:00' })}
            >
              <Plus size={14} />
            </button>
          </div>
        ))}
      </div>
      <div className="sv-week-body" style={{ height: 24 * HOUR }}>
        <div className="sv-week-gutter">
          {HOURS.map((h) => (
            <div key={h} className="sv-week-hourlabel" style={{ top: h * HOUR }}>
              {hourLabel(h)}
            </div>
          ))}
        </div>
        {layouts.map((l) => (
          <div key={l.date} className={`sv-week-col ${l.date === today ? 'today' : ''}`}>
            {HOURS.map((h) => (
              <HourCell key={h} date={l.date} hour={h} timeOff={timeOffCells.has(`${l.date}|${h}`)} dragging={!!active} />
            ))}
            <div className="sv-week-layer">
              {l.visible.map((p) => (
                <WeeklyBlock key={p.item.key} placed={p} date={l.date} />
              ))}
              {l.more.map((m, i) => (
                <button key={i} type="button" className="sv-more" style={{ top: m.top + 2 }} onClick={() => ctx.openSelectShift(m.shifts)}>
                  +{m.shifts.length} more
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function HourCell({ date, hour, timeOff, dragging }: { date: string; hour: number; timeOff: boolean; dragging: boolean }) {
  const ctx = useSchedule();
  const target = { kind: 'hour' as const, date, hour };
  const { setNodeRef, isOver } = useDropTarget(`h:${date}:${hour}`, target);
  const tint = dragging && timeOff ? 'tint-red' : isOver ? 'tint-blue' : '';
  return (
    <div
      ref={setNodeRef}
      className={`sv-hour ${tint} ${ctx.clipboard ? 'pasteable' : ''}`}
      style={{ height: HOUR }}
      onMouseEnter={() => ctx.setHoverTarget(target)}
      onMouseLeave={() => ctx.setHoverTarget(null)}
      onClick={() => {
        if (clicksSuppressed() || ctx.selectMode) return;
        if (ctx.clipboard) {
          void ctx.pasteAt(target);
          return;
        }
        ctx.openCreate({ date, start: toHHMM(hour, 0), end: toHHMM((hour + 1) % 24, 0) });
      }}
    />
  );
}

function WeeklyBlock({ placed, date }: { placed: Placed<DayPiece>; date: string }) {
  const ctx = useSchedule();
  const { item, col, cols } = placed;
  const hours = (item.endMin - item.startMin) / 60;
  const top = (item.startMin / 60) * HOUR;
  const height = Math.max(hours * HOUR - 4, MIN_BLOCK_PX);
  const first = item.shifts[0];
  const role = first.roleId != null ? ctx.rolesById.get(first.roleId) : undefined;
  const time = `${fmtTime(item.start)} - ${fmtTime(item.end)}`;
  const cont = item.cont ? ' (cont.)' : '';
  const style = {
    position: 'absolute' as const,
    top,
    height,
    left: `calc(${(col * 100) / cols}% + 2px)`,
    width: `calc(${100 / cols}% - 4px)`,
  };

  if (item.merged) {
    const names = item.shifts.map((s) => shortName(nameOf(ctx.peopleById, s.personId)));
    return (
      <ShiftBlock shifts={item.shifts} dragId={`w:${date}:${item.key}`} className="sv-wblock" style={style} title={`${item.shifts.length} employees • ${time}`}>
        <div className="sv-wb-name">
          {item.shifts.length} employees{cont}
        </div>
        <div className="sv-wb-time">{time}</div>
        {names.slice(0, 3).map((n, i) => (
          <div key={i} className="sv-wb-line">
            {n}
          </div>
        ))}
        {names.length > 3 && <div className="sv-wb-line sv-wb-more">+{names.length - 3} more</div>}
      </ShiftBlock>
    );
  }

  const name = nameOf(ctx.peopleById, first.personId);
  return (
    <ShiftBlock shifts={item.shifts} dragId={`w:${date}:${item.key}`} className="sv-wblock" style={style} title={`${name} • ${time}${first.description ? ` • ${first.description}` : ''}`}>
      <div className="sv-wb-name">
        {shortName(name)}
        {cont}
      </div>
      <div className="sv-wb-time">{time}</div>
      {role && height >= 60 && (
        <div className="sv-wb-role">
          <RoleTag role={role} />
        </div>
      )}
    </ShiftBlock>
  );
}

// ---------- Mobile: day cards ----------

function WeeklyMobile() {
  const days = useWeekDays();
  return (
    <div className="sv-mweek">
      {days.map((day) => (
        <MobileDayCard key={dateKey(day)} day={day} />
      ))}
    </div>
  );
}

function MobileDayCard({ day }: { day: Dayjs }) {
  const ctx = useSchedule();
  const date = dateKey(day);
  const pieces = useMemo(() => dayPieces(ctx.shifts, day, ctx.peopleById, false), [ctx.shifts, day, ctx.peopleById]);
  const target = { kind: 'day' as const, date };
  const { setNodeRef, isOver } = useDropTarget(`md:${date}`, target);
  const isToday = date === todayKey();
  return (
    <div
      ref={setNodeRef}
      className={`sv-mday card ${isToday ? 'today' : ''} ${isOver ? 'tint-blue' : ''}`}
      onClick={() => {
        if (clicksSuppressed() || ctx.selectMode) return;
        if (ctx.clipboard) void ctx.pasteAt(target);
      }}
    >
      <div className="sv-mday-head">
        <span className={isToday ? 'sv-today-text' : ''}>{fmtShortDate(day)}</span>
        <button
          type="button"
          className="sv-plus"
          aria-label={`Create shift on ${fmtShortDate(day)}`}
          onClick={(e) => {
            e.stopPropagation();
            ctx.openCreate({ date, start: '09:00', end: '17:00' });
          }}
        >
          <Plus size={16} />
        </button>
      </div>
      {pieces.length === 0 ? (
        <div className="sv-empty-day">No shifts scheduled</div>
      ) : (
        <div className="sv-mday-list">
          {pieces.map((p) => {
            const s = p.shifts[0];
            const role = s.roleId != null ? ctx.rolesById.get(s.roleId) : undefined;
            return (
              <ShiftBlock key={p.key} shifts={p.shifts} dragId={`m:${date}:${p.key}`} className="sv-mblock" dimmed={p.cont}>
                <div className="sv-mblock-main">
                  <div className="sv-wb-name">
                    {nameOf(ctx.peopleById, s.personId)}
                    {p.cont ? ' (cont.)' : ''}
                  </div>
                  <div className="sv-wb-time">
                    {fmtTime(p.start)} - {fmtTime(p.end)}
                  </div>
                </div>
                {role && <RoleTag role={role} />}
              </ShiftBlock>
            );
          })}
        </div>
      )}
    </div>
  );
}
