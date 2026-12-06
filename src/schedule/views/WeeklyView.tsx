import { useLayoutEffect, useMemo, useRef } from 'react';
import { Plus } from 'lucide-react';
import { useSchedule, WEEKLY_HOUR_PX } from '../ScheduleContext';
import { RoleTag } from '../../components/ui/bits';
import { dateKey, fmtShortDate, fmtTime, shortName, toHHMM, weekDays, type Dayjs } from '../../lib/time';
import { ShiftBlock } from './ShiftBlock';
import { ShiftMenuHost } from './ShiftContextMenu';
import { ScheduleDnd, useDragState, useDropTarget } from './ScheduleDnd';
import { clusterLayoutCapped, dayPieces, hasTimeOff, nameOf, piecePriority, todayKey, type DayPiece, type Placed } from './layout';
import { clicksSuppressed } from './useLongPress';
import './views.css';

const HOUR = WEEKLY_HOUR_PX;
const MAX_COLS = 3;
const MIN_BLOCK_PX = 32;
/** Width of the right-hand strip that holds the "+N more" badge in an overflowing cluster. */
const MORE_STRIP_PX = 34;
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
  pieces: DayPiece[];
  visible: Placed<DayPiece>[];
  /** Clusters with more than MAX_COLS columns: their blocks leave a strip on the right for the badge. */
  overflowClusters: Set<number>;
  more: { top: number; shifts: DayPiece['shifts'] }[];
}

type DragTint = 'red' | 'blue';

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
        // Up to MAX_COLS blocks side by side; in a cluster that has more, long / merged blocks are kept
        // visible first and the rest go into "+N more" (anchored at the cluster's top, in its own strip).
        const { visible, overflow } = clusterLayoutCapped(pieces, (MIN_BLOCK_PX / HOUR) * 60, MAX_COLS, piecePriority);
        const more = overflow.map((o) => ({ top: (o.top / 60) * HOUR, shifts: o.items.flatMap((p) => p.shifts) }));
        return { date: dateKey(day), day, pieces, visible, overflowClusters: new Set(overflow.map((o) => o.cluster)), more };
      }),
    [days, ctx.shifts, ctx.peopleById],
  );

  // Drag tints, computed once per drag start (pointer moves only change the hovered cell):
  // red = a dragged person has approved time off in that hour; blue = a valid drop: no other shift
  // occupies the cell, and moving the dragged shift(s) to that hour (duration kept) would not overlap
  // the same person's other shifts (rule 1; the API would refuse it). Other cells get no tint.
  const dragTints = useMemo(() => {
    const map = new Map<string, DragTint>();
    if (!active) return map;
    const ids = new Set(active.map((s) => s.personId));
    const dragged = new Set(active.map((s) => s.id));
    // Unfiltered: a shift hidden by the role filter still blocks the drop. Ends use the API's rounding to whole minutes.
    const endOf = (start: number, hours: number) => start + Math.round(hours * 60) * 60_000;
    const busyByPerson = new Map<string, { start: number; end: number }[]>();
    for (const s of ctx.allShifts) {
      if (dragged.has(s.id) || !ids.has(s.personId)) continue;
      const start = new Date(s.startTime).getTime();
      const list = busyByPerson.get(s.personId) ?? [];
      list.push({ start, end: endOf(start, s.durationHours) });
      busyByPerson.set(s.personId, list);
    }
    const wouldOverlap = (at: number) =>
      active.some((s) => {
        const end = endOf(at, s.durationHours);
        return (busyByPerson.get(s.personId) ?? []).some((b) => b.start < end && b.end > at);
      });
    for (const { date, day, pieces } of layouts) {
      const others = pieces.filter((p) => p.shifts.some((s) => !dragged.has(s.id)));
      for (const h of HOURS) {
        const from = day.hour(h).valueOf();
        const to = day.hour(h).add(1, 'hour').valueOf();
        if (hasTimeOff(ctx.approvedTimeOff, ids, from, to)) map.set(`${date}|${h}`, 'red');
        else if (!others.some((p) => p.startMin < (h + 1) * 60 && p.endMin > h * 60) && !wouldOverlap(from))
          map.set(`${date}|${h}`, 'blue');
      }
    }
    return map;
  }, [active, layouts, ctx.allShifts, ctx.approvedTimeOff]);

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
              <HourCell key={h} date={l.date} hour={h} dragTint={dragTints.get(`${l.date}|${h}`)} dragging={!!active} />
            ))}
            <div className="sv-week-layer">
              {l.visible.map((p) => (
                <WeeklyBlock key={p.item.key} placed={p} date={l.date} reserveStrip={l.overflowClusters.has(p.cluster)} />
              ))}
              {l.more.map((m, i) => (
                <button
                  key={i}
                  type="button"
                  className="sv-more"
                  style={{ top: m.top + 2, width: MORE_STRIP_PX - 4 }}
                  title={`${m.shifts.length} more`}
                  onClick={() => ctx.openSelectShift(m.shifts)}
                >
                  <span>+{m.shifts.length}</span>
                  <span>more</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function HourCell({ date, hour, dragTint, dragging }: { date: string; hour: number; dragTint: DragTint | undefined; dragging: boolean }) {
  const ctx = useSchedule();
  const target = { kind: 'hour' as const, date, hour };
  const { setNodeRef, isOver } = useDropTarget(`h:${date}:${hour}`, target);
  // Hovering always draws the drop-over outline, but only a valid cell is blue.
  const over = dragging && isOver;
  const tint = dragging && dragTint === 'red' ? 'tint-red' : dragging && dragTint === 'blue' ? 'tint-blue' : '';
  return (
    <div
      ref={setNodeRef}
      className={`sv-hour ${tint} ${over ? 'drop-over' : ''} ${ctx.clipboard ? 'pasteable' : ''}`}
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

function WeeklyBlock({ placed, date, reserveStrip }: { placed: Placed<DayPiece>; date: string; reserveStrip: boolean }) {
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
    // In a cluster with a "+N more" badge, blocks share the width left of the badge strip.
    left: reserveStrip ? `calc((100% - ${MORE_STRIP_PX}px) * ${col / cols} + 2px)` : `calc(${(col * 100) / cols}% + 2px)`,
    width: reserveStrip ? `calc((100% - ${MORE_STRIP_PX}px) / ${cols} - 4px)` : `calc(${100 / cols}% - 4px)`,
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
