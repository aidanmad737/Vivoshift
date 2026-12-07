// Undo of a role change restores the shift's task checklist (UpdateShiftInput.tasksDone, honored only with silent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq, sql } from 'drizzle-orm';
import { shifts } from '../../server/db/schema';
import type { Shift } from '../../shared/types';
import { at, futureMonday, person, role, setup, shift } from '../lab/helpers';

const t = await setup();
const mon = futureMonday();
const boss = await person(t, 'Mia Manager', true);
const emp = await person(t, 'Eve Employee');
const opener = await role(t, 'Opener', ['Unlock', 'Lights', 'Till']);
const closer = await role(t, 'Closer', ['Sweep', 'Lock']);

const notificationCount = async () =>
  ((await t.db.execute(sql`select count(*)::int as n from notifications where person_id = ${emp.id}`)).rows as { n: number }[])[0].n;

async function openerShiftWithDone(hours: number, done: boolean[]) {
  const s = await shift(t, emp.id, at(mon, hours), 4, opener.id);
  await t.db.update(shifts).set({ tasksDone: done }).where(eq(shifts.id, s.id));
  return s;
}

test('changing the role resets tasks; a silent PATCH back with old roleId + tasksDone restores them exactly', async () => {
  const s = await openerShiftWithDone(9, [true, false, true]);

  const changed = await t.call<Shift>('PATCH', `/shifts/${s.id}`, { personId: boss.id, body: { roleId: closer.id, durationHours: 5 } });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(changed.body.roleId, closer.id);
  assert.deepEqual(changed.body.tasksDone, [false, false]);

  const before = await notificationCount();
  const undone = await t.call<Shift>('PATCH', `/shifts/${s.id}`, {
    personId: boss.id,
    body: { roleId: opener.id, durationHours: 4, tasksDone: [true, false, true], overrideConflicts: true, silent: true },
  });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(undone.body.roleId, opener.id);
  assert.deepEqual(undone.body.tasksDone, [true, false, true]);
  assert.equal(await notificationCount(), before, 'silent undo must not notify');
});

test('silent tasksDone is fitted to the new role task count', async () => {
  const s = await openerShiftWithDone(33, [false, false, false]);
  const long = await t.call<Shift>('PATCH', `/shifts/${s.id}`, {
    personId: boss.id,
    body: { roleId: closer.id, tasksDone: [true, true, true, true, true], silent: true },
  });
  assert.equal(long.status, 200, JSON.stringify(long.body));
  assert.deepEqual(long.body.tasksDone, [true, true]);
  const short = await t.call<Shift>('PATCH', `/shifts/${s.id}`, {
    personId: boss.id,
    body: { roleId: opener.id, tasksDone: [true], silent: true },
  });
  assert.equal(short.status, 200, JSON.stringify(short.body));
  assert.deepEqual(short.body.tasksDone, [true, false, false]);
});

test('a silent PATCH without a role change ignores tasksDone (toggling is employee-only, rule 11)', async () => {
  const s = await openerShiftWithDone(45, [false, false, false]);
  for (const body of [
    { tasksDone: [true, true, true], silent: true },
    { roleId: opener.id, tasksDone: [true, true, true], silent: true },
  ]) {
    const res = await t.call<Shift>('PATCH', `/shifts/${s.id}`, { personId: boss.id, body });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.tasksDone, [false, false, false]);
  }
});

test('a non-silent PATCH ignores tasksDone', async () => {
  const s = await openerShiftWithDone(57, [false, false, false]);
  const before = await notificationCount();
  const res = await t.call<Shift>('PATCH', `/shifts/${s.id}`, {
    personId: boss.id,
    body: { description: 'Morning', tasksDone: [true, true, true] },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.tasksDone, [false, false, false]);

  const roleChange = await t.call<Shift>('PATCH', `/shifts/${s.id}`, {
    personId: boss.id,
    body: { roleId: closer.id, durationHours: 5, tasksDone: [true, true] },
  });
  assert.equal(roleChange.status, 200, JSON.stringify(roleChange.body));
  assert.deepEqual(roleChange.body.tasksDone, [false, false]);
  assert.ok((await notificationCount()) > before, 'non-silent edits still notify');
});

test('bad tasksDone on a silent PATCH -> 400 and nothing changes', async () => {
  const s = await openerShiftWithDone(81, [true, false, false]);
  for (const bad of [[true, 'yes', false], [1, 0, 0], 'true', { 0: true }]) {
    const res = await t.call<{ error: string }>('PATCH', `/shifts/${s.id}`, {
      personId: boss.id,
      body: { roleId: closer.id, tasksDone: bad, silent: true },
    });
    assert.equal(res.status, 400, `${JSON.stringify(bad)} -> ${JSON.stringify(res.body)}`);
  }
  const [row] = await t.db.select().from(shifts).where(eq(shifts.id, s.id));
  assert.equal(row.roleId, opener.id);
  assert.deepEqual(row.tasksDone, [true, false, false]);
});
