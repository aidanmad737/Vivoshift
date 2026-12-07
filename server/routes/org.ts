import { Hono } from 'hono';
import { asc, eq, sql } from 'drizzle-orm';
import { getDb, type DbOrTx } from '../db/client.js';
import {
  conversationMembers,
  conversations,
  messages,
  notifications,
  organization,
  people,
  personRoles,
  presetTemplate,
  roles,
  shifts,
  swapRequests,
  timeOffRequests,
  unavailability,
} from '../db/schema.js';
import type { ExportData, OkResult, Organization, UpdateOrganizationInput } from '../../shared/types.js';
import { HttpError, badRequest, body, manager, tz, type AppEnv } from '../lib/http.js';
import {
  toNotification,
  toOrganization,
  toPerson,
  toRole,
  toShift,
  toTimeOff,
  toUnavailability,
  type OrgRow,
} from '../lib/serialize.js';
import { runSeed, truncateAll } from '../seed/data.js';

/** The single organization row, created as 'My Restaurant' when missing. */
export async function getOrCreateOrg(db: DbOrTx): Promise<OrgRow> {
  const rows = await db.select().from(organization).orderBy(asc(organization.createdAt)).limit(1);
  if (rows[0]) return rows[0];
  const [created] = await db.insert(organization).values({ name: 'My Restaurant' }).returning();
  return created;
}

const iso = (d: Date) => d.toISOString();

async function buildExport(db: DbOrTx): Promise<ExportData> {
  const org = await getOrCreateOrg(db);
  const [personRows, links, roleRows, shiftRows, torRows, unavRows, swapRows, presetRows, convRows, memberRows, msgRows, notifRows] =
    await Promise.all([
      db.select().from(people).orderBy(asc(people.createdAt)),
      db.select().from(personRoles),
      db.select().from(roles).orderBy(asc(roles.id)),
      db.select().from(shifts).orderBy(asc(shifts.startTime)),
      db.select().from(timeOffRequests).orderBy(asc(timeOffRequests.createdAt)),
      db.select().from(unavailability).orderBy(asc(unavailability.createdAt)),
      db.select().from(swapRequests).orderBy(asc(swapRequests.createdAt)),
      db.select().from(presetTemplate).where(eq(presetTemplate.id, 1)),
      db.select().from(conversations).orderBy(asc(conversations.createdAt)),
      db.select().from(conversationMembers),
      db
        .select({ m: messages, senderName: people.name })
        .from(messages)
        .leftJoin(people, eq(messages.senderId, people.id))
        .orderBy(asc(messages.createdAt)),
      db.select().from(notifications).orderBy(asc(notifications.createdAt)),
    ]);
  const roleIdsBy = new Map<string, number[]>();
  for (const l of links) roleIdsBy.set(l.personId, [...(roleIdsBy.get(l.personId) ?? []), l.roleId]);
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    organization: toOrganization(org),
    people: personRows.map((p) => toPerson(p, roleIdsBy.get(p.id) ?? [])),
    roles: roleRows.map(toRole),
    shifts: shiftRows.map(toShift),
    timeOff: torRows.map(toTimeOff),
    unavailability: unavRows.map(toUnavailability),
    swaps: swapRows.map((s) => ({
      id: s.id,
      shiftId: s.shiftId,
      fromPersonId: s.fromPersonId,
      toPersonId: s.toPersonId,
      status: s.status,
      managerMessage: s.managerMessage,
      createdAt: iso(s.createdAt),
      updatedAt: iso(s.updatedAt),
    })),
    preset: presetRows[0]?.data ?? { shifts: [] },
    conversations: convRows.map((c) => ({
      id: c.id,
      type: c.type,
      name: c.name,
      adminPersonId: c.adminPersonId,
      createdAt: iso(c.createdAt),
      updatedAt: iso(c.updatedAt),
    })),
    conversationMembers: memberRows.map((m) => ({
      conversationId: m.conversationId,
      personId: m.personId,
      lastReadAt: iso(m.lastReadAt),
    })),
    messages: msgRows.map(({ m, senderName }) => ({
      id: m.id,
      conversationId: m.conversationId,
      senderId: m.senderId,
      senderName: m.senderId ? (senderName ?? null) : null,
      content: m.content,
      createdAt: iso(m.createdAt),
    })),
    notifications: notifRows.map(toNotification),
  };
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

const ARRAY_KEYS = [
  'people',
  'roles',
  'shifts',
  'timeOff',
  'unavailability',
  'swaps',
  'conversations',
  'conversationMembers',
  'messages',
  'notifications',
] as const;

function date(v: unknown, what: string): Date {
  const d = typeof v === 'string' || typeof v === 'number' ? new Date(v) : new Date(NaN);
  if (Number.isNaN(d.getTime())) throw badRequest(`Invalid date in ${what}.`);
  return d;
}
const dateOr = (v: unknown, what: string, fallback: Date) => (v === undefined || v === null ? fallback : date(v, what));

function validateExport(input: unknown): ExportData {
  if (!input || typeof input !== 'object') throw badRequest('That file is not a Vivoshift export.');
  const d = input as Partial<ExportData>;
  if (d.version !== 1) throw badRequest('Unsupported export version (expected version 1).');
  for (const k of ARRAY_KEYS) {
    if (!Array.isArray(d[k])) throw badRequest(`Invalid export: "${k}" must be a list.`);
  }
  if (!d.organization || typeof d.organization.name !== 'string') throw badRequest('Invalid export: organization is missing.');
  if (!d.preset || !Array.isArray(d.preset.shifts)) throw badRequest('Invalid export: preset is missing.');
  return d as ExportData;
}

async function insertChunks<T>(rows: T[], fn: (chunk: T[]) => Promise<unknown>, size = 300): Promise<void> {
  for (let i = 0; i < rows.length; i += size) await fn(rows.slice(i, i + size));
}

async function importAll(tx: DbOrTx, d: ExportData): Promise<void> {
  const now = new Date();
  // Restoring historical rows: decided swaps, past swap offers and overridden shifts are all valid history.
  // Transaction-local flags read by the triggers in migration 0001_db_enforcement (rule 1 still applies).
  await tx.execute(sql`select set_config('vivoshift.restore', 'on', true), set_config('vivoshift.override_conflicts', 'on', true)`);
  await truncateAll(tx);

  await tx.insert(organization).values({
    ...(typeof d.organization.id === 'string' && d.organization.id ? { id: d.organization.id } : {}),
    name: d.organization.name.trim() || 'My Restaurant',
    createdAt: dateOr(d.organization.createdAt, 'organization', now),
  });

  await insertChunks(d.people, (c) =>
    tx.insert(people).values(
      c.map((p) => ({
        id: p.id,
        name: p.name,
        email: p.email ?? null,
        isManager: p.isManager === true,
        createdAt: dateOr(p.createdAt, 'people', now),
      })),
    ),
  );
  await insertChunks(d.roles, (c) =>
    tx.insert(roles).values(
      c.map((r) => ({
        id: r.id,
        name: r.name,
        color: r.color,
        tasks: Array.isArray(r.tasks) ? r.tasks : [],
        createdAt: dateOr(r.createdAt, 'roles', now),
        updatedAt: dateOr(r.updatedAt, 'roles', now),
      })),
    ),
  );
  // Keep the serial in step with the imported ids.
  await tx.execute(
    sql`SELECT setval(pg_get_serial_sequence('roles', 'id'), COALESCE((SELECT MAX(id) FROM roles), 1), (SELECT MAX(id) FROM roles) IS NOT NULL)`,
  );
  const links = d.people.flatMap((p) => (Array.isArray(p.roleIds) ? [...new Set(p.roleIds)] : []).map((roleId) => ({ personId: p.id, roleId })));
  await insertChunks(links, (c) => tx.insert(personRoles).values(c));

  await insertChunks(d.shifts, (c) =>
    tx.insert(shifts).values(
      c.map((s) => ({
        id: s.id,
        personId: s.personId,
        startTime: date(s.startTime, 'shifts'),
        durationHours: String(s.durationHours),
        description: s.description ?? null,
        roleId: s.roleId ?? null,
        tasksDone: Array.isArray(s.tasksDone) ? s.tasksDone : [],
        createdAt: dateOr(s.createdAt, 'shifts', now),
        updatedAt: dateOr(s.updatedAt, 'shifts', now),
      })),
    ),
  );
  await insertChunks(d.timeOff, (c) =>
    tx.insert(timeOffRequests).values(
      c.map((t) => ({
        id: t.id,
        personId: t.personId,
        startTime: date(t.startTime, 'time off'),
        endTime: date(t.endTime, 'time off'),
        reason: t.reason ?? null,
        status: t.status,
        managerMessage: t.managerMessage ?? null,
        decidedBy: t.decidedBy ?? null,
        createdAt: dateOr(t.createdAt, 'time off', now),
        updatedAt: dateOr(t.updatedAt, 'time off', now),
      })),
    ),
  );
  await insertChunks(d.unavailability, (c) =>
    tx.insert(unavailability).values(
      c.map((u) => ({
        id: u.id,
        personId: u.personId,
        dayOfWeek: u.dayOfWeek,
        startTime: u.startTime,
        endTime: u.endTime,
        reason: u.reason ?? null,
        createdByManager: u.createdByManager === true,
        createdAt: dateOr(u.createdAt, 'unavailability', now),
      })),
    ),
  );
  await insertChunks(d.swaps, (c) =>
    tx.insert(swapRequests).values(
      c.map((s) => ({
        id: s.id,
        shiftId: s.shiftId,
        fromPersonId: s.fromPersonId,
        toPersonId: s.toPersonId,
        status: s.status,
        managerMessage: s.managerMessage ?? null,
        createdAt: dateOr(s.createdAt, 'swaps', now),
        updatedAt: dateOr(s.updatedAt, 'swaps', now),
      })),
    ),
  );
  await tx.insert(presetTemplate).values({ id: 1, data: { shifts: d.preset.shifts }, updatedAt: now });
  await insertChunks(d.conversations, (c) =>
    tx.insert(conversations).values(
      c.map((cv) => ({
        id: cv.id,
        type: cv.type,
        name: cv.name ?? null,
        adminPersonId: cv.adminPersonId ?? null,
        createdAt: dateOr(cv.createdAt, 'conversations', now),
        updatedAt: dateOr(cv.updatedAt, 'conversations', now),
      })),
    ),
  );
  await insertChunks(d.conversationMembers, (c) =>
    tx.insert(conversationMembers).values(
      c.map((m) => ({
        conversationId: m.conversationId,
        personId: m.personId,
        lastReadAt: dateOr(m.lastReadAt, 'conversation members', now),
      })),
    ),
  );
  await insertChunks(d.messages, (c) =>
    tx.insert(messages).values(
      c.map((m) => ({
        id: m.id,
        conversationId: m.conversationId,
        senderId: m.senderId ?? null,
        content: m.content,
        createdAt: dateOr(m.createdAt, 'messages', now),
      })),
    ),
  );
  await insertChunks(d.notifications, (c) =>
    tx.insert(notifications).values(
      c.map((n) => ({
        id: n.id,
        personId: n.personId,
        type: n.type,
        title: n.title,
        body: n.body,
        link: n.link ?? null,
        readAt: n.readAt ? date(n.readAt, 'notifications') : null,
        createdAt: dateOr(n.createdAt, 'notifications', now),
      })),
    ),
  );
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const orgRoutes = new Hono<AppEnv>();

orgRoutes.get('/', async (c) => {
  const row = await getOrCreateOrg(getDb());
  return c.json<Organization>(toOrganization(row));
});

orgRoutes.patch('/', async (c) => {
  manager(c);
  const input = await body<UpdateOrganizationInput>(c);
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!name) throw badRequest('Organization name is required.');
  if (name.length > 100) throw badRequest('Organization name must be 100 characters or fewer.');
  const db = getDb();
  const row = await getOrCreateOrg(db);
  const [updated] = await db.update(organization).set({ name }).where(eq(organization.id, row.id)).returning();
  return c.json<Organization>(toOrganization(updated));
});

orgRoutes.get('/export', async (c) => {
  manager(c);
  return c.json<ExportData>(await buildExport(getDb()));
});

orgRoutes.post('/import', async (c) => {
  manager(c);
  const data = validateExport(await body<unknown>(c));
  try {
    await getDb().transaction((tx) => importAll(tx, data));
  } catch (err) {
    if (err instanceof HttpError) throw err;
    // Prefer the database's own message (e.g. a foreign key violation) over the wrapped "Failed query: <sql>".
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : null;
    const detail = cause ?? (err instanceof Error ? err.message : String(err));
    throw badRequest(`Import failed, nothing was changed: ${detail}`);
  }
  return c.json<OkResult>({ ok: true });
});

orgRoutes.post('/reset', async (c) => {
  manager(c);
  await runSeed(getDb(), { tz: tz(c) });
  return c.json<OkResult>({ ok: true });
});
