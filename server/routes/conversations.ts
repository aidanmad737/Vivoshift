import { Hono } from 'hono';
import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { getDb, type DbOrTx } from '../db/client.js';
import { conversationMembers, conversations, messages, people } from '../db/schema.js';
import { HttpError, badRequest, body, forbidden, isUuid, me, notFound, type AppEnv } from '../lib/http.js';
import type {
  AddMembersInput,
  ConversationMember,
  ConversationSummary,
  CreateDirectInput,
  CreateGroupInput,
  Message,
  MessagesPage,
  OkResult,
  Person,
  SendMessageInput,
  UpdateConversationInput,
} from '../../shared/types.js';

/**
 * Chat (spec sections 3, 4 rule 12 and 8).
 * Every route except creation requires the current person to be a member of the conversation.
 * Chat messages never create notifications; they only drive unread counts.
 */
export const conversationsRoutes = new Hono<AppEnv>();

const MAX_MESSAGE = 1000;
const MAX_GROUP_NAME = 100;
const DEFAULT_PAGE = 50;
const MAX_PAGE = 200;

const ADMIN_LEAVE_MSG = 'You must transfer admin rights to another member before leaving the group.';
const GROUP_MIN_MSG = 'A group needs at least 3 members including you.';

/** Timestamps are written at millisecond precision so ISO cursors (ms) round-trip exactly. */
const nowMs = sql<Date>`date_trunc('milliseconds', now())`;

type ConversationRow = typeof conversations.$inferSelect;
type MessageRow = typeof messages.$inferSelect;

const iso = (d: Date) => d.toISOString();

const toMessage = (r: MessageRow, senderName: string | null): Message => ({
  id: r.id,
  conversationId: r.conversationId,
  senderId: r.senderId,
  senderName: r.senderId ? senderName : null,
  content: r.content,
  createdAt: iso(r.createdAt),
});

function parseIso(value: string | undefined, field: string): Date | null {
  if (value === undefined || value === '') return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw badRequest(`Invalid "${field}" timestamp.`);
  return d;
}

/** Validates an array of person ids, dedupes it (keeping order) and checks they all exist. */
async function validPeopleIds(db: DbOrTx, value: unknown, field: string): Promise<string[]> {
  if (!Array.isArray(value)) throw badRequest(`"${field}" must be a list of people.`);
  const ids: string[] = [];
  for (const v of value) {
    if (!isUuid(v)) throw badRequest(`"${field}" contains an invalid person id.`);
    if (!ids.includes(v)) ids.push(v);
  }
  if (ids.length === 0) return ids;
  const found = await db.select({ id: people.id }).from(people).where(inArray(people.id, ids));
  if (found.length !== ids.length) throw badRequest('One or more people were not found.');
  return ids;
}

// ---------------------------------------------------------------------------
// Loading / summaries
// ---------------------------------------------------------------------------

/** Loads the conversation and asserts the current person is a member. 404 when missing, 403 when not a member. */
async function loadForMember(db: DbOrTx, id: string, personId: string): Promise<ConversationRow> {
  if (!isUuid(id)) throw notFound('Conversation not found.');
  const rows = await db.select().from(conversations).where(eq(conversations.id, id)).limit(1);
  const conv = rows[0];
  if (!conv) throw notFound('Conversation not found.');
  const mem = await db
    .select({ personId: conversationMembers.personId })
    .from(conversationMembers)
    .where(and(eq(conversationMembers.conversationId, id), eq(conversationMembers.personId, personId)))
    .limit(1);
  if (!mem[0]) throw new HttpError(403, 'forbidden', 'You are not a member of this conversation.');
  return conv;
}

function assertGroupAdmin(conv: ConversationRow, personId: string, message = 'Only the group admin can do this.') {
  if (conv.adminPersonId !== personId) throw forbidden(message);
}

/**
 * Builds summaries for the given conversations in a fixed number of queries
 * (conversations, members+names, last messages, unread counts), independent of how many there are.
 * Groups whose admin was deleted (admin_person_id set null) or is no longer a member get a new admin:
 * the first manager member by name, else the first member by name.
 */
async function buildSummaries(db: DbOrTx, ids: string[], meId: string): Promise<ConversationSummary[]> {
  if (ids.length === 0) return [];

  const [convRows, memberRows, lastRows, unreadRows] = await Promise.all([
    db.select().from(conversations).where(inArray(conversations.id, ids)),
    db
      .select({
        conversationId: conversationMembers.conversationId,
        personId: conversationMembers.personId,
        lastReadAt: conversationMembers.lastReadAt,
        name: people.name,
        isManager: people.isManager,
      })
      .from(conversationMembers)
      .innerJoin(people, eq(people.id, conversationMembers.personId))
      .where(inArray(conversationMembers.conversationId, ids))
      .orderBy(asc(people.name), asc(people.id)),
    db
      .selectDistinctOn([messages.conversationId], { message: messages, senderName: people.name })
      .from(messages)
      .leftJoin(people, eq(people.id, messages.senderId))
      .where(inArray(messages.conversationId, ids))
      .orderBy(messages.conversationId, desc(messages.createdAt), desc(messages.id)),
    db
      .select({ conversationId: messages.conversationId, count: sql<number>`count(*)::int` })
      .from(messages)
      .innerJoin(
        conversationMembers,
        and(eq(conversationMembers.conversationId, messages.conversationId), eq(conversationMembers.personId, meId)),
      )
      .where(
        and(
          inArray(messages.conversationId, ids),
          gt(messages.createdAt, conversationMembers.lastReadAt),
          or(isNull(messages.senderId), ne(messages.senderId, meId)),
        ),
      )
      .groupBy(messages.conversationId),
  ]);

  const membersBy = new Map<string, typeof memberRows>();
  for (const m of memberRows) {
    const list = membersBy.get(m.conversationId) ?? [];
    list.push(m);
    membersBy.set(m.conversationId, list);
  }
  const lastBy = new Map(lastRows.map((r) => [r.message.conversationId, toMessage(r.message, r.senderName)]));
  const unreadBy = new Map(unreadRows.map((r) => [r.conversationId, Number(r.count)]));

  const summaries: ConversationSummary[] = [];
  for (const conv of convRows) {
    const mems = membersBy.get(conv.id) ?? [];
    let adminPersonId = conv.adminPersonId;
    if (conv.type === 'group' && mems.length > 0 && !mems.some((m) => m.personId === adminPersonId)) {
      const next = mems.find((m) => m.isManager) ?? mems[0];
      adminPersonId = next.personId;
      await db.update(conversations).set({ adminPersonId }).where(eq(conversations.id, conv.id));
    }
    const members: ConversationMember[] = mems.map((m) => ({
      personId: m.personId,
      name: m.name,
      lastReadAt: iso(m.lastReadAt),
    }));
    summaries.push({
      id: conv.id,
      type: conv.type,
      name: conv.type === 'group' ? conv.name : null,
      adminPersonId: conv.type === 'group' ? adminPersonId : null,
      members,
      lastMessage: lastBy.get(conv.id) ?? null,
      unreadCount: unreadBy.get(conv.id) ?? 0,
      createdAt: iso(conv.createdAt),
      updatedAt: iso(conv.updatedAt),
    });
  }
  summaries.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id.localeCompare(b.id)));
  return summaries;
}

async function summary(db: DbOrTx, id: string, meId: string): Promise<ConversationSummary> {
  const [s] = await buildSummaries(db, [id], meId);
  if (!s) throw notFound('Conversation not found.');
  return s;
}

/** Loads the group for a member and makes sure a stale admin is repaired before admin checks. */
async function loadGroupForMember(db: DbOrTx, id: string, current: Person): Promise<ConversationRow> {
  let conv = await loadForMember(db, id, current.id);
  if (conv.type === 'group') {
    const s = await summary(db, id, current.id);
    if (s.adminPersonId !== conv.adminPersonId) conv = { ...conv, adminPersonId: s.adminPersonId };
  }
  return conv;
}

// ---------------------------------------------------------------------------
// List / read
// ---------------------------------------------------------------------------

conversationsRoutes.get('/', async (c) => {
  const current = me(c);
  const db = getDb();
  const mine = await db
    .select({ id: conversationMembers.conversationId })
    .from(conversationMembers)
    .where(eq(conversationMembers.personId, current.id));
  const result = await buildSummaries(
    db,
    mine.map((r) => r.id),
    current.id,
  );
  return c.json<ConversationSummary[]>(result);
});

conversationsRoutes.get('/:id', async (c) => {
  const current = me(c);
  const db = getDb();
  const conv = await loadForMember(db, c.req.param('id'), current.id);
  return c.json<ConversationSummary>(await summary(db, conv.id, current.id));
});

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

conversationsRoutes.post('/direct', async (c) => {
  const current = me(c);
  const input = await body<CreateDirectInput>(c);
  const otherId = input?.personId;
  if (!isUuid(otherId)) throw badRequest('Choose a person to message.');
  if (otherId === current.id) throw badRequest("You can't start a conversation with yourself.");
  const db = getDb();
  const other = await db.select({ id: people.id }).from(people).where(eq(people.id, otherId)).limit(1);
  if (!other[0]) throw notFound('Person not found.');

  const id = await db.transaction(async (tx) => {
    // A direct conversation has exactly these two members.
    const existing = await tx
      .select({ id: conversationMembers.conversationId })
      .from(conversationMembers)
      .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
      .where(and(eq(conversations.type, 'direct'), inArray(conversationMembers.personId, [current.id, otherId])))
      .groupBy(conversationMembers.conversationId)
      .having(sql`count(*) = 2`)
      .limit(1);
    if (existing[0]) return existing[0].id;
    const [conv] = await tx
      .insert(conversations)
      .values({ type: 'direct', name: null, adminPersonId: null, createdAt: nowMs, updatedAt: nowMs })
      .returning({ id: conversations.id });
    await tx.insert(conversationMembers).values([
      { conversationId: conv.id, personId: current.id, lastReadAt: nowMs },
      { conversationId: conv.id, personId: otherId, lastReadAt: nowMs },
    ]);
    return conv.id;
  });
  return c.json<ConversationSummary>(await summary(db, id, current.id));
});

conversationsRoutes.post('/group', async (c) => {
  const current = me(c);
  const input = await body<CreateGroupInput>(c);
  const db = getDb();
  const others = (await validPeopleIds(db, input?.memberIds, 'memberIds')).filter((id) => id !== current.id);
  const memberIds = [current.id, ...others];
  if (memberIds.length < 3) throw badRequest(GROUP_MIN_MSG);

  let name: string;
  if (input.name !== undefined && input.name !== null && typeof input.name !== 'string') {
    throw badRequest('Group name must be text.');
  }
  const given = (input.name ?? '').trim();
  if (given.length > MAX_GROUP_NAME) throw badRequest(`Group name must be ${MAX_GROUP_NAME} characters or less.`);
  if (given) {
    name = given;
  } else {
    const rows = await db
      .select({ id: people.id, name: people.name })
      .from(people)
      .where(inArray(people.id, memberIds));
    const names = new Map(rows.map((r) => [r.id, r.name]));
    const ordered = memberIds.map((id) => names.get(id) ?? '');
    name = ordered.slice(0, 3).join(', ') + (ordered.length > 3 ? ` +${ordered.length - 3}` : '');
    if (name.length > MAX_GROUP_NAME) name = name.slice(0, MAX_GROUP_NAME);
  }

  const id = await db.transaction(async (tx) => {
    const [conv] = await tx
      .insert(conversations)
      .values({ type: 'group', name, adminPersonId: current.id, createdAt: nowMs, updatedAt: nowMs })
      .returning({ id: conversations.id });
    await tx
      .insert(conversationMembers)
      .values(memberIds.map((personId) => ({ conversationId: conv.id, personId, lastReadAt: nowMs })));
    return conv.id;
  });
  return c.json<ConversationSummary>(await summary(db, id, current.id));
});

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

conversationsRoutes.get('/:id/messages', async (c) => {
  const current = me(c);
  const db = getDb();
  const conv = await loadForMember(db, c.req.param('id'), current.id);
  const before = parseIso(c.req.query('before'), 'before');
  const after = parseIso(c.req.query('after'), 'after');
  const rawLimit = c.req.query('limit');
  let limit = DEFAULT_PAGE;
  if (rawLimit !== undefined && rawLimit !== '') {
    const n = Number(rawLimit);
    if (!Number.isInteger(n) || n < 1) throw badRequest('"limit" must be a positive whole number.');
    limit = Math.min(n, MAX_PAGE);
  }

  const conds = [eq(messages.conversationId, conv.id)];
  if (before) conds.push(lt(messages.createdAt, before));
  if (after) conds.push(gt(messages.createdAt, after));

  const base = db
    .select({ message: messages, senderName: people.name })
    .from(messages)
    .leftJoin(people, eq(people.id, messages.senderId))
    .where(and(...conds));

  let rows: { message: MessageRow; senderName: string | null }[];
  let hasMore: boolean;
  if (after && !before) {
    // Newer than `after`: the oldest page first, so nothing is skipped.
    const fetched = await base.orderBy(asc(messages.createdAt), asc(messages.id)).limit(limit + 1);
    hasMore = fetched.length > limit;
    rows = fetched.slice(0, limit);
  } else {
    // Latest page (older than `before` when given), returned chronologically.
    const fetched = await base.orderBy(desc(messages.createdAt), desc(messages.id)).limit(limit + 1);
    hasMore = fetched.length > limit;
    rows = fetched.slice(0, limit).reverse();
  }
  return c.json<MessagesPage>({ messages: rows.map((r) => toMessage(r.message, r.senderName)), hasMore });
});

conversationsRoutes.post('/:id/messages', async (c) => {
  const current = me(c);
  const input = await body<SendMessageInput>(c);
  if (typeof input?.content !== 'string') throw badRequest('Message cannot be empty.');
  const content = input.content.trim();
  if (content.length === 0) throw badRequest('Message cannot be empty.');
  if (content.length > MAX_MESSAGE) throw badRequest(`Messages can be at most ${MAX_MESSAGE} characters.`);
  const db = getDb();
  const conv = await loadForMember(db, c.req.param('id'), current.id);

  const row = await db.transaction(async (tx) => {
    const [msg] = await tx
      .insert(messages)
      .values({ conversationId: conv.id, senderId: current.id, content, createdAt: nowMs })
      .returning();
    await tx.update(conversations).set({ updatedAt: msg.createdAt }).where(eq(conversations.id, conv.id));
    await tx
      .update(conversationMembers)
      .set({ lastReadAt: msg.createdAt })
      .where(and(eq(conversationMembers.conversationId, conv.id), eq(conversationMembers.personId, current.id)));
    return msg;
  });
  return c.json<Message>(toMessage(row, current.name), 201);
});

conversationsRoutes.post('/:id/read', async (c) => {
  const current = me(c);
  const db = getDb();
  const conv = await loadForMember(db, c.req.param('id'), current.id);
  await db
    .update(conversationMembers)
    .set({ lastReadAt: nowMs })
    .where(and(eq(conversationMembers.conversationId, conv.id), eq(conversationMembers.personId, current.id)));
  return c.json<OkResult>({ ok: true });
});

// ---------------------------------------------------------------------------
// Group admin
// ---------------------------------------------------------------------------

conversationsRoutes.patch('/:id', async (c) => {
  const current = me(c);
  const input = await body<UpdateConversationInput>(c);
  const db = getDb();
  const conv = await loadGroupForMember(db, c.req.param('id'), current);
  if (conv.type !== 'group') throw badRequest("Direct conversations can't be renamed.");
  assertGroupAdmin(conv, current.id, 'Only the admin can change group settings.');

  const patch: Partial<Pick<ConversationRow, 'name' | 'adminPersonId'>> = {};
  if (input?.name !== undefined) {
    if (typeof input.name !== 'string') throw badRequest('Group name must be text.');
    const name = input.name.trim();
    if (!name) throw badRequest('Group name cannot be empty.');
    if (name.length > MAX_GROUP_NAME) throw badRequest(`Group name must be ${MAX_GROUP_NAME} characters or less.`);
    patch.name = name;
  }
  if (input?.adminPersonId !== undefined) {
    const target = input.adminPersonId;
    if (!isUuid(target)) throw badRequest('The new admin must be a member of the group.');
    const mem = await db
      .select({ personId: conversationMembers.personId })
      .from(conversationMembers)
      .where(and(eq(conversationMembers.conversationId, conv.id), eq(conversationMembers.personId, target)))
      .limit(1);
    if (!mem[0]) throw badRequest('The new admin must be a member of the group.');
    patch.adminPersonId = target;
  }
  if (Object.keys(patch).length > 0) {
    await db.update(conversations).set(patch).where(eq(conversations.id, conv.id));
  }
  return c.json<ConversationSummary>(await summary(db, conv.id, current.id));
});

conversationsRoutes.post('/:id/members', async (c) => {
  const current = me(c);
  const input = await body<AddMembersInput>(c);
  const db = getDb();
  const conv = await loadGroupForMember(db, c.req.param('id'), current);
  if (conv.type !== 'group') throw badRequest("You can't add people to a direct conversation.");
  assertGroupAdmin(conv, current.id, 'Only the admin can add members.');
  const ids = await validPeopleIds(db, input?.personIds, 'personIds');
  if (ids.length === 0) throw badRequest('Choose at least one person to add.');
  await db
    .insert(conversationMembers)
    .values(ids.map((personId) => ({ conversationId: conv.id, personId, lastReadAt: nowMs })))
    .onConflictDoNothing();
  return c.json<ConversationSummary>(await summary(db, conv.id, current.id));
});

conversationsRoutes.delete('/:id/members/:personId', async (c) => {
  const current = me(c);
  const db = getDb();
  const conv = await loadGroupForMember(db, c.req.param('id'), current);
  if (conv.type !== 'group') throw badRequest("You can't remove people from a direct conversation.");
  assertGroupAdmin(conv, current.id, 'Only the admin can remove members.');
  const target = c.req.param('personId');
  if (target === current.id) throw badRequest('Use "Leave Group" to leave the group.');
  if (!isUuid(target)) throw notFound('That person is not a member of this group.');
  const removed = await db
    .delete(conversationMembers)
    .where(and(eq(conversationMembers.conversationId, conv.id), eq(conversationMembers.personId, target)))
    .returning({ personId: conversationMembers.personId });
  if (removed.length === 0) throw notFound('That person is not a member of this group.');
  return c.json<ConversationSummary>(await summary(db, conv.id, current.id));
});

conversationsRoutes.post('/:id/leave', async (c) => {
  const current = me(c);
  const db = getDb();
  const conv = await loadGroupForMember(db, c.req.param('id'), current);
  if (conv.type !== 'group') throw badRequest("You can't leave a direct conversation. Delete it instead.");

  await db.transaction(async (tx) => {
    const members = await tx
      .select({ personId: conversationMembers.personId })
      .from(conversationMembers)
      .where(eq(conversationMembers.conversationId, conv.id));
    const others = members.filter((m) => m.personId !== current.id);
    if (others.length === 0) {
      await tx.delete(conversations).where(eq(conversations.id, conv.id));
      return;
    }
    if (conv.adminPersonId === current.id) throw badRequest(ADMIN_LEAVE_MSG);
    await tx
      .delete(conversationMembers)
      .where(and(eq(conversationMembers.conversationId, conv.id), eq(conversationMembers.personId, current.id)));
  });
  return c.json<OkResult>({ ok: true });
});

conversationsRoutes.delete('/:id', async (c) => {
  const current = me(c);
  const db = getDb();
  const conv = await loadGroupForMember(db, c.req.param('id'), current);
  if (conv.type === 'group') assertGroupAdmin(conv, current.id, 'Only the admin can delete the group.');
  await db.delete(conversations).where(eq(conversations.id, conv.id));
  return c.json<OkResult>({ ok: true });
});
