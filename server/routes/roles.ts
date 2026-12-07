import { Hono } from 'hono';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { getDb, type DbOrTx } from '../db/client.js';
import { people, personRoles, presetTemplate, roles, shifts } from '../db/schema.js';
import type { CreateRoleInput, OkResult, Person, Role, SetRolePeopleInput, UpdateRoleInput } from '../../shared/types.js';
import { HttpError, badRequest, body, isUuid, manager, notFound, type AppEnv } from '../lib/http.js';
import { toRole, type RoleRow } from '../lib/serialize.js';
import { byName, loadPeople } from '../lib/shifts/directory.js';
import { normalizeTasks, remapTasks, sameList } from '../lib/shifts/tasks.js';

export const rolesRoutes = new Hono<AppEnv>();

const COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

const duplicateError = (name: string) => new HttpError(409, 'duplicate', `A role named "${name}" already exists.`);

function idParam(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) throw notFound('Role not found.');
  return id;
}

function cleanName(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw badRequest('Role name is required.');
  const name = raw.trim();
  if (name.length > 100) throw badRequest('Role name must be 100 characters or fewer.');
  return name;
}

function cleanColor(raw: unknown): string {
  if (typeof raw !== 'string' || !COLOR_RE.test(raw.trim())) throw badRequest('Color must be a hex value like #3B82F6.');
  return raw.trim().toUpperCase();
}

function cleanTasks(raw: unknown): string[] {
  const tasks = normalizeTasks(raw);
  if (tasks === null) throw badRequest('Tasks must be a list of text items.');
  if (tasks.some((t) => t.length > 200)) throw badRequest('Each task must be 200 characters or fewer.');
  return tasks;
}

/** Case-insensitive duplicate check (the DB constraint is case-sensitive; this is friendlier). */
async function assertUniqueName(db: DbOrTx, name: string, excludeId?: number): Promise<void> {
  const conds = [sql`lower(${roles.name}) = lower(${name})`];
  if (excludeId !== undefined) conds.push(ne(roles.id, excludeId));
  const hit = await db.select({ name: roles.name }).from(roles).where(and(...conds)).limit(1);
  if (hit[0]) throw duplicateError(name);
}

async function loadRole(db: DbOrTx, id: number): Promise<RoleRow> {
  const rows = await db.select().from(roles).where(eq(roles.id, id)).limit(1);
  if (!rows[0]) throw notFound('Role not found.');
  return rows[0];
}

const isUniqueViolation = (e: unknown) =>
  typeof e === 'object' && e !== null && 'code' in e && (e as { code: unknown }).code === '23505';

/** Rule 5: remap tasks_done on every shift with this role after a task-list edit. */
async function remapRoleShifts(db: DbOrTx, roleId: number, oldTasks: string[], newTasks: string[]): Promise<void> {
  const rows = await db.select({ id: shifts.id, tasksDone: shifts.tasksDone }).from(shifts).where(eq(shifts.roleId, roleId));
  // Group shifts by their new done pattern so each distinct pattern is one UPDATE.
  const groups = new Map<string, { done: boolean[]; ids: string[] }>();
  for (const r of rows) {
    const done = remapTasks(oldTasks, newTasks, r.tasksDone ?? []);
    const key = JSON.stringify(done);
    const g = groups.get(key) ?? { done, ids: [] };
    g.ids.push(r.id);
    groups.set(key, g);
  }
  for (const g of groups.values()) {
    await db.update(shifts).set({ tasksDone: g.done, updatedAt: new Date() }).where(inArray(shifts.id, g.ids));
  }
}

rolesRoutes.get('/', async (c) => {
  const rows = await getDb().select().from(roles);
  const list: Role[] = rows.map(toRole).sort(byName);
  return c.json(list);
});

rolesRoutes.post('/', async (c) => {
  manager(c);
  const input = await body<CreateRoleInput>(c);
  const name = cleanName(input?.name);
  const color = cleanColor(input?.color);
  const tasks = cleanTasks(input?.tasks);
  const db = getDb();
  await assertUniqueName(db, name);
  try {
    const [row] = await db.insert(roles).values({ name, color, tasks }).returning();
    const role: Role = toRole(row);
    return c.json(role, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw duplicateError(name);
    throw e;
  }
});

rolesRoutes.patch('/:id', async (c) => {
  manager(c);
  const id = idParam(c.req.param('id'));
  const input = await body<UpdateRoleInput>(c);
  if (!input || typeof input !== 'object') throw badRequest('Invalid request.');
  const db = getDb();
  try {
    const row = await db.transaction(async (tx) => {
      const current = await loadRole(tx, id);
      const patch: { name?: string; color?: string; tasks?: string[]; updatedAt: Date } = { updatedAt: new Date() };
      if (input.name !== undefined) {
        patch.name = cleanName(input.name);
        await assertUniqueName(tx, patch.name, id);
      }
      if (input.color !== undefined) patch.color = cleanColor(input.color);
      if (input.tasks !== undefined) {
        const tasks = cleanTasks(input.tasks);
        const oldTasks = current.tasks ?? [];
        if (!sameList(oldTasks, tasks)) {
          patch.tasks = tasks;
          await remapRoleShifts(tx, id, oldTasks, tasks);
        }
      }
      const [updated] = await tx.update(roles).set(patch).where(eq(roles.id, id)).returning();
      return updated;
    });
    const role: Role = toRole(row);
    return c.json(role);
  } catch (e) {
    if (isUniqueViolation(e)) throw duplicateError(typeof input.name === 'string' ? input.name.trim() : '');
    throw e;
  }
});

rolesRoutes.delete('/:id', async (c) => {
  manager(c);
  const id = idParam(c.req.param('id'));
  const db = getDb();
  await db.transaction(async (tx) => {
    await loadRole(tx, id);
    // Rule 7: shifts lose the role and its checklist; person_roles cascade with the delete.
    await tx.update(shifts).set({ roleId: null, tasksDone: [], updatedAt: new Date() }).where(eq(shifts.roleId, id));
    // Keep the preset template consistent: drop staffing requirements for this role, and drop
    // preset shifts left with no staffing at all (PUT /preset would otherwise reject the template).
    const [preset] = await tx.select().from(presetTemplate).limit(1);
    if (preset && preset.data?.shifts?.some((s) => s.roles.some((r) => r.roleId === id))) {
      const data = {
        shifts: preset.data.shifts
          .map((s) => ({ ...s, roles: s.roles.filter((r) => r.roleId !== id) }))
          .filter((s) => s.roles.some((r) => r.count > 0)),
      };
      await tx.update(presetTemplate).set({ data, updatedAt: new Date() }).where(eq(presetTemplate.id, preset.id));
    }
    await tx.delete(roles).where(eq(roles.id, id));
  });
  const ok: OkResult = { ok: true };
  return c.json(ok);
});

rolesRoutes.put('/:id/people', async (c) => {
  manager(c);
  const id = idParam(c.req.param('id'));
  const input = await body<SetRolePeopleInput>(c);
  if (!input || !Array.isArray(input.personIds) || !input.personIds.every((x) => isUuid(x))) {
    throw badRequest('personIds must be a list of person ids.');
  }
  const personIds = [...new Set(input.personIds)];
  const db = getDb();
  const list: Person[] = await db.transaction(async (tx) => {
    await loadRole(tx, id);
    if (personIds.length) {
      const found = await tx.select({ id: people.id }).from(people).where(inArray(people.id, personIds));
      if (found.length !== personIds.length) throw badRequest('One or more people no longer exist.');
    }
    await tx.delete(personRoles).where(eq(personRoles.roleId, id));
    if (personIds.length) await tx.insert(personRoles).values(personIds.map((personId) => ({ personId, roleId: id })));
    return loadPeople(tx);
  });
  return c.json(list);
});
