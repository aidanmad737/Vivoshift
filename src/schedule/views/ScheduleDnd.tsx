import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import type { Shift } from '../../../shared/types';
import { useSchedule, type HoverTarget, type ShiftMove } from '../ScheduleContext';
import { atTime, dayjs, parseDateKey, toHHMM } from '../../lib/time';
import { useShiftMenu } from './ShiftContextMenu';
import { suppressClicks } from './useLongPress';
import { DragPreview } from './DragPreview';

export type DropTarget = Exclude<HoverTarget, null>;

export interface DragData {
  shifts: Shift[];
}

interface DragState {
  active: Shift[] | null;
  over: DropTarget | null;
}

const DragStateCtx = createContext<DragState>({ active: null, over: null });
export const useDragState = () => useContext(DragStateCtx);

/** Register a drop target (Weekly hour, Daily day, Grid cell). */
export function useDropTarget(id: string, target: DropTarget) {
  return useDroppable({ id, data: target });
}

/** Compute the moves for dropping `shifts` on `target`. No-op moves are dropped. */
export function movesFor(shifts: Shift[], target: DropTarget): ShiftMove[] {
  const out: ShiftMove[] = [];
  for (const shift of shifts) {
    const s = dayjs(shift.startTime);
    let newStart;
    let newPersonId: string | undefined;
    if (target.kind === 'hour') {
      newStart = atTime(target.date, toHHMM(target.hour, 0));
    } else {
      newStart = parseDateKey(target.date).hour(s.hour()).minute(s.minute()).second(0).millisecond(0);
      if (target.kind === 'cell' && target.personId !== shift.personId) newPersonId = target.personId;
    }
    if (newStart.valueOf() !== s.valueOf() || newPersonId) out.push({ shift, newStart, newPersonId });
  }
  return out;
}

function isTouchEvent(e: Event | null): e is TouchEvent {
  return typeof TouchEvent !== 'undefined' && e instanceof TouchEvent;
}

/**
 * DnD context for one view. Mouse and touch both use a 200ms press-and-hold before a drag starts,
 * so a quick click stays a click. A floating preview shows the drop target ("Wed, Dec 3 9 AM")
 * or "Invalid drop". On touch, holding without moving and releasing opens the context menu.
 */
export function ScheduleDnd({ children }: { children: ReactNode }) {
  const ctx = useSchedule();
  const { openMenu } = useShiftMenu();
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
  );
  const [active, setActive] = useState<Shift[] | null>(null);
  const [over, setOver] = useState<DropTarget | null>(null);

  const onDragStart = useCallback((e: DragStartEvent) => {
    const data = e.active.data.current as DragData | undefined;
    setActive(data?.shifts ?? null);
    setOver(null);
  }, []);

  const onDragOver = useCallback((e: DragOverEvent) => {
    setOver((e.over?.data.current as DropTarget | undefined) ?? null);
  }, []);

  const reset = useCallback(() => {
    setActive(null);
    setOver(null);
  }, []);

  const onDragEnd = useCallback(
    (e: DragEndEvent) => {
      reset();
      const data = e.active.data.current as DragData | undefined;
      if (!data) return;
      const moved = Math.hypot(e.delta.x, e.delta.y);
      if (moved < 8) {
        // Press-and-hold without moving. On touch this is the long-press context menu.
        const act = e.activatorEvent;
        if (isTouchEvent(act) && data.shifts.length === 1 && !ctx.selectMode) {
          const t = act.touches[0] ?? act.changedTouches[0];
          if (t) {
            suppressClicks(600);
            openMenu(data.shifts[0], t.clientX, t.clientY);
          }
        }
        return;
      }
      suppressClicks(350);
      const target = (e.over?.data.current as DropTarget | undefined) ?? null;
      if (!target) return;
      const moves = movesFor(data.shifts, target);
      if (moves.length) void ctx.moveShifts(moves);
    },
    [ctx, openMenu, reset],
  );

  const state = useMemo(() => ({ active, over }), [active, over]);

  return (
    <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={reset}>
      <DragStateCtx.Provider value={state}>{children}</DragStateCtx.Provider>
      {createPortal(<DragOverlay dropAnimation={null}>{active ? <DragPreview shifts={active} target={over} /> : null}</DragOverlay>, document.body)}
    </DndContext>
  );
}
