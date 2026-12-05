// Pure layout helpers shared by the schedule views.
import type { Person, Shift } from '../../../shared/types';
import { dateKey, dayjs, shiftEnd, shiftStart, type Dayjs } from '../../lib/time';

/** A shift (or a merged group of identical shifts) clipped to one local day. */
export interface DayPiece {
  key: string;
  shifts: Shift[];
  /** Full shift start / end (not clipped). */
  start: Dayjs;
  end: Dayjs;
  /** Clipped segment, minutes after local midnight of the day (0..1440). */
  startMin: number;
  endMin: number;
  /** True when the shift started on an earlier day (overnight continuation). */
  cont: boolean;
  merged: boolean;
}

export const nameOf = (peopleById: Map<string, Person>, personId: string) => peopleById.get(personId)?.name ?? 'Former member';

export function sortByPersonName(shifts: Shift[], peopleById: Map<string, Person>): Shift[] {
  return [...shifts].sort(
    (a, b) =>
      nameOf(peopleById, a.personId).localeCompare(nameOf(peopleById, b.personId)) ||
      new Date(a.startTime).getTime() - new Date(b.startTime).getTime(),
  );
}

/** Shifts whose START falls in [from, to). */
export function shiftsStartingIn(shifts: Shift[], from: Dayjs, to: Dayjs): Shift[] {
  const a = from.valueOf();
  const b = to.valueOf();
  return shifts.filter((s) => {
    const t = new Date(s.startTime).getTime();
    return t >= a && t < b;
  });
}

/** Group shifts by the local date key of their start. */
export function groupByStartDay(shifts: Shift[]): Map<string, Shift[]> {
  const m = new Map<string, Shift[]>();
  for (const s of shifts) {
    const k = dateKey(s.startTime);
    const list = m.get(k);
    if (list) list.push(s);
    else m.set(k, [s]);
  }
  return m;
}

/**
 * Pieces of every shift that touches the local day: shifts starting that day (clipped at 24:00)
 * and continuations of shifts that started the day before (from 0:00). With `merge`, shifts with
 * identical start AND end become one merged piece.
 */
export function dayPieces(shifts: Shift[], day: Dayjs, peopleById: Map<string, Person>, merge: boolean): DayPiece[] {
  const dayStart = day.startOf('day');
  const dayEnd = dayStart.add(1, 'day');
  const ds = dayStart.valueOf();
  const de = dayEnd.valueOf();
  const raw: { shift: Shift; start: Dayjs; end: Dayjs }[] = [];
  for (const shift of shifts) {
    const start = shiftStart(shift);
    const end = shiftEnd(shift);
    if (start.valueOf() < de && end.valueOf() > ds) raw.push({ shift, start, end });
  }

  const toPiece = (list: Shift[], start: Dayjs, end: Dayjs, merged: boolean): DayPiece => {
    const segStart = start.valueOf() < ds ? dayStart : start;
    const segEnd = end.valueOf() > de ? dayEnd : end;
    const startMin = Math.max(0, Math.min(1440, segStart.diff(dayStart, 'minute')));
    const endMin = Math.max(startMin, Math.min(1440, segEnd.valueOf() >= de ? 1440 : segEnd.diff(dayStart, 'minute')));
    const cont = start.valueOf() < ds;
    const key = merged ? `m:${start.valueOf()}:${end.valueOf()}:${cont ? 'c' : 's'}` : `${list[0].id}${cont ? ':c' : ''}`;
    return { key, shifts: list, start, end, startMin, endMin, cont, merged };
  };

  if (!merge) {
    return raw
      .map((r) => toPiece([r.shift], r.start, r.end, false))
      .sort((a, b) => a.startMin - b.startMin || nameOf(peopleById, a.shifts[0].personId).localeCompare(nameOf(peopleById, b.shifts[0].personId)));
  }

  const groups = new Map<string, { list: Shift[]; start: Dayjs; end: Dayjs }>();
  for (const r of raw) {
    const k = `${r.start.valueOf()}|${r.end.valueOf()}`;
    const g = groups.get(k);
    if (g) g.list.push(r.shift);
    else groups.set(k, { list: [r.shift], start: r.start, end: r.end });
  }
  const out: DayPiece[] = [];
  for (const g of groups.values()) {
    out.push(toPiece(sortByPersonName(g.list, peopleById), g.start, g.end, g.list.length > 1));
  }
  return out.sort((a, b) => a.startMin - b.startMin || nameOf(peopleById, a.shifts[0].personId).localeCompare(nameOf(peopleById, b.shifts[0].personId)));
}

export interface Placed<T> {
  item: T;
  col: number;
  /** Number of columns in this item's overlapping cluster. */
  cols: number;
  cluster: number;
}

/**
 * Side-by-side column layout for overlapping items. `minMinutes` is the minimum visual length of
 * an item (blocks have a minimum pixel height, so short items can still collide visually).
 */
export function clusterLayout<T extends { startMin: number; endMin: number }>(items: T[], minMinutes = 0): Placed<T>[] {
  const sorted = [...items].sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
  const out: Placed<T>[] = [];
  let clusterItems: Placed<T>[] = [];
  let colEnds: number[] = [];
  let clusterEnd = -1;
  let cluster = 0;

  const close = () => {
    for (const p of clusterItems) p.cols = colEnds.length;
    clusterItems = [];
    colEnds = [];
  };

  for (const item of sorted) {
    const visEnd = Math.max(item.endMin, item.startMin + minMinutes);
    if (item.startMin >= clusterEnd && clusterItems.length) {
      close();
      cluster++;
    }
    let col = colEnds.findIndex((e) => e <= item.startMin);
    if (col === -1) {
      col = colEnds.length;
      colEnds.push(visEnd);
    } else {
      colEnds[col] = visEnd;
    }
    const placed: Placed<T> = { item, col, cols: 1, cluster };
    clusterItems.push(placed);
    out.push(placed);
    clusterEnd = Math.max(clusterEnd, visEnd);
  }
  close();
  return out;
}

export interface CappedLayout<T> {
  /** Items that get a column (col < maxCols); `cols` is capped at maxCols. */
  visible: Placed<T>[];
  /** Per overflowing cluster: the items that did not fit, and the cluster's top (minutes). */
  overflow: { cluster: number; top: number; items: T[] }[];
}

/**
 * clusterLayout with at most `maxCols` side-by-side columns per cluster. Clusters that fit keep the
 * plain layout. In a cluster that overflows, items are placed in `priority` order (first = most
 * important) into the first column where they do not visually overlap; the rest overflow. This
 * keeps e.g. long or merged blocks visible instead of whichever items happen to start first.
 */
export function clusterLayoutCapped<T extends { startMin: number; endMin: number }>(
  items: T[],
  minMinutes: number,
  maxCols: number,
  priority: (a: T, b: T) => number,
): CappedLayout<T> {
  const byCluster = new Map<number, Placed<T>[]>();
  for (const p of clusterLayout(items, minMinutes)) {
    const list = byCluster.get(p.cluster);
    if (list) list.push(p);
    else byCluster.set(p.cluster, [p]);
  }
  const visEnd = (t: T) => Math.max(t.endMin, t.startMin + minMinutes);
  const visible: Placed<T>[] = [];
  const overflow: CappedLayout<T>['overflow'] = [];
  for (const [cluster, list] of byCluster) {
    if (list[0].cols <= maxCols) {
      visible.push(...list);
      continue;
    }
    const columns: T[][] = Array.from({ length: maxCols }, () => []);
    const placed: Placed<T>[] = [];
    const hidden: T[] = [];
    for (const { item } of [...list].sort((a, b) => priority(a.item, b.item))) {
      const col = columns.findIndex((c) => c.every((o) => visEnd(o) <= item.startMin || o.startMin >= visEnd(item)));
      if (col === -1) hidden.push(item);
      else {
        columns[col].push(item);
        placed.push({ item, col, cols: 0, cluster });
      }
    }
    const used = columns.filter((c) => c.length).length;
    for (const p of placed) p.cols = used;
    visible.push(...placed);
    overflow.push({
      cluster,
      top: Math.min(...list.map((p) => p.item.startMin)),
      items: hidden.sort((a, b) => a.startMin - b.startMin),
    });
  }
  return { visible, overflow };
}

/** Overflow priority for Weekly: merged (more shifts) first, then longer, then earlier. */
export const piecePriority = (a: DayPiece, b: DayPiece) =>
  b.shifts.length - a.shifts.length || b.endMin - b.startMin - (a.endMin - a.startMin) || a.startMin - b.startMin || a.key.localeCompare(b.key);

/** Sum of shift hours. */
export const totalHours = (shifts: Shift[]) => shifts.reduce((n, s) => n + s.durationHours, 0);

/** Approved time off of any of `personIds` overlapping [from, to)? */
export function hasTimeOff(
  timeOff: { personId: string; startTime: string; endTime: string }[],
  personIds: Set<string>,
  from: number,
  to: number,
): boolean {
  return timeOff.some((t) => personIds.has(t.personId) && !(new Date(t.endTime).getTime() <= from || new Date(t.startTime).getTime() >= to));
}

export const todayKey = () => dateKey(dayjs());
