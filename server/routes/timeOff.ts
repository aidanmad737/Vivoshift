import { Hono } from 'hono';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { getDb } from '../db/client.js';
import { people, timeOffRequests } from '../db/schema.js';
import { badRequest, body, forbidden, isUuid, manager, me, notFound, tz, type AppEnv } from '../lib/http.js';
import { managerIds, notify } from '../lib/notify.js';
import { toTimeOff } from '../lib/serialize.js';
import { fmt, overlapsInclusive } from '../lib/time.js';
import type { CreateTimeOffInput, DecideInput, OkResult, TimeOffRequest } from '../../shared/types.js';

export const timeOffRoutes = new Hono<AppEnv>();

const MAX_MESSAGE = 500;
const MAX_REASON = 1000;
/** Tolerance for browser/server clock drift when checking "not in the past". */
const PAST_GRACE_MS = 60_000;

function parseDate(v: unknown): Date | null {
  if (typeof v !== 'string' || v.trim() === '') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Normalizes an optional free-text field: trims, empty -> null, enforces a max length. */
export function optionalText(v: unknown, max: number, label: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw badRequest(`${label} must be text`);
  const t = v.trim();
  if (t.length > max) throw badRequest(`${label} must be ${max} characters or fewer`);
  return t === '' ? null : t;
}

// GET /time-off — managers: all; employees: their own. Newest first.
timeOffRoutes.get('/', async (c) => {
  const p = me(c);
  const db = getDb();
  const rows = p.isManager
    ? await db.select().from(timeOffRequests).orderBy(desc(timeOffRequests.createdAt))
    : await db
        .select()
        .from(timeOffRequests)
        .where(eq(timeOffRequests.personId, p.id))
        .orderBy(desc(timeOffRequests.createdAt));
  return c.json<TimeOffRequest[]>(rows.map(toTimeOff));
});

// POST /time-off — rule 8 validation, then notify every manager.
timeOffRoutes.post('/', async (c) => {
  const p = me(c);
  const input = await body<CreateTimeOffInput>(c);
  const db = getDb();
  const zone = tz(c);

  let personId = p.id;
  let name = p.name;
  if (input.personId !== undefined && input.personId !== null && input.personId !== p.id) {
    if (!p.isManager) throw forbidden('You can only request time off for yourself.');
    if (!isUuid(input.personId)) throw badRequest('Invalid person');
    const target = await db.select().from(people).where(eq(people.id, input.personId)).limit(1);
    if (!target[0]) throw notFound('Person not found');
    personId = target[0].id;
    name = target[0].name;
  }

  const start = parseDate(input.startTime);
  const end = parseDate(input.endTime);
  if (!start || !end) throw badRequest('Please enter a valid start and end date/time');
  if (end.getTime() <= start.getTime()) throw badRequest('End date/time must be after start date/time');
  if (start.getTime() < Date.now() - PAST_GRACE_MS) throw badRequest('Cannot request time off for past dates/times');
  const reason = optionalText(input.reason, MAX_REASON, 'Reason');

  const existing = await db
    .select()
    .from(timeOffRequests)
    .where(and(eq(timeOffRequests.personId, personId), inArray(timeOffRequests.status, ['pending', 'approved'])));
  const clashes = existing.filter((r) => overlapsInclusive(start, end, r.startTime, r.endTime));
  if (clashes.some((r) => r.status === 'pending'))
    throw badRequest('You already have a pending time off request that overlaps with this time period');
  if (clashes.some((r) => r.status === 'approved'))
    throw badRequest('You already have approved time off that overlaps with this time period');

  const [row] = await db.insert(timeOffRequests).values({ personId, startTime: start, endTime: end, reason }).returning();

  await notify(db, await managerIds(db), {
    type: 'time_off_requested',
    title: '📅 New Time-Off Request',
    body: `${name} requested time off from ${fmt.dateTime(start, zone)} to ${fmt.dateTime(end, zone)}`,
    link: '/timeoff',
  });

  return c.json<TimeOffRequest>(toTimeOff(row), 201);
});

// POST /time-off/:id/decide (M) — pending only; notifies the requester. Never touches shifts.
timeOffRoutes.post('/:id/decide', async (c) => {
  const actor = manager(c);
  const id = c.req.param('id');
  if (!isUuid(id)) throw notFound('Time off request not found');
  const input = await body<DecideInput>(c);
  if (input.action !== 'approve' && input.action !== 'deny') throw badRequest('Action must be "approve" or "deny"');
  const message = optionalText(input.message, MAX_MESSAGE, 'Message');
  const db = getDb();
  const zone = tz(c);

  const found = await db.select().from(timeOffRequests).where(eq(timeOffRequests.id, id)).limit(1);
  if (!found[0]) throw notFound('Time off request not found');
  if (found[0].status !== 'pending') throw badRequest('Only pending requests can be approved or denied');

  const status = input.action === 'approve' ? 'approved' : 'denied';
  const [row] = await db
    .update(timeOffRequests)
    .set({ status, managerMessage: message, decidedBy: actor.id, updatedAt: new Date() })
    .where(and(eq(timeOffRequests.id, id), eq(timeOffRequests.status, 'pending')))
    .returning();
  if (!row) throw badRequest('Only pending requests can be approved or denied');

  const approved = status === 'approved';
  await notify(db, [row.personId], {
    type: 'time_off_decided',
    title: approved ? '✅ Time-Off Approved' : '❌ Time-Off Denied',
    body:
      `Your time-off request (${fmt.date(row.startTime, zone)} - ${fmt.date(row.endTime, zone)}) was ${approved ? 'approved' : 'denied'}` +
      (message ? `\nMessage: ${message}` : ''),
    link: '/timeoff',
  });

  return c.json<TimeOffRequest>(toTimeOff(row));
});

// DELETE /time-off/:id — own request in any status, or a manager.
timeOffRoutes.delete('/:id', async (c) => {
  const p = me(c);
  const id = c.req.param('id');
  if (!isUuid(id)) throw notFound('Time off request not found');
  const db = getDb();
  const found = await db.select().from(timeOffRequests).where(eq(timeOffRequests.id, id)).limit(1);
  if (!found[0]) throw notFound('Time off request not found');
  if (found[0].personId !== p.id && !p.isManager) throw forbidden('You can only delete your own time off requests.');
  await db.delete(timeOffRequests).where(eq(timeOffRequests.id, id));
  return c.json<OkResult>({ ok: true });
});
