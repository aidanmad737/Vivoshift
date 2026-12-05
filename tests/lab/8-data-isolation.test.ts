// Done means: "a user in business A can't read business B's shifts"
// ADAPTED: VivoSync is single-organization by spec ("multiple organizations" is out of scope), so there is
// no business B. The tests below cover the isolation boundaries that DO exist between users of the one org.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ConversationSummary, SwapRequest, TimeOffRequest } from '../../shared/types';
import { at, futureMonday, person, setup, shift, swap, timeOff } from './helpers';

const t = await setup();
const mon = futureMonday();
const boss = await person(t, 'Mia Manager', true);
const ana = await person(t, 'Ana Private');
const ben = await person(t, 'Ben Private');
const cal = await person(t, 'Cal Private');
await timeOff(t, ana.id, at(mon, 0), at(mon, 8), 'pending');
await timeOff(t, ben.id, at(mon, 24), at(mon, 32), 'pending');
await swap(t, (await shift(t, ana.id, at(mon, 9), 4)).id, ana.id, ben.id);

test.skip('business A cannot read business B shifts — N/A: single organization by design (see DECISIONS.md)', () => {});

test("an employee only sees their own time-off requests", async () => {
  const res = await t.call<TimeOffRequest[]>('GET', '/time-off', { personId: cal.id });
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 0);
  const anaRes = await t.call<TimeOffRequest[]>('GET', '/time-off', { personId: ana.id });
  assert.ok(anaRes.body.every((r) => r.personId === ana.id));
});

test('an employee only sees swaps they are part of', async () => {
  const res = await t.call<SwapRequest[]>('GET', '/swaps', { personId: cal.id });
  assert.equal(res.body.length, 0);
});

test("an employee cannot read a direct conversation they are not in", async () => {
  const dm = await t.call<ConversationSummary>('POST', '/conversations/direct', { personId: ana.id, body: { personId: ben.id } });
  await t.call('POST', `/conversations/${dm.body.id}/messages`, { personId: ana.id, body: { content: 'secret' } });
  const read = await t.call('GET', `/conversations/${dm.body.id}/messages`, { personId: cal.id });
  assert.ok(read.status === 403 || read.status === 404, `expected 403/404, got ${read.status}`);
  const list = await t.call<ConversationSummary[]>('GET', '/conversations', { personId: cal.id });
  assert.ok(!list.body.some((c) => c.id === dm.body.id));
});

test('managers see everyone (control)', async () => {
  const res = await t.call<TimeOffRequest[]>('GET', '/time-off', { personId: boss.id });
  assert.equal(res.body.length, 2);
});
