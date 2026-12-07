// Auto Schedule (spec 6.5): a deterministic, pure algorithm plus DB loader and a transactional commit helper.
import { and, eq, gte, gt, inArray, lt, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { people, personRoles, presetTemplate, roles, shifts, timeOffRequests, unavailability } from '../db/schema.js';
import type {
  PresetShift,
  SchedulerAssignment,
  SchedulerCommitInput,
  SchedulerCommitResult,
  SchedulerPreviewResult,
} from '../../shared/types.js';
import { badRequest, isUuid, overlapError } from './http.js';
import { notify } from './notify.js';
import { toShift, type ShiftRow } from './serialize.js';
import { DAY_NAMES, clockToMinutes, dayjs, localDaySegments, overlaps, endFrom } from './time.js';

// ---------------------------------------------------------------------------
// Week helpers
// ---------------------------------------------------------------------------

export const WEEKLY_HOUR_CAP = 40;
const EPS = 1e-9;

/** 'YYYY-MM-DD' + n days (pure calendar arithmetic, DST-safe). */
export function addDays(date: string, n: number): string {
  return dayjs.utc(date).add(n, 'day').format('YYYY-MM-DD');
}

/** A local wall-clock date + 'HH:MM' in `zone` -> absolute instant. */
export function localInstant(date: string, hhmm: string, zone: string): Date {
  return dayjs.tz(`${date} ${hhmm}`, zone).toDate();
}

export interface WeekBounds {
  /** Local Monday 'YYYY-MM-DD' in the zone. */
  mondayDate: string;
  /** Local Monday 00:00 (inclusive). */
  start: Date;
  /** Next local Monday 00:00 (exclusive). */
  end: Date;
  /** 'Dec 1 - Dec 7' */
  label: string;
}

/**
 * weekStart is the ISO instant of the browser-local Monday 00:00. Any instant inside the week is accepted:
 * it is normalised to that week's local Monday in `zone`.
 */
export function weekBounds(weekStartIso: string, zone: string): WeekBounds {
  const local = dayjs(weekStartIso).tz(zone);
  const mondayDate = local.subtract((local.day() + 6) % 7, 'day').format('YYYY-MM-DD');
  const sundayDate = addDays(mondayDate, 6);
  return {
    mondayDate,
    start: localInstant(mondayDate, '00:00', zone),
    end: localInstant(addDays(mondayDate, 7), '00:00', zone),
    label: `${dayjs.utc(mondayDate).format('MMM D')} - ${dayjs.utc(sundayDate).format('MMM D')}`,
  };
}

/** Days after Monday for a dayOfWeek (0 = Sunday -> 6). */
export const mondayOffset = (dow: number) => (dow === 0 ? 6 : dow - 1);

export function sortPresetShifts(list: PresetShift[]): PresetShift[] {
  return [...list].sort(
    (a, b) =>
      mondayOffset(a.dayOfWeek) - mondayOffset(b.dayOfWeek) ||
      a.startTime.localeCompare(b.startTime) ||
      a.endTime.localeCompare(b.endTime),
  );
}

// ---------------------------------------------------------------------------
// Pure algorithm
// ---------------------------------------------------------------------------

export interface SchedPerson {
  id: string;
  name: string;
  roleIds: number[];
}
export interface SchedRole {
  id: number;
  name: string;
}
export interface SchedUnavailability {
  personId: string;
  dayOfWeek: number; // 0 = Sunday
  startMin: number;
  endMin: number;
}
export interface SchedRange {
  personId: string;
  start: Date;
  end: Date;
}
export interface SchedExistingShift extends SchedRange {
  durationHours: number;
  /** true when the shift starts inside the week: counts toward weekHours/weekShifts and blocks its date. */
  inWeek: boolean;
}
export interface ScheduleInput {
  weekStart: string; // ISO, any instant of the week (normalised to the local Monday)
  zone: string;
  presetShifts: PresetShift[];
  people: SchedPerson[];
  roles: SchedRole[];
  unavailability: SchedUnavailability[];
  approvedTimeOff: SchedRange[];
  existingShifts: SchedExistingShift[];
}

interface PersonState {
  person: SchedPerson;
  weekHours: number;
  weekShifts: number;
  scheduledDates: Set<string>;
  busy: { start: Date; end: Date }[];
}

const byName = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' }) || a.localeCompare(b);

/** Runs the Auto Schedule algorithm exactly as written in spec 6.5. Pure: no I/O. */
export function computeSchedule(input: ScheduleInput): SchedulerPreviewResult {
  const { zone } = input;
  const week = weekBounds(input.weekStart, zone);
  const roleById = new Map(input.roles.map((r) => [r.id, r]));

  const state = new Map<string, PersonState>();
  for (const p of input.people) {
    state.set(p.id, { person: p, weekHours: 0, weekShifts: 0, scheduledDates: new Set(), busy: [] });
  }
  for (const s of input.existingShifts) {
    const st = state.get(s.personId);
    if (!st) continue;
    st.busy.push({ start: s.start, end: s.end });
    if (s.inWeek) {
      st.weekHours += s.durationHours;
      st.weekShifts += 1;
      st.scheduledDates.add(dayjs(s.start).tz(zone).format('YYYY-MM-DD'));
    }
  }
  const unavailBy = new Map<string, SchedUnavailability[]>();
  for (const u of input.unavailability) {
    const list = unavailBy.get(u.personId) ?? [];
    list.push(u);
    unavailBy.set(u.personId, list);
  }
  const timeOffBy = new Map<string, SchedRange[]>();
  for (const t of input.approvedTimeOff) {
    const list = timeOffBy.get(t.personId) ?? [];
    list.push(t);
    timeOffBy.set(t.personId, list);
  }

  const assignments: SchedulerAssignment[] = [];
  const conflicts: string[] = [];

  for (const preset of sortPresetShifts(input.presetShifts)) {
    const startMin = clockToMinutes(preset.startTime);
    const endMin = clockToMinutes(preset.endTime);
    if (!(endMin > startMin)) continue; // presets are never overnight; ignore malformed rows
    const date = addDays(week.mondayDate, mondayOffset(preset.dayOfWeek));
    const start = localInstant(date, preset.startTime, zone);
    const duration = (endMin - startMin) / 60;
    const end = endFrom(start, duration);
    const segments = localDaySegments(start, end, zone);
    const dayName = DAY_NAMES[preset.dayOfWeek];
    const prefix = `${dayName} ${dayjs.utc(date).format('MMM D, YYYY')} ${preset.startTime}-${preset.endTime}`;
    const assignedHere = new Set<string>();

    for (const req of preset.roles) {
      const role = roleById.get(req.roleId);
      if (!role || !(req.count > 0)) continue;

      const candidates: PersonState[] = [];
      for (const st of state.values()) {
        const pid = st.person.id;
        if (st.scheduledDates.has(date)) continue; // max 1 shift per person per day
        if (assignedHere.has(pid)) continue;
        if (!st.person.roleIds.includes(role.id)) continue;
        const unav = unavailBy.get(pid) ?? [];
        if (unav.some((u) => segments.some((s) => s.dayOfWeek === u.dayOfWeek && s.startMin < u.endMin && s.endMin > u.startMin)))
          continue;
        const tor = timeOffBy.get(pid) ?? [];
        if (tor.some((t) => overlaps(start, end, t.start, t.end))) continue;
        if (st.busy.some((b) => overlaps(start, end, b.start, b.end))) continue;
        if (st.weekHours + duration > WEEKLY_HOUR_CAP + EPS) continue; // 40-hour weekly cap
        candidates.push(st);
      }

      const score = (st: PersonState) => 150 + Math.max(0, WEEKLY_HOUR_CAP - st.weekHours) + (st.weekShifts === 0 ? 100 : 0);
      candidates.sort((a, b) => score(b) - score(a) || a.weekShifts - b.weekShifts || byName(a.person.name, b.person.name));
      const picks = candidates.slice(0, req.count);

      for (const st of picks) {
        assignments.push({
          personId: st.person.id,
          personName: st.person.name,
          roleId: role.id,
          roleName: role.name,
          presetShiftId: preset.id,
          dayOfWeek: preset.dayOfWeek,
          startTime: start.toISOString(),
          durationHours: duration,
          description: `${role.name} - ${dayName}`,
        });
        assignedHere.add(st.person.id);
        st.scheduledDates.add(date);
        st.busy.push({ start, end });
        st.weekHours += duration;
        st.weekShifts += 1;
      }

      if (picks.length === 0) conflicts.push(`${prefix}: No available employees for ${role.name}`);
      else if (picks.length < req.count) conflicts.push(`${prefix}: Need ${req.count} ${role.name}, only found ${picks.length}`);
    }
  }

  const idle = [...state.values()]
    .filter((st) => st.weekShifts === 0)
    .filter((st) => !(timeOffBy.get(st.person.id) ?? []).some((t) => overlaps(week.start, week.end, t.start, t.end)))
    .sort((a, b) => byName(a.person.name, b.person.name));
  for (const st of idle) conflicts.push(`${st.person.name} has no shifts scheduled this week`);

  return { assignments, conflicts };
}

// ---------------------------------------------------------------------------
// DB loader
// ---------------------------------------------------------------------------

export async function loadPresetShifts(db: DbOrTx): Promise<PresetShift[]> {
  const rows = await db.select().from(presetTemplate).where(eq(presetTemplate.id, 1)).limit(1);
  return rows[0]?.data?.shifts ?? [];
}

/** Gathers everything the algorithm needs for the week from the database. */
export async function loadScheduleInput(
  db: DbOrTx,
  weekStartIso: string,
  zone: string,
  clearFirst: boolean,
): Promise<ScheduleInput> {
  const week = weekBounds(weekStartIso, zone);
  const [presetShifts, personRows, links, roleRows, unavRows] = await Promise.all([
    loadPresetShifts(db),
    db.select().from(people),
    db.select().from(personRoles),
    db.select().from(roles),
    db.select().from(unavailability),
  ]);
  const torRows = await db
    .select()
    .from(timeOffRequests)
    .where(
      and(eq(timeOffRequests.status, 'approved'), lt(timeOffRequests.startTime, week.end), gt(timeOffRequests.endTime, week.start)),
    );
  // Shifts starting up to 24h before the week can still run into it (busy time only).
  const lookback = new Date(week.start.getTime() - 24 * 3600_000);
  const shiftRows = await db
    .select()
    .from(shifts)
    .where(and(gte(shifts.startTime, lookback), lt(shifts.startTime, week.end)));

  const roleIdsBy = new Map<string, number[]>();
  for (const l of links) roleIdsBy.set(l.personId, [...(roleIdsBy.get(l.personId) ?? []), l.roleId]);

  const existingShifts: SchedExistingShift[] = [];
  for (const s of shiftRows) {
    const inWeek = s.startTime.getTime() >= week.start.getTime();
    if (inWeek && clearFirst) continue;
    const durationHours = Number(s.durationHours);
    existingShifts.push({
      personId: s.personId,
      start: s.startTime,
      end: endFrom(s.startTime, durationHours),
      durationHours,
      inWeek,
    });
  }

  return {
    weekStart: week.start.toISOString(),
    zone,
    presetShifts,
    people: personRows.map((p) => ({ id: p.id, name: p.name, roleIds: roleIdsBy.get(p.id) ?? [] })),
    roles: roleRows.map((r) => ({ id: r.id, name: r.name })),
    unavailability: unavRows.map((u) => ({
      personId: u.personId,
      dayOfWeek: u.dayOfWeek,
      startMin: clockToMinutes(u.startTime),
      endMin: clockToMinutes(u.endTime),
    })),
    approvedTimeOff: torRows.map((t) => ({ personId: t.personId, start: t.startTime, end: t.endTime })),
    existingShifts,
  };
}

export async function previewSchedule(
  db: DbOrTx,
  weekStartIso: string,
  zone: string,
  clearFirst: boolean,
): Promise<SchedulerPreviewResult> {
  return computeSchedule(await loadScheduleInput(db, weekStartIso, zone, clearFirst));
}

// ---------------------------------------------------------------------------
// Commit (call inside a transaction)
// ---------------------------------------------------------------------------

const endExpr = sql`(${shifts.startTime} + (round(${shifts.durationHours} * 60) * interval '1 minute'))`;
const CHUNK = 200;

/**
 * Commits a previewed schedule. MUST be called with an open transaction: any thrown error
 * (validation, overlap) rolls back the optional clear and every insert.
 * 1. conflicts are recomputed with the algorithm against the pre-commit state;
 * 2. optional clear of [weekStart, weekStart+7d);
 * 3. rule 1 re-check of every assignment against the person's shifts and the other assignments (409 overlap aborts);
 * 4. insert with role_id, tasks_done reset and description "{roleName} - {dayName}";
 * 5. "🗓 New Schedule Posted" to each scheduled person (unless opts.notify === false).
 */
export async function commitScheduleTx(
  tx: DbOrTx,
  input: SchedulerCommitInput,
  zone: string,
  opts: { notify?: boolean } = {},
): Promise<SchedulerCommitResult> {
  const week = weekBounds(input.weekStart, zone);
  const clearFirst = input.clearFirst === true;
  const { conflicts } = computeSchedule(await loadScheduleInput(tx, input.weekStart, zone, clearFirst));

  const list = input.assignments;
  const personIds = [...new Set(list.map((a) => a.personId))];
  const roleIds = [...new Set(list.map((a) => a.roleId))];
  const personRows = personIds.length
    ? await tx.select({ id: people.id, name: people.name }).from(people).where(inArray(people.id, personIds))
    : [];
  const roleRows = roleIds.length ? await tx.select().from(roles).where(inArray(roles.id, roleIds)) : [];
  const nameById = new Map(personRows.map((p) => [p.id, p.name]));
  const roleById = new Map(roleRows.map((r) => [r.id, r]));

  const prepared = list.map((a, i) => {
    const n = i + 1;
    if (!nameById.has(a.personId)) throw badRequest(`Assignment ${n}: that person no longer exists.`);
    const role = roleById.get(a.roleId);
    if (!role) throw badRequest(`Assignment ${n}: that role no longer exists.`);
    const start = new Date(a.startTime);
    if (Number.isNaN(start.getTime())) throw badRequest(`Assignment ${n}: invalid start time.`);
    const dur = Number(a.durationHours);
    if (!(dur > 0 && dur <= 24)) throw badRequest(`Assignment ${n}: duration must be more than 0 and at most 24 hours.`);
    const end = endFrom(start, dur);
    const dayName = DAY_NAMES[dayjs(start).tz(zone).day()];
    return { personId: a.personId, role, start, end, dur, description: `${role.name} - ${dayName}` };
  });

  let cleared = 0;
  if (clearFirst) {
    const del = await tx
      .delete(shifts)
      .where(and(gte(shifts.startTime, week.start), lt(shifts.startTime, week.end)))
      .returning({ id: shifts.id });
    cleared = del.length;
  }

  // Rule 1 re-check (inside the transaction, after the clear).
  if (prepared.length) {
    const minStart = new Date(Math.min(...prepared.map((p) => p.start.getTime())));
    const maxEnd = new Date(Math.max(...prepared.map((p) => p.end.getTime())));
    const existing = await tx
      .select()
      .from(shifts)
      .where(
        and(inArray(shifts.personId, personIds), lt(shifts.startTime, maxEnd), sql`${endExpr} > ${minStart.toISOString()}::timestamptz`),
      );
    const busy = new Map<string, { start: Date; end: Date }[]>();
    for (const s of existing) {
      const list2 = busy.get(s.personId) ?? [];
      list2.push({ start: s.startTime, end: endFrom(s.startTime, s.durationHours) });
      busy.set(s.personId, list2);
    }
    for (const p of prepared) {
      const mine = busy.get(p.personId) ?? [];
      if (mine.some((b) => overlaps(p.start, p.end, b.start, b.end))) throw overlapError(nameById.get(p.personId) ?? 'This person');
      mine.push({ start: p.start, end: p.end });
      busy.set(p.personId, mine);
    }
  }

  const inserted: ShiftRow[] = [];
  for (let i = 0; i < prepared.length; i += CHUNK) {
    const rows = await tx
      .insert(shifts)
      .values(
        prepared.slice(i, i + CHUNK).map((p) => ({
          personId: p.personId,
          startTime: p.start,
          durationHours: String(p.dur),
          description: p.description,
          roleId: p.role.id,
          tasksDone: (p.role.tasks ?? []).map(() => false),
        })),
      )
      .returning();
    inserted.push(...rows);
  }

  if (opts.notify !== false) {
    const counts = new Map<string, number>();
    for (const r of inserted) counts.set(r.personId, (counts.get(r.personId) ?? 0) + 1);
    for (const [personId, n] of counts) {
      await notify(tx, [personId], {
        type: 'schedule_posted',
        title: '🗓 New Schedule Posted',
        body: `You have ${n} ${n === 1 ? 'shift' : 'shifts'} for the week of ${week.label}`,
        link: `/shifts?date=${week.mondayDate}`,
      });
    }
  }

  const created = inserted.map(toShift).sort((a, b) => a.startTime.localeCompare(b.startTime));
  return { created, cleared, conflicts };
}

/** Light shape validation of a commit/preview weekStart. */
export function parseWeekStart(v: unknown): string {
  if (typeof v !== 'string' || Number.isNaN(new Date(v).getTime())) throw badRequest('weekStart must be an ISO date-time.');
  return v;
}

/** Shape validation of commit assignments (before touching the DB). */
export function parseAssignments(v: unknown): SchedulerAssignment[] {
  if (!Array.isArray(v)) throw badRequest('assignments must be an array.');
  return v.map((raw, i) => {
    const a = (raw ?? {}) as Partial<SchedulerAssignment>;
    if (!isUuid(a.personId) || typeof a.roleId !== 'number' || !Number.isInteger(a.roleId) || typeof a.startTime !== 'string')
      throw badRequest(`Assignment ${i + 1} is invalid.`);
    return {
      personId: a.personId,
      personName: typeof a.personName === 'string' ? a.personName : '',
      roleId: a.roleId,
      roleName: typeof a.roleName === 'string' ? a.roleName : '',
      presetShiftId: typeof a.presetShiftId === 'string' ? a.presetShiftId : '',
      dayOfWeek: typeof a.dayOfWeek === 'number' ? a.dayOfWeek : 0,
      startTime: a.startTime,
      durationHours: Number(a.durationHours),
      description: typeof a.description === 'string' ? a.description : '',
    };
  });
}
