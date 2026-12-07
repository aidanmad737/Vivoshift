// Shared fixtures for the lab test suite (node:test, run with `npm test`).
// Each test FILE gets its own in-memory Postgres (PGlite) with every migration in
// server/db/migrations applied, and calls the real Hono app in-process.
import { sql } from 'drizzle-orm';
import { setupTestApp } from '../../server/dev/testApp';
import { people, personRoles, roles, shifts, swapRequests, timeOffRequests, unavailability } from '../../server/db/schema';

export type TestCtx = Awaited<ReturnType<typeof setupTestApp>>;

export async function setup(): Promise<TestCtx> {
  return setupTestApp();
}

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

/** Next Monday 00:00 UTC at least 7 days ahead, so fixtures are always in the future. */
export function futureMonday(): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  const dow = d.getUTCDay();
  const add = ((8 - dow) % 7) + 7;
  return new Date(d.getTime() + add * DAY);
}

export const at = (base: Date, hours: number) => new Date(base.getTime() + hours * HOUR);

export async function person(t: TestCtx, name: string, isManager = false) {
  const [row] = await t.db.insert(people).values({ name, email: `${name.split(' ')[0].toLowerCase()}@lab.test`, isManager }).returning();
  return row;
}

export async function role(t: TestCtx, name: string, tasks: string[] = []) {
  const [row] = await t.db.insert(roles).values({ name, color: '#3B82F6', tasks }).returning();
  return row;
}

export async function giveRole(t: TestCtx, personId: string, roleId: number) {
  await t.db.insert(personRoles).values({ personId, roleId });
}

export async function shift(t: TestCtx, personId: string, start: Date, hours: number, roleId: number | null = null) {
  const [row] = await t.db.insert(shifts).values({ personId, startTime: start, durationHours: String(hours), roleId }).returning();
  return row;
}

export async function timeOff(t: TestCtx, personId: string, start: Date, end: Date, status: 'pending' | 'approved' | 'denied' = 'approved') {
  const [row] = await t.db.insert(timeOffRequests).values({ personId, startTime: start, endTime: end, status, reason: 'Lab' }).returning();
  return row;
}

export async function unavail(t: TestCtx, personId: string, dayOfWeek: number, start: string, end: string) {
  const [row] = await t.db.insert(unavailability).values({ personId, dayOfWeek, startTime: start, endTime: end, reason: 'Lab' }).returning();
  return row;
}

export async function swap(t: TestCtx, shiftId: string, from: string, to: string, status: 'employee_pending' | 'pending' | 'approved' | 'denied' = 'employee_pending') {
  const [row] = await t.db.insert(swapRequests).values({ shiftId, fromPersonId: from, toPersonId: to, status }).returning();
  return row;
}

export async function shiftOwner(t: TestCtx, shiftId: string): Promise<string | null> {
  const r = await t.db.execute(sql`select person_id from shifts where id = ${shiftId}`);
  const rows = r.rows as { person_id: string }[];
  return rows[0]?.person_id ?? null;
}

/** Runs a DB operation that is expected to FAIL; returns the Postgres error text (or null if it succeeded). */
export async function dbError(op: () => Promise<unknown>): Promise<string | null> {
  try {
    await op();
    return null;
  } catch (e) {
    const err = e as { message?: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message ?? String(e);
  }
}
