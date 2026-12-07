// Done means: "a swap changes no shift until coworker accepts and manager approves;
// if either says no, the shift is unchanged"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'drizzle-orm';
import { at, dbError, futureMonday, person, setup, shift, shiftOwner, swap } from './helpers';

const t = await setup();
const mon = futureMonday();
const ana = await person(t, 'Ana Requester');
const ben = await person(t, 'Ben Coworker');
const boss = await person(t, 'Mia Manager', true);

test('API: shift stays with the requester until the coworker accepts AND the manager approves', async () => {
  const s = await shift(t, ana.id, at(mon, 9), 8);
  const created = await t.call<{ id: string; status: string }>('POST', '/swaps', { personId: ana.id, body: { shiftId: s.id, toPersonId: ben.id } });
  assert.equal(created.status, 201);
  assert.equal(created.body.status, 'employee_pending');
  assert.equal(await shiftOwner(t, s.id), ana.id, 'unchanged after request');

  const accepted = await t.call<{ status: string }>('POST', `/swaps/${created.body.id}/accept`, { personId: ben.id });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.status, 'pending');
  assert.equal(await shiftOwner(t, s.id), ana.id, 'unchanged after coworker accepts');

  const approved = await t.call<{ status: string }>('POST', `/swaps/${created.body.id}/decide`, { personId: boss.id, body: { action: 'approve' } });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.status, 'approved');
  assert.equal(await shiftOwner(t, s.id), ben.id, 'moved only after manager approval');
});

test('API: coworker declines -> shift unchanged', async () => {
  const s = await shift(t, ana.id, at(mon, 33), 4);
  const created = await t.call<{ id: string }>('POST', '/swaps', { personId: ana.id, body: { shiftId: s.id, toPersonId: ben.id } });
  const res = await t.call('POST', `/swaps/${created.body.id}/decline`, { personId: ben.id });
  assert.equal(res.status, 200);
  assert.equal(await shiftOwner(t, s.id), ana.id);
});

test('API: manager denies -> shift unchanged', async () => {
  const s = await shift(t, ana.id, at(mon, 57), 4);
  const created = await t.call<{ id: string }>('POST', '/swaps', { personId: ana.id, body: { shiftId: s.id, toPersonId: ben.id } });
  await t.call('POST', `/swaps/${created.body.id}/accept`, { personId: ben.id });
  const res = await t.call<{ status: string }>('POST', `/swaps/${created.body.id}/decide`, { personId: boss.id, body: { action: 'deny' } });
  assert.equal(res.body.status, 'denied');
  assert.equal(await shiftOwner(t, s.id), ana.id);
});

test('database refuses skipping the coworker step (employee_pending -> approved)', async () => {
  const s = await shift(t, ana.id, at(mon, 81), 4);
  const w = await swap(t, s.id, ana.id, ben.id, 'employee_pending');
  const err = await dbError(() => t.db.execute(sql`update swap_requests set status = 'approved' where id = ${w.id}`));
  assert.ok(err, 'expected the database to refuse employee_pending -> approved');
  assert.equal(await shiftOwner(t, s.id), ana.id);
});

test('database refuses creating a swap that is already approved', async () => {
  const s = await shift(t, ana.id, at(mon, 105), 4);
  const err = await dbError(() => swap(t, s.id, ana.id, ben.id, 'approved'));
  assert.ok(err, 'expected the database to refuse INSERT with status approved');
});

test('database reassigns the shift itself when a pending swap is approved (trigger), and only then', async () => {
  const s = await shift(t, ana.id, at(mon, 129), 4);
  const w = await swap(t, s.id, ana.id, ben.id, 'employee_pending');
  await t.db.execute(sql`update swap_requests set status = 'pending' where id = ${w.id}`);
  assert.equal(await shiftOwner(t, s.id), ana.id, 'accepting must not move the shift');
  await t.db.execute(sql`update swap_requests set status = 'approved' where id = ${w.id}`);
  assert.equal(await shiftOwner(t, s.id), ben.id, 'approval must move the shift');
});

test('database: a denied swap leaves the shift unchanged and cannot be re-approved', async () => {
  const s = await shift(t, ana.id, at(mon, 153), 4);
  const w = await swap(t, s.id, ana.id, ben.id, 'pending');
  await t.db.execute(sql`update swap_requests set status = 'denied' where id = ${w.id}`);
  assert.equal(await shiftOwner(t, s.id), ana.id);
  const err = await dbError(() => t.db.execute(sql`update swap_requests set status = 'approved' where id = ${w.id}`));
  assert.ok(err, 'expected the database to refuse denied -> approved');
  assert.equal(await shiftOwner(t, s.id), ana.id);
});
