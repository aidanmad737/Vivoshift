// Demo seed (spec section 10). Idempotent: TRUNCATEs every table, then reseeds inside one transaction.
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { Db, DbOrTx } from '../db/client.js';
import {
  conversationMembers,
  conversations,
  messages,
  notifications,
  organization,
  people,
  personRoles,
  presetTemplate,
  roles,
  shifts,
  swapRequests,
  timeOffRequests,
  unavailability,
} from '../db/schema.js';
import type { NotificationType, PresetShift } from '../../shared/types.js';
import { findSoftConflicts } from '../lib/conflicts.js';
import { addDays, commitScheduleTx, previewSchedule, sortPresetShifts, weekBounds, localInstant } from '../lib/scheduler.js';
import { dayjs, fmt, isValidTz, overlaps, endFrom } from '../lib/time.js';

export const ALL_TABLES = [
  'organization',
  'people',
  'roles',
  'person_roles',
  'shifts',
  'time_off_requests',
  'unavailability',
  'swap_requests',
  'preset_template',
  'conversations',
  'conversation_members',
  'messages',
  'notifications',
] as const;

/** TRUNCATE every table and reset identities (roles.id serial). */
export async function truncateAll(db: DbOrTx): Promise<void> {
  await db.execute(sql.raw(`TRUNCATE TABLE ${ALL_TABLES.join(', ')} RESTART IDENTITY CASCADE`));
}

export interface SeedSummary {
  tz: string;
  organization: string;
  roles: number;
  people: number;
  managers: number;
  presetShifts: number;
  weeks: { weekOf: string; shifts: number; conflicts: string[] }[];
  shifts: number;
  unavailability: number;
  timeOff: number;
  swaps: number;
  conversations: number;
  messages: number;
  notifications: number;
}

export function defaultSeedTz(): string {
  const env = process.env.SEED_TZ;
  if (env && isValidTz(env)) return env;
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

const ROLES: { name: string; color: string; tasks: string[] }[] = [
  { name: 'Manager', color: '#8B5CF6', tasks: ['Open store', 'Count drawer', 'Close out'] },
  { name: 'Server', color: '#3B82F6', tasks: ['Set tables', 'Take orders', 'Clean section'] },
  { name: 'Cook', color: '#EF4444', tasks: ['Prep line', 'Cook orders', 'Clean grill'] },
  { name: 'Cashier', color: '#10B981', tasks: ['Open register', 'Handle payments', 'Balance drawer'] },
  { name: 'Prep Cook', color: '#F59E0B', tasks: ['Chop vegetables', 'Portion proteins', 'Label containers'] },
  { name: 'Dishwasher', color: '#6366F1', tasks: ['Run dish machine', 'Restock plates', 'Mop kitchen'] },
];

type Key =
  | 'alex'
  | 'jordan'
  | 'sam'
  | 'maria'
  | 'chris'
  | 'taylor'
  | 'jamie'
  | 'morgan'
  | 'riley'
  | 'casey'
  | 'devon';

// Managers first (Alex Rivera is "the first manager"), then 9 employees. Every role is covered at least twice.
const PEOPLE: { key: Key; name: string; manager: boolean; roles: string[] }[] = [
  { key: 'alex', name: 'Alex Rivera', manager: true, roles: ['Manager'] },
  { key: 'jordan', name: 'Jordan Lee', manager: true, roles: ['Manager', 'Server'] },
  { key: 'sam', name: 'Sam Patel', manager: false, roles: ['Server', 'Cashier'] },
  { key: 'maria', name: 'Maria Garcia', manager: false, roles: ['Server'] },
  { key: 'chris', name: 'Chris Johnson', manager: false, roles: ['Cook', 'Prep Cook'] },
  { key: 'taylor', name: 'Taylor Kim', manager: false, roles: ['Cook'] },
  { key: 'jamie', name: 'Jamie Nguyen', manager: false, roles: ['Cashier', 'Server'] },
  { key: 'morgan', name: 'Morgan Davis', manager: false, roles: ['Dishwasher', 'Prep Cook'] },
  { key: 'riley', name: 'Riley Thompson', manager: false, roles: ['Dishwasher', 'Cook'] },
  { key: 'casey', name: 'Casey Brown', manager: false, roles: ['Server', 'Dishwasher'] },
  { key: 'devon', name: 'Devon Martinez', manager: false, roles: ['Prep Cook', 'Cashier'] },
];

/** Mon–Sun Lunch + Dinner (+1 Server Fri/Sat dinner) and a weekday Prep block. */
function buildPreset(roleId: (name: string) => number): PresetShift[] {
  const list: PresetShift[] = [];
  for (const dow of [1, 2, 3, 4, 5, 6, 0]) {
    if (dow >= 1 && dow <= 5) {
      list.push({
        id: randomUUID(),
        dayOfWeek: dow,
        startTime: '07:00',
        endTime: '11:00',
        durationHours: 4,
        description: 'Prep',
        roles: [{ roleId: roleId('Prep Cook'), count: 1 }],
      });
    }
    list.push({
      id: randomUUID(),
      dayOfWeek: dow,
      startTime: '10:00',
      endTime: '16:00',
      durationHours: 6,
      description: 'Lunch',
      roles: [
        { roleId: roleId('Server'), count: 2 },
        { roleId: roleId('Cook'), count: 1 },
        { roleId: roleId('Cashier'), count: 1 },
        { roleId: roleId('Dishwasher'), count: 1 },
      ],
    });
    list.push({
      id: randomUUID(),
      dayOfWeek: dow,
      startTime: '16:00',
      endTime: '22:00',
      durationHours: 6,
      description: 'Dinner',
      roles: [
        { roleId: roleId('Server'), count: dow === 5 || dow === 6 ? 4 : 3 },
        { roleId: roleId('Cook'), count: 2 },
        { roleId: roleId('Cashier'), count: 1 },
        { roleId: roleId('Dishwasher'), count: 1 },
      ],
    });
  }
  return sortPresetShifts(list);
}

/**
 * Truncates everything and reseeds the demo organization.
 * opts.tz: timezone used for local weeks/times (default SEED_TZ or the machine's zone).
 * opts.now: the "current" instant (default new Date()).
 */
export async function runSeed(db: Db, opts: { now?: Date; tz?: string } = {}): Promise<SeedSummary> {
  const zone = opts.tz && isValidTz(opts.tz) ? opts.tz : defaultSeedTz();
  const now = opts.now ?? new Date();
  return db.transaction((tx) => seedInTx(tx, zone, now));
}

async function seedInTx(tx: DbOrTx, zone: string, now: Date): Promise<SeedSummary> {
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000);
  const daysAgo = (d: number) => hoursAgo(d * 24);
  const at = (date: string, hhmm: string) => localInstant(date, hhmm, zone);

  // The seed can run with a simulated clock (tests); tell the database triggers the same "now"
  // (transaction-local; read by the past-shift check in migration 0001_db_enforcement).
  await tx.execute(sql`select set_config('vivoshift.now', ${now.toISOString()}, true)`);
  await truncateAll(tx);

  // Organization
  await tx.insert(organization).values({ name: 'Demo Bistro', createdAt: daysAgo(120) });

  // Roles
  const roleRows = await tx
    .insert(roles)
    .values(ROLES.map((r) => ({ ...r, createdAt: daysAgo(120), updatedAt: daysAgo(120) })))
    .returning();
  const roleByName = new Map(roleRows.map((r) => [r.name, r]));
  const roleId = (name: string) => {
    const r = roleByName.get(name);
    if (!r) throw new Error(`Seed role missing: ${name}`);
    return r.id;
  };

  // People (inserted one by one so creation order is stable: managers first)
  const id = {} as Record<Key, string>;
  const nameOf = new Map<string, string>();
  for (const [i, p] of PEOPLE.entries()) {
    const first = p.name.split(' ')[0].toLowerCase();
    const [row] = await tx
      .insert(people)
      .values({ name: p.name, email: `${first}@demobistro.test`, isManager: p.manager, createdAt: daysAgo(90 - i) })
      .returning();
    id[p.key] = row.id;
    nameOf.set(row.id, row.name);
  }
  await tx.insert(personRoles).values(PEOPLE.flatMap((p) => p.roles.map((r) => ({ personId: id[p.key], roleId: roleId(r) }))));
  const managerSet = new Set(PEOPLE.filter((p) => p.manager).map((p) => id[p.key]));
  const rolesOf = new Map(PEOPLE.map((p) => [id[p.key], p.roles.map(roleId)]));

  // Preset template
  const preset = buildPreset(roleId);
  await tx.insert(presetTemplate).values({ id: 1, data: { shifts: preset }, updatedAt: daysAgo(30) });

  // Weeks (local Mondays in the seed timezone)
  const thisWeek = weekBounds(now.toISOString(), zone);
  const mon0 = thisWeek.mondayDate;
  const mon1 = addDays(mon0, 7);
  const mon2 = addDays(mon0, 14);
  const nextWeek = weekBounds(at(mon1, '12:00').toISOString(), zone);

  // Unavailability (before generating shifts so the algorithm respects it)
  const unavRows = [
    { personId: id.maria, dayOfWeek: 2, startTime: '17:00', endTime: '22:00', reason: 'Class', createdByManager: false },
    { personId: id.taylor, dayOfWeek: 0, startTime: '00:00', endTime: '23:59', reason: 'Church', createdByManager: false },
    { personId: id.casey, dayOfWeek: 3, startTime: '00:00', endTime: '12:00', reason: 'School', createdByManager: true },
    { personId: id.riley, dayOfWeek: 1, startTime: '16:00', endTime: '23:59', reason: 'Second job', createdByManager: false },
  ];
  await tx.insert(unavailability).values(unavRows.map((u) => ({ ...u, createdAt: daysAgo(20) })));

  // Approved time off next week (before generating shifts) + a denied request
  const approvedStart = at(addDays(mon1, 2), '00:00'); // next Wednesday
  const approvedEnd = at(addDays(mon1, 3), '23:59'); // through next Thursday
  const approvedMsg = 'Enjoy the wedding!';
  const deniedStart = at(addDays(mon1, 5), '00:00'); // next Saturday
  const deniedEnd = at(addDays(mon1, 6), '23:59'); // through next Sunday
  const deniedMsg = "Sorry, we're short-staffed that weekend.";
  await tx.insert(timeOffRequests).values([
    {
      personId: id.sam,
      startTime: approvedStart,
      endTime: approvedEnd,
      reason: 'Family wedding',
      status: 'approved',
      managerMessage: approvedMsg,
      decidedBy: id.alex,
      createdAt: daysAgo(4),
      updatedAt: daysAgo(3),
    },
    {
      personId: id.devon,
      startTime: deniedStart,
      endTime: deniedEnd,
      reason: 'Concert trip',
      status: 'denied',
      managerMessage: deniedMsg,
      decidedBy: id.jordan,
      createdAt: daysAgo(3),
      updatedAt: daysAgo(2),
    },
  ]);

  // Shifts for this week and next week, generated by the Auto Schedule algorithm
  const weeks: SeedSummary['weeks'] = [];
  for (const wk of [thisWeek, nextWeek]) {
    const weekStart = wk.start.toISOString();
    const preview = await previewSchedule(tx, weekStart, zone, false);
    const res = await commitScheduleTx(
      tx,
      { weekStart, clearFirst: false, assignments: preview.assignments },
      zone,
      { notify: false },
    );
    weeks.push({ weekOf: wk.label, shifts: res.created.length, conflicts: res.conflicts });
  }
  // Shifts that already ended have their tasks ticked off.
  await tx.execute(sql`
    UPDATE shifts
    SET tasks_done = (SELECT coalesce(jsonb_agg(true), '[]'::jsonb) FROM jsonb_array_elements(shifts.tasks_done))
    WHERE role_id IS NOT NULL
      AND start_time + round(duration_hours * 60) * interval '1 minute' < ${now.toISOString()}::timestamptz`);

  // Pending time off (future)
  const chrisStart = at(addDays(mon1, 5), '09:00'); // next Saturday morning
  const chrisEnd = at(addDays(mon1, 5), '14:00');
  const chrisCreated = hoursAgo(5);
  await tx.insert(timeOffRequests).values([
    {
      personId: id.chris,
      startTime: chrisStart,
      endTime: chrisEnd,
      reason: 'Doctor appointment',
      status: 'pending',
      createdAt: chrisCreated,
      updatedAt: chrisCreated,
    },
    {
      personId: id.maria,
      startTime: at(mon2, '00:00'),
      endTime: at(addDays(mon2, 2), '23:59'),
      reason: 'Vacation',
      status: 'pending',
      createdAt: daysAgo(1),
      updatedAt: daysAgo(1),
    },
  ]);

  // Swaps on next week's (future) shifts
  const allShifts = await tx.select().from(shifts);
  const endOf = (s: { startTime: Date; durationHours: string }) => endFrom(s.startTime, s.durationHours);
  const localDate = (d: Date) => dayjs(d).tz(zone).format('YYYY-MM-DD');
  const future = allShifts
    .filter((s) => s.startTime >= nextWeek.start && s.startTime < nextWeek.end && s.roleId !== null && !managerSet.has(s.personId))
    .sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
  const usedShifts = new Set<string>();
  const usedPeople = new Set<string>();
  const employees = PEOPLE.filter((p) => !p.manager)
    .map((p) => id[p.key])
    .sort((a, b) => (nameOf.get(a) ?? '').localeCompare(nameOf.get(b) ?? ''));

  // Swap targets: role, no overlap (rule 1), no unavailability/time off. Preferably a free day.
  // opts.cap: only an approved swap actually moves hours; active requests are re-checked (rule 1) on approval.
  // opts.sameDayOk: allow a second, non-overlapping shift that day (split shift).
  async function pickSwap(opts: { cap: boolean; sameDayOk: boolean }): Promise<{ shift: (typeof allShifts)[number]; to: string } | null> {
    // Start mid-week for variety, then wrap around.
    const order = [...future.slice(Math.floor(future.length / 3)), ...future.slice(0, Math.floor(future.length / 3))];
    for (const s of order) {
      if (usedShifts.has(s.id) || usedPeople.has(s.personId)) continue;
      const sEnd = endOf(s);
      for (const to of employees) {
        if (to === s.personId || usedPeople.has(to)) continue;
        if (!(rolesOf.get(to) ?? []).includes(s.roleId as number)) continue;
        const theirs = allShifts.filter((x) => x.personId === to);
        if (theirs.some((x) => overlaps(s.startTime, sEnd, x.startTime, endOf(x)))) continue;
        if (!opts.sameDayOk && theirs.some((x) => localDate(x.startTime) === localDate(s.startTime))) continue;
        const weekHours = theirs
          .filter((x) => x.startTime >= nextWeek.start && x.startTime < nextWeek.end)
          .reduce((n, x) => n + Number(x.durationHours), 0);
        if (opts.cap && weekHours + Number(s.durationHours) > 40) continue;
        const soft = await findSoftConflicts(tx, [to], s.startTime, sEnd, zone, { includePending: true });
        if (soft.length) continue;
        usedShifts.add(s.id);
        usedPeople.add(s.personId);
        usedPeople.add(to);
        return { shift: s, to };
      }
    }
    return null;
  }

  type NotifSeed = { personId: string; type: NotificationType; title: string; body: string; link: string; createdAt: Date; read: boolean };
  const notifs: NotifSeed[] = [];
  let swapCount = 0;

  // 1) approved: the shift now belongs to the coworker
  const approved = (await pickSwap({ cap: true, sameDayOk: false })) ?? (await pickSwap({ cap: true, sameDayOk: true }));
  if (approved) {
    const approveMsg = 'Approved - thanks for covering!';
    const from = approved.shift.personId;
    // Goes through the real status machine: insert as 'pending' (coworker accepted), then approve.
    // The swap_requests_state_machine trigger (migration 0001) reassigns the shift on approval.
    const [req] = await tx
      .insert(swapRequests)
      .values({
        shiftId: approved.shift.id,
        fromPersonId: from,
        toPersonId: approved.to,
        status: 'pending',
        createdAt: daysAgo(2),
        updatedAt: daysAgo(2),
      })
      .returning();
    await tx
      .update(swapRequests)
      .set({ status: 'approved', managerMessage: approveMsg, updatedAt: daysAgo(1) })
      .where(eq(swapRequests.id, req.id));
    await tx.update(shifts).set({ updatedAt: daysAgo(1) }).where(eq(shifts.id, approved.shift.id));
    approved.shift.personId = approved.to;
    swapCount++;
  }
  // 2) pending: coworker accepted, waiting on a manager
  const pending = (await pickSwap({ cap: false, sameDayOk: false })) ?? (await pickSwap({ cap: false, sameDayOk: true }));
  if (pending) {
    const created = hoursAgo(20);
    await tx.insert(swapRequests).values({
      shiftId: pending.shift.id,
      fromPersonId: pending.shift.personId,
      toPersonId: pending.to,
      status: 'pending',
      createdAt: created,
      updatedAt: hoursAgo(6),
    });
    swapCount++;
    notifs.push({
      personId: id.alex,
      type: 'swap_accepted',
      title: '🔄 Swap Awaiting Approval',
      body: `${nameOf.get(pending.shift.personId)} wants to swap their shift (${pending.shift.description}) on ${fmt.dateTime(pending.shift.startTime, zone)} with ${nameOf.get(pending.to)}`,
      link: '/swaps',
      createdAt: hoursAgo(6),
      read: false,
    });
  }
  // 3) employee_pending: waiting on the coworker
  const waiting = (await pickSwap({ cap: false, sameDayOk: false })) ?? (await pickSwap({ cap: false, sameDayOk: true }));
  if (waiting) {
    const created = hoursAgo(3);
    await tx.insert(swapRequests).values({
      shiftId: waiting.shift.id,
      fromPersonId: waiting.shift.personId,
      toPersonId: waiting.to,
      status: 'employee_pending',
      createdAt: created,
      updatedAt: created,
    });
    swapCount++;
    notifs.push({
      personId: waiting.to,
      type: 'swap_requested',
      title: '🔄 Shift Swap Request',
      body: `${nameOf.get(waiting.shift.personId)} wants to give you their shift on ${fmt.dateTime(waiting.shift.startTime, zone)}`,
      link: '/swaps',
      createdAt: created,
      read: false,
    });
  }

  // Remaining notifications
  const chrisReq = `Chris Johnson requested time off from ${fmt.dateTime(chrisStart, zone)} to ${fmt.dateTime(chrisEnd, zone)}`;
  notifs.push(
    {
      personId: id.alex,
      type: 'time_off_requested',
      title: '📅 New Time-Off Request',
      body: chrisReq,
      link: '/timeoff',
      createdAt: chrisCreated,
      read: false,
    },
    {
      personId: id.jordan,
      type: 'time_off_requested',
      title: '📅 New Time-Off Request',
      body: chrisReq,
      link: '/timeoff',
      createdAt: chrisCreated,
      read: true,
    },
    {
      personId: id.sam,
      type: 'time_off_decided',
      title: '✅ Time-Off Approved',
      body: `Your time-off request (${fmt.date(approvedStart, zone)} - ${fmt.date(approvedEnd, zone)}) was approved\nMessage: ${approvedMsg}`,
      link: '/timeoff',
      createdAt: daysAgo(3),
      read: true,
    },
    {
      personId: id.devon,
      type: 'time_off_decided',
      title: '❌ Time-Off Denied',
      body: `Your time-off request (${fmt.date(deniedStart, zone)} - ${fmt.date(deniedEnd, zone)}) was denied\nMessage: ${deniedMsg}`,
      link: '/timeoff',
      createdAt: daysAgo(2),
      read: false,
    },
  );
  const mariaNext = allShifts.filter(
    (s) => s.personId === id.maria && s.startTime >= nextWeek.start && s.startTime < nextWeek.end,
  ).length;
  if (mariaNext > 0) {
    notifs.push({
      personId: id.maria,
      type: 'schedule_posted',
      title: '🗓 New Schedule Posted',
      body: `You have ${mariaNext} ${mariaNext === 1 ? 'shift' : 'shifts'} for the week of ${nextWeek.label}`,
      link: `/shifts?date=${nextWeek.mondayDate}`,
      createdAt: daysAgo(1),
      read: false,
    });
  }
  await tx.insert(notifications).values(
    notifs.map((n) => ({
      personId: n.personId,
      type: n.type,
      title: n.title,
      body: n.body,
      link: n.link,
      createdAt: n.createdAt,
      readAt: n.read ? new Date(Math.min(now.getTime(), n.createdAt.getTime() + 3600_000)) : null,
    })),
  );

  // Chat
  type Msg = { from: Key; hoursAgo: number; text: string };
  async function seedConversation(
    type: 'direct' | 'group',
    name: string | null,
    admin: Key | null,
    members: { key: Key; readHoursAgo: number }[],
    msgs: Msg[],
  ): Promise<number> {
    const createdAt = hoursAgo(Math.max(...msgs.map((m) => m.hoursAgo)) + 1);
    const updatedAt = hoursAgo(Math.min(...msgs.map((m) => m.hoursAgo)));
    const [conv] = await tx
      .insert(conversations)
      .values({ type, name, adminPersonId: admin ? id[admin] : null, createdAt, updatedAt })
      .returning();
    await tx
      .insert(conversationMembers)
      .values(members.map((m) => ({ conversationId: conv.id, personId: id[m.key], lastReadAt: hoursAgo(m.readHoursAgo) })));
    await tx
      .insert(messages)
      .values(msgs.map((m) => ({ conversationId: conv.id, senderId: id[m.from], content: m.text, createdAt: hoursAgo(m.hoursAgo) })));
    return msgs.length;
  }

  let messageCount = 0;
  const everyoneRead: Partial<Record<Key, number>> = {
    alex: 19, // 2 unread
    jordan: 1,
    sam: 4.5, // 1 unread
    maria: 28, // 4 unread
    chris: 19.5,
    taylor: 31,
    jamie: 1,
    morgan: 31,
    riley: 25,
    casey: 6,
    devon: 31,
  };
  messageCount += await seedConversation(
    'group',
    'Everyone',
    'alex',
    PEOPLE.map((p) => ({ key: p.key, readHoursAgo: everyoneRead[p.key] ?? 0 })),
    [
      { from: 'alex', hoursAgo: 30, text: 'Welcome to Vivoshift, team! The schedule for this week and next is posted.' },
      { from: 'maria', hoursAgo: 29.5, text: 'Thanks Alex! Looks great.' },
      { from: 'jordan', hoursAgo: 26, text: 'Reminder: staff meeting Friday at 3 PM before dinner service.' },
      { from: 'chris', hoursAgo: 20, text: 'New fall menu tasting is Thursday. Kitchen crew, come hungry!' },
      { from: 'sam', hoursAgo: 5, text: 'Can someone cover my Saturday lunch? Happy to trade.' },
      { from: 'jordan', hoursAgo: 2, text: "Sam, put in a swap request in the app and I'll approve it." },
    ],
  );
  messageCount += await seedConversation(
    'direct',
    null,
    null,
    [
      { key: 'alex', readHoursAgo: 7 }, // Maria's last message is unread
      { key: 'maria', readHoursAgo: 0.75 },
    ],
    [
      { from: 'alex', hoursAgo: 8, text: 'Hi Maria, could you pick up an extra dinner shift next week?' },
      { from: 'maria', hoursAgo: 7.5, text: 'Sure, which day works best?' },
      { from: 'alex', hoursAgo: 7, text: "Thursday would be perfect. I'll add you to the schedule." },
      { from: 'maria', hoursAgo: 0.75, text: 'Sounds good, see you then!' },
    ],
  );
  messageCount += await seedConversation(
    'group',
    'Kitchen',
    'jordan',
    [
      { key: 'jordan', readHoursAgo: 21 }, // 1 unread
      { key: 'chris', readHoursAgo: 23 }, // 3 unread
      { key: 'taylor', readHoursAgo: 20 }, // 1 unread
      { key: 'riley', readHoursAgo: 3 },
    ],
    [
      { from: 'jordan', hoursAgo: 22, text: 'Produce delivery moved to 8 AM tomorrow.' },
      { from: 'taylor', hoursAgo: 21, text: "Got it. I'll come in early to help unload." },
      { from: 'riley', hoursAgo: 3, text: 'Grill #2 is running hot. Maintenance is coming Thursday.' },
    ],
  );

  const shiftCount = (await tx.select({ id: shifts.id }).from(shifts)).length;
  return {
    tz: zone,
    organization: 'Demo Bistro',
    roles: roleRows.length,
    people: PEOPLE.length,
    managers: managerSet.size,
    presetShifts: preset.length,
    weeks,
    shifts: shiftCount,
    unavailability: unavRows.length,
    timeOff: 4,
    swaps: swapCount,
    conversations: 3,
    messages: messageCount,
    notifications: notifs.length,
  };
}
