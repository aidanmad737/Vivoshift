// Smoke test for people / roles / shifts / conflicts routes.
// Run: npx tsx server/dev/tests/core.test.ts
import { and, eq } from 'drizzle-orm';
import { setupTestApp } from '../testApp.js';
import {
  conversationMembers,
  conversations,
  messages,
  notifications,
  people,
  personRoles,
  presetTemplate,
  roles,
  shifts,
  timeOffRequests,
  unavailability,
} from '../../db/schema.js';
import type {
  ConflictCheckResult,
  CreateShiftsResult,
  Person,
  Role,
  Shift,
  SoftConflictErrorBody,
  BulkDeleteShiftsResult,
  ClearWeekResult,
} from '../../../shared/types.js';

let failures = 0;
let passes = 0;
function check(cond: unknown, label: string, detail?: unknown) {
  if (cond) {
    passes++;
  } else {
    failures++;
    console.error(`FAIL: ${label}`, detail === undefined ? '' : JSON.stringify(detail, null, 2));
  }
}

const NY = 'America/New_York';

async function main() {
  const { call, db } = await setupTestApp();

  // ------------------------------------------------------------------ fixtures
  const [m1] = await db.insert(people).values({ name: 'Alex Rivera', email: 'alex@x.test', isManager: true }).returning();
  const [m2] = await db.insert(people).values({ name: 'jordan Lee', isManager: true }).returning();
  const [e1] = await db.insert(people).values({ name: 'Casey Kim', email: 'casey@x.test' }).returning();
  const [e2] = await db.insert(people).values({ name: 'Blake Ng' }).returning();
  const [server] = await db.insert(roles).values({ name: 'Server', color: '#3B82F6', tasks: ['A', 'B', 'C'] }).returning();
  const [cook] = await db.insert(roles).values({ name: 'Cook', color: '#EF4444', tasks: ['Prep', 'Cook'] }).returning();
  await db.insert(personRoles).values([
    { personId: e1.id, roleId: server.id },
    { personId: e2.id, roleId: cook.id },
  ]);
  const [everyone] = await db.insert(conversations).values({ type: 'group', name: 'Everyone', adminPersonId: m1.id }).returning();
  await db.insert(conversationMembers).values([m1, m2, e1, e2].map((p) => ({ conversationId: everyone.id, personId: p.id })));
  await db.insert(presetTemplate).values({
    id: 1,
    data: {
      shifts: [
        {
          id: 'p1',
          dayOfWeek: 1,
          startTime: '10:00',
          endTime: '16:00',
          durationHours: 6,
          roles: [
            { roleId: server.id, count: 2 },
            { roleId: cook.id, count: 1 },
          ],
        },
      ],
    },
  });
  // E1 approved time off: Mar 10 2026 all day (NY) ; pending on Mar 12
  await db.insert(timeOffRequests).values([
    {
      personId: e1.id,
      startTime: new Date('2026-03-10T04:00:00Z'),
      endTime: new Date('2026-03-11T04:00:00Z'),
      reason: 'Trip',
      status: 'approved',
    },
    {
      personId: e1.id,
      startTime: new Date('2026-03-12T04:00:00Z'),
      endTime: new Date('2026-03-13T04:00:00Z'),
      reason: 'Maybe',
      status: 'pending',
    },
  ]);
  // E2 unavailable Wednesdays 17:00-22:00 and Thursdays 00:00-02:00 (local)
  await db.insert(unavailability).values([
    { personId: e2.id, dayOfWeek: 3, startTime: '17:00:00', endTime: '22:00:00', reason: 'Class' },
    { personId: e2.id, dayOfWeek: 4, startTime: '00:00:00', endTime: '02:00:00', reason: 'Sleep' },
  ]);

  const asM = { personId: m1.id, tz: NY };
  const asE1 = { personId: e1.id, tz: NY };

  // ------------------------------------------------------------------ people
  {
    const r = await call<Person[]>('GET', '/people');
    check(r.status === 200, 'GET /people works without X-Person-Id', r);
    check(
      r.body.map((p) => p.name).join('|') === 'Alex Rivera|Blake Ng|Casey Kim|jordan Lee',
      'people sorted by name (case-insensitive)',
      r.body.map((p) => p.name),
    );
    check(r.body.find((p) => p.id === e1.id)?.roleIds[0] === server.id, 'people include roleIds');

    const one = await call<Person>('GET', `/people/${e1.id}`);
    check(one.status === 200 && one.body.name === 'Casey Kim', 'GET /people/:id');
    const missing = await call('GET', '/people/not-a-uuid');
    check(missing.status === 404, 'GET /people/bad-id -> 404', missing);

    const forbidden = await call('POST', '/people', { ...asE1, body: { name: 'X' } });
    check(forbidden.status === 403, 'employee cannot POST /people', forbidden);

    const badEmail = await call<{ message: string }>('POST', '/people', { ...asM, body: { name: 'Dana', email: 'nope' } });
    check(badEmail.status === 400, 'invalid email -> 400', badEmail);
    const noName = await call('POST', '/people', { ...asM, body: { name: '   ' } });
    check(noName.status === 400, 'blank name -> 400', noName);

    const created = await call<Person>('POST', '/people', {
      ...asM,
      body: { name: '  Dana Fox ', email: 'dana@x.test', roleIds: [server.id, cook.id] },
    });
    check(created.status === 201 && created.body.name === 'Dana Fox', 'POST /people creates', created);
    check(created.body.roleIds.length === 2, 'POST /people links roles', created.body);
    const mem = await db
      .select()
      .from(conversationMembers)
      .where(and(eq(conversationMembers.conversationId, everyone.id), eq(conversationMembers.personId, created.body.id)));
    check(mem.length === 1, 'new person auto-added to Everyone');

    const bulkBad = await call<{ message: string }>('POST', '/people/bulk', {
      ...asM,
      body: { people: [{ name: 'Eve' }, { name: 'Finn', email: 'bad' }] },
    });
    check(bulkBad.status === 400 && bulkBad.body.message.startsWith('Line 2:'), 'bulk validates each line', bulkBad);
    const bulk = await call<Person[]>('POST', '/people/bulk', {
      ...asM,
      body: { people: [{ name: 'Eve Park' }, { name: 'Finn Roe', email: 'finn@x.test' }] },
    });
    check(bulk.status === 201 && bulk.body.length === 2 && bulk.body[0].name === 'Eve Park', 'bulk creates people', bulk);
    const memAll = await db.select().from(conversationMembers).where(eq(conversationMembers.conversationId, everyone.id));
    check(memAll.length === 7, 'bulk people auto-added to Everyone', memAll.length);

    // PATCH permissions
    const selfEdit = await call<Person>('PATCH', `/people/${e1.id}`, { ...asE1, body: { name: 'Casey K', email: 'ck@x.test' } });
    check(selfEdit.status === 200 && selfEdit.body.name === 'Casey K', 'employee edits own name/email', selfEdit);
    const otherEdit = await call('PATCH', `/people/${e2.id}`, { ...asE1, body: { name: 'Hacked' } });
    check(otherEdit.status === 403, 'employee cannot edit others', otherEdit);
    const selfPromote = await call('PATCH', `/people/${e1.id}`, { ...asE1, body: { isManager: true } });
    check(selfPromote.status === 403, 'employee cannot change isManager', selfPromote);
    const mgrEdit = await call<Person>('PATCH', `/people/${e1.id}`, { ...asM, body: { name: 'Casey Kim', email: '' } });
    check(mgrEdit.status === 200 && mgrEdit.body.email === null, 'manager edits anyone; empty email -> null', mgrEdit);

    // promote / demote
    const d1 = await call<Person>('POST', `/people/${m2.id}/demote`, { ...asM });
    check(d1.status === 200 && d1.body.isManager === false, 'demote works', d1);
    const dLast = await call<{ message: string }>('POST', `/people/${m1.id}/demote`, { ...asM });
    check(dLast.status === 400 && /last manager/.test(dLast.body.message), 'cannot demote last manager', dLast);
    const pLast = await call('PATCH', `/people/${m1.id}`, { ...asM, body: { isManager: false } });
    check(pLast.status === 400, 'PATCH isManager=false on last manager blocked', pLast);
    const p1 = await call<Person>('POST', `/people/${m2.id}/promote`, { ...asM });
    check(p1.status === 200 && p1.body.isManager === true, 'promote works', p1);

    // roles
    const setRoles = await call<Person>('PUT', `/people/${e2.id}/roles`, { ...asM, body: { roleIds: [cook.id, server.id] } });
    check(setRoles.status === 200 && setRoles.body.roleIds.join(',') === [server.id, cook.id].sort((a, b) => a - b).join(','), 'PUT /people/:id/roles', setRoles);
    const badRoles = await call('PUT', `/people/${e2.id}/roles`, { ...asM, body: { roleIds: [99999] } });
    check(badRoles.status === 400, 'PUT roles with unknown role -> 400', badRoles);
    await call('PUT', `/people/${e2.id}/roles`, { ...asM, body: { roleIds: [cook.id] } });

    // delete
    const selfDel = await call<{ message: string }>('DELETE', `/people/${m1.id}`, { ...asM });
    check(selfDel.status === 400 && selfDel.body.message === 'You cannot delete yourself.', 'cannot delete yourself', selfDel);
    const empDel = await call('DELETE', `/people/${e2.id}`, { ...asE1 });
    check(empDel.status === 403, 'employee cannot delete', empDel);
    // Dana sends a message, administers a group, then is deleted
    const [msg] = await db.insert(messages).values({ conversationId: everyone.id, senderId: created.body.id, content: 'hi' }).returning();
    const [grp] = await db.insert(conversations).values({ type: 'group', name: 'G', adminPersonId: created.body.id }).returning();
    await db.insert(conversationMembers).values([
      { conversationId: grp.id, personId: created.body.id },
      { conversationId: grp.id, personId: e1.id },
    ]);
    const del = await call('DELETE', `/people/${created.body.id}`, { ...asM });
    check(del.status === 200, 'DELETE /people/:id', del);
    const [msgAfter] = await db.select().from(messages).where(eq(messages.id, msg.id));
    check(msgAfter && msgAfter.senderId === null, 'messages stay with sender null after delete', msgAfter);
    const [grpAfter] = await db.select().from(conversations).where(eq(conversations.id, grp.id));
    check(grpAfter.adminPersonId === e1.id, 'group admin handed to another member', grpAfter);
  }

  // ------------------------------------------------------------------ roles
  {
    const list = await call<Role[]>('GET', '/roles');
    check(list.status === 200 && list.body.map((r) => r.name).join(',') === 'Cook,Server', 'GET /roles sorted', list.body);
    const dup = await call<{ error: string; message: string }>('POST', '/roles', { ...asM, body: { name: 'server', color: '#000000' } });
    check(
      dup.status === 409 && dup.body.error === 'duplicate' && dup.body.message === 'A role named "server" already exists.',
      'duplicate role -> 409',
      dup,
    );
    const badColor = await call('POST', '/roles', { ...asM, body: { name: 'Host', color: 'blue' } });
    check(badColor.status === 400, 'bad color -> 400', badColor);
    const empRole = await call('POST', '/roles', { ...asE1, body: { name: 'Host', color: '#123456' } });
    check(empRole.status === 403, 'employee cannot create role', empRole);
    const host = await call<Role>('POST', '/roles', {
      ...asM,
      body: { name: ' Host ', color: '#ec4899', tasks: [' Greet ', 'Seat', 'Greet', '', '  '] },
    });
    check(host.status === 201 && host.body.name === 'Host' && host.body.tasks.join('|') === 'Greet|Seat', 'tasks trimmed/deduped', host);
    const renameDup = await call('PATCH', `/roles/${host.body.id}`, { ...asM, body: { name: 'Cook' } });
    check(renameDup.status === 409, 'rename to existing name -> 409', renameDup);
    const ppl = await call<Person[]>('PUT', `/roles/${host.body.id}/people`, { ...asM, body: { personIds: [e1.id, e2.id] } });
    check(
      ppl.status === 200 && ppl.body.filter((p) => p.roleIds.includes(host.body.id)).length === 2,
      'PUT /roles/:id/people sets holders',
      ppl,
    );
    const ppl2 = await call<Person[]>('PUT', `/roles/${host.body.id}/people`, { ...asM, body: { personIds: [e2.id] } });
    check(ppl2.body.filter((p) => p.roleIds.includes(host.body.id)).map((p) => p.id).join() === e2.id, 'PUT /roles/:id/people replaces');
  }

  // ------------------------------------------------------------------ shifts: create
  const wed9 = '2026-03-04T14:00:00.000Z'; // Wed Mar 4 2026, 9:00 AM EST
  let s1: Shift;
  let s2: Shift;
  {
    const emp = await call('POST', '/shifts', { ...asE1, body: { shifts: [] } });
    check(emp.status === 403, 'employee cannot create shifts', emp);

    const r = await call<CreateShiftsResult>('POST', '/shifts', {
      ...asM,
      body: {
        shifts: [
          { personId: e1.id, startTime: wed9, durationHours: 8, roleId: server.id, description: '  Lunch ' },
          { personId: e2.id, startTime: wed9, durationHours: 4 },
        ],
      },
    });
    check(r.status === 201 && r.body.created.length === 2 && r.body.errors.length === 0, 'bulk create 2 shifts', r);
    s1 = r.body.created[0];
    s2 = r.body.created[1];
    check(s1.tasksDone.join() === 'false,false,false' && s1.description === 'Lunch', 'tasksDone reset from role', s1);
    check(s2.tasksDone.length === 0 && s2.roleId === null, 'no role -> tasksDone []', s2);
    const notes = await db.select().from(notifications).where(eq(notifications.personId, e1.id));
    check(
      notes.length === 1 &&
        notes[0].body === 'You were scheduled Wed, Mar 4, 9:00 AM–5:00 PM' &&
        notes[0].title === 'Schedule Updated' &&
        notes[0].type === 'schedule_updated' &&
        notes[0].link === '/shifts?date=2026-03-04',
      'created notification copy',
      notes,
    );

    const ov = await call<CreateShiftsResult & { error: string; message: string }>('POST', '/shifts', {
      ...asM,
      body: { shifts: [{ personId: e1.id, startTime: '2026-03-04T20:00:00Z', durationHours: 2 }] },
    });
    check(
      ov.status === 409 && ov.body.error === 'overlap' && ov.body.message === 'Casey Kim is already scheduled during this time.' &&
        ov.body.errors[0].personName === 'Casey Kim',
      'overlap -> 409 with message',
      ov,
    );

    const b2b = await call<CreateShiftsResult>('POST', '/shifts', {
      ...asM,
      body: { shifts: [{ personId: e1.id, startTime: '2026-03-04T22:00:00Z', durationHours: 1, silent: true }], silent: true },
    });
    check(b2b.status === 201, 'back-to-back allowed', b2b);

    const batch = await call<CreateShiftsResult>('POST', '/shifts', {
      ...asM,
      body: {
        silent: true,
        shifts: [
          { personId: e2.id, startTime: '2026-03-05T14:00:00Z', durationHours: 4 },
          { personId: e2.id, startTime: '2026-03-05T16:00:00Z', durationHours: 4 },
          { personId: e2.id, startTime: '2026-03-06T14:00:00Z', durationHours: 25 },
        ],
      },
    });
    check(
      batch.status === 201 &&
        batch.body.created.length === 1 &&
        batch.body.errors.length === 2 &&
        batch.body.errors[0].index === 1 &&
        batch.body.errors[0].error === 'overlap' &&
        batch.body.errors[1].error === 'validation',
      'in-batch overlap + validation reported per item',
      batch,
    );

    const allBad = await call<{ error: string; errors: unknown[] }>('POST', '/shifts', {
      ...asM,
      body: { shifts: [{ personId: e2.id, startTime: 'nope', durationHours: 2 }] },
    });
    check(allBad.status === 400 && allBad.body.error === 'validation' && allBad.body.errors.length === 1, 'all invalid -> 400', allBad);

    // Rule 2: approved time off
    const tShift = { personId: e1.id, startTime: '2026-03-10T14:00:00Z', durationHours: 8 };
    const to = await call<SoftConflictErrorBody>('POST', '/shifts', {
      ...asM,
      body: { shifts: [tShift, { personId: e2.id, startTime: '2026-03-10T14:00:00Z', durationHours: 2 }] },
    });
    check(
      to.status === 409 && to.body.error === 'time_off_conflict' && to.body.conflicts.length === 1 && to.body.conflicts[0].kind === 'time_off',
      'approved time off -> 409 soft conflict',
      to,
    );
    const none = await db.select().from(shifts).where(eq(shifts.startTime, new Date('2026-03-10T14:00:00Z')));
    check(none.length === 0, 'soft conflict creates nothing (whole batch)');
    const pendingOnly = await call('POST', '/shifts', {
      ...asM,
      body: { silent: true, shifts: [{ personId: e1.id, startTime: '2026-03-12T14:00:00Z', durationHours: 2 }] },
    });
    check(pendingOnly.status === 201, 'pending time off does not block', pendingOnly);
    const toOk = await call<CreateShiftsResult>('POST', '/shifts', {
      ...asM,
      body: { shifts: [tShift], override_conflicts: true, silent: true },
    });
    check(toOk.status === 201 && toOk.body.created.length === 1, 'override_conflicts creates', toOk);

    // Rule 3: unavailability in the browser's zone. Wed Mar 11 17:00-19:00 NY = 21:00Z-23:00Z (EDT).
    const uShift = { personId: e2.id, startTime: '2026-03-11T21:00:00Z', durationHours: 2 };
    const un = await call<SoftConflictErrorBody>('POST', '/shifts', { ...asM, body: { shifts: [uShift] } });
    check(un.status === 409 && un.body.error === 'unavailability_conflict', 'unavailability (NY) -> 409', un);
    // Same instant in Tokyo is Thursday 06:00-08:00: no conflict.
    const unTokyo = await call('POST', '/shifts', { personId: m1.id, tz: 'Asia/Tokyo', body: { shifts: [uShift], silent: true } });
    check(unTokyo.status === 201, 'unavailability uses X-Timezone', unTokyo);
    // Crossing midnight: Wed 23:00 -> Thu 01:00 NY (Mar 18 EDT = 03:00Z-05:00Z Thu). Wed slot ends 22:00, so only Thu 00-02 hits.
    const mid = await call<SoftConflictErrorBody>('POST', '/shifts', {
      ...asM,
      body: { shifts: [{ personId: e2.id, startTime: '2026-03-19T03:00:00Z', durationHours: 2 }] },
    });
    check(
      mid.status === 409 && mid.body.conflicts.some((x) => x.kind === 'unavailability' && x.dayOfWeek === 4),
      'midnight-crossing shift checked against next day',
      mid,
    );
  }

  // ------------------------------------------------------------------ conflicts/check
  {
    const r = await call<ConflictCheckResult>('POST', '/conflicts/check', {
      ...asE1,
      body: { personIds: [e1.id, e2.id], start: '2026-03-12T14:00:00Z', durationHours: 8 },
    });
    check(r.status === 200 && r.body.timeOff.length === 1 && r.body.timeOff[0].status === 'pending', 'conflicts/check includes pending by default', r);
    const r2 = await call<ConflictCheckResult>('POST', '/conflicts/check', {
      ...asM,
      body: { personIds: [e1.id], start: '2026-03-12T14:00:00Z', durationHours: 8, includePending: false },
    });
    check(r2.body.timeOff.length === 0, 'includePending false excludes pending', r2);
    const r3 = await call<ConflictCheckResult>('POST', '/conflicts/check', {
      ...asM,
      body: { personIds: [e2.id], start: '2026-03-11T21:00:00Z', durationHours: 2 },
    });
    check(r3.body.unavailability.length === 1 && r3.body.unavailability[0].startTime === '17:00', 'conflicts/check unavailability', r3);
  }

  // ------------------------------------------------------------------ tasks & role remap
  {
    const mgrToggle = await call('PATCH', `/shifts/${s1.id}/tasks`, { ...asM, body: { index: 0, done: true } });
    check(mgrToggle.status === 403, 'manager who does not own the shift cannot toggle', mgrToggle);
    const t0 = await call<Shift>('PATCH', `/shifts/${s1.id}/tasks`, { ...asE1, body: { index: 0, done: true } });
    const t1 = await call<Shift>('PATCH', `/shifts/${s1.id}/tasks`, { ...asE1, body: { index: 1, done: true } });
    check(t0.status === 200 && t1.body.tasksDone.join() === 'true,true,false', 'owner toggles tasks', t1);
    const tBad = await call('PATCH', `/shifts/${s1.id}/tasks`, { ...asE1, body: { index: 3, done: true } });
    check(tBad.status === 400, 'task index out of range -> 400', tBad);

    const patched = await call<Role>('PATCH', `/roles/${server.id}`, { ...asM, body: { tasks: ['C', 'B', 'D'], color: '#111111' } });
    check(patched.status === 200 && patched.body.tasks.join() === 'C,B,D' && patched.body.color === '#111111', 'PATCH role', patched);
    const [after] = await db.select().from(shifts).where(eq(shifts.id, s1.id));
    check(after.tasksDone.join() === 'false,true,false', 'tasksDone remapped by task name', after.tasksDone);
  }

  // ------------------------------------------------------------------ PATCH shift
  {
    await db.delete(notifications);
    // move (time change)
    const moved = await call<Shift>('PATCH', `/shifts/${s1.id}`, { ...asM, body: { startTime: '2026-03-05T15:00:00Z' } });
    check(moved.status === 200 && moved.body.startTime === '2026-03-05T15:00:00.000Z', 'PATCH moves shift', moved);
    const [n1] = await db.select().from(notifications).where(eq(notifications.personId, e1.id));
    check(n1?.body === 'Your shift on Mar 4 was moved to Thu, Mar 5, 10:00 AM' && n1.link === '/shifts?date=2026-03-05', 'moved notification copy', n1);

    // overlap on patch: move s2 (e2) onto e2's Mar 5 shift
    const ovp = await call<{ error: string }>('PATCH', `/shifts/${s2.id}`, { ...asM, body: { startTime: '2026-03-05T15:00:00Z' } });
    check(ovp.status === 409 && ovp.body.error === 'overlap', 'PATCH overlap -> 409', ovp);
    // self-exclusion: extend own shift
    const ext = await call<Shift>('PATCH', `/shifts/${s1.id}`, { ...asM, body: { durationHours: 9 } });
    check(ext.status === 200 && ext.body.durationHours === 9, 'PATCH excludes itself from overlap', ext);

    // role change resets tasks
    const rc = await call<Shift>('PATCH', `/shifts/${s1.id}`, { ...asM, body: { roleId: cook.id } });
    check(rc.status === 200 && rc.body.tasksDone.join() === 'false,false', 'role change resets tasksDone', rc);
    const rcSame = await call<Shift>('PATCH', `/shifts/${s1.id}`, { ...asM, body: { roleId: cook.id, description: 'x' } });
    check(rcSame.body.tasksDone.length === 2 && rcSame.body.description === 'x', 'same role keeps tasks; description edit', rcSame);
    const rcNull = await call<Shift>('PATCH', `/shifts/${s1.id}`, { ...asM, body: { roleId: null } });
    check(rcNull.body.roleId === null && rcNull.body.tasksDone.length === 0, 'clearing role -> []', rcNull);

    // soft conflict on move into approved time off
    const soft = await call<SoftConflictErrorBody>('PATCH', `/shifts/${s1.id}`, { ...asM, body: { startTime: '2026-03-10T23:00:00Z', durationHours: 1 } });
    check(soft.status === 409 && soft.body.error === 'time_off_conflict', 'PATCH soft conflict', soft);
    const softOk = await call<Shift>('PATCH', `/shifts/${s1.id}`, {
      ...asM,
      body: { startTime: '2026-03-10T23:00:00Z', durationHours: 1, overrideConflicts: true, silent: true },
    });
    check(softOk.status === 200, 'PATCH override', softOk);
    const descOnly = await call('PATCH', `/shifts/${s1.id}`, { ...asM, body: { description: 'still in time off' } });
    check(descOnly.status === 200, 'description-only edit skips soft conflict check', descOnly);

    // reassign
    await db.delete(notifications);
    const re = await call<Shift>('PATCH', `/shifts/${s2.id}`, { ...asM, body: { personId: m2.id } });
    check(re.status === 200 && re.body.personId === m2.id, 'reassign', re);
    const oldN = await db.select().from(notifications).where(eq(notifications.personId, e2.id));
    const newN = await db.select().from(notifications).where(eq(notifications.personId, m2.id));
    check(oldN[0]?.body === 'Your shift on Mar 4 was removed', 'reassign notifies old person', oldN);
    check(newN[0]?.body === 'You were scheduled Wed, Mar 4, 9:00 AM–1:00 PM', 'reassign notifies new person', newN);
    const badP = await call('PATCH', `/shifts/${s2.id}`, { ...asM, body: { durationHours: 0 } });
    check(badP.status === 400, 'PATCH invalid duration -> 400', badP);
  }

  // ------------------------------------------------------------------ delete / undo / bulk / clear week
  {
    await db.delete(notifications);
    const d = await call<Shift>('DELETE', `/shifts/${s2.id}`, { ...asM });
    check(d.status === 200 && d.body.id === s2.id, 'DELETE returns deleted shift', d);
    const dn = await db.select().from(notifications).where(eq(notifications.personId, m2.id));
    check(dn[0]?.body === 'Your shift on Mar 4 was removed', 'delete notification', dn);
    const d404 = await call('DELETE', `/shifts/${s2.id}`, { ...asM });
    check(d404.status === 404, 'DELETE missing -> 404', d404);

    // Undo: restore with original id + tasksDone, silent
    await db.delete(notifications);
    const restore = await call<CreateShiftsResult>('POST', '/shifts', {
      ...asM,
      body: {
        silent: true,
        overrideConflicts: true,
        shifts: [{ id: d.body.id, personId: d.body.personId, startTime: d.body.startTime, durationHours: d.body.durationHours, roleId: cook.id, tasksDone: [true] }],
      },
    });
    check(
      restore.status === 201 && restore.body.created[0].id === s2.id && restore.body.created[0].tasksDone.join() === 'true,false',
      'Undo restore keeps id and tasksDone',
      restore,
    );
    check((await db.select().from(notifications)).length === 0, 'silent create sends no notification');
    const dup = await call<CreateShiftsResult>('POST', '/shifts', {
      ...asM,
      body: { shifts: [{ id: s2.id, personId: e1.id, startTime: '2026-05-01T14:00:00Z', durationHours: 1 }] },
    });
    check(dup.status === 400, 'restoring an existing id -> 400', dup);
    const ds = await call('DELETE', `/shifts/${s2.id}?silent=1`, { ...asM });
    check(ds.status === 200 && (await db.select().from(notifications)).length === 0, 'DELETE ?silent=1 sends nothing', ds);

    // Bulk delete
    const mk = await call<CreateShiftsResult>('POST', '/shifts', {
      ...asM,
      body: {
        silent: true,
        shifts: [
          { personId: e1.id, startTime: '2026-04-06T14:00:00Z', durationHours: 2 },
          { personId: e1.id, startTime: '2026-04-07T14:00:00Z', durationHours: 2 },
          { personId: e2.id, startTime: '2026-04-08T14:00:00Z', durationHours: 2 },
          { personId: e2.id, startTime: '2026-04-13T14:00:00Z', durationHours: 2 },
        ],
      },
    });
    check(mk.status === 201 && mk.body.created.length === 4, 'fixture shifts for bulk ops', mk);
    const ids = mk.body.created.map((s) => s.id);
    const bd = await call<BulkDeleteShiftsResult>('POST', '/shifts/bulk-delete', { ...asM, body: { ids: [ids[0], ids[1], 'junk'] } });
    check(bd.status === 200 && bd.body.deleted.length === 2, 'bulk-delete', bd);
    const bdn = await db.select().from(notifications).where(eq(notifications.personId, e1.id));
    check(bdn.length === 1 && bdn[0].body === '2 of your shifts were removed (Apr 6, Apr 7)', 'bulk-delete summarizes per person', bdn);

    // GET range
    const g = await call<Shift[]>('GET', `/shifts?from=2026-04-06T04:00:00Z&to=2026-04-13T04:00:00Z`, { ...asE1 });
    check(g.status === 200 && g.body.length === 1 && g.body[0].id === ids[2], 'GET /shifts by start range', g);
    const gBad = await call('GET', '/shifts?from=garbage', { ...asE1 });
    check(gBad.status === 400, 'GET bad range -> 400', gBad);

    // Clear week (Mon Apr 6 00:00 NY = 04:00Z)
    const cw = await call<ClearWeekResult>('POST', '/shifts/clear-week', { ...asM, body: { weekStart: '2026-04-06T04:00:00Z' } });
    check(cw.status === 200 && cw.body.deleted.length === 1 && cw.body.deleted[0].id === ids[2], 'clear-week only that week', cw);
    const remain = await db.select().from(shifts).where(eq(shifts.id, ids[3]));
    check(remain.length === 1, 'next week untouched');
    const cwEmp = await call('POST', '/shifts/clear-week', { ...asE1, body: { weekStart: '2026-04-06T04:00:00Z' } });
    check(cwEmp.status === 403, 'employee cannot clear week', cwEmp);
  }

  // ------------------------------------------------------------------ delete role
  {
    const [cookShift] = await db
      .insert(shifts)
      .values({ personId: e2.id, startTime: new Date('2026-06-01T14:00:00Z'), durationHours: '3', roleId: cook.id, tasksDone: [true, false] })
      .returning();
    const dr = await call('DELETE', `/roles/${cook.id}`, { ...asM });
    check(dr.status === 200, 'DELETE role', dr);
    const [cs] = await db.select().from(shifts).where(eq(shifts.id, cookShift.id));
    check(cs.roleId === null && cs.tasksDone.length === 0, 'role delete clears shift role + tasks', cs);
    const links = await db.select().from(personRoles).where(eq(personRoles.roleId, cook.id));
    check(links.length === 0, 'role delete cascades person_roles');
    const [preset] = await db.select().from(presetTemplate);
    check(preset.data.shifts[0].roles.length === 1 && preset.data.shifts[0].roles[0].roleId === server.id, 'preset requirements for role dropped', preset.data);
    const dr404 = await call('DELETE', `/roles/${cook.id}`, { ...asM });
    check(dr404.status === 404, 'DELETE missing role -> 404', dr404);
  }

  console.log(`\n${passes} passed, ${failures} failed`);
  if (failures > 0) process.exit(1);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
