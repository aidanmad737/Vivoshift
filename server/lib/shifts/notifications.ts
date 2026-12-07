// "Schedule Updated" notifications (spec section 9) for manager shift writes.
// All dates are rendered in the acting manager's timezone (X-Timezone).
import type { DbOrTx } from '../../db/client.js';
import { notify } from '../notify.js';
import { shiftEnd, type ShiftRow } from '../serialize.js';
import { dayjs, fmt } from '../time.js';

const TITLE = 'Schedule Updated';
const TYPE = 'schedule_updated' as const;

type ShiftLike = Pick<ShiftRow, 'personId' | 'startTime' | 'durationHours'>;

/** In-app link that opens the schedule at that local date. */
export const scheduleLink = (d: Date, zone: string) => `/shifts?date=${dayjs(d).tz(zone).format('YYYY-MM-DD')}`;

/** "Tue, Mar 4, 9:00 AM–5:00 PM" */
export const shiftRange = (s: ShiftLike, zone: string) =>
  `${fmt.weekdayDateTime(s.startTime, zone)}–${fmt.time(shiftEnd(s), zone)}`;

const byStart = (a: ShiftLike, b: ShiftLike) => a.startTime.getTime() - b.startTime.getTime();

function groupByPerson<T extends ShiftLike>(rows: T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const r of rows) {
    const list = map.get(r.personId) ?? [];
    list.push(r);
    map.set(r.personId, list);
  }
  for (const list of map.values()) list.sort(byStart);
  return map;
}

/** Created shifts: one notification per person ("You were scheduled ..."). */
export async function notifyScheduled(db: DbOrTx, rows: ShiftLike[], zone: string): Promise<void> {
  for (const [personId, list] of groupByPerson(rows)) {
    const first = list[0];
    const body =
      list.length === 1
        ? `You were scheduled ${shiftRange(first, zone)}`
        : `You were scheduled for ${list.length} new shifts, starting ${shiftRange(first, zone)}`;
    await notify(db, [personId], { type: TYPE, title: TITLE, body, link: scheduleLink(first.startTime, zone) });
  }
}

/** Deleted shifts: one notification per person ("Your shift on Mar 4 was removed"). */
export async function notifyRemoved(db: DbOrTx, rows: ShiftLike[], zone: string): Promise<void> {
  for (const [personId, list] of groupByPerson(rows)) {
    const first = list[0];
    let body: string;
    if (list.length === 1) {
      body = `Your shift on ${fmt.date(first.startTime, zone)} was removed`;
    } else {
      const dates = [...new Set(list.map((s) => fmt.date(s.startTime, zone)))];
      const shown = dates.slice(0, 5).join(', ') + (dates.length > 5 ? `, +${dates.length - 5} more` : '');
      body = `${list.length} of your shifts were removed (${shown})`;
    }
    await notify(db, [personId], { type: TYPE, title: TITLE, body, link: scheduleLink(first.startTime, zone) });
  }
}

/** A single shift edited by a manager: reassigned and/or moved. */
export async function notifyUpdated(db: DbOrTx, before: ShiftLike, after: ShiftLike, zone: string): Promise<void> {
  const link = scheduleLink(after.startTime, zone);
  if (before.personId !== after.personId) {
    await notify(db, [before.personId], {
      type: TYPE,
      title: TITLE,
      body: `Your shift on ${fmt.date(before.startTime, zone)} was removed`,
      link: scheduleLink(before.startTime, zone),
    });
    await notify(db, [after.personId], {
      type: TYPE,
      title: TITLE,
      body: `You were scheduled ${shiftRange(after, zone)}`,
      link,
    });
    return;
  }
  const startChanged = before.startTime.getTime() !== after.startTime.getTime();
  const durationChanged = Number(before.durationHours) !== Number(after.durationHours);
  if (startChanged) {
    await notify(db, [after.personId], {
      type: TYPE,
      title: TITLE,
      body: `Your shift on ${fmt.date(before.startTime, zone)} was moved to ${fmt.weekdayDateTime(after.startTime, zone)}`,
      link,
    });
  } else if (durationChanged) {
    await notify(db, [after.personId], {
      type: TYPE,
      title: TITLE,
      body: `Your shift on ${fmt.date(before.startTime, zone)} was changed to ${shiftRange(after, zone)}`,
      link,
    });
  }
}
