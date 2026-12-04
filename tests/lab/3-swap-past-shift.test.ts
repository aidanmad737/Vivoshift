// Done means: "a past shift can't be offered for swap"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAY, HOUR, dbError, person, setup, shift } from './helpers';
import { swapRequests } from '../../server/db/schema';

const t = await setup();
const ana = await person(t, 'Ana Past');
const ben = await person(t, 'Ben Past');
const ended = await shift(t, ana.id, new Date(Date.now() - DAY), 4); // ended ~20h ago

test('API refuses offering a shift that has ended', async () => {
  const res = await t.call<{ error: string; message: string }>('POST', '/swaps', { personId: ana.id, body: { shiftId: ended.id, toPersonId: ben.id } });
  assert.equal(res.status, 400);
  assert.equal(res.body.message, 'This shift has already ended.');
});

test('database refuses a swap request for a shift that has ended (direct INSERT)', async () => {
  const err = await dbError(() => t.db.insert(swapRequests).values({ shiftId: ended.id, fromPersonId: ana.id, toPersonId: ben.id }));
  assert.ok(err, 'expected the database to reject a swap of an ended shift');
});

test('database still accepts a swap request for a future shift', async () => {
  const future = await shift(t, ana.id, new Date(Date.now() + 3 * DAY), 4);
  const err = await dbError(() => t.db.insert(swapRequests).values({ shiftId: future.id, fromPersonId: ana.id, toPersonId: ben.id }));
  assert.equal(err, null);
  void HOUR;
});
