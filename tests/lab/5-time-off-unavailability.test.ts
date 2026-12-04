// Done means: "scheduling during approved time off is rejected unless manager override;
// unavailability gives a warning with override"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'drizzle-orm';
import { at, dbError, futureMonday, person, setup, shift, timeOff, unavail } from './helpers';
import { shifts } from '../../server/db/schema';

const t = await setup();
const mon = futureMonday(); // a Monday, 00:00 UTC
const boss = await person(t, 'Mia Manager', true);
const ana = await person(t, 'Ana Vacation');
const ben = await person(t, 'Ben Class');
await timeOff(t, ana.id, at(mon, 0), at(mon, 48), 'approved'); // Mon-Tue off
await timeOff(t, ana.id, at(mon, 96), at(mon, 120), 'pending'); // Fri pending (does not block)
await unavail(t, ben.id, 1, '17:00', '22:00'); // Mondays 17-22 (Class)
const UTC = 'UTC';
const post = (personId: string, body: unknown) => t.call<{ error: string; conflicts?: unknown[] }>('POST', '/shifts', { personId, body, tz: UTC });

test('API: shift during approved time off -> 409 time_off_conflict', async () => {
  const res = await post(boss.id, { shifts: [{ personId: ana.id, startTime: at(mon, 9).toISOString(), durationHours: 8 }] });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'time_off_conflict');
  assert.ok((res.body.conflicts ?? []).length > 0);
});

test('API: manager override schedules it anyway', async () => {
  const res = await post(boss.id, { shifts: [{ personId: ana.id, startTime: at(mon, 9).toISOString(), durationHours: 8 }], overrideConflicts: true });
  assert.equal(res.status, 201);
});

test('API: pending time off does not block', async () => {
  const res = await post(boss.id, { shifts: [{ personId: ana.id, startTime: at(mon, 105).toISOString(), durationHours: 4 }] });
  assert.equal(res.status, 201);
});

test('API: weekly unavailability -> 409 unavailability_conflict warning (in the browser timezone)', async () => {
  const res = await post(boss.id, { shifts: [{ personId: ben.id, startTime: at(mon, 18).toISOString(), durationHours: 3 }] });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'unavailability_conflict');
});

test('API: unavailability override schedules it anyway', async () => {
  const res = await post(boss.id, { shifts: [{ personId: ben.id, startTime: at(mon, 18).toISOString(), durationHours: 3 }], overrideConflicts: true });
  assert.equal(res.status, 201);
});

test('database refuses a shift inside approved time off without an override (direct INSERT)', async () => {
  const err = await dbError(() => shift(t, ana.id, at(mon, 30), 4)); // Tuesday 06:00
  assert.ok(err, 'expected the database to reject a shift during approved time off');
});

test('database accepts it when the transaction carries the manager override flag', async () => {
  const err = await dbError(() =>
    t.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('vivoshift.override_conflicts', 'on', true)`);
      await tx.insert(shifts).values({ personId: ana.id, startTime: at(mon, 36), durationHours: '2' });
    }),
  );
  assert.equal(err, null);
});

test('database allows shifts next to (not inside) approved time off', async () => {
  const err = await dbError(() => shift(t, ana.id, at(mon, 48), 4)); // starts exactly when time off ends
  assert.equal(err, null);
});
