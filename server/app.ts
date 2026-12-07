import { Hono } from 'hono';
import { eq, inArray } from 'drizzle-orm';
import { getDb } from './db/client.js';
import { people, personRoles } from './db/schema.js';
import { HttpError, isUuid, type AppEnv } from './lib/http.js';
import { toPerson } from './lib/serialize.js';
import { isValidTz } from './lib/time.js';
import { peopleRoutes } from './routes/people.js';
import { rolesRoutes } from './routes/roles.js';
import { shiftsRoutes } from './routes/shifts.js';
import { conflictsRoutes } from './routes/conflicts.js';
import { timeOffRoutes } from './routes/timeOff.js';
import { unavailabilityRoutes } from './routes/unavailability.js';
import { swapsRoutes } from './routes/swaps.js';
import { presetRoutes } from './routes/preset.js';
import { schedulerRoutes } from './routes/scheduler.js';
import { conversationsRoutes } from './routes/conversations.js';
import { notificationsRoutes } from './routes/notifications.js';
import { badgesRoutes } from './routes/badges.js';
import { orgRoutes } from './routes/org.js';

/** Stateless Hono app; mountable as a single serverless function. */
export const app = new Hono<AppEnv>().basePath('/api');

app.use('*', async (c, next) => {
  const zone = c.req.header('X-Timezone');
  c.set('tz', zone && isValidTz(zone) ? zone : 'UTC');
  c.set('person', null);
  const pid = c.req.header('X-Person-Id');
  if (isUuid(pid)) {
    const db = getDb();
    const rows = await db.select().from(people).where(eq(people.id, pid)).limit(1);
    if (rows[0]) {
      const links = await db.select().from(personRoles).where(inArray(personRoles.personId, [pid]));
      c.set('person', toPerson(rows[0], links.map((l) => l.roleId)));
    }
  }
  await next();
});

/** Postgres error (possibly wrapped by Drizzle) -> SQLSTATE + message. */
function pgError(err: unknown): { code: string; message: string } | null {
  for (let e: unknown = err, i = 0; e && i < 4; i++) {
    const x = e as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof x.code === 'string' && /^[0-9A-Z]{5}$/.test(x.code)) return { code: x.code, message: String(x.message ?? '') };
    e = x.cause;
  }
  return null;
}

app.onError((err, c) => {
  if (err instanceof HttpError) {
    return c.json({ error: err.code, message: err.message, ...(err.extra ?? {}) }, err.status);
  }
  // Rules enforced by the database itself (migration 0001_db_enforcement). The API checks these first
  // with friendlier messages; these mappings cover races and any path that skipped the API check.
  const pg = pgError(err);
  if (pg?.code === '23P01') {
    return c.json({ error: 'overlap', message: 'This person is already scheduled during this time.' }, 409);
  }
  if (pg?.code === 'VSTOF') return c.json({ error: 'time_off_conflict', message: pg.message, conflicts: [] }, 409);
  if (pg?.code === 'VSPST' || pg?.code === 'VSSWP') return c.json({ error: 'validation', message: pg.message }, 400);
  console.error(err);
  return c.json({ error: 'server_error', message: err instanceof Error ? err.message : 'Something went wrong' }, 500);
});

app.get('/health', (c) => c.json({ ok: true }));

app.route('/people', peopleRoutes);
app.route('/roles', rolesRoutes);
app.route('/shifts', shiftsRoutes);
app.route('/conflicts', conflictsRoutes);
app.route('/time-off', timeOffRoutes);
app.route('/unavailability', unavailabilityRoutes);
app.route('/swaps', swapsRoutes);
app.route('/preset', presetRoutes);
app.route('/scheduler', schedulerRoutes);
app.route('/conversations', conversationsRoutes);
app.route('/notifications', notificationsRoutes);
app.route('/badges', badgesRoutes);
app.route('/org', orgRoutes);

app.notFound((c) => c.json({ error: 'not_found', message: 'Route not found' }, 404));
