// POST /scheduler/commit skips (and reports) assignments that overlap a shift created since the preview, or an
// earlier assignment of the same person, inserts the rest in one transaction, and never hits the exclusion constraint.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq, sql } from 'drizzle-orm';
import { notifications } from '../../server/db/schema';
import type { PresetShift, SchedulerAssignment, SchedulerCommitResult, SchedulerPreviewResult } from '../../shared/types';
import { DAY, at, futureMonday, giveRole, person, role, setup, shift } from '../lab/helpers';

const t = await setup();
const UTC = 'UTC';
const boss = await person(t, 'Mia Manager', true);
const server = await role(t, 'Server', ['Set tables']);
const sam = await person(t, 'Sam One');
const sue = await person(t, 'Sue Three');
for (const p of [sam, sue]) await giveRole(t, p.id, server.id);

const preset: PresetShift[] = [
  { id: 'mon', dayOfWeek: 1, startTime: '09:00', endTime: '17:00', durationHours: 8, roles: [{ roleId: server.id, count: 2 }] },
  { id: 'tue', dayOfWeek: 2, startTime: '09:00', endTime: '17:00', durationHours: 8, roles: [{ roleId: server.id, count: 1 }] },
];
const put = await t.call('PUT', '/preset', { personId: boss.id, body: { data: { shifts: preset } }, tz: UTC });
assert.equal(put.status, 200, JSON.stringify(put.body));

const countShifts = async () => ((await t.db.execute(sql`select count(*)::int as n from shifts`)).rows as { n: number }[])[0].n;
const countNotifications = async () =>
  ((await t.db.execute(sql`select count(*)::int as n from notifications`)).rows as { n: number }[])[0].n;
const dateLabel = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const commit = (weekStart: Date, assignments: unknown, clearFirst = false) =>
  t.call<SchedulerCommitResult & { error?: string; message?: string }>('POST', '/scheduler/commit', {
    personId: boss.id,
    body: { weekStart: weekStart.toISOString(), clearFirst, assignments },
    tz: UTC,
  });
const posted = async (personId: string, monday: Date) =>
  t.db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.personId, personId),
        eq(notifications.type, 'schedule_posted'),
        eq(notifications.link, `/shifts?date=${monday.toISOString().slice(0, 10)}`),
      ),
    );
const assignment = (p: { id: string; name: string }, start: Date, hours: number): SchedulerAssignment => ({
  personId: p.id,
  personName: p.name,
  roleId: server.id,
  roleName: server.name,
  presetShiftId: '',
  dayOfWeek: start.getUTCDay(),
  startTime: start.toISOString(),
  durationHours: hours,
  description: '',
});

test('an assignment overlapping a shift created after the preview is skipped; the rest are inserted', async () => {
  const mon = futureMonday();
  const preview = await t.call<SchedulerPreviewResult>('POST', '/scheduler/preview', {
    personId: boss.id,
    body: { weekStart: mon.toISOString() },
    tz: UTC,
  });
  assert.equal(preview.status, 200);
  const { assignments } = preview.body;
  assert.equal(assignments.length, 3, JSON.stringify(assignments));
  assert.deepEqual(preview.body.conflicts, ['Mia Manager has no shifts scheduled this week']);
  const samMonday = assignments.find((a) => a.personId === sam.id && a.startTime === at(mon, 9).toISOString());
  assert.ok(samMonday, 'Sam is previewed for Monday 09:00');

  // Meanwhile Sam gets a Monday 12:00-14:00 shift.
  await shift(t, sam.id, at(mon, 12), 2);
  const shiftsBefore = await countShifts();

  const res = await commit(mon, assignments);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.created.length, 2);
  assert.ok(
    !res.body.created.some((s) => s.personId === sam.id && s.startTime === samMonday.startTime),
    'skipped assignment was not inserted',
  );
  assert.equal(await countShifts(), shiftsBefore + 2);
  const day = `Monday ${dateLabel(mon)} 09:00-17:00`;
  assert.deepEqual(res.body.conflicts, [
    `${day}: Sam One already has a shift at this time`,
    `${day}: Need 2 Server, only found 1`,
    'Mia Manager has no shifts scheduled this week',
  ]);

  // Notifications count inserted shifts only.
  const monthDay = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const week = `${monthDay(mon)} - ${monthDay(new Date(mon.getTime() + 6 * DAY))}`;
  for (const p of [sam, sue]) {
    const n = res.body.created.filter((s) => s.personId === p.id).length;
    const expected = n ? [`You have ${n} ${n === 1 ? 'shift' : 'shifts'} for the week of ${week}`] : [];
    assert.deepEqual((await posted(p.id, mon)).map((x) => x.body), expected, p.name);
  }
});

test('two submitted assignments of one person that overlap: the first is kept, the second skipped', async () => {
  const mon = new Date(futureMonday().getTime() + 7 * DAY);
  const shiftsBefore = await countShifts();
  const res = await commit(mon, [assignment(sue, at(mon, 9), 8), assignment(sue, at(mon, 12), 4), assignment(sam, at(mon, 9), 8)]);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(
    res.body.created.map((s) => [s.personId, s.startTime, s.durationHours]).sort(),
    [
      [sam.id, at(mon, 9).toISOString(), 8],
      [sue.id, at(mon, 9).toISOString(), 8],
    ].sort(),
  );
  assert.equal(await countShifts(), shiftsBefore + 2);
  assert.ok(
    res.body.conflicts.includes(`Monday ${dateLabel(mon)} 12:00-16:00: Sue Three already has a shift at this time`),
    JSON.stringify(res.body.conflicts),
  );
  assert.deepEqual((await posted(sue.id, mon)).map((x) => x.body.startsWith('You have 1 shift for')), [true]);
});

test('every assignment overlapping -> 409 overlap, nothing inserted or notified', async () => {
  const mon = new Date(futureMonday().getTime() + 7 * DAY);
  const shiftsBefore = await countShifts();
  const notifBefore = await countNotifications();
  const res = await commit(mon, [assignment(sue, at(mon, 10), 2)]);
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body.error, 'overlap');
  assert.equal(res.body.message, 'Sue Three is already scheduled during this time.');
  assert.equal(await countShifts(), shiftsBefore);
  assert.equal(await countNotifications(), notifBefore);
});

test('clearFirst clears the week before the re-check, so the same schedule is recreated', async () => {
  const mon = new Date(futureMonday().getTime() + 7 * DAY);
  const shiftsBefore = await countShifts();
  const res = await commit(mon, [assignment(sue, at(mon, 9), 8), assignment(sam, at(mon, 9), 8)], true);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.cleared, 2);
  assert.equal(res.body.created.length, 2);
  assert.ok(!res.body.conflicts.some((c) => c.includes('already has a shift')), JSON.stringify(res.body.conflicts));
  assert.equal(await countShifts(), shiftsBefore);
});

test('a genuine error still fails the whole commit: 400, nothing cleared, inserted or notified', async () => {
  const mon = new Date(futureMonday().getTime() + 7 * DAY);
  const empty = new Date(futureMonday().getTime() + 21 * DAY);
  const shiftsBefore = await countShifts();
  const notifBefore = await countNotifications();

  const badShape = await commit(empty, [assignment(sam, at(empty, 9), 8), { personId: 'nope', roleId: server.id, startTime: 'x' }]);
  assert.equal(badShape.status, 400, JSON.stringify(badShape.body));

  const badDuration = await commit(mon, [assignment(sam, at(mon, 30), 8), assignment(sue, at(mon, 33), 0)], true);
  assert.equal(badDuration.status, 400, JSON.stringify(badDuration.body));
  assert.match(badDuration.body.message ?? '', /^Assignment 2: duration/);

  const goneRole = await commit(empty, [assignment(sam, at(empty, 9), 8), { ...assignment(sue, at(empty, 9), 8), roleId: 999999 }]);
  assert.equal(goneRole.status, 400, JSON.stringify(goneRole.body));

  assert.equal(await countShifts(), shiftsBefore, 'nothing inserted and the clear was rolled back');
  assert.equal(await countNotifications(), notifBefore);
});

test('clearFirst + every assignment skipped after the delete -> 409 and the clear is rolled back', async () => {
  const mon = new Date(futureMonday().getTime() + 35 * DAY);
  // Sam's Sunday-night shift runs into Monday; it starts before the week, so clearFirst does not delete it.
  await shift(t, sam.id, at(mon, -2), 4);
  const unrelated = await shift(t, sue.id, at(mon, 2 * 24 + 9), 8); // Wednesday, inside the week: cleared, then restored
  const shiftsBefore = await countShifts();
  const notifBefore = await countNotifications();

  const res = await commit(mon, [assignment(sam, at(mon, 0), 1)], true);
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body.error, 'overlap');
  assert.equal(await countShifts(), shiftsBefore, 'the delete was rolled back');
  const still = await t.db.execute(sql`select 1 from shifts where id = ${unrelated.id}`);
  assert.equal(still.rows.length, 1, 'the in-week shift survived');
  assert.equal(await countNotifications(), notifBefore);
});

test('a skipped assignment is reported against its own preset entry, even when two entries share role and time', async () => {
  const sal = await person(t, 'Sal Two');
  await giveRole(t, sal.id, server.id);
  const twin = await t.call<{ data: { shifts: PresetShift[] } }>('PUT', '/preset', {
    personId: boss.id,
    body: {
      data: {
        shifts: [
          { id: 'a', dayOfWeek: 1, startTime: '09:00', endTime: '17:00', durationHours: 8, roles: [{ roleId: server.id, count: 2 }] },
          { id: 'b', dayOfWeek: 1, startTime: '09:00', endTime: '17:00', durationHours: 8, roles: [{ roleId: server.id, count: 1 }] },
        ],
      },
    },
    tz: UTC,
  });
  assert.equal(twin.status, 200, JSON.stringify(twin.body));
  // Entry A needs two Servers, entry B one (ids as saved by the server).
  const a = twin.body.data.shifts.find((x) => x.roles[0].count === 2)!;
  const b = twin.body.data.shifts.find((x) => x.roles[0].count === 1)!;
  const mon = new Date(futureMonday().getTime() + 42 * DAY);
  await shift(t, sam.id, at(mon, 12), 2); // Sam's assignment for entry A will be skipped

  const res = await commit(mon, [
    { ...assignment(sam, at(mon, 9), 8), presetShiftId: a.id },
    { ...assignment(sue, at(mon, 9), 8), presetShiftId: a.id },
    { ...assignment(sal, at(mon, 9), 8), presetShiftId: b.id },
  ]);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.created.length, 2);
  const day = `Monday ${dateLabel(mon)} 09:00-17:00`;
  const slot = res.body.conflicts.filter((c) => c.startsWith(day));
  assert.deepEqual(slot, [`${day}: Sam One already has a shift at this time`, `${day}: Need 2 Server, only found 1`]);
});

test('an entry re-timed after the preview: its kept assignment still fills a twin entry with that exact slot', async () => {
  const putPreset = (shifts: PresetShift[]) =>
    t.call<{ data: { shifts: PresetShift[] } }>('PUT', '/preset', { personId: boss.id, body: { data: { shifts } }, tz: UTC });
  const e: PresetShift = { id: 'e', dayOfWeek: 1, startTime: '09:00', endTime: '17:00', durationHours: 8, roles: [{ roleId: server.id, count: 1 }] };
  const f: PresetShift = { id: 'f', dayOfWeek: 1, startTime: '09:00', endTime: '17:00', durationHours: 8, roles: [{ roleId: server.id, count: 1 }] };
  assert.equal((await putPreset([e, f])).status, 200);
  // The preview gave Sue to entry E. Before the commit, E moves to 10:00-18:00 (same id).
  const saved = await putPreset([{ ...e, startTime: '10:00', endTime: '18:00' }, f]);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const eId = saved.body.data.shifts.find((x) => x.startTime === '10:00')!.id;
  assert.equal(eId, 'e', 'the server keeps the entry id');

  const mon = new Date(futureMonday().getTime() + 49 * DAY);
  const res = await commit(mon, [{ ...assignment(sue, at(mon, 9), 8), presetShiftId: eId }]);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.created.length, 1);
  const shortages = res.body.conflicts.filter((c) => c.startsWith(`Monday ${dateLabel(mon)}`));
  assert.deepEqual(shortages, [`Monday ${dateLabel(mon)} 10:00-18:00: No available employees for Server`]);
});
