// Smoke test for time off, unavailability, swaps, notifications and badges.
// Run: npx tsx server/dev/tests/requests.test.ts
import { eq } from 'drizzle-orm';
import { setupTestApp } from '../testApp.js';
import {
  conversationMembers,
  conversations,
  messages,
  notifications,
  people,
  shifts,
  swapRequests,
} from '../../db/schema.js';
import { fmt } from '../../lib/time.js';
import type {
  AppNotification,
  Badges,
  OkResult,
  SwapRequest,
  TimeOffRequest,
  Unavailability,
} from '../../../shared/types.js';

const TZ = 'America/Denver';
let passed = 0;
function check(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  passed++;
}
type Err = { error: string; message: string };

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** A future instant at :00 so formatting is stable. */
function future(days: number, hourOffset = 0): Date {
  const d = new Date(Date.now() + days * DAY + hourOffset * HOUR);
  d.setUTCMinutes(0, 0, 0);
  return d;
}

async function main() {
  const { call, db } = await setupTestApp();

  const [mgr1, mgr2, emp1, emp2, emp3] = await db
    .insert(people)
    .values([
      { name: 'Alex Rivera', isManager: true },
      { name: 'Jordan Lee', isManager: true },
      { name: 'Sam Carter' },
      { name: 'Riley Brooks' },
      { name: 'Casey Kim' },
    ])
    .returning();

  const notesFor = async (personId: string) =>
    (await call<AppNotification[]>('GET', '/notifications', { personId, tz: TZ })).body;
  const badgesFor = async (personId: string) => (await call<Badges>('GET', '/badges', { personId, tz: TZ })).body;

  // -------------------------------------------------------------------------
  // Time off
  // -------------------------------------------------------------------------
  {
    const s = future(3);
    const e = future(5);
    let r = await call<TimeOffRequest>('POST', '/time-off', {
      personId: emp1.id,
      tz: TZ,
      body: { startTime: s.toISOString(), endTime: e.toISOString(), reason: '  Vacation  ' },
    });
    check(r.status === 201, `create time off 201 (got ${r.status} ${JSON.stringify(r.body)})`);
    const req1 = r.body;
    check(req1.status === 'pending' && req1.reason === 'Vacation' && req1.personId === emp1.id, 'time off fields');

    for (const m of [mgr1, mgr2]) {
      const n = (await notesFor(m.id))[0];
      check(n?.type === 'time_off_requested', 'manager notified of time off');
      check(n.title === '📅 New Time-Off Request', 'time off title');
      check(
        n.body === `Sam Carter requested time off from ${fmt.dateTime(s, TZ)} to ${fmt.dateTime(e, TZ)}`,
        `time off body: ${n.body}`,
      );
      check(n.link === '/timeoff', 'time off link');
    }
    check((await notesFor(emp2.id)).length === 0, 'employees not notified of others time off');

    const bad = async (body: object, personId = emp1.id) =>
      call<Err>('POST', '/time-off', { personId, tz: TZ, body });
    let er = await bad({ startTime: e.toISOString(), endTime: s.toISOString() });
    check(er.status === 400 && er.body.message === 'End date/time must be after start date/time', 'end after start');
    er = await bad({ startTime: new Date(Date.now() - DAY).toISOString(), endTime: future(1).toISOString() });
    check(er.status === 400 && er.body.message === 'Cannot request time off for past dates/times', 'past start');
    // touching the pending range counts as overlapping
    er = await bad({ startTime: e.toISOString(), endTime: future(6).toISOString() });
    check(
      er.status === 400 &&
        er.body.message === 'You already have a pending time off request that overlaps with this time period',
      'touching pending overlap',
    );
    er = await bad({ startTime: future(10).toISOString(), endTime: future(11).toISOString(), personId: emp2.id });
    check(er.status === 403, 'employee cannot create for others');

    r = await call<TimeOffRequest>('POST', '/time-off', {
      personId: mgr1.id,
      tz: TZ,
      body: { startTime: future(3).toISOString(), endTime: future(4).toISOString(), personId: emp2.id },
    });
    check(r.status === 201 && r.body.personId === emp2.id && r.body.reason === null, 'manager creates for emp2');
    const req2 = r.body;

    let list = await call<TimeOffRequest[]>('GET', '/time-off', { personId: emp1.id });
    check(list.body.length === 1 && list.body[0].id === req1.id, 'employee sees own time off only');
    list = await call<TimeOffRequest[]>('GET', '/time-off', { personId: mgr2.id });
    check(list.body.length === 2 && list.body[0].id === req2.id, 'manager sees all, newest first');

    er = await call<Err>('POST', `/time-off/${req1.id}/decide`, { personId: emp1.id, body: { action: 'approve' } });
    check(er.status === 403, 'employee cannot decide');
    er = await call<Err>('POST', `/time-off/${req1.id}/decide`, {
      personId: mgr1.id,
      body: { action: 'approve', message: 'x'.repeat(501) },
    });
    check(er.status === 400, 'message > 500 rejected');
    er = await call<Err>('POST', `/time-off/${req1.id}/decide`, { personId: mgr1.id, body: { action: 'maybe' } });
    check(er.status === 400, 'bad action rejected');

    r = await call<TimeOffRequest>('POST', `/time-off/${req1.id}/decide`, {
      personId: mgr1.id,
      tz: TZ,
      body: { action: 'approve', message: 'Enjoy!' },
    });
    check(r.status === 200 && r.body.status === 'approved', 'approved');
    check(r.body.managerMessage === 'Enjoy!' && r.body.decidedBy === mgr1.id, 'manager message + decidedBy');
    let n = (await notesFor(emp1.id))[0];
    check(n.type === 'time_off_decided' && n.title === '✅ Time-Off Approved', 'approved title');
    check(
      n.body === `Your time-off request (${fmt.date(s, TZ)} - ${fmt.date(e, TZ)}) was approved\nMessage: Enjoy!`,
      `approved body: ${JSON.stringify(n.body)}`,
    );
    er = await call<Err>('POST', `/time-off/${req1.id}/decide`, { personId: mgr1.id, body: { action: 'deny' } });
    check(er.status === 400, 'cannot decide twice');

    r = await call<TimeOffRequest>('POST', `/time-off/${req2.id}/decide`, {
      personId: mgr2.id,
      tz: TZ,
      body: { action: 'deny', message: '   ' },
    });
    check(r.body.status === 'denied' && r.body.managerMessage === null, 'denied, blank message -> null');
    n = (await notesFor(emp2.id))[0];
    check(n.title === '❌ Time-Off Denied' && !n.body.includes('Message:') && n.body.endsWith('was denied'), 'denied note');

    er = await bad({ startTime: future(4).toISOString(), endTime: future(7).toISOString() });
    check(
      er.status === 400 && er.body.message === 'You already have approved time off that overlaps with this time period',
      'approved overlap',
    );
    // denied requests do not block
    const ok = await call<TimeOffRequest>('POST', '/time-off', {
      personId: emp2.id,
      body: { startTime: future(3).toISOString(), endTime: future(4).toISOString() },
    });
    check(ok.status === 201, 'denied request does not block a new one');

    er = await call<Err>('DELETE', `/time-off/${req1.id}`, { personId: emp2.id });
    check(er.status === 403, 'cannot delete others time off');
    const del = await call<OkResult>('DELETE', `/time-off/${req1.id}`, { personId: emp1.id });
    check(del.status === 200 && del.body.ok, 'employee deletes own approved request');
    const del2 = await call<OkResult>('DELETE', `/time-off/${ok.body.id}`, { personId: mgr1.id });
    check(del2.status === 200, 'manager deletes any request');
    er = await call<Err>('DELETE', `/time-off/${req1.id}`, { personId: emp1.id });
    check(er.status === 404, 'deleted request 404');
  }

  // -------------------------------------------------------------------------
  // Unavailability
  // -------------------------------------------------------------------------
  {
    let r = await call<Unavailability[]>('POST', '/unavailability', {
      personId: emp1.id,
      body: { personId: emp1.id, daysOfWeek: [3, 1], startTime: '09:00', endTime: '17:00', reason: 'Class' },
    });
    check(r.status === 201 && r.body.length === 2, `unavail created 2 (got ${r.status} ${JSON.stringify(r.body)})`);
    check(r.body[0].dayOfWeek === 1 && r.body[0].startTime === '09:00' && r.body[0].endTime === '17:00', 'HH:MM out');
    check(r.body.every((u) => !u.createdByManager && u.reason === 'Class'), 'createdByManager false for employee');
    const first = r.body[0];

    r = await call<Unavailability[]>('POST', '/unavailability', {
      personId: emp1.id,
      body: { personId: emp1.id, daysOfWeek: [1, 3, 5], startTime: '09:00', endTime: '17:00' },
    });
    check(r.status === 201 && r.body.length === 1 && r.body[0].dayOfWeek === 5, 'duplicates skipped');

    const bad = async (body: object, personId = emp1.id) =>
      call<Err>('POST', '/unavailability', { personId, body: { personId: emp1.id, ...body } });
    check((await bad({ daysOfWeek: [1], startTime: '9:00', endTime: '17:00' })).status === 400, 'bad HH:MM');
    check((await bad({ daysOfWeek: [1], startTime: '17:00', endTime: '09:00' })).status === 400, 'start < end');
    check((await bad({ daysOfWeek: [1], startTime: '09:00', endTime: '09:00' })).status === 400, 'equal times');
    check((await bad({ daysOfWeek: [7], startTime: '09:00', endTime: '10:00' })).status === 400, 'day 7');
    check((await bad({ daysOfWeek: [], startTime: '09:00', endTime: '10:00' })).status === 400, 'no days');
    check((await bad({ daysOfWeek: [1], startTime: '09:00', endTime: '10:00' }, emp2.id)).status === 403, 'not self');

    r = await call<Unavailability[]>('POST', '/unavailability', {
      personId: mgr1.id,
      body: { personId: emp2.id, daysOfWeek: [0], startTime: '00:00', endTime: '23:59', reason: 'Church' },
    });
    check(r.status === 201 && r.body[0].createdByManager && r.body[0].personId === emp2.id, 'manager creates for emp2');
    const emp2Row = r.body[0];

    let list = await call<Unavailability[]>('GET', `/unavailability?personId=${emp1.id}`);
    check(list.status === 200 && list.body.length === 3, 'filter by person (no X-Person-Id needed)');
    list = await call<Unavailability[]>('GET', '/unavailability');
    check(list.body.length === 4, 'all unavailability');

    let er = await call<Err>('PATCH', `/unavailability/${first.id}`, { personId: emp2.id, body: { reason: 'x' } });
    check(er.status === 403, 'cannot edit others');
    const p = await call<Unavailability>('PATCH', `/unavailability/${first.id}`, {
      personId: emp1.id,
      body: { startTime: '10:30', reason: '' },
    });
    check(p.status === 200 && p.body.startTime === '10:30' && p.body.endTime === '17:00' && p.body.reason === null, 'patch');
    er = await call<Err>('PATCH', `/unavailability/${first.id}`, { personId: emp1.id, body: { endTime: '10:00' } });
    check(er.status === 400, 'patch keeps start < end');
    // make Wednesday's row identical to Monday's after moving Monday to Wednesday? Same day only: create a twin.
    await call('POST', '/unavailability', {
      personId: emp1.id,
      body: { personId: emp1.id, daysOfWeek: [1], startTime: '12:00', endTime: '13:00' },
    });
    er = await call<Err>('PATCH', `/unavailability/${first.id}`, {
      personId: emp1.id,
      body: { startTime: '12:00', endTime: '13:00' },
    });
    check(er.status === 409 && er.body.error === 'duplicate', 'patch to duplicate -> 409');

    const d = await call<OkResult>('DELETE', `/unavailability/${emp2Row.id}`, { personId: mgr2.id });
    check(d.status === 200, 'manager deletes');
    er = await call<Err>('DELETE', `/unavailability/${first.id}`, { personId: emp2.id });
    check(er.status === 403, 'employee cannot delete others');
    check((await call('DELETE', `/unavailability/${first.id}`, { personId: emp1.id })).status === 200, 'owner deletes');
  }

  // -------------------------------------------------------------------------
  // Swaps
  // -------------------------------------------------------------------------
  {
    const mk = async (personId: string, start: Date, hours = 8, description: string | null = 'Lunch') =>
      (await db.insert(shifts).values({ personId, startTime: start, durationHours: String(hours), description }).returning())[0];
    const shiftA = await mk(emp1.id, future(2));
    const shiftB = await mk(emp1.id, future(8));
    const shiftC = await mk(emp1.id, future(9), 4, null);
    const shiftD = await mk(emp1.id, future(10));
    const shiftE = await mk(emp1.id, future(11));
    const past = await mk(emp1.id, new Date(Date.now() - 2 * DAY));
    await db.delete(notifications);

    let r = await call<SwapRequest>('POST', '/swaps', {
      personId: emp1.id,
      tz: TZ,
      body: { shiftId: shiftA.id, toPersonId: emp2.id },
    });
    check(r.status === 201 && r.body.status === 'employee_pending', `swap created (${r.status} ${JSON.stringify(r.body)})`);
    check(r.body.shift.id === shiftA.id && r.body.shift.durationHours === 8, 'swap includes shift');
    const sA2 = r.body;
    let n = (await notesFor(emp2.id))[0];
    check(n.type === 'swap_requested' && n.title === '🔄 Shift Swap Request', 'swap request note');
    check(n.body === `Sam Carter wants to give you their shift on ${fmt.dateTime(shiftA.startTime, TZ)}`, `body ${n.body}`);
    check(n.link === '/swaps', 'swap link');
    check((await notesFor(mgr1.id)).length === 0, 'managers not notified on employee_pending create');

    let er = await call<Err>('POST', '/swaps', { personId: emp1.id, body: { shiftId: shiftA.id, toPersonId: emp2.id } });
    check(
      er.status === 400 && er.body.message === 'You already have a pending swap request with this employee for this shift',
      'duplicate guard',
    );
    r = await call<SwapRequest>('POST', '/swaps', { personId: emp1.id, body: { shiftId: shiftA.id, toPersonId: emp3.id } });
    check(r.status === 201, 'offer same shift to second coworker');
    const sA3 = r.body;
    er = await call<Err>('POST', '/swaps', { personId: emp2.id, body: { shiftId: shiftA.id, toPersonId: emp3.id } });
    check(er.status === 403, 'must own shift');
    er = await call<Err>('POST', '/swaps', { personId: emp1.id, body: { shiftId: shiftA.id, toPersonId: emp1.id } });
    check(er.status === 400, 'cannot target self');
    er = await call<Err>('POST', '/swaps', { personId: emp1.id, body: { shiftId: past.id, toPersonId: emp2.id } });
    check(er.status === 400, 'ended shift rejected');

    let list = await call<SwapRequest[]>('GET', '/swaps', { personId: emp3.id });
    check(list.body.length === 1 && list.body[0].id === sA3.id, 'employee sees own swaps');
    list = await call<SwapRequest[]>('GET', '/swaps', { personId: mgr1.id });
    check(list.body.length === 2 && list.body[0].id === sA3.id, 'manager sees all newest first');
    check((await badgesFor(emp2.id)).incomingSwaps === 1, 'incoming swap badge');

    er = await call<Err>('POST', `/swaps/${sA2.id}/accept`, { personId: emp3.id });
    check(er.status === 403, 'only target accepts');
    r = await call<SwapRequest>('POST', `/swaps/${sA2.id}/accept`, { personId: emp2.id, tz: TZ });
    check(r.status === 200 && r.body.status === 'pending', 'accepted -> pending');
    const gone = await db.select().from(swapRequests).where(eq(swapRequests.id, sA3.id));
    check(gone.length === 0, 'first accept wins: other employee_pending deleted');
    n = (await notesFor(emp1.id))[0];
    const whenA = fmt.dateTime(shiftA.startTime, TZ);
    check(n.type === 'swap_accepted' && n.title === '🔄 Swap Awaiting Approval', 'requester accepted note');
    check(n.body === `Riley Brooks accepted your shift on ${whenA}; waiting for manager approval`, `body ${n.body}`);
    for (const m of [mgr1, mgr2]) {
      const mn = (await notesFor(m.id))[0];
      check(
        mn.title === '🔄 Swap Awaiting Approval' &&
          mn.body === `Sam Carter wants to swap their shift (Lunch) on ${whenA} with Riley Brooks`,
        `manager awaiting note: ${mn.body}`,
      );
    }
    check((await badgesFor(mgr1.id)).pendingSwaps === 1, 'manager pendingSwaps badge');
    check((await badgesFor(emp1.id)).pendingSwaps === 0, 'employee pendingSwaps 0');

    er = await call<Err>('POST', `/swaps/${sA2.id}/cancel`, { personId: emp2.id });
    check(er.status === 403, 'only requester cancels');
    er = await call<Err>('POST', `/swaps/${sA2.id}/decide`, { personId: emp1.id, body: { action: 'approve' } });
    check(er.status === 403, 'employee cannot decide swap');

    // overlap blocks approval and leaves everything unchanged
    const blocker = await mk(emp2.id, new Date(shiftA.startTime.getTime() + 2 * HOUR), 2);
    er = await call<Err>('POST', `/swaps/${sA2.id}/decide`, { personId: mgr1.id, body: { action: 'approve' } });
    check(er.status === 409 && er.body.error === 'overlap', 'overlap blocks approval');
    check(er.body.message === 'Riley Brooks is already scheduled during this time.', 'overlap message');
    let shiftNow = (await db.select().from(shifts).where(eq(shifts.id, shiftA.id)))[0];
    check(shiftNow.personId === emp1.id, 'shift unchanged after failed approval');
    const swapNow = (await db.select().from(swapRequests).where(eq(swapRequests.id, sA2.id)))[0];
    check(swapNow.status === 'pending', 'swap still pending after failed approval');
    await db.delete(shifts).where(eq(shifts.id, blocker.id));

    await db.delete(notifications);
    r = await call<SwapRequest>('POST', `/swaps/${sA2.id}/decide`, {
      personId: mgr1.id,
      tz: TZ,
      body: { action: 'approve', message: 'Thanks' },
    });
    check(r.status === 200 && r.body.status === 'approved' && r.body.managerMessage === 'Thanks', 'approved swap');
    check(r.body.shift.personId === emp2.id, 'response shift reassigned');
    shiftNow = (await db.select().from(shifts).where(eq(shifts.id, shiftA.id)))[0];
    check(shiftNow.personId === emp2.id, 'shift reassigned in db');
    for (const pid of [emp1.id, emp2.id]) {
      const dn = (await notesFor(pid))[0];
      check(dn.type === 'swap_decided' && dn.title === '✅ Shift Swap Approved', 'decided title');
      check(dn.body === `Your shift swap request (${whenA}) was approved\nMessage: Thanks`, `decided body ${dn.body}`);
    }
    er = await call<Err>('POST', `/swaps/${sA2.id}/decide`, { personId: mgr1.id, body: { action: 'deny' } });
    check(er.status === 400, 'cannot decide approved swap');
    er = await call<Err>('POST', `/swaps/${sA2.id}/cancel`, { personId: emp1.id });
    check(er.status === 400, 'cannot cancel approved swap');

    // deny path
    r = await call<SwapRequest>('POST', '/swaps', { personId: emp1.id, body: { shiftId: shiftB.id, toPersonId: emp3.id } });
    await call('POST', `/swaps/${r.body.id}/accept`, { personId: emp3.id });
    await db.delete(notifications);
    const denied = await call<SwapRequest>('POST', `/swaps/${r.body.id}/decide`, {
      personId: mgr2.id,
      tz: TZ,
      body: { action: 'deny' },
    });
    check(denied.body.status === 'denied' && denied.body.shift.personId === emp1.id, 'denied keeps shift');
    n = (await notesFor(emp3.id))[0];
    check(
      n.title === '❌ Shift Swap Denied' && n.body === `Your shift swap request (${fmt.dateTime(shiftB.startTime, TZ)}) was denied`,
      `denied note ${n.body}`,
    );

    // decline path
    r = await call<SwapRequest>('POST', '/swaps', { personId: emp1.id, body: { shiftId: shiftC.id, toPersonId: emp2.id } });
    er = await call<Err>('POST', `/swaps/${r.body.id}/decline`, { personId: emp1.id });
    check(er.status === 403, 'only target declines');
    const dec = await call<OkResult>('POST', `/swaps/${r.body.id}/decline`, { personId: emp2.id, tz: TZ });
    check(dec.status === 200 && dec.body.ok, 'declined');
    check((await db.select().from(swapRequests).where(eq(swapRequests.id, r.body.id))).length === 0, 'decline deletes');
    n = (await notesFor(emp1.id))[0];
    check(
      n.type === 'swap_declined' && n.title === 'Swap Declined' &&
        n.body === `Riley Brooks declined your swap request for ${fmt.dateTime(shiftC.startTime, TZ)}`,
      `declined note ${n.body}`,
    );

    // cancel path
    r = await call<SwapRequest>('POST', '/swaps', { personId: emp1.id, body: { shiftId: shiftC.id, toPersonId: emp3.id } });
    const can = await call<OkResult>('POST', `/swaps/${r.body.id}/cancel`, { personId: emp1.id });
    check(can.status === 200 && (await db.select().from(swapRequests).where(eq(swapRequests.id, r.body.id))).length === 0, 'cancel');

    // target is a manager -> starts at pending; other managers notified
    await db.delete(notifications);
    r = await call<SwapRequest>('POST', '/swaps', { personId: emp1.id, tz: TZ, body: { shiftId: shiftD.id, toPersonId: mgr1.id } });
    check(r.status === 201 && r.body.status === 'pending', 'manager target -> pending');
    check((await notesFor(mgr1.id))[0]?.title === '🔄 Shift Swap Request', 'target manager gets request note');
    n = (await notesFor(mgr2.id))[0];
    check(
      n?.title === '🔄 Swap Awaiting Approval' &&
        n.body === `Sam Carter wants to swap their shift (Lunch) on ${fmt.dateTime(shiftD.startTime, TZ)} with Alex Rivera`,
      `other manager awaiting note ${n?.body}`,
    );

    // accept-and-approve (manager is target of an employee_pending request, e.g. promoted later)
    const [ea] = await db
      .insert(swapRequests)
      .values([
        { shiftId: shiftE.id, fromPersonId: emp1.id, toPersonId: mgr2.id, status: 'employee_pending' },
        { shiftId: shiftE.id, fromPersonId: emp1.id, toPersonId: emp3.id, status: 'employee_pending' },
      ])
      .returning();
    er = await call<Err>('POST', `/swaps/${ea.id}/accept-and-approve`, { personId: mgr1.id });
    check(er.status === 403, 'only target manager can accept-and-approve');
    await db.delete(notifications);
    const aa = await call<SwapRequest>('POST', `/swaps/${ea.id}/accept-and-approve`, { personId: mgr2.id, tz: TZ, body: {} });
    check(aa.status === 200 && aa.body.status === 'approved' && aa.body.shift.personId === mgr2.id, `accept-and-approve ${JSON.stringify(aa.body)}`);
    const restE = await db.select().from(swapRequests).where(eq(swapRequests.shiftId, shiftE.id));
    check(restE.length === 1 && restE[0].id === ea.id, 'other employee_pending deleted on accept-and-approve');
    check((await notesFor(emp1.id))[0]?.title === '✅ Shift Swap Approved', 'requester notified on accept-and-approve');

    // deleted shift cascades its swaps
    r = await call<SwapRequest>('POST', '/swaps', { personId: emp1.id, body: { shiftId: shiftC.id, toPersonId: emp2.id } });
    await db.delete(shifts).where(eq(shifts.id, shiftC.id));
    er = await call<Err>('POST', `/swaps/${r.body.id}/accept`, { personId: emp2.id });
    check(er.status === 404, 'swap of deleted shift 404');
    er = await call<Err>('POST', '/swaps/not-a-uuid/accept', { personId: emp2.id });
    check(er.status === 404, 'bad id 404');
  }

  // -------------------------------------------------------------------------
  // Notifications + badges
  // -------------------------------------------------------------------------
  {
    await db.insert(notifications).values([
      { personId: emp3.id, type: 'schedule_updated', title: 'Old', body: 'a', createdAt: new Date(Date.now() - HOUR) },
      { personId: emp3.id, type: 'schedule_updated', title: 'New', body: 'b' },
    ]);
    let list = await notesFor(emp3.id);
    check(list[0].title === 'New', 'notifications newest first');
    const unread0 = (await badgesFor(emp3.id)).unreadNotifications;
    check(unread0 === list.filter((x) => !x.readAt).length && unread0 >= 2, 'unread notification badge');
    let er = await call<Err>('POST', `/notifications/${list[0].id}/read`, { personId: emp1.id });
    check(er.status === 404, "cannot read someone else's notification");
    const rd = await call<OkResult>('POST', `/notifications/${list[0].id}/read`, { personId: emp3.id });
    check(rd.status === 200, 'mark read');
    list = await notesFor(emp3.id);
    check(list[0].readAt !== null, 'readAt set');
    check((await badgesFor(emp3.id)).unreadNotifications === unread0 - 1, 'badge decremented');
    await call('POST', '/notifications/read-all', { personId: emp3.id });
    check((await badgesFor(emp3.id)).unreadNotifications === 0, 'read-all');
    er = await call<Err>('GET', '/notifications');
    check(er.status === 401, 'needs a person');

    // unread messages
    const [conv] = await db.insert(conversations).values({ type: 'group', name: 'Kitchen' }).returning();
    const lastRead = new Date(Date.now() - 10 * 60_000);
    await db.insert(conversationMembers).values([
      { conversationId: conv.id, personId: emp1.id, lastReadAt: lastRead },
      { conversationId: conv.id, personId: emp2.id, lastReadAt: new Date(Date.now() + 60_000) },
    ]);
    await db.insert(messages).values([
      { conversationId: conv.id, senderId: emp2.id, content: 'before', createdAt: new Date(Date.now() - 20 * 60_000) },
      { conversationId: conv.id, senderId: emp2.id, content: 'hi' },
      { conversationId: conv.id, senderId: emp1.id, content: 'mine' },
      { conversationId: conv.id, senderId: null, content: 'former member' },
    ]);
    // a conversation emp1 is not in must not count
    const [other] = await db.insert(conversations).values({ type: 'direct' }).returning();
    await db.insert(conversationMembers).values([{ conversationId: other.id, personId: emp3.id, lastReadAt: lastRead }]);
    await db.insert(messages).values([{ conversationId: other.id, senderId: emp2.id, content: 'x' }]);

    const b = await badgesFor(emp1.id);
    check(b.unreadMessages === 2, `unread messages counts others + null sender (got ${b.unreadMessages})`);
    check((await badgesFor(emp2.id)).unreadMessages === 0, 'up-to-date member has 0');
    await call('POST', '/time-off', {
      personId: emp3.id,
      body: { startTime: future(20).toISOString(), endTime: future(21).toISOString() },
    });
    const mb = await badgesFor(mgr1.id);
    check(typeof mb.pendingTimeOff === 'number' && mb.pendingTimeOff === 1, `manager pendingTimeOff (${mb.pendingTimeOff})`);
    check((await badgesFor(emp1.id)).pendingTimeOff === 0, 'employee pendingTimeOff 0');
  }

  console.log(`requests.test.ts: all ${passed} checks passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
