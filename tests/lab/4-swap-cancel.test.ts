// Done means: "requester can cancel a swap only while pending"
// (VivoSync has two pending states: employee_pending = waiting on coworker, pending = waiting on manager.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'drizzle-orm';
import { at, dbError, futureMonday, person, setup, shift, swap } from './helpers';

const t = await setup();
const mon = futureMonday();
const ana = await person(t, 'Ana Cancel');
const ben = await person(t, 'Ben Cancel');
let h = 0;
const nextShift = () => shift(t, ana.id, at(mon, (h += 24) + 9), 4);

for (const status of ['employee_pending', 'pending'] as const) {
  test(`API: requester can cancel while ${status}`, async () => {
    const w = await swap(t, (await nextShift()).id, ana.id, ben.id, status);
    const res = await t.call('POST', `/swaps/${w.id}/cancel`, { personId: ana.id });
    assert.equal(res.status, 200);
  });
}

test('API: only the requester can cancel', async () => {
  const w = await swap(t, (await nextShift()).id, ana.id, ben.id, 'employee_pending');
  const res = await t.call('POST', `/swaps/${w.id}/cancel`, { personId: ben.id });
  assert.equal(res.status, 403);
});

for (const status of ['approved', 'denied'] as const) {
  test(`API: requester cannot cancel once ${status}`, async () => {
    const s = await nextShift();
    const w = await swap(t, s.id, ana.id, ben.id, 'pending');
    await t.db.execute(sql`update swap_requests set status = ${status} where id = ${w.id}`);
    const res = await t.call('POST', `/swaps/${w.id}/cancel`, { personId: ana.id });
    assert.equal(res.status, 400);
  });

  test(`database refuses deleting a swap that is ${status} (direct DELETE)`, async () => {
    const s = await nextShift();
    const w = await swap(t, s.id, ana.id, ben.id, 'pending');
    await t.db.execute(sql`update swap_requests set status = ${status} where id = ${w.id}`);
    const err = await dbError(() => t.db.execute(sql`delete from swap_requests where id = ${w.id}`));
    assert.ok(err, `expected the database to refuse deleting a ${status} swap`);
  });
}

test('database: deleting a shift still cascades to its swap history', async () => {
  const s = await nextShift();
  const w = await swap(t, s.id, ana.id, ben.id, 'pending');
  await t.db.execute(sql`update swap_requests set status = 'denied' where id = ${w.id}`);
  const err = await dbError(() => t.db.execute(sql`delete from shifts where id = ${s.id}`));
  assert.equal(err, null);
  const left = await t.db.execute(sql`select count(*)::int as n from swap_requests where id = ${w.id}`);
  assert.equal((left.rows as { n: number }[])[0].n, 0);
});
