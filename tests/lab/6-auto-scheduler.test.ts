// Done means: auto-scheduler never gives one person two shifts in a day, a role they don't hold,
// a shift during unavailability/time off, or >40 hrs/week; and lists unfillable slots before creating anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'drizzle-orm';
import type { PresetShift, SchedulerCommitResult, SchedulerPreviewResult } from '../../shared/types';
import { at, futureMonday, giveRole, person, role, setup, shift, timeOff, unavail } from './helpers';

const t = await setup();
const mon = futureMonday();
const UTC = 'UTC';
const boss = await person(t, 'Mia Manager', true);
const server = await role(t, 'Server');
const cook = await role(t, 'Cook'); // nobody holds Cook -> unfillable
const servers = await Promise.all(['Sam One', 'Sal Two', 'Sue Three', 'Sid Four'].map((n) => person(t, n)));
for (const s of servers) await giveRole(t, s.id, server.id);
const noRole = await person(t, 'Nora NoRole');
await unavail(t, servers[0].id, 1, '00:00', '23:59'); // Sam: never Mondays
await timeOff(t, servers[1].id, at(mon, 24), at(mon, 48)); // Sal: off Tuesday (approved)
await shift(t, servers[2].id, at(mon, 72 + 8), 4); // Sue already works Thursday 08:00-12:00

// Every day: 10:00-22:00 (12h) needing 2 Servers and 1 Cook -> 168h of Server demand for 4 people with a 40h cap.
const preset: PresetShift[] = [0, 1, 2, 3, 4, 5, 6].map((dow) => ({
  id: `p${dow}`, dayOfWeek: dow, startTime: '10:00', endTime: '22:00', durationHours: 12,
  roles: [{ roleId: server.id, count: 2 }, { roleId: cook.id, count: 1 }],
}));
const put = await t.call('PUT', '/preset', { personId: boss.id, body: { data: { shifts: preset } }, tz: UTC });
assert.equal(put.status, 200, JSON.stringify(put.body));

const countShifts = async () => ((await t.db.execute(sql`select count(*)::int as n from shifts`)).rows as { n: number }[])[0].n;
const before = await countShifts();
const preview = await t.call<SchedulerPreviewResult>('POST', '/scheduler/preview', { personId: boss.id, body: { weekStart: mon.toISOString() }, tz: UTC });

test('preview lists unfillable slots and creates nothing', async () => {
  assert.equal(preview.status, 200);
  assert.ok(preview.body.conflicts.some((c) => c.includes('No available employees for Cook')), 'Cook slots reported as unfillable');
  // 7 days x 2 Servers = 14 slots; whatever was not assigned must be reported as a shortage.
  const unfilled = 14 - preview.body.assignments.length;
  const reported = preview.body.conflicts.reduce((n, c) => n + (c.includes('No available employees for Server') ? 2 : /Need 2 Server, only found 1/.test(c) ? 1 : 0), 0);
  assert.ok(unfilled > 0, 'scenario should leave Server slots unfilled (40h cap)');
  assert.equal(reported, unfilled, 'every unfilled Server slot is listed');
  assert.equal(await countShifts(), before, 'preview must not insert shifts');
});

test('never assigns a role the person does not hold', () => {
  const serverIds = new Set(servers.map((s) => s.id));
  for (const a of preview.body.assignments) {
    assert.equal(a.roleId, server.id);
    assert.ok(serverIds.has(a.personId), `${a.personName} does not hold Server`);
    assert.notEqual(a.personId, noRole.id);
  }
});

const commit = await t.call<SchedulerCommitResult>('POST', '/scheduler/commit', {
  personId: boss.id, body: { weekStart: mon.toISOString(), clearFirst: false, assignments: preview.body.assignments }, tz: UTC,
});
const rows = (await t.db.execute(sql`select person_id, start_time, duration_hours::float8 as h from shifts where start_time >= ${mon.toISOString()}::timestamptz and start_time < ${at(mon, 168).toISOString()}::timestamptz`)).rows as { person_id: string; start_time: string | Date; h: number }[];

test('commit succeeds', () => assert.equal(commit.status, 200, JSON.stringify(commit.body)));

test('never gives one person two shifts in a day', () => {
  const seen = new Set<string>();
  for (const r of rows) {
    const key = `${r.person_id}|${new Date(r.start_time).toISOString().slice(0, 10)}`;
    assert.ok(!seen.has(key), `two shifts on one day: ${key}`);
    seen.add(key);
  }
});

test('never schedules during weekly unavailability or approved time off', () => {
  for (const r of rows) {
    const start = new Date(r.start_time);
    if (r.person_id === servers[0].id) assert.notEqual(start.getUTCDay(), 1, 'Sam scheduled on an unavailable Monday');
    if (r.person_id === servers[1].id) assert.notEqual(start.toISOString().slice(0, 10), at(mon, 24).toISOString().slice(0, 10), 'Sal scheduled during approved time off');
  }
});

test('never exceeds 40 hours in the week (existing shifts count)', () => {
  const hours = new Map<string, number>();
  for (const r of rows) hours.set(r.person_id, (hours.get(r.person_id) ?? 0) + Number(r.h));
  for (const [id, h] of hours) assert.ok(h <= 40, `${id} has ${h}h`);
});
