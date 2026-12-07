// Done means: "overlapping shift for the same person is refused by the database"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, dbError, futureMonday, person, setup, shift } from './helpers';

const t = await setup();
const mon = futureMonday();
const ana = await person(t, 'Ana Overlap');
const ben = await person(t, 'Ben Overlap');
const boss = await person(t, 'Mia Manager', true);
await shift(t, ana.id, at(mon, 9), 8); // 09:00-17:00

test('database refuses an overlapping shift for the same person (direct INSERT, no API)', async () => {
  const err = await dbError(() => shift(t, ana.id, at(mon, 12), 8)); // 12:00-20:00
  assert.ok(err, 'expected the database to reject the overlapping INSERT, but it was accepted');
});

test('database refuses an overlapping UPDATE that moves a shift onto another', async () => {
  const other = await shift(t, ana.id, at(mon, 30), 4); // next day
  const { sql } = await import('drizzle-orm');
  const err = await dbError(() => t.db.execute(sql`update shifts set start_time = ${at(mon, 10).toISOString()}::timestamptz where id = ${other.id}`));
  assert.ok(err, 'expected the database to reject the overlapping UPDATE');
});

test('database allows back-to-back shifts for the same person', async () => {
  const err = await dbError(() => shift(t, ana.id, at(mon, 17), 4)); // 17:00-21:00 touches 17:00
  assert.equal(err, null);
});

test('database allows the same hours for different people', async () => {
  const err = await dbError(() => shift(t, ben.id, at(mon, 9), 8));
  assert.equal(err, null);
});

test('API refuses an overlap with 409 and the spec message', async () => {
  const res = await t.call<{ error: string; message: string }>('POST', '/shifts', {
    personId: boss.id,
    body: { shifts: [{ personId: ana.id, startTime: at(mon, 10).toISOString(), durationHours: 2 }] },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'overlap');
  assert.equal(res.body.message, 'Ana Overlap is already scheduled during this time.');
});
