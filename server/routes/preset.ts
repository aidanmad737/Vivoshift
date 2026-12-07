import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { getDb, type DbOrTx } from '../db/client.js';
import { presetTemplate, roles } from '../db/schema.js';
import type { PresetRoleRequirement, PresetShift, PresetTemplate, PutPresetInput } from '../../shared/types.js';
import { badRequest, body, manager, type AppEnv } from '../lib/http.js';
import { DAY_NAMES, clockToMinutes } from '../lib/time.js';
import { sortPresetShifts } from '../lib/scheduler.js';

type PresetRow = typeof presetTemplate.$inferSelect;

const toTemplate = (r: PresetRow): PresetTemplate => ({
  data: { shifts: sortPresetShifts(r.data?.shifts ?? []) },
  updatedAt: r.updatedAt.toISOString(),
});

/** The single template row (id = 1), created with {shifts: []} when missing. */
export async function getOrCreatePreset(db: DbOrTx): Promise<PresetRow> {
  const rows = await db.select().from(presetTemplate).where(eq(presetTemplate.id, 1)).limit(1);
  if (rows[0]) return rows[0];
  const created = await db
    .insert(presetTemplate)
    .values({ id: 1, data: { shifts: [] } })
    .onConflictDoNothing()
    .returning();
  if (created[0]) return created[0];
  const again = await db.select().from(presetTemplate).where(eq(presetTemplate.id, 1)).limit(1);
  return again[0];
}

/** 'H:MM', 'HH:MM' or 'HH:MM:SS' -> 'HH:MM', or null when invalid. */
function normClock(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = v.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/** Validates and normalises the whole template (spec 6.4). Throws 400 with a readable message. */
export function validatePresetShifts(input: unknown, knownRoleIds: Set<number>): PresetShift[] {
  if (!Array.isArray(input)) throw badRequest('data.shifts must be an array.');
  const seenIds = new Set<string>();
  const out: PresetShift[] = input.map((raw, i) => {
    const s = (raw ?? {}) as Partial<PresetShift>;
    const dow = s.dayOfWeek;
    if (typeof dow !== 'number' || !Number.isInteger(dow) || dow < 0 || dow > 6)
      throw badRequest(`Preset shift ${i + 1}: day of week must be 0 (Sunday) to 6 (Saturday).`);
    const where = `${DAY_NAMES[dow]} preset`;
    const startTime = normClock(s.startTime);
    const endTime = normClock(s.endTime);
    if (!startTime || !endTime) throw badRequest(`${where}: times must be in HH:MM format.`);
    const startMin = clockToMinutes(startTime);
    const endMin = clockToMinutes(endTime);
    if (endMin <= startMin) throw badRequest(`${where} ${startTime}-${endTime}: end time must be after start time.`);
    if (!Array.isArray(s.roles)) throw badRequest(`${where} ${startTime}-${endTime}: roles must be an array.`);

    const roleMap = new Map<number, number>();
    for (const r of s.roles as unknown[]) {
      const rr = (r ?? {}) as Partial<PresetRoleRequirement>;
      const roleId = rr.roleId;
      const count = rr.count;
      if (typeof roleId !== 'number' || !Number.isInteger(roleId))
        throw badRequest(`${where} ${startTime}-${endTime}: invalid role.`);
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 0 || count > 99)
        throw badRequest(`${where} ${startTime}-${endTime}: role counts must be whole numbers from 0 to 99.`);
      if (!roleMap.has(roleId)) roleMap.set(roleId, count);
    }
    if (![...roleMap.values()].some((n) => n > 0))
      throw badRequest(`${where} ${startTime}-${endTime}: set at least one role with a count above 0.`);
    // Keep only positive requirements for roles that still exist.
    const reqs: PresetRoleRequirement[] = [...roleMap.entries()]
      .filter(([roleId, count]) => count > 0 && knownRoleIds.has(roleId))
      .map(([roleId, count]) => ({ roleId, count }));

    let id = typeof s.id === 'string' && s.id.trim() ? s.id.trim() : randomUUID();
    if (seenIds.has(id)) id = randomUUID();
    seenIds.add(id);

    const shift: PresetShift = {
      id,
      dayOfWeek: dow,
      startTime,
      endTime,
      durationHours: Math.round(((endMin - startMin) / 60) * 100) / 100,
      roles: reqs,
    };
    const desc = typeof s.description === 'string' ? s.description.trim() : '';
    if (desc) {
      if (desc.length > 500) throw badRequest(`${where} ${startTime}-${endTime}: description is too long (max 500).`);
      shift.description = desc;
    }
    return shift;
  });
  return sortPresetShifts(out);
}

export const presetRoutes = new Hono<AppEnv>();

presetRoutes.get('/', async (c) => {
  const row = await getOrCreatePreset(getDb());
  return c.json(toTemplate(row));
});

presetRoutes.put('/', async (c) => {
  manager(c);
  const input = await body<PutPresetInput>(c);
  if (!input || typeof input !== 'object' || !input.data || typeof input.data !== 'object')
    throw badRequest('Body must be { data: { shifts: [...] } }.');
  const db = getDb();
  const knownRoleIds = new Set((await db.select({ id: roles.id }).from(roles)).map((r) => r.id));
  const shiftsList = validatePresetShifts(input.data.shifts, knownRoleIds);
  const now = new Date();
  const rows = await db
    .insert(presetTemplate)
    .values({ id: 1, data: { shifts: shiftsList }, updatedAt: now })
    .onConflictDoUpdate({ target: presetTemplate.id, set: { data: { shifts: shiftsList }, updatedAt: now } })
    .returning();
  return c.json(toTemplate(rows[0]));
});
