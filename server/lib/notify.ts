import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { notifications, people } from '../db/schema.js';
import type { NotificationType } from '../../shared/types.js';

export interface NotificationInput {
  type: NotificationType;
  title: string;
  body: string;
  link?: string | null;
}

/** Insert one notification per recipient (duplicates removed). */
export async function notify(db: DbOrTx, personIds: string[], n: NotificationInput): Promise<void> {
  const ids = [...new Set(personIds)];
  if (ids.length === 0) return;
  await db.insert(notifications).values(
    ids.map((personId) => ({ personId, type: n.type, title: n.title, body: n.body, link: n.link ?? null })),
  );
}

/** Ids of EVERY manager (manager notifications go to all of them). */
export async function managerIds(db: DbOrTx): Promise<string[]> {
  const rows = await db.select({ id: people.id }).from(people).where(eq(people.isManager, true));
  return rows.map((r) => r.id);
}
