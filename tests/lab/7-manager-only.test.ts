// Done means: "an employee can't do manager-only actions (call the DB/API directly as an employee, not through the UI)"
// VivoSync has no login (by spec); identity is the X-Person-Id header and the API enforces roles server-side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'drizzle-orm';
import { at, futureMonday, person, role, setup, shift, swap, timeOff } from './helpers';

const t = await setup();
const mon = futureMonday();
const boss = await person(t, 'Mia Manager', true);
const emp = await person(t, 'Eve Employee');
const other = await person(t, 'Oli Other');
const r = await role(t, 'Server');
const s = await shift(t, other.id, at(mon, 9), 8);
const sw = await swap(t, (await shift(t, other.id, at(mon, 33), 4)).id, other.id, emp.id, 'pending');
const to = await timeOff(t, other.id, at(mon, 200), at(mon, 210), 'pending');

const attempts: [string, string, unknown?][] = [
  ['POST', '/shifts', { shifts: [{ personId: emp.id, startTime: at(mon, 50).toISOString(), durationHours: 4 }] }],
  ['PATCH', `/shifts/${s.id}`, { personId: emp.id }],
  ['DELETE', `/shifts/${s.id}`],
  ['POST', '/shifts/bulk-delete', { ids: [s.id] }],
  ['POST', '/shifts/clear-week', { weekStart: mon.toISOString() }],
  ['POST', `/swaps/${sw.id}/decide`, { action: 'approve' }],
  ['POST', `/time-off/${to.id}/decide`, { action: 'approve' }],
  ['POST', '/people', { name: 'Sneaky New' }],
  ['PATCH', `/people/${other.id}`, { name: 'Renamed' }],
  ['PATCH', `/people/${emp.id}`, { isManager: true }],
  ['POST', `/people/${emp.id}/promote`],
  ['DELETE', `/people/${other.id}`],
  ['PUT', `/people/${emp.id}/roles`, { roleIds: [r.id] }],
  ['POST', '/roles', { name: 'Hacker', color: '#000000' }],
  ['PATCH', `/roles/${r.id}`, { name: 'Renamed' }],
  ['DELETE', `/roles/${r.id}`],
  ['PUT', '/preset', { data: { shifts: [] } }],
  ['POST', '/scheduler/preview', { weekStart: mon.toISOString() }],
  ['POST', '/scheduler/commit', { weekStart: mon.toISOString(), clearFirst: true, assignments: [] }],
  ['POST', '/org/reset'],
  ['GET', '/org/export'],
];

for (const [method, path, body] of attempts) {
  test(`employee gets 403 for ${method} ${path.replace(/[0-9a-f-]{36}/g, ':id')}`, async () => {
    const res = await t.call<{ error: string }>(method, path, { personId: emp.id, body });
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal(res.body.error, 'forbidden');
  });
}

test('nothing changed after the refused attempts', async () => {
  const n = async (q: ReturnType<typeof sql>) => ((await t.db.execute(q)).rows as { n: number }[])[0].n;
  assert.equal(await n(sql`select count(*)::int as n from shifts where id = ${s.id} and person_id = ${other.id}`), 1);
  assert.equal(await n(sql`select count(*)::int as n from swap_requests where id = ${sw.id} and status = 'pending'`), 1);
  assert.equal(await n(sql`select count(*)::int as n from time_off_requests where id = ${to.id} and status = 'pending'`), 1);
  assert.equal(await n(sql`select count(*)::int as n from people where id = ${emp.id} and is_manager = false`), 1);
  assert.equal(await n(sql`select count(*)::int as n from people`), 3);
});

test('a request with no identity gets 401 on manager routes', async () => {
  const res = await t.call('POST', '/roles', { body: { name: 'Nobody', color: '#000000' } });
  assert.equal(res.status, 401);
});

test('the same calls succeed for a manager (control)', async () => {
  const res = await t.call('POST', '/roles', { personId: boss.id, body: { name: 'Cook', color: '#EF4444' } });
  assert.equal(res.status, 201);
});
