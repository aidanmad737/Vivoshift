// Smoke test for the seed, preset, scheduler and org routes.
// Run: npx tsx server/dev/tests/scheduler.test.ts
import { asc, eq, sql } from 'drizzle-orm';
import { setupTestApp } from '../testApp.js';
import {
  conversationMembers,
  conversations,
  messages,
  notifications,
  organization,
  people,
  personRoles,
  roles,
  shifts,
  swapRequests,
  timeOffRequests,
  unavailability,
} from '../../db/schema.js';
import type {
  ExportData,
  Organization,
  PresetShift,
  PresetTemplate,
  SchedulerCommitResult,
  SchedulerPreviewResult,
} from '../../../shared/types.js';
import { runSeed } from '../../seed/data.js';
import { addDays, computeSchedule, localInstant, weekBounds, type ScheduleInput } from '../../lib/scheduler.js';
import { clockToMinutes, dayjs, localDaySegments, overlaps, endFrom } from '../../lib/time.js';

const TZ = 'America/New_York';
let failures = 0;
let passes = 0;
function check(cond: unknown, msg: string) {
  if (cond) passes++;
  else {
    failures++;
    console.error('FAIL:', msg);
  }
}
function eqv(actual: unknown, expected: unknown, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  check(ok, `${msg}\n   expected ${JSON.stringify(expected)}\n   actual   ${JSON.stringify(actual)}`);
}

async function main() {
  const { db, call } = await setupTestApp();
  const now = new Date('2026-12-03T17:00:00Z'); // Thursday Dec 3 2026, 12:00 New York

  // ------------------------------------------------------------------ seed
  const summary = await runSeed(db, { now, tz: TZ });
  const summary2 = await runSeed(db, { now, tz: TZ }); // idempotent
  eqv(summary2.shifts, summary.shifts, 'seed is idempotent (same shift count)');
  console.log('seed summary:', JSON.stringify({ ...summary, weeks: summary.weeks.map((w) => ({ ...w, conflicts: w.conflicts.length })) }));

  const org = await db.select().from(organization);
  eqv(org.map((o) => o.name), ['Demo Bistro'], 'one org named Demo Bistro');

  const roleRows = await db.select().from(roles).orderBy(asc(roles.id));
  eqv(
    roleRows.map((r) => [r.name, r.color, r.tasks]),
    [
      ['Manager', '#8B5CF6', ['Open store', 'Count drawer', 'Close out']],
      ['Server', '#3B82F6', ['Set tables', 'Take orders', 'Clean section']],
      ['Cook', '#EF4444', ['Prep line', 'Cook orders', 'Clean grill']],
      ['Cashier', '#10B981', ['Open register', 'Handle payments', 'Balance drawer']],
      ['Prep Cook', '#F59E0B', ['Chop vegetables', 'Portion proteins', 'Label containers']],
      ['Dishwasher', '#6366F1', ['Run dish machine', 'Restock plates', 'Mop kitchen']],
    ],
    'roles exact',
  );
  const roleById = new Map(roleRows.map((r) => [r.id, r]));
  const roleIdByName = new Map(roleRows.map((r) => [r.name, r.id]));

  const personRows = await db.select().from(people).orderBy(asc(people.createdAt));
  const links = await db.select().from(personRoles);
  const rolesOf = (pid: string) => links.filter((l) => l.personId === pid).map((l) => l.roleId);
  const byName = new Map(personRows.map((p) => [p.name, p]));
  const nameOf = new Map(personRows.map((p) => [p.id, p.name]));
  eqv(personRows.length, 11, '11 people');
  eqv(personRows.filter((p) => p.isManager).map((p) => p.name), ['Alex Rivera', 'Jordan Lee'], 'two managers');
  eqv(rolesOf(byName.get('Alex Rivera')!.id).map((r) => roleById.get(r)!.name), ['Manager'], 'Alex: Manager');
  eqv(
    rolesOf(byName.get('Jordan Lee')!.id).map((r) => roleById.get(r)!.name).sort(),
    ['Manager', 'Server'],
    'Jordan: Manager, Server',
  );
  for (const p of personRows) {
    check(p.email === `${p.name.split(' ')[0].toLowerCase()}@demobistro.test`, `email for ${p.name}`);
    if (!p.isManager) check(rolesOf(p.id).length >= 1 && rolesOf(p.id).length <= 2, `${p.name} has 1-2 roles`);
  }
  for (const r of roleRows) check(links.filter((l) => l.roleId === r.id).length >= 2, `role ${r.name} covered twice`);

  // preset
  const presetRes = await call<PresetTemplate>('GET', '/preset');
  eqv(presetRes.status, 200, 'GET /preset 200');
  const preset = presetRes.body.data.shifts;
  eqv(preset.length, 19, '19 preset shifts (7 lunch + 7 dinner + 5 prep)');
  const fri = preset.find((p) => p.dayOfWeek === 5 && p.startTime === '16:00')!;
  const tue = preset.find((p) => p.dayOfWeek === 2 && p.startTime === '16:00')!;
  eqv(fri.roles.find((r) => r.roleId === roleIdByName.get('Server'))?.count, 4, 'Fri dinner has 4 servers');
  eqv(tue.roles.find((r) => r.roleId === roleIdByName.get('Server'))?.count, 3, 'Tue dinner has 3 servers');
  eqv(preset[0].dayOfWeek, 1, 'preset sorted Mon first');
  eqv(preset[preset.length - 1].dayOfWeek, 0, 'preset sorted Sun last');
  eqv(preset.filter((p) => p.startTime === '07:00').map((p) => p.dayOfWeek), [1, 2, 3, 4, 5], 'prep on weekdays');

  // shifts invariants
  const allShifts = await db.select().from(shifts);
  const unav = await db.select().from(unavailability);
  const tor = await db.select().from(timeOffRequests);
  const week0 = weekBounds(now.toISOString(), TZ);
  const week1 = weekBounds(addDays(week0.mondayDate, 7) + 'T17:00:00Z', TZ);
  eqv(week0.mondayDate, '2026-11-30', 'current week Monday');
  eqv(week0.label, 'Nov 30 - Dec 6', 'week label');
  check(allShifts.length > 80, `plenty of seeded shifts (${allShifts.length})`);
  check(allShifts.every((s) => s.startTime >= week0.start && s.startTime < week1.end), 'shifts only in current + next week');
  const endOf = (s: { startTime: Date; durationHours: string }) => endFrom(s.startTime, s.durationHours);
  const approvedTor = tor.filter((t) => t.status === 'approved');
  const swapRows = await db.select().from(swapRequests);
  const approvedSwapShiftIds = new Set(swapRows.filter((s) => s.status === 'approved').map((s) => s.shiftId));
  for (const s of allShifts) {
    const role = roleById.get(s.roleId!);
    check(role, 'shift has a role');
    check(s.tasksDone.length === 3, 'tasks_done length 3');
    check(rolesOf(s.personId).includes(s.roleId!), `${nameOf.get(s.personId)} has role ${role?.name}`);
    const segs = localDaySegments(s.startTime, endOf(s), TZ);
    const hitU = unav.some(
      (u) =>
        u.personId === s.personId &&
        segs.some((g) => g.dayOfWeek === u.dayOfWeek && g.startMin < clockToMinutes(u.endTime) && g.endMin > clockToMinutes(u.startTime)),
    );
    check(!hitU, `shift respects unavailability (${nameOf.get(s.personId)} ${s.startTime.toISOString()})`);
    const hitT = approvedTor.some((t) => t.personId === s.personId && overlaps(s.startTime, endOf(s), t.startTime, t.endTime));
    check(!hitT, 'shift respects approved time off');
    const day = dayjs(s.startTime).tz(TZ).format('dddd');
    check(s.description === `${role?.name} - ${day}`, `description "${s.description}"`);
    if (endOf(s) < now) check(s.tasksDone.every(Boolean), 'past shift tasks done');
    else check(s.tasksDone.every((x) => !x), 'future shift tasks not done');
  }
  for (const p of personRows) {
    const mine = allShifts.filter((s) => s.personId === p.id);
    for (let i = 0; i < mine.length; i++)
      for (let j = i + 1; j < mine.length; j++)
        check(!overlaps(mine[i].startTime, endOf(mine[i]), mine[j].startTime, endOf(mine[j])), `no overlap for ${p.name}`);
    for (const wk of [week0, week1]) {
      const inWk = mine.filter((s) => s.startTime >= wk.start && s.startTime < wk.end);
      const hours = inWk.reduce((n, s) => n + Number(s.durationHours), 0);
      check(hours <= 40, `${p.name} <= 40h in week ${wk.label} (${hours})`);
      const dates = inWk.filter((s) => !approvedSwapShiftIds.has(s.id)).map((s) => dayjs(s.startTime).tz(TZ).format('YYYY-MM-DD'));
      check(new Set(dates).size === dates.length, `${p.name} max 1 shift/day in ${wk.label}`);
    }
  }
  eqv(new Set(unav.map((u) => u.personId)).size, 4, 'unavailability for 4 people');
  eqv(tor.filter((t) => t.status === 'pending' && t.startTime > now).length, 2, '2 pending future time off');
  eqv(approvedTor.length, 1, '1 approved time off');
  check(approvedTor[0].startTime >= week1.start && approvedTor[0].startTime < week1.end, 'approved time off is next week');
  eqv(tor.filter((t) => t.status === 'denied').length, 1, '1 denied time off');
  eqv(swapRows.map((s) => s.status).sort(), ['approved', 'employee_pending', 'pending'], 'swap statuses');
  for (const sw of swapRows) {
    const sh = allShifts.find((s) => s.id === sw.shiftId)!;
    check(sh.startTime > now, 'swap shift in the future');
    check(sw.fromPersonId !== sw.toPersonId, 'swap different people');
    if (sw.status === 'approved') check(sh.personId === sw.toPersonId, 'approved swap: shift belongs to target');
    else check(sh.personId === sw.fromPersonId, 'active swap: shift belongs to requester');
    check(rolesOf(sw.toPersonId).includes(sh.roleId!), 'swap target has the role');
  }

  // chat
  const convs = await db.select().from(conversations);
  const members = await db.select().from(conversationMembers);
  const msgs = await db.select().from(messages);
  const everyone = convs.find((c) => c.name === 'Everyone')!;
  check(everyone && everyone.type === 'group', 'Everyone group');
  eqv(everyone.adminPersonId, byName.get('Alex Rivera')!.id, 'Everyone admin = Alex');
  eqv(members.filter((m) => m.conversationId === everyone.id).length, 11, 'Everyone has all people');
  const kitchen = convs.find((c) => c.name === 'Kitchen')!;
  eqv(kitchen.adminPersonId, byName.get('Jordan Lee')!.id, 'Kitchen admin = Jordan');
  const direct = convs.filter((c) => c.type === 'direct');
  eqv(direct.length, 1, 'one direct chat');
  eqv(msgs.filter((m) => m.conversationId === everyone.id).length, 6, 'Everyone 6 messages');
  eqv(msgs.filter((m) => m.conversationId === direct[0].id).length, 4, 'direct 4 messages');
  eqv(msgs.filter((m) => m.conversationId === kitchen.id).length, 3, 'Kitchen 3 messages');
  for (const c of convs) {
    const last = Math.max(...msgs.filter((m) => m.conversationId === c.id).map((m) => m.createdAt.getTime()));
    eqv(c.updatedAt.getTime(), last, `conversation ${c.name ?? 'direct'} updated_at = last message`);
  }
  const alexId = byName.get('Alex Rivera')!.id;
  const alexUnread = members
    .filter((m) => m.personId === alexId)
    .reduce((n, m) => n + msgs.filter((x) => x.conversationId === m.conversationId && x.senderId !== alexId && x.createdAt > m.lastReadAt).length, 0);
  check(alexUnread > 0, `Alex has unread messages (${alexUnread})`);
  const notifRows = await db.select().from(notifications);
  check(notifRows.length >= 5 && notifRows.length <= 9, `about 5 notifications (${notifRows.length})`);
  check(notifRows.some((n) => n.readAt === null) && notifRows.some((n) => n.readAt !== null), 'some unread, some read');

  // ------------------------------------------------------------------ scheduler API
  const jordanId = byName.get('Jordan Lee')!.id;
  const samId = byName.get('Sam Patel')!.id;
  const week2Start = localInstant(addDays(week0.mondayDate, 14), '00:00', TZ).toISOString(); // empty week

  const forb = await call('POST', '/scheduler/preview', { personId: samId, body: { weekStart: week2Start } });
  eqv(forb.status, 403, 'employee preview -> 403');
  const bad = await call('POST', '/scheduler/preview', { personId: alexId, body: { weekStart: 'nope' } });
  eqv(bad.status, 400, 'invalid weekStart -> 400');

  const prev = await call<SchedulerPreviewResult>('POST', '/scheduler/preview', {
    personId: alexId,
    body: { weekStart: week2Start },
    tz: TZ,
  });
  eqv(prev.status, 200, 'preview 200');
  const { assignments, conflicts } = prev.body;
  console.log(`week+2 preview: ${assignments.length} assignments, ${conflicts.length} conflicts`);
  console.log('  sample conflicts:', conflicts.slice(0, 3), '...', conflicts.slice(-2));
  check(assignments.length > 50, 'week+2 mostly fillable');
  const fmtRe = /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) [A-Z][a-z]{2} \d{1,2}, \d{4} \d{2}:\d{2}-\d{2}:\d{2}: (No available employees for .+|Need \d+ .+, only found \d+)$/;
  for (const cf of conflicts) {
    check(fmtRe.test(cf) || / has no shifts scheduled this week$/.test(cf), `conflict format: ${cf}`);
  }
  check(conflicts.includes('Alex Rivera has no shifts scheduled this week'), 'Alex (manager role only) idle conflict');
  const a0 = assignments[0];
  eqv(a0.startTime, localInstant(addDays(week0.mondayDate, 14), '07:00', TZ).toISOString(), 'first assignment = Monday prep 07:00 local');
  eqv(a0.description, 'Prep Cook - Monday', 'description format');

  // commit
  const before = (await db.select().from(shifts)).length;
  const commit = await call<SchedulerCommitResult>('POST', '/scheduler/commit', {
    personId: alexId,
    body: { weekStart: week2Start, clearFirst: false, assignments },
    tz: TZ,
  });
  eqv(commit.status, 200, 'commit 200');
  eqv(commit.body.created.length, assignments.length, 'commit created all');
  eqv(commit.body.cleared, 0, 'commit cleared 0');
  eqv(commit.body.conflicts, conflicts, 'commit conflicts recomputed = preview');
  eqv((await db.select().from(shifts)).length, before + assignments.length, 'rows inserted');
  check(commit.body.created.every((s) => s.tasksDone.length === 3 && s.tasksDone.every((x) => !x) && s.roleId !== null), 'tasks reset');
  const posted = await db.select().from(notifications).where(eq(notifications.type, 'schedule_posted'));
  const mondayW2 = addDays(week0.mondayDate, 14);
  const fresh = posted.filter((n) => n.link === `/shifts?date=${mondayW2}`);
  eqv(fresh.length, new Set(assignments.map((a) => a.personId)).size, 'one notification per scheduled person');
  const mariaId = byName.get('Maria Garcia')!.id;
  const mariaCount = assignments.filter((a) => a.personId === mariaId).length;
  const mariaN = fresh.find((n) => n.personId === mariaId);
  eqv(mariaN?.title, '🗓 New Schedule Posted', 'notification title');
  eqv(mariaN?.body, `You have ${mariaCount} shifts for the week of Dec 14 - Dec 20`, 'notification body');

  // re-commit same -> overlap 409, nothing changes
  const countBefore = (await db.select().from(shifts)).length;
  const notifBefore = (await db.select().from(notifications)).length;
  const dup = await call<{ error: string; message: string }>('POST', '/scheduler/commit', {
    personId: alexId,
    body: { weekStart: week2Start, clearFirst: false, assignments },
    tz: TZ,
  });
  eqv(dup.status, 409, 'duplicate commit -> 409');
  eqv(dup.body.error, 'overlap', 'overlap error code');
  check(/ is already scheduled during this time\.$/.test(dup.body.message), `overlap message: ${dup.body.message}`);
  eqv((await db.select().from(shifts)).length, countBefore, 'nothing inserted on overlap');
  eqv((await db.select().from(notifications)).length, notifBefore, 'no notifications on overlap');

  // preview of a full week (no clear) -> existing shifts are busy
  const fullPrev = await call<SchedulerPreviewResult>('POST', '/scheduler/preview', {
    personId: alexId,
    body: { weekStart: week2Start },
    tz: TZ,
  });
  check(fullPrev.body.assignments.length < 10, `existing shifts treated as busy (${fullPrev.body.assignments.length} new)`);

  // commit with clearFirst replaces the week
  const clearCommit = await call<SchedulerCommitResult>('POST', '/scheduler/commit', {
    personId: jordanId,
    body: { weekStart: week2Start, clearFirst: true, assignments },
    tz: TZ,
  });
  eqv(clearCommit.status, 200, 'clearFirst commit 200');
  eqv(clearCommit.body.cleared, assignments.length, 'cleared previous week');
  eqv(clearCommit.body.created.length, assignments.length, 'recreated');
  eqv((await db.select().from(shifts)).length, countBefore, 'same count after clear+commit');

  // ------------------------------------------------------------------ pure algorithm rules
  const mon = '2026-12-07';
  const P = (id: string, name: string, roleIds: number[]) => ({ id, name, roleIds });
  const ps = (over: Partial<PresetShift>): PresetShift => ({
    id: Math.random().toString(36).slice(2),
    dayOfWeek: 1,
    startTime: '09:00',
    endTime: '17:00',
    durationHours: 8,
    roles: [{ roleId: 1, count: 1 }],
    ...over,
  });
  const base = (over: Partial<ScheduleInput>): ScheduleInput => ({
    weekStart: localInstant(mon, '00:00', TZ).toISOString(),
    zone: TZ,
    presetShifts: [],
    people: [],
    roles: [
      { id: 1, name: 'Server' },
      { id: 2, name: 'Cook' },
    ],
    unavailability: [],
    approvedTimeOff: [],
    existingShifts: [],
    ...over,
  });

  // ties: same score & shifts -> name order
  let r = computeSchedule(
    base({ presetShifts: [ps({})], people: [P('b', 'Bea', [1]), P('a', 'Abe', [1]), P('c', 'Cal', [2])] }),
  );
  eqv(r.assignments.map((a) => a.personName), ['Abe'], 'tie broken by name');
  eqv(r.conflicts, ['Bea has no shifts scheduled this week', 'Cal has no shifts scheduled this week'], 'idle conflicts sorted');

  // balancing: Abe gets Mon, then Bea (0 shifts, +100) gets Tue
  r = computeSchedule(
    base({ presetShifts: [ps({ dayOfWeek: 1 }), ps({ dayOfWeek: 2 })], people: [P('a', 'Abe', [1]), P('b', 'Bea', [1])] }),
  );
  eqv(r.assignments.map((a) => a.personName), ['Abe', 'Bea'], 'load balancing via score');

  // max 1 per day, need count conflict
  r = computeSchedule(
    base({
      presetShifts: [ps({ startTime: '07:00', endTime: '11:00' }), ps({ startTime: '12:00', endTime: '16:00', roles: [{ roleId: 1, count: 2 }] })],
      people: [P('a', 'Abe', [1]), P('b', 'Bea', [1])],
    }),
  );
  eqv(r.assignments.map((a) => a.personName), ['Abe', 'Bea'], 'max 1 shift per day');
  eqv(r.conflicts, ['Monday Dec 7, 2026 12:00-16:00: Need 2 Server, only found 1'], 'need N only found n');

  // no candidates
  r = computeSchedule(base({ presetShifts: [ps({ roles: [{ roleId: 2, count: 1 }] })], people: [P('a', 'Abe', [1])] }));
  eqv(
    r.conflicts,
    ['Monday Dec 7, 2026 09:00-17:00: No available employees for Cook', 'Abe has no shifts scheduled this week'],
    'no available employees + idle',
  );

  // 40h cap: 5 x 8h = 40 ok, 6th day blocked
  r = computeSchedule(
    base({ presetShifts: [1, 2, 3, 4, 5, 6].map((d) => ps({ dayOfWeek: d })), people: [P('a', 'Abe', [1])] }),
  );
  eqv(r.assignments.length, 5, '40h cap');
  eqv(r.conflicts, ['Saturday Dec 12, 2026 09:00-17:00: No available employees for Server'], 'cap conflict');

  // unavailability (local time), approved time off, existing shifts
  r = computeSchedule(
    base({
      presetShifts: [ps({ dayOfWeek: 1, startTime: '17:00', endTime: '22:00' })],
      people: [P('a', 'Abe', [1]), P('b', 'Bea', [1]), P('c', 'Cal', [1]), P('d', 'Dot', [1])],
      unavailability: [{ personId: 'a', dayOfWeek: 1, startMin: 18 * 60, endMin: 19 * 60 }],
      approvedTimeOff: [{ personId: 'b', start: localInstant(mon, '21:00', TZ), end: localInstant(mon, '23:00', TZ) }],
      existingShifts: [
        { personId: 'c', start: localInstant(mon, '20:00', TZ), end: localInstant(mon, '23:00', TZ), durationHours: 3, inWeek: true },
      ],
    }),
  );
  eqv(r.assignments.map((a) => a.personName), ['Dot'], 'unavailability/time off/existing shift excluded');
  eqv(r.conflicts, ['Abe has no shifts scheduled this week'], 'time off and existing shifts suppress idle conflict');
  // back-to-back with an existing shift on a different day is fine; unavailability touching edge is fine
  r = computeSchedule(
    base({
      presetShifts: [ps({ dayOfWeek: 1, startTime: '09:00', endTime: '17:00' })],
      people: [P('a', 'Abe', [1])],
      unavailability: [{ personId: 'a', dayOfWeek: 1, startMin: 17 * 60, endMin: 20 * 60 }],
    }),
  );
  eqv(r.assignments.length, 1, 'touching unavailability is not a conflict');
  // existing hours count toward the cap
  r = computeSchedule(
    base({
      presetShifts: [ps({ dayOfWeek: 6 })],
      people: [P('a', 'Abe', [1])],
      existingShifts: [1, 2, 3, 4].map((d) => ({
        personId: 'a',
        start: localInstant(addDays(mon, d - 1), '08:00', TZ),
        end: localInstant(addDays(mon, d - 1), '16:30', TZ),
        durationHours: 8.5,
        inWeek: true,
      })),
    }),
  );
  eqv(r.assignments.length, 0, 'existing hours count toward the 40h cap (34 + 8 > 40)');
  // Sunday maps to Monday + 6
  r = computeSchedule(base({ presetShifts: [ps({ dayOfWeek: 0 })], people: [P('a', 'Abe', [1])] }));
  eqv(r.assignments[0].startTime, localInstant('2026-12-13', '09:00', TZ).toISOString(), 'Sunday = Monday + 6');
  eqv(r.assignments[0].description, 'Server - Sunday', 'Sunday description');

  // ------------------------------------------------------------------ preset PUT
  const pr = (personId: string, data: unknown) => call<PresetTemplate & { message?: string }>('PUT', '/preset', { personId, body: { data } });
  eqv((await pr(samId, { shifts: [] })).status, 403, 'employee PUT /preset -> 403');
  const sid = roleIdByName.get('Server')!;
  const badCases: [string, unknown][] = [
    ['overnight', { shifts: [{ id: 'x', dayOfWeek: 1, startTime: '22:00', endTime: '06:00', durationHours: 8, roles: [{ roleId: sid, count: 1 }] }] }],
    ['bad dow', { shifts: [{ id: 'x', dayOfWeek: 7, startTime: '09:00', endTime: '17:00', durationHours: 8, roles: [{ roleId: sid, count: 1 }] }] }],
    ['bad time', { shifts: [{ id: 'x', dayOfWeek: 1, startTime: '9am', endTime: '17:00', durationHours: 8, roles: [{ roleId: sid, count: 1 }] }] }],
    ['no roles', { shifts: [{ id: 'x', dayOfWeek: 1, startTime: '09:00', endTime: '17:00', durationHours: 8, roles: [{ roleId: sid, count: 0 }] }] }],
    ['negative', { shifts: [{ id: 'x', dayOfWeek: 1, startTime: '09:00', endTime: '17:00', durationHours: 8, roles: [{ roleId: sid, count: -1 }] }] }],
  ];
  for (const [label, data] of badCases) eqv((await pr(alexId, data)).status, 400, `PUT /preset rejects ${label}`);
  const okPut = await pr(alexId, {
    shifts: [
      { id: 's1', dayOfWeek: 0, startTime: '09:00', endTime: '13:30', durationHours: 99, description: '  Brunch ', roles: [{ roleId: sid, count: 2 }] },
      { id: 's2', dayOfWeek: 1, startTime: '16:00', endTime: '22:00', durationHours: 6, roles: [{ roleId: sid, count: 1 }, { roleId: 2, count: 0 }] },
      { id: 's3', dayOfWeek: 1, startTime: '10:00', endTime: '16:00', durationHours: 6, roles: [{ roleId: sid, count: 1 }] },
    ],
  });
  eqv(okPut.status, 200, 'PUT /preset ok');
  eqv(okPut.body.data.shifts.map((s) => s.id), ['s3', 's2', 's1'], 'sorted Mon->Sun then start');
  eqv(okPut.body.data.shifts[2].durationHours, 4.5, 'durationHours recomputed');
  eqv(okPut.body.data.shifts[2].description, 'Brunch', 'description trimmed');
  eqv(
    okPut.body.data.shifts[1].roles.map((x) => [x.roleId, x.count]),
    [[sid, 1]],
    'zero-count roles dropped',
  );
  eqv((await call<PresetTemplate>('GET', '/preset')).body.data.shifts.length, 3, 'GET reflects PUT');

  // ------------------------------------------------------------------ org
  const o = await call<Organization>('GET', '/org');
  eqv(o.body.name, 'Demo Bistro', 'GET /org');
  eqv((await call('PATCH', '/org', { personId: samId, body: { name: 'X' } })).status, 403, 'employee PATCH /org -> 403');
  eqv((await call('PATCH', '/org', { personId: alexId, body: { name: '  ' } })).status, 400, 'empty org name -> 400');
  const patched = await call<Organization>('PATCH', '/org', { personId: alexId, body: { name: 'Bistro Two' } });
  eqv(patched.body.name, 'Bistro Two', 'PATCH /org');
  eqv((await call('GET', '/org/export', { personId: samId })).status, 403, 'employee export -> 403');
  const exp = await call<ExportData>('GET', '/org/export', { personId: alexId });
  eqv(exp.status, 200, 'export 200');
  const ex = exp.body;
  eqv(ex.version, 1, 'export version');
  eqv(ex.people.length, 11, 'export people');
  eqv(ex.shifts.length, (await db.select().from(shifts)).length, 'export shifts');
  check(ex.messages.every((m) => typeof m.senderName === 'string'), 'export message sender names');

  // mutate, then import restores the snapshot
  await db.delete(shifts);
  eqv((await call('POST', '/org/import', { personId: alexId, body: { ...ex, version: 2 } })).status, 400, 'import rejects version 2');
  const imp = await call('POST', '/org/import', { personId: alexId, body: ex });
  eqv(imp.status, 200, 'import 200');
  const ex2 = (await call<ExportData>('GET', '/org/export', { personId: alexId })).body;
  eqv({ ...ex2, exportedAt: '' }, { ...ex, exportedAt: '' }, 'import round-trips exactly');
  const [newRole] = await db.insert(roles).values({ name: 'Host', color: '#EC4899' }).returning();
  eqv(newRole.id, Math.max(...ex.roles.map((x) => x.id)) + 1, 'roles serial reset after import');
  // a failing import changes nothing
  const broken = { ...ex, shifts: [{ ...ex.shifts[0], personId: '00000000-0000-0000-0000-000000000000' }] };
  const bi = await call<{ message: string }>('POST', '/org/import', { personId: alexId, body: broken });
  eqv(bi.status, 400, 'broken import -> 400');
  eqv((await db.select().from(roles)).length, 7, 'broken import rolled back');

  // seed robustness across zones / days of the week
  const combos: [string, string][] = [
    ['UTC', '2026-12-06T23:30:00Z'], // Sunday night
    ['Asia/Kolkata', '2026-11-30T00:10:00+05:30'], // just after local Monday midnight
    ['America/Los_Angeles', '2026-03-08T12:00:00-07:00'], // DST switch day
    ['Australia/Sydney', '2026-06-17T09:00:00+10:00'],
  ];
  for (const [zone, at] of combos) {
    const n = new Date(at);
    const s = await runSeed(db, { now: n, tz: zone });
    eqv(s.swaps, 3, `seed ${zone} ${at}: 3 swaps`);
    const sh = await db.select().from(shifts);
    const sw = await db.select().from(swapRequests);
    const tr = await db.select().from(timeOffRequests);
    check(sw.every((x) => sh.find((y) => y.id === x.shiftId)!.startTime > n), `seed ${zone}: swap shifts in the future`);
    check(tr.filter((t) => t.status === 'pending').every((t) => t.startTime > n), `seed ${zone}: pending time off in the future`);
    const byP = new Map<string, typeof sh>();
    for (const x of sh) byP.set(x.personId, [...(byP.get(x.personId) ?? []), x]);
    let clash = false;
    for (const list of byP.values())
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++)
          if (overlaps(list[i].startTime, endOf(list[i]), list[j].startTime, endOf(list[j]))) clash = true;
    check(!clash, `seed ${zone}: no overlaps`);
    check(s.weeks.every((w) => w.shifts > 50), `seed ${zone}: weeks mostly filled`);
  }

  // reset (ids changed with the reseeds above)
  const ppl = await db.select().from(people);
  const samNow = ppl.find((p) => p.name === 'Sam Patel')!.id;
  const alexNow = ppl.find((p) => p.name === 'Alex Rivera')!.id;
  await db.update(organization).set({ name: 'Changed' });
  eqv((await call('POST', '/org/reset', { personId: samNow })).status, 403, 'employee reset -> 403');
  const reset = await call('POST', '/org/reset', { personId: alexNow, tz: TZ });
  eqv(reset.status, 200, 'reset 200');
  eqv((await call<Organization>('GET', '/org')).body.name, 'Demo Bistro', 'reset restores Demo Bistro');
  eqv((await db.select().from(roles)).length, 6, 'reset restores roles');
  eqv((await db.execute(sql`select count(*)::int as n from people`)).rows?.[0] ?? null, { n: 11 }, 'reset restores people');

  console.log(`\n${passes} checks passed, ${failures} failed`);
  if (failures) process.exit(1);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
