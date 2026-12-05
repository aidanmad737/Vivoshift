// CONTRACT between the schedule page (state/actions owner: SchedulePage.tsx) and the
// view components (DailyView, GridView, WeeklyView, DayDetailView). Do not change shapes
// without updating both sides.
import { createContext, useContext } from 'react';
import type { Person, Role, Shift, TimeOffRequest, Unavailability } from '../../shared/types';
import type { Dayjs } from '../lib/time';

export type ScheduleViewMode = 'daily' | 'grid' | 'weekly';

/** Where the pointer currently is, for Ctrl/Cmd+V paste. */
export type HoverTarget =
  | { kind: 'hour'; date: string; hour: number } // Weekly: empty hour cell (date = 'YYYY-MM-DD' local)
  | { kind: 'day'; date: string } // Daily: day card
  | { kind: 'cell'; date: string; personId: string } // Grid: person x day cell
  | null;

/** One move produced by a drag-drop. newStart is the full new local start; personId only for Grid reassign. */
export interface ShiftMove {
  shift: Shift;
  newStart: Dayjs;
  newPersonId?: string;
}

export interface CreatePrefill {
  date: string; // 'YYYY-MM-DD'
  start?: string; // 'HH:MM' (default '09:00')
  end?: string; // 'HH:MM' (default '17:00'); '00:00' = midnight end of day
  personIds?: string[];
  tab?: 'single' | 'recurring';
}

export interface ScheduleCtx {
  viewMode: ScheduleViewMode;
  /** Local Monday 00:00 of the selected week. */
  weekStart: Dayjs;
  /** Loaded shifts (selected week, plus 4 weeks for Daily, plus one day before for overnight continuations), ALREADY filtered by the role filter. */
  shifts: Shift[];
  /** The same loaded shifts WITHOUT the role filter (for rule-1 checks such as the Weekly drag tint). */
  allShifts: Shift[];
  people: Person[]; // A–Z
  roles: Role[];
  rolesById: Map<number, Role>;
  peopleById: Map<string, Person>;
  /** Approved time off overlapping the visible range (for red drag tint). */
  approvedTimeOff: TimeOffRequest[];
  unavailability: Unavailability[];
  isMobile: boolean;

  // Multi-select delete mode. While true: clicking a block toggles selection; drag & copy are disabled.
  selectMode: boolean;
  selectedIds: Set<string>;
  toggleSelected: (shiftId: string) => void;

  // Clipboard (persists until Esc). Views render a copy icon on hover that calls copyShift.
  clipboard: Shift | null;
  copyShift: (shift: Shift) => void;
  /** Views call this on mouseenter/mouseleave of droppable targets; Ctrl/Cmd+V pastes at it. */
  setHoverTarget: (t: HoverTarget) => void;
  /** Paste the clipboard shift at a target (Weekly: hour; Daily: day keeps time; Grid: cell keeps time + reassigns person). */
  pasteAt: (t: Exclude<HoverTarget, null>) => Promise<void>;

  /** Currently "selected" shift for Ctrl/Cmd+C (set on click/focus of a block). */
  focusedShiftId: string | null;
  setFocusedShiftId: (id: string | null) => void;

  // Modals owned by the page
  openCreate: (prefill: CreatePrefill) => void;
  openEdit: (shift: Shift) => void;
  /** For merged blocks / "+N more": list then Edit. */
  openSelectShift: (shifts: Shift[]) => void;
  /** Daily -> Day Detail for a date ('YYYY-MM-DD'); null returns to the Daily calendar. */
  openDayDetail: (date: string | null) => void;
  dayDetailDate: string | null;

  // Mutations (all optimistic where sensible, push to the Undo stack, show the conflict modal on soft 409, toast on errors)
  /** Drag-drop moves (several for a merged block). */
  moveShifts: (moves: ShiftMove[]) => Promise<void>;
  /** Grid inline quick entry: create one shift for person on date with start minute + duration. */
  createQuick: (personId: string, date: string, startMinute: number, durationHours: number) => Promise<void>;
  /** Confirm + delete one shift (context menu). */
  deleteShift: (shift: Shift) => Promise<void>;
}

export const ScheduleContext = createContext<ScheduleCtx | null>(null);

export function useSchedule(): ScheduleCtx {
  const v = useContext(ScheduleContext);
  if (!v) throw new Error('useSchedule must be used inside the SchedulePage provider');
  return v;
}

/** Hour height in px per view (spec). */
export const WEEKLY_HOUR_PX = 56;
export const DAY_DETAIL_HOUR_PX = 60;
