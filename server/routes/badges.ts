import { Hono } from 'hono';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { getDb } from '../db/client.js';
import { conversationMembers, messages, notifications, swapRequests, timeOffRequests } from '../db/schema.js';
import { me, type AppEnv } from '../lib/http.js';
import type { Badges } from '../../shared/types.js';

export const badgesRoutes = new Hono<AppEnv>();

const countExpr = sql<number>`count(*)::int`;

// GET /badges — counts for the current person.
badgesRoutes.get('/', async (c) => {
  const p = me(c);
  const db = getDb();

  const unreadMessagesQ = db
    .select({ n: countExpr })
    .from(messages)
    .innerJoin(
      conversationMembers,
      and(eq(conversationMembers.conversationId, messages.conversationId), eq(conversationMembers.personId, p.id)),
    )
    // NULL sender ("Former member") counts as from someone else.
    .where(and(gt(messages.createdAt, conversationMembers.lastReadAt), sql`${messages.senderId} is distinct from ${p.id}::uuid`));

  const incomingSwapsQ = db
    .select({ n: countExpr })
    .from(swapRequests)
    .where(and(eq(swapRequests.toPersonId, p.id), eq(swapRequests.status, 'employee_pending')));

  const unreadNotificationsQ = db
    .select({ n: countExpr })
    .from(notifications)
    .where(and(eq(notifications.personId, p.id), isNull(notifications.readAt)));

  const [unreadMessages, incomingSwaps, unreadNotifications] = await Promise.all([
    unreadMessagesQ,
    incomingSwapsQ,
    unreadNotificationsQ,
  ]);

  let pendingSwaps = 0;
  let pendingTimeOff = 0;
  if (p.isManager) {
    const [ps, pt] = await Promise.all([
      db.select({ n: countExpr }).from(swapRequests).where(eq(swapRequests.status, 'pending')),
      db.select({ n: countExpr }).from(timeOffRequests).where(eq(timeOffRequests.status, 'pending')),
    ]);
    pendingSwaps = Number(ps[0]?.n ?? 0);
    pendingTimeOff = Number(pt[0]?.n ?? 0);
  }

  return c.json<Badges>({
    unreadMessages: Number(unreadMessages[0]?.n ?? 0),
    pendingSwaps,
    pendingTimeOff,
    incomingSwaps: Number(incomingSwaps[0]?.n ?? 0),
    unreadNotifications: Number(unreadNotifications[0]?.n ?? 0),
  });
});
