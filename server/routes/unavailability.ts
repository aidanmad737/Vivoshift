import { Hono } from 'hono';
import { and, asc, eq, ne } from 'drizzle-orm';
import { getDb } from '../db/client.js';
import { people, unavailability } from '../db/schema.js';
import { badRequest, body, forbidden, HttpError, isUuid, me, notFound, type AppEnv } from '../lib/http.js';
import { hhmm, toUnavailability } from '../lib/serialize.js';
import { clockToMinutes } from '../lib/time.js';
import { optionalText } from './timeOff.js';
import type {
  CreateUnavailabilityInput,
  OkResult,
  Person,
  Unavailability,
  UpdateUnavailabilityInput,
} from '../../shared/types.js';

export const unavailabilityRoutes = new Hono<AppEnv>();

const CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const MAX_REASON = 500;

/** Validates a 'HH:MM' clock string (also accepts 'HH:MM:SS' and drops the seconds). */
function clock(v: unknown, label: string): string {
  if (typeof v !== 'string') throw badRequest(`${label} is required (HH:MM)`);
  const t = v.trim();
  if (!CLOCK_RE.test(t)) throw badRequest(`${label} must be in HH:MM format`);
  return t.slice(0, 5);
}

function assertRange(start: string, end: string) {
  if (clockToMinutes(start) >= clockToMinutes(end)) throw badRequest('End time must be after start time');
}

function assertCanEdit(p: Person, ownerId: string) {
  if (ownerId !== p.id && !p.isManager) throw forbidden('You can only change your own unavailability.');
}

const order = [asc(unavailability.dayOfWeek), asc(unavailability.startTime), asc(unavailability.endTime)];

// GET /unavailability?personId= — readable by anyone; all people when personId is omitted.
unavailabilityRoutes.get('/', async (c) => {
  const db = getDb();
  const personId = c.req.query('personId');
  if (personId !== undefined && personId !== '') {
    if (!isUuid(personId)) throw badRequest('Invalid person');
    const rows = await db
      .select()
      .from(unavailability)
      .where(eq(unavailability.personId, personId))
      .orderBy(...order);
    return c.json<Unavailability[]>(rows.map(toUnavailability));
  }
  const rows = await db
    .select()
    .from(unavailability)
    .orderBy(asc(unavailability.personId), ...order);
  return c.json<Unavailability[]>(rows.map(toUnavailability));
});

// POST /unavailability — one row per day; identical existing rows are skipped. Returns the created rows.
unavailabilityRoutes.post('/', async (c) => {
  const p = me(c);
  const input = await body<CreateUnavailabilityInput>(c);
  const db = getDb();

  const personId = input.personId ?? p.id;
  if (!isUuid(personId)) throw badRequest('Invalid person');
  assertCanEdit(p, personId);
  if (personId !== p.id) {
    const target = await db.select({ id: people.id }).from(people).where(eq(people.id, personId)).limit(1);
    if (!target[0]) throw notFound('Person not found');
  }

  if (!Array.isArray(input.daysOfWeek) || input.daysOfWeek.length === 0)
    throw badRequest('Please select at least one day of the week.');
  if (!input.daysOfWeek.every((d) => Number.isInteger(d) && d >= 0 && d <= 6))
    throw badRequest('Days of week must be numbers from 0 (Sunday) to 6 (Saturday)');
  const days = [...new Set(input.daysOfWeek)].sort((a, b) => a - b);

  const start = clock(input.startTime, 'Start time');
  const end = clock(input.endTime, 'End time');
  assertRange(start, end);
  const reason = optionalText(input.reason, MAX_REASON, 'Reason');

  const rows = await db
    .insert(unavailability)
    .values(
      days.map((dayOfWeek) => ({
        personId,
        dayOfWeek,
        startTime: `${start}:00`,
        endTime: `${end}:00`,
        reason,
        createdByManager: p.isManager,
      })),
    )
    .onConflictDoNothing()
    .returning();
  rows.sort((a, b) => a.dayOfWeek - b.dayOfWeek);
  return c.json<Unavailability[]>(rows.map(toUnavailability), 201);
});

// PATCH /unavailability/:id — time and/or reason; owner or manager.
unavailabilityRoutes.patch('/:id', async (c) => {
  const p = me(c);
  const id = c.req.param('id');
  if (!isUuid(id)) throw notFound('Unavailability not found');
  const input = await body<UpdateUnavailabilityInput>(c);
  const db = getDb();

  const found = await db.select().from(unavailability).where(eq(unavailability.id, id)).limit(1);
  const row = found[0];
  if (!row) throw notFound('Unavailability not found');
  assertCanEdit(p, row.personId);

  const start = input.startTime !== undefined ? clock(input.startTime, 'Start time') : hhmm(row.startTime);
  const end = input.endTime !== undefined ? clock(input.endTime, 'End time') : hhmm(row.endTime);
  assertRange(start, end);
  const reason = input.reason !== undefined ? optionalText(input.reason, MAX_REASON, 'Reason') : row.reason;

  const dup = await db
    .select({ id: unavailability.id })
    .from(unavailability)
    .where(
      and(
        eq(unavailability.personId, row.personId),
        eq(unavailability.dayOfWeek, row.dayOfWeek),
        eq(unavailability.startTime, `${start}:00`),
        eq(unavailability.endTime, `${end}:00`),
        ne(unavailability.id, id),
      ),
    )
    .limit(1);
  if (dup[0]) throw new HttpError(409, 'duplicate', 'An identical unavailability period already exists for this day.');

  const [updated] = await db
    .update(unavailability)
    .set({ startTime: `${start}:00`, endTime: `${end}:00`, reason })
    .where(eq(unavailability.id, id))
    .returning();
  if (!updated) throw notFound('Unavailability not found');
  return c.json<Unavailability>(toUnavailability(updated));
});

// DELETE /unavailability/:id — owner or manager.
unavailabilityRoutes.delete('/:id', async (c) => {
  const p = me(c);
  const id = c.req.param('id');
  if (!isUuid(id)) throw notFound('Unavailability not found');
  const db = getDb();
  const found = await db.select().from(unavailability).where(eq(unavailability.id, id)).limit(1);
  if (!found[0]) throw notFound('Unavailability not found');
  assertCanEdit(p, found[0].personId);
  await db.delete(unavailability).where(eq(unavailability.id, id));
  return c.json<OkResult>({ ok: true });
});
