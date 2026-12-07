import { Hono } from 'hono';
import { and, asc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { getDb, type Tx } from '../db/client.js';
import { roles, shifts } from '../db/schema.js';
import type {
  BulkDeleteShiftsInput,
  BulkDeleteShiftsResult,
  ClearWeekInput,
  ClearWeekResult,
  CreateShiftsInput,
  CreateShiftsItemError,
  CreateShiftsResult,
  Shift,
  ShiftInput,
  SoftConflict,
  ToggleTaskInput,
  UpdateShiftInput,
} from '../../shared/types.js';
import { badRequest, body, forbidden, isUuid, manager, me, notFound, softConflictError, tz, type AppEnv } from '../lib/http.js';
import { assertNoOverlap, findSoftConflicts } from '../lib/conflicts.js';
import { shiftEnd, toShift, type ShiftRow } from '../lib/serialize.js';
import { dayjs, overlaps, endFrom } from '../lib/time.js';
import { namesById, rolesById } from '../lib/shifts/directory.js';
import { fitTasks, resetTasks } from '../lib/shifts/tasks.js';
import { notifyRemoved, notifyScheduled, notifyUpdated } from '../lib/shifts/notifications.js';

export const shiftsRoutes = new Hono<AppEnv>();

const HOUR = 3600_000;
const DURATION_MESSAGE = 'Shift duration must be more than 0 and at most 24 hours.';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function parseIso(raw: unknown): Date | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Rounded to the column's 2 decimals; null when not in (0, 24]. */
function parseDuration(raw: unknown): number | null {
  const n = typeof raw === 'string' ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  const r = Math.round(n * 100) / 100;
  return r > 0 && r <= 24 ? r : null;
}

function cleanDescription(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  return t ? t : null;
}

const isRoleId = (x: unknown): x is number => Number.isInteger(x) && (x as number) > 0;

/** Accepts both `overrideConflicts` and the spec's snake_case `override_conflicts`. */
function wantsOverride(input: unknown): boolean {
  if (!input || typeof input !== 'object') return false;
  const o = input as { overrideConflicts?: unknown; override_conflicts?: unknown };
  return o.overrideConflicts === true || o.override_conflicts === true;
}

/**
 * "Schedule Anyway": tell the database-level time-off guard (migration 0001_db_enforcement) that the
 * manager overrode the soft conflict. Transaction-local, so it resets at commit.
 */
async function allowConflictOverride(tx: Tx): Promise<void> {
  await tx.execute(sql`select set_config('vivoshift.override_conflicts', 'on', true)`);
}

function wantsSilent(input: unknown): boolean {
  return !!input && typeof input === 'object' && (input as { silent?: unknown }).silent === true;
}

function dedupeConflicts(list: SoftConflict[]): SoftConflict[] {
  const seen = new Set<string>();
  return list.filter((c) => {
    const key = c.kind === 'time_off' ? `t:${c.timeOffId}` : `u:${c.unavailabilityId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function loadShift(id: string): Promise<ShiftRow> {
  if (!isUuid(id)) throw notFound('Shift not found.');
  const rows = await getDb().select().from(shifts).where(eq(shifts.id, id)).limit(1);
  if (!rows[0]) throw notFound('Shift not found.');
  return rows[0];
}

const byStart = (a: ShiftRow, b: ShiftRow) => a.startTime.getTime() - b.startTime.getTime();

// ---------------------------------------------------------------------------
// GET /shifts?from=ISO&to=ISO  (start_time in [from, to), sorted by start)
// ---------------------------------------------------------------------------

shiftsRoutes.get('/', async (c) => {
  const fromRaw = c.req.query('from');
  const toRaw = c.req.query('to');
  const conds = [];
  if (fromRaw !== undefined) {
    const from = parseIso(fromRaw);
    if (!from) throw badRequest('Invalid "from" date.');
    conds.push(gte(shifts.startTime, from));
  }
  if (toRaw !== undefined) {
    const to = parseIso(toRaw);
    if (!to) throw badRequest('Invalid "to" date.');
    conds.push(lt(shifts.startTime, to));
  }
  const rows = await getDb()
    .select()
    .from(shifts)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(asc(shifts.startTime));
  const list: Shift[] = rows.map(toShift);
  return c.json(list);
});

// ---------------------------------------------------------------------------
// POST /shifts  (bulk create)
// ---------------------------------------------------------------------------

interface PreparedShift {
  index: number;
  id?: string;
  personId: string;
  start: Date;
  end: Date;
  durationHours: number;
  description: string | null;
  roleId: number | null;
  tasksDone: boolean[];
}

shiftsRoutes.post('/', async (c) => {
  manager(c);
  const zone = tz(c);
  const raw = await body<CreateShiftsInput | ShiftInput[]>(c);
  const input: CreateShiftsInput = Array.isArray(raw) ? { shifts: raw } : raw;
  if (!input || !Array.isArray(input.shifts) || input.shifts.length === 0) throw badRequest('No shifts to create.');
  if (input.shifts.length > 1000) throw badRequest('You can create up to 1000 shifts at a time.');
  const override = wantsOverride(raw);
  const silent = !Array.isArray(raw) && wantsSilent(raw);
  const items = input.shifts;
  const db = getDb();

  // Lookups for everything referenced by the batch.
  const personIds = items.map((s) => s?.personId).filter((x): x is string => isUuid(x));
  const names = await namesById(db, personIds);
  const roleMap = await rolesById(
    db,
    items.map((s) => s?.roleId).filter(isRoleId),
  );
  const restoreIds = items.map((s) => s?.id).filter((x): x is string => isUuid(x));
  const existingIds = new Set(
    restoreIds.length
      ? (await db.select({ id: shifts.id }).from(shifts).where(inArray(shifts.id, restoreIds))).map((r) => r.id)
      : [],
  );

  const errors: CreateShiftsItemError[] = [];
  const candidates: PreparedShift[] = [];
  const seenIds = new Set<string>();
  items.forEach((item, index) => {
    const pid = typeof item?.personId === 'string' ? item.personId : '';
    const personName = names.get(pid) ?? 'Unknown person';
    const fail = (message: string) => errors.push({ index, personId: pid, personName, error: 'validation', message });
    if (!item || typeof item !== 'object') return fail('Invalid shift.');
    if (!names.has(pid)) return fail('Person not found.');
    const start = parseIso(item.startTime);
    if (!start) return fail('Invalid start time.');
    const durationHours = parseDuration(item.durationHours);
    if (durationHours === null) return fail(DURATION_MESSAGE);
    let roleId: number | null = null;
    if (item.roleId !== undefined && item.roleId !== null) {
      if (!isRoleId(item.roleId) || !roleMap.has(item.roleId)) return fail('Role not found.');
      roleId = item.roleId;
    }
    let id: string | undefined;
    if (item.id !== undefined && item.id !== null) {
      if (!isUuid(item.id)) return fail('Invalid shift id.');
      if (existingIds.has(item.id) || seenIds.has(item.id)) return fail('This shift already exists.');
      id = item.id;
      seenIds.add(id);
    }
    const roleTasks = roleId === null ? [] : roleMap.get(roleId)!.tasks;
    candidates.push({
      index,
      id,
      personId: pid,
      start,
      end: endFrom(start, durationHours),
      durationHours,
      description: cleanDescription(item.description),
      roleId,
      tasksDone: item.tasksDone !== undefined ? fitTasks(item.tasksDone, roleTasks) : resetTasks(roleTasks),
    });
  });

  // Rule 1: against the DB and against earlier accepted items in the same batch.
  const valid: PreparedShift[] = [];
  if (candidates.length) {
    const minStart = Math.min(...candidates.map((s) => s.start.getTime()));
    const maxEnd = Math.max(...candidates.map((s) => s.end.getTime()));
    const existing = await db
      .select()
      .from(shifts)
      .where(
        and(
          inArray(shifts.personId, [...new Set(candidates.map((s) => s.personId))]),
          lt(shifts.startTime, new Date(maxEnd)),
          gte(shifts.startTime, new Date(minStart - 24 * HOUR)),
        ),
      );
    for (const s of candidates) {
      const clash =
        existing.some((e) => e.personId === s.personId && overlaps(s.start, s.end, e.startTime, shiftEnd(e))) ||
        valid.some((v) => v.personId === s.personId && overlaps(s.start, s.end, v.start, v.end));
      if (clash) {
        const personName = names.get(s.personId) ?? 'This person';
        errors.push({
          index: s.index,
          personId: s.personId,
          personName,
          error: 'overlap',
          message: `${personName} is already scheduled during this time.`,
        });
      } else {
        valid.push(s);
      }
    }
  }
  errors.sort((a, b) => a.index - b.index);

  // Rules 2 & 3: any soft conflict without override blocks the whole batch.
  if (!override && valid.length) {
    const found = await Promise.all(
      valid.map((s) => findSoftConflicts(db, [s.personId], s.start, s.end, zone)),
    );
    const conflicts = dedupeConflicts(found.flat());
    if (conflicts.length) throw softConflictError(conflicts);
  }

  if (valid.length === 0) {
    const anyOverlap = errors.some((e) => e.error === 'overlap');
    const message =
      errors.length === 1
        ? errors[0].message
        : `No shifts were created. ${errors[0].message}${errors.length > 1 ? ` (+${errors.length - 1} more)` : ''}`;
    const failure: CreateShiftsResult & { error: string; message: string } = {
      error: anyOverlap ? 'overlap' : 'validation',
      message,
      created: [],
      errors,
    };
    return c.json(failure, anyOverlap ? 409 : 400);
  }

  const created = await db.transaction(async (tx) => {
    if (override) await allowConflictOverride(tx);
    const rows = await tx
      .insert(shifts)
      .values(
        valid.map((s) => ({
          ...(s.id ? { id: s.id } : {}),
          personId: s.personId,
          startTime: s.start,
          durationHours: String(s.durationHours),
          description: s.description,
          roleId: s.roleId,
          tasksDone: s.tasksDone,
        })),
      )
      .returning();
    if (!silent) await notifyScheduled(tx, rows, zone);
    return rows;
  });

  const result: CreateShiftsResult = { created: created.map(toShift), errors };
  return c.json(result, 201);
});

// ---------------------------------------------------------------------------
// Bulk delete / clear week  (registered before /:id routes for clarity)
// ---------------------------------------------------------------------------

shiftsRoutes.post('/bulk-delete', async (c) => {
  manager(c);
  const zone = tz(c);
  const input = await body<BulkDeleteShiftsInput>(c);
  if (!input || !Array.isArray(input.ids)) throw badRequest('ids must be a list of shift ids.');
  const ids = [...new Set(input.ids.filter((x) => isUuid(x)))];
  const silent = wantsSilent(input);
  const deleted = ids.length
    ? await getDb().transaction(async (tx) => {
        const rows = await tx.delete(shifts).where(inArray(shifts.id, ids)).returning();
        if (!silent) await notifyRemoved(tx, rows, zone);
        return rows;
      })
    : [];
  const result: BulkDeleteShiftsResult = { deleted: deleted.sort(byStart).map(toShift) };
  return c.json(result);
});

shiftsRoutes.post('/clear-week', async (c) => {
  manager(c);
  const zone = tz(c);
  const input = await body<ClearWeekInput>(c);
  const weekStart = parseIso(input?.weekStart);
  if (!weekStart) throw badRequest('Invalid week start.');
  // Seven LOCAL days (a DST week is 167 or 169 hours long).
  // (dayjs' tz().add() keeps the old UTC offset, so re-resolve the local wall time in the zone.)
  const weekEnd = dayjs.tz(dayjs(weekStart).tz(zone).add(7, 'day').format('YYYY-MM-DDTHH:mm:ss'), zone).toDate();
  const silent = wantsSilent(input);
  const deleted = await getDb().transaction(async (tx) => {
    const rows = await tx
      .delete(shifts)
      .where(and(gte(shifts.startTime, weekStart), lt(shifts.startTime, weekEnd)))
      .returning();
    if (!silent) await notifyRemoved(tx, rows, zone);
    return rows;
  });
  const result: ClearWeekResult = { deleted: deleted.sort(byStart).map(toShift) };
  return c.json(result);
});

// ---------------------------------------------------------------------------
// PATCH /shifts/:id
// ---------------------------------------------------------------------------

shiftsRoutes.patch('/:id', async (c) => {
  manager(c);
  const zone = tz(c);
  const current = await loadShift(c.req.param('id'));
  const input = await body<UpdateShiftInput>(c);
  if (!input || typeof input !== 'object') throw badRequest('Invalid request.');
  const db = getDb();

  let personId = current.personId;
  if (input.personId !== undefined) {
    if (!isUuid(input.personId)) throw badRequest('Person not found.');
    const names = await namesById(db, [input.personId]);
    if (!names.has(input.personId)) throw badRequest('Person not found.');
    personId = input.personId;
  }
  let start = current.startTime;
  if (input.startTime !== undefined) {
    const d = parseIso(input.startTime);
    if (!d) throw badRequest('Invalid start time.');
    start = d;
  }
  let durationHours = Number(current.durationHours);
  if (input.durationHours !== undefined) {
    const d = parseDuration(input.durationHours);
    if (d === null) throw badRequest(DURATION_MESSAGE);
    durationHours = d;
  }
  let roleId = current.roleId;
  let tasksDone = current.tasksDone ?? [];
  if (input.roleId !== undefined) {
    const nextRole = input.roleId;
    if (nextRole !== null && !isRoleId(nextRole)) throw badRequest('Role not found.');
    if (nextRole !== current.roleId) {
      if (nextRole === null) {
        tasksDone = [];
      } else {
        const [role] = await db.select().from(roles).where(eq(roles.id, nextRole)).limit(1);
        if (!role) throw badRequest('Role not found.');
        tasksDone = resetTasks(role.tasks);
      }
      roleId = nextRole;
    }
  }
  // Undo restore: an explicit checklist wins over the reset above, but only on a silent (Undo) request that
  // changes the role in the same call. Anywhere else tasksDone is ignored: toggling tasks is the employee's
  // job (rule 11), so a manager can't use this to tick tasks on an otherwise unchanged shift.
  const silent = wantsSilent(input);
  const roleChanged = roleId !== current.roleId;
  if (silent && roleChanged && input.tasksDone !== undefined && input.tasksDone !== null) {
    const done: unknown = input.tasksDone;
    if (!Array.isArray(done) || !done.every((x) => typeof x === 'boolean')) {
      throw badRequest('tasksDone must be a list of true/false values.');
    }
    let roleTasks: string[] = [];
    if (roleId !== null) {
      const [role] = await db.select({ tasks: roles.tasks }).from(roles).where(eq(roles.id, roleId)).limit(1);
      roleTasks = role?.tasks ?? [];
    }
    tasksDone = fitTasks(done, roleTasks);
  }
  const description = input.description !== undefined ? cleanDescription(input.description) : current.description;
  const end = endFrom(start, durationHours);

  const personChanged = personId !== current.personId;
  const timeChanged = start.getTime() !== current.startTime.getTime() || durationHours !== Number(current.durationHours);

  // Rule 1 (excluding this shift).
  await assertNoOverlap(db, personId, start, end, [current.id]);
  // Rules 2 & 3, only when the person or the time changes.
  if ((personChanged || timeChanged) && !wantsOverride(input)) {
    const conflicts = await findSoftConflicts(db, [personId], start, end, zone);
    if (conflicts.length) throw softConflictError(conflicts);
  }

  const updated = await db.transaction(async (tx) => {
    if (wantsOverride(input)) await allowConflictOverride(tx);
    await assertNoOverlap(tx, personId, start, end, [current.id]);
    const [row] = await tx
      .update(shifts)
      .set({
        personId,
        startTime: start,
        durationHours: String(durationHours),
        description,
        roleId,
        tasksDone,
        updatedAt: new Date(),
      })
      .where(eq(shifts.id, current.id))
      .returning();
    if (!row) throw notFound('Shift not found.');
    if (!silent) await notifyUpdated(tx, current, row, zone);
    return row;
  });
  const shift: Shift = toShift(updated);
  return c.json(shift);
});

// ---------------------------------------------------------------------------
// DELETE /shifts/:id?silent=1
// ---------------------------------------------------------------------------

shiftsRoutes.delete('/:id', async (c) => {
  manager(c);
  const zone = tz(c);
  const current = await loadShift(c.req.param('id'));
  const silentQ = c.req.query('silent');
  const silent = silentQ === '1' || silentQ === 'true';
  const deleted = await getDb().transaction(async (tx) => {
    const [row] = await tx.delete(shifts).where(eq(shifts.id, current.id)).returning();
    if (!row) throw notFound('Shift not found.');
    if (!silent) await notifyRemoved(tx, [row], zone);
    return row;
  });
  const shift: Shift = toShift(deleted);
  return c.json(shift);
});

// ---------------------------------------------------------------------------
// PATCH /shifts/:id/tasks  (rule 11: only the shift's own person)
// ---------------------------------------------------------------------------

shiftsRoutes.patch('/:id/tasks', async (c) => {
  const actor = me(c);
  const current = await loadShift(c.req.param('id'));
  if (current.personId !== actor.id) throw forbidden('You can only update tasks on your own shifts.');
  const input = await body<ToggleTaskInput>(c);
  if (!input || !Number.isInteger(input.index) || typeof input.done !== 'boolean') {
    throw badRequest('Provide a task index and done (true/false).');
  }
  const db = getDb();
  const updated = await db.transaction(async (tx) => {
    let roleTasks: string[] = [];
    if (current.roleId !== null) {
      const [role] = await tx.select().from(roles).where(eq(roles.id, current.roleId)).limit(1);
      roleTasks = role?.tasks ?? [];
    }
    if (roleTasks.length === 0) throw badRequest('This shift has no tasks.');
    if (input.index < 0 || input.index >= roleTasks.length) throw badRequest('Task not found.');
    const [fresh] = await tx.select({ tasksDone: shifts.tasksDone }).from(shifts).where(eq(shifts.id, current.id)).limit(1);
    if (!fresh) throw notFound('Shift not found.');
    const done = fitTasks(fresh.tasksDone, roleTasks);
    done[input.index] = input.done;
    const [row] = await tx
      .update(shifts)
      .set({ tasksDone: done, updatedAt: new Date() })
      .where(eq(shifts.id, current.id))
      .returning();
    return row;
  });
  const shift: Shift = toShift(updated);
  return c.json(shift);
});

