import { Hono } from 'hono';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { getDb } from '../db/client.js';
import { notifications } from '../db/schema.js';
import { isUuid, me, notFound, type AppEnv } from '../lib/http.js';
import { toNotification } from '../lib/serialize.js';
import type { AppNotification, OkResult } from '../../shared/types.js';

export const notificationsRoutes = new Hono<AppEnv>();

const LIMIT = 50;

// GET /notifications — mine, newest first, max 50.
notificationsRoutes.get('/', async (c) => {
  const p = me(c);
  const rows = await getDb()
    .select()
    .from(notifications)
    .where(eq(notifications.personId, p.id))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(LIMIT);
  return c.json<AppNotification[]>(rows.map(toNotification));
});

// POST /notifications/read-all — mark every unread notification of mine as read.
notificationsRoutes.post('/read-all', async (c) => {
  const p = me(c);
  await getDb()
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.personId, p.id), isNull(notifications.readAt)));
  return c.json<OkResult>({ ok: true });
});

// POST /notifications/:id/read — own notifications only (others' look like 404).
notificationsRoutes.post('/:id/read', async (c) => {
  const p = me(c);
  const id = c.req.param('id');
  if (!isUuid(id)) throw notFound('Notification not found');
  const db = getDb();
  const found = await db
    .select({ id: notifications.id, readAt: notifications.readAt })
    .from(notifications)
    .where(and(eq(notifications.id, id), eq(notifications.personId, p.id)))
    .limit(1);
  if (!found[0]) throw notFound('Notification not found');
  if (!found[0].readAt) await db.update(notifications).set({ readAt: new Date() }).where(eq(notifications.id, id));
  return c.json<OkResult>({ ok: true });
});
