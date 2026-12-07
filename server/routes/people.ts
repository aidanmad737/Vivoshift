import { Hono } from 'hono';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { getDb, type DbOrTx } from '../db/client.js';
import { conversationMembers, conversations, people, personRoles, roles } from '../db/schema.js';
import type {
  BulkCreatePeopleInput,
  CreatePersonInput,
  OkResult,
  Person,
  SetPersonRolesInput,
  UpdatePersonInput,
} from '../../shared/types.js';
import { HttpError, badRequest, body, forbidden, isUuid, manager, me, notFound, type AppEnv } from '../lib/http.js';
import { loadPeople, loadPerson } from '../lib/shifts/directory.js';

export const peopleRoutes = new Hono<AppEnv>();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LAST_MANAGER_MESSAGE = "You can't remove the last manager. Make someone else a manager first.";

function idParam(raw: string): string {
  if (!isUuid(raw)) throw notFound('Person not found.');
  return raw;
}

function cleanName(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw badRequest('Name is required.');
  const name = raw.trim();
  if (name.length > 100) throw badRequest('Name must be 100 characters or fewer.');
  return name;
}

function cleanEmail(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw badRequest('Please enter a valid email address.');
  const email = raw.trim();
  if (!email) return null;
  if (!EMAIL_RE.test(email) || email.length > 254) throw badRequest('Please enter a valid email address.');
  return email;
}

/** Validates a list of role ids against the roles table; returns the deduped list. */
async function cleanRoleIds(db: DbOrTx, raw: unknown): Promise<number[]> {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || !raw.every((x) => Number.isInteger(x))) throw badRequest('Role ids must be a list of numbers.');
  const ids = [...new Set(raw as number[])];
  if (ids.length === 0) return [];
  const found = await db.select({ id: roles.id }).from(roles).where(inArray(roles.id, ids));
  if (found.length !== ids.length) throw badRequest('One or more roles no longer exist.');
  return ids;
}

/** Adds people to the org-wide "Everyone" group, if it exists. */
async function addToEveryone(db: DbOrTx, personIds: string[]): Promise<void> {
  if (personIds.length === 0) return;
  const groups = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.type, 'group'), eq(conversations.name, 'Everyone')));
  for (const g of groups) {
    await db
      .insert(conversationMembers)
      .values(personIds.map((personId) => ({ conversationId: g.id, personId })))
      .onConflictDoNothing();
  }
}

async function managerCount(db: DbOrTx): Promise<number> {
  const rows = await db.select({ id: people.id }).from(people).where(eq(people.isManager, true));
  return rows.length;
}

async function setManager(db: DbOrTx, id: string, isManager: boolean): Promise<void> {
  const target = await loadPerson(db, id);
  if (target.isManager === isManager) return;
  if (!isManager && (await managerCount(db)) <= 1) throw badRequest(LAST_MANAGER_MESSAGE);
  await db.update(people).set({ isManager }).where(eq(people.id, id));
}

interface CleanPerson {
  name: string;
  email: string | null;
  isManager: boolean;
  roleIds: number[];
}

async function cleanCreate(db: DbOrTx, input: CreatePersonInput): Promise<CleanPerson> {
  if (!input || typeof input !== 'object') throw badRequest('Invalid person.');
  return {
    name: cleanName(input.name),
    email: cleanEmail(input.email),
    isManager: input.isManager === true,
    roleIds: await cleanRoleIds(db, input.roleIds),
  };
}

async function insertPeople(db: DbOrTx, list: CleanPerson[]): Promise<string[]> {
  const ids: string[] = [];
  for (const p of list) {
    const [row] = await db
      .insert(people)
      .values({ name: p.name, email: p.email, isManager: p.isManager })
      .returning({ id: people.id });
    if (p.roleIds.length) {
      await db.insert(personRoles).values(p.roleIds.map((roleId) => ({ personId: row.id, roleId })));
    }
    ids.push(row.id);
  }
  await addToEveryone(db, ids);
  return ids;
}

// GET /people — works without X-Person-Id (the View-as list needs it).
peopleRoutes.get('/', async (c) => {
  const list: Person[] = await loadPeople(getDb());
  return c.json(list);
});

peopleRoutes.get('/:id', async (c) => {
  const person: Person = await loadPerson(getDb(), idParam(c.req.param('id')));
  return c.json(person);
});

peopleRoutes.post('/', async (c) => {
  manager(c);
  const input = await body<CreatePersonInput>(c);
  const db = getDb();
  const clean = await cleanCreate(db, input);
  const person = await db.transaction(async (tx) => {
    const [id] = await insertPeople(tx, [clean]);
    return loadPerson(tx, id);
  });
  return c.json(person, 201);
});

peopleRoutes.post('/bulk', async (c) => {
  manager(c);
  const input = await body<BulkCreatePeopleInput>(c);
  if (!input || !Array.isArray(input.people) || input.people.length === 0) {
    throw badRequest('Add at least one person.');
  }
  if (input.people.length > 200) throw badRequest('You can add up to 200 people at a time.');
  const db = getDb();
  const clean: CleanPerson[] = [];
  for (let i = 0; i < input.people.length; i++) {
    try {
      clean.push(await cleanCreate(db, input.people[i]));
    } catch (e) {
      if (e instanceof HttpError) throw badRequest(`Line ${i + 1}: ${e.message}`);
      throw e;
    }
  }
  const created = await db.transaction(async (tx) => {
    const ids = await insertPeople(tx, clean);
    const all = await loadPeople(tx);
    const order = new Map(ids.map((id, i) => [id, i]));
    return all.filter((p) => order.has(p.id)).sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  });
  return c.json(created, 201);
});

peopleRoutes.patch('/:id', async (c) => {
  const actor = me(c);
  const id = idParam(c.req.param('id'));
  const input = await body<UpdatePersonInput>(c);
  if (!input || typeof input !== 'object') throw badRequest('Invalid request.');
  if (!actor.isManager) {
    if (actor.id !== id) throw forbidden('You can only edit your own profile.');
    if (input.isManager !== undefined) throw forbidden('Only managers can change manager access.');
  }
  const db = getDb();
  const person = await db.transaction(async (tx) => {
    await loadPerson(tx, id);
    const patch: { name?: string; email?: string | null } = {};
    if (input.name !== undefined) patch.name = cleanName(input.name);
    if (input.email !== undefined) patch.email = cleanEmail(input.email);
    if (Object.keys(patch).length) await tx.update(people).set(patch).where(eq(people.id, id));
    if (typeof input.isManager === 'boolean') await setManager(tx, id, input.isManager);
    return loadPerson(tx, id);
  });
  return c.json(person);
});

peopleRoutes.delete('/:id', async (c) => {
  const actor = manager(c);
  const id = idParam(c.req.param('id'));
  if (actor.id === id) throw badRequest('You cannot delete yourself.');
  const db = getDb();
  await db.transaction(async (tx) => {
    const target = await loadPerson(tx, id);
    if (target.isManager && (await managerCount(tx)) <= 1) throw badRequest(LAST_MANAGER_MESSAGE);
    // Groups this person administers get a new admin (another member) so admin controls keep working.
    const owned = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.type, 'group'), eq(conversations.adminPersonId, id)));
    for (const g of owned) {
      const [next] = await tx
        .select({ personId: conversationMembers.personId })
        .from(conversationMembers)
        .where(and(eq(conversationMembers.conversationId, g.id), ne(conversationMembers.personId, id)))
        .orderBy(conversationMembers.lastReadAt)
        .limit(1);
      await tx
        .update(conversations)
        .set({ adminPersonId: next?.personId ?? null })
        .where(eq(conversations.id, g.id));
    }
    // FKs cascade shifts, time off, unavailability, swaps, role links, notifications and memberships;
    // messages keep their row with sender_id set null ("Former member").
    await tx.delete(people).where(eq(people.id, id));
  });
  const ok: OkResult = { ok: true };
  return c.json(ok);
});

peopleRoutes.put('/:id/roles', async (c) => {
  manager(c);
  const id = idParam(c.req.param('id'));
  const input = await body<SetPersonRolesInput>(c);
  const db = getDb();
  const person = await db.transaction(async (tx) => {
    await loadPerson(tx, id);
    const roleIds = await cleanRoleIds(tx, input?.roleIds ?? []);
    await tx.delete(personRoles).where(eq(personRoles.personId, id));
    if (roleIds.length) await tx.insert(personRoles).values(roleIds.map((roleId) => ({ personId: id, roleId })));
    return loadPerson(tx, id);
  });
  return c.json(person);
});

peopleRoutes.post('/:id/promote', async (c) => {
  manager(c);
  const id = idParam(c.req.param('id'));
  const db = getDb();
  const person = await db.transaction(async (tx) => {
    await setManager(tx, id, true);
    return loadPerson(tx, id);
  });
  return c.json(person);
});

peopleRoutes.post('/:id/demote', async (c) => {
  manager(c);
  const id = idParam(c.req.param('id'));
  const db = getDb();
  const person = await db.transaction(async (tx) => {
    await setManager(tx, id, false);
    return loadPerson(tx, id);
  });
  return c.json(person);
});
