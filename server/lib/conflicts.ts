import { and, eq, gt, inArray, lt, notInArray, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { people, shifts, timeOffRequests, unavailability } from '../db/schema.js';
import type { SoftConflict, TimeOffConflict, UnavailabilityConflict } from '../../shared/types.js';
import { overlapError } from './http.js';
import { hhmm, type ShiftRow } from './serialize.js';
import { clockToMinutes, localDaySegments } from './time.js';

const endExpr = sql`(${shifts.startTime} + (round(${shifts.durationHours} * 60) * interval '1 minute'))`;

/** Rule 1: first shift of `personId` overlapping [start,end), excluding `excludeIds`. */
export async function findOverlappingShift(
  db: DbOrTx,
  personId: string,
  start: Date,
  end: Date,
  excludeIds: string[] = [],
): Promise<ShiftRow | null> {
  const conds = [eq(shifts.personId, personId), lt(shifts.startTime, end), sql`${endExpr} > ${start.toISOString()}::timestamptz`];
  if (excludeIds.length) conds.push(notInArray(shifts.id, excludeIds));
  const rows = await db.select().from(shifts).where(and(...conds)).limit(1);
  return rows[0] ?? null;
}

/** Rule 1 as an assertion: throws 409 overlap with "{Name} is already scheduled during this time." */
export async function assertNoOverlap(
  db: DbOrTx,
  personId: string,
  start: Date,
  end: Date,
  excludeIds: string[] = [],
): Promise<void> {
  const hit = await findOverlappingShift(db, personId, start, end, excludeIds);
  if (hit) throw overlapError(await personName(db, personId));
}

export async function personName(db: DbOrTx, personId: string): Promise<string> {
  const rows = await db.select({ name: people.name }).from(people).where(eq(people.id, personId)).limit(1);
  return rows[0]?.name ?? 'This person';
}

/**
 * Rules 2 & 3: soft conflicts for one or more people against [start,end).
 * - time off: approved (and pending too when includePending) requests overlapping (strict formula)
 * - unavailability: weekly rows overlapping the shift's local-time segments in `zone`
 *   (a shift crossing midnight is checked against both days).
 */
export async function findSoftConflicts(
  db: DbOrTx,
  personIds: string[],
  start: Date,
  end: Date,
  zone: string,
  opts: { includePending?: boolean } = {},
): Promise<SoftConflict[]> {
  if (personIds.length === 0) return [];
  const names = new Map(
    (await db.select({ id: people.id, name: people.name }).from(people).where(inArray(people.id, personIds))).map((p) => [
      p.id,
      p.name,
    ]),
  );
  const statuses: ('approved' | 'pending')[] = opts.includePending ? ['approved', 'pending'] : ['approved'];
  const tor = await db
    .select()
    .from(timeOffRequests)
    .where(
      and(
        inArray(timeOffRequests.personId, personIds),
        inArray(timeOffRequests.status, statuses),
        lt(timeOffRequests.startTime, end),
        gt(timeOffRequests.endTime, start),
      ),
    );
  const timeOff: TimeOffConflict[] = tor.map((t) => ({
    kind: 'time_off',
    personId: t.personId,
    personName: names.get(t.personId) ?? '',
    timeOffId: t.id,
    startTime: t.startTime.toISOString(),
    endTime: t.endTime.toISOString(),
    reason: t.reason,
    status: t.status,
  }));

  const segs = localDaySegments(start, end, zone);
  const un = await db.select().from(unavailability).where(inArray(unavailability.personId, personIds));
  const unav: UnavailabilityConflict[] = [];
  for (const u of un) {
    const us = clockToMinutes(u.startTime);
    const ue = clockToMinutes(u.endTime);
    const hit = segs.some((s) => s.dayOfWeek === u.dayOfWeek && s.startMin < ue && s.endMin > us);
    if (hit)
      unav.push({
        kind: 'unavailability',
        personId: u.personId,
        personName: names.get(u.personId) ?? '',
        unavailabilityId: u.id,
        dayOfWeek: u.dayOfWeek,
        startTime: hhmm(u.startTime),
        endTime: hhmm(u.endTime),
        reason: u.reason,
      });
  }
  return [...timeOff, ...unav];
}
