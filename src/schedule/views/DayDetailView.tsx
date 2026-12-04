import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, Plus } from 'lucide-react';
import { DAY_DETAIL_HOUR_PX, useSchedule } from '../ScheduleContext';
import { RoleTag } from '../../components/ui/bits';
import { fmtShortDate, fmtTime, parseDateKey, toHHMM } from '../../lib/time';
import { ShiftBlock } from './ShiftBlock';
import { ShiftMenuHost } from './ShiftContextMenu';
import { clusterLayout, dayPieces, nameOf } from './layout';
import { clicksSuppressed } from './useLongPress';
import './views.css';

const HOUR = DAY_DETAIL_HOUR_PX;
const MIN_BLOCK_PX = 28;
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'}`;

/** D. Day Detail: shown by the page while ctx.dayDetailDate is set. */
export function DayDetailView() {
  const ctx = useSchedule();
  if (!ctx.dayDetailDate) return null;
  return (
    <ShiftMenuHost>
      <DayDetail key={ctx.dayDetailDate} date={ctx.dayDetailDate} />
    </ShiftMenuHost>
  );
}

function DayDetail({ date }: { date: string }) {
  const ctx = useSchedule();
  const day = useMemo(() => parseDateKey(date), [date]);
  const [filter, setFilter] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Shifts starting this day plus continuations of overnight shifts from the previous day.
  const pieces = useMemo(() => dayPieces(ctx.shifts, day, ctx.peopleById, false), [ctx.shifts, day, ctx.peopleById]);

  const working = useMemo(() => {
    const ids = [...new Set(pieces.map((p) => p.shifts[0].personId))];
    return ids.map((id) => ({ id, name: nameOf(ctx.peopleById, id) })).sort((a, b) => a.name.localeCompare(b.name));
  }, [pieces, ctx.peopleById]);

  const activeFilter = filter && working.some((w) => w.id === filter) ? filter : null;
  const placed = useMemo(() => {
    const shown = activeFilter ? pieces.filter((p) => p.shifts[0].personId === activeFilter) : pieces;
    return clusterLayout(shown, (MIN_BLOCK_PX / HOUR) * 60);
  }, [pieces, activeFilter]);

  // On open: scroll to 6 AM, or to the first shift if it starts earlier.
  useLayoutEffect(() => {
    const first = pieces.length ? Math.min(...pieces.map((p) => p.startMin)) : 6 * 60;
    if (scrollRef.current) scrollRef.current.scrollTop = Math.max(0, (Math.min(first, 6 * 60) / 60) * HOUR - 8);
  }, []);

  return (
    <div className={`sv-dd ${ctx.isMobile ? 'mobile' : ''}`}>
      <div className="sv-dd-header">
        <button type="button" className="icon-btn" aria-label="Back" onClick={() => ctx.openDayDetail(null)}>
          <ChevronLeft size={22} />
        </button>
        <h2 className="sv-dd-title">{fmtShortDate(day)}</h2>
      </div>

      <div className="sv-dd-body">
        <aside className="sv-dd-side">
          <button type="button" className="btn btn-primary btn-block" onClick={() => ctx.openCreate({ date })}>
            <Plus size={16} /> Create New Shift
          </button>
          <div className="sv-dd-filter">
            <div className="label">Filter by Employee</div>
            <div className="sv-dd-chips">
              <button type="button" className={`chip ${activeFilter === null ? 'active' : ''}`} onClick={() => setFilter(null)}>
                All Employees
              </button>
              {working.map((w) => (
                <button
                  type="button"
                  key={w.id}
                  className={`chip ${activeFilter === w.id ? 'active' : ''}`}
                  onClick={() => setFilter(activeFilter === w.id ? null : w.id)}
                >
                  {w.name}
                </button>
              ))}
            </div>
            {working.length === 0 && <div className="sv-empty-day">No shifts scheduled</div>}
          </div>
        </aside>

        <div className="sv-dd-timeline card" ref={scrollRef}>
          {/* Keep each overlapping lane at least ~110px wide; the timeline scrolls sideways on narrow screens. */}
          <div className="sv-dd-grid" style={{ minWidth: 64 + Math.max(1, ...placed.map((p) => p.cols)) * 110 }}>
            <div className="sv-dd-gutter" style={{ height: 24 * HOUR }}>
              {HOURS.map((h) => (
                <div key={h} className="sv-dd-hourlabel" style={{ top: h * HOUR }}>
                  {hourLabel(h)}
                </div>
              ))}
            </div>
            <div className="sv-dd-area" style={{ height: 24 * HOUR }}>
              {HOURS.map((h) => {
                const target = { kind: 'hour' as const, date, hour: h };
                return (
                  <div
                    key={h}
                    className={`sv-dd-hour ${ctx.clipboard ? 'pasteable' : ''}`}
                    style={{ height: HOUR }}
                    onMouseEnter={() => ctx.setHoverTarget(target)}
                    onMouseLeave={() => ctx.setHoverTarget(null)}
                    onClick={() => {
                      if (clicksSuppressed() || ctx.selectMode) return;
                      if (ctx.clipboard) void ctx.pasteAt(target);
                      else ctx.openCreate({ date, start: toHHMM(h, 0), end: toHHMM((h + 1) % 24, 0) });
                    }}
                  />
                );
              })}
              <div className="sv-dd-layer">
                {placed.map(({ item, col, cols }) => {
                  const s = item.shifts[0];
                  const role = s.roleId != null ? ctx.rolesById.get(s.roleId) : undefined;
                  const name = nameOf(ctx.peopleById, s.personId);
                  const top = (item.startMin / 60) * HOUR;
                  const height = Math.max(((item.endMin - item.startMin) / 60) * HOUR - 4, MIN_BLOCK_PX);
                  return (
                    <ShiftBlock
                      key={item.key}
                      shifts={item.shifts}
                      className="sv-ddblock"
                      dimmed={item.cont}
                      title={`${name} • ${fmtTime(item.start)} - ${fmtTime(item.end)}`}
                      style={{
                        position: 'absolute',
                        top,
                        height,
                        left: `calc(${(col * 100) / cols}% + 3px)`,
                        width: `calc(${100 / cols}% - 6px)`,
                      }}
                    >
                      <div className="sv-ddblock-name">
                        {name}
                        {item.cont ? ' (cont.)' : ''}
                      </div>
                      <div className="sv-ddblock-time">
                        {fmtTime(item.start)} - {fmtTime(item.end)}
                      </div>
                      {role && height >= 64 && (
                        <div className="sv-ddblock-role">
                          <RoleTag role={role} />
                        </div>
                      )}
                      {s.description && height >= 90 && <div className="sv-ddblock-desc">{s.description}</div>}
                    </ShiftBlock>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
